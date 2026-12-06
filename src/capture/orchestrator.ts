import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { PassThrough, type Readable } from 'node:stream';
import archiver from 'archiver';
import { analyzeAndGenerateApi } from '../api-intel/api-analyzer.js';
import { extractDesignSystem } from '../detection/design-system.js';
import { LanguageDetectionEngine } from '../detection/language-engine.js';
import { TechnologyDetectionEngine } from '../detection/technology-engine.js';
import { validateReconstructedProject, type BuildValidationResult } from '../quality/build-validator.js';
import { evaluateCaptureQuality } from '../quality/quality-checker.js';
import { measureDomFidelity, type FidelityReport } from '../quality/replay-and-fidelity.js';
import { ProjectBuilderRegistry } from '../reconstruction/project-builder.js';
import { auditWorkspaceForExport } from '../security/archive-guard.js';
import { OwnershipAndAbuseGuard } from '../security/ownership.js';
import {
  resolveSafeWorkspacePath,
  SecurityError,
  validateUrlSecurity,
  type SsrfOptions
} from '../security/ssrf.js';
import type { ApiMapReport } from '../types/api.js';
import type { CaptureManifest, CaptureOptions, CaptureStatus, ScreenshotRecord } from '../types/capture.js';
import type { LanguageReport } from '../types/language.js';
import type { DesignSystemReport, QualityReport, ReconstructionResult } from '../types/reconstruction.js';
import type { TechnologyReport } from '../types/technology.js';
import { runBrowserCapture } from './browser-engine.js';
import { runStaticCrawl } from './crawler.js';
import { buildHar12, type HarLog } from './har-exporter.js';
import { createWaczExportStream } from './wacz-exporter.js';
import {
  evaluateContentSignals,
  isAiAndReconstructionAllowedBySignals
} from './robots.js';

export interface CaptureJobState {
  id: string;
  ownerId: string;
  options: CaptureOptions;
  status: CaptureStatus;
  tags: string[];
  workspaceDir: string;
  createdAt: string;
  updatedAt: string;
  error?: string;
  progress: {
    phase: string;
    message: string;
    pagesCaptured: number;
    assetsCaptured: number;
  };
  manifest?: CaptureManifest;
  technologyReport?: TechnologyReport;
  languageReport?: LanguageReport;
  designSystem?: DesignSystemReport;
  apiMapReport?: ApiMapReport;
  reconstruction?: ReconstructionResult;
  qualityReport?: QualityReport;
  fidelityReport?: FidelityReport;
  buildValidation?: BuildValidationResult;
  harLog?: HarLog;
  screenshots?: ScreenshotRecord[];
}

export class CaptureOrchestrator {
  private readonly jobs = new Map<string, CaptureJobState>();
  private readonly techEngine = new TechnologyDetectionEngine();
  private readonly langEngine = new LanguageDetectionEngine();
  private readonly builderRegistry = new ProjectBuilderRegistry();
  private readonly db: DatabaseSync;
  readonly ownershipGuard: OwnershipAndAbuseGuard;

  constructor(
    private readonly workspacesRoot: string,
    private readonly ssrfOptions: SsrfOptions = {},
    private readonly dailyCaptureQuota = Number(process.env.WEBREBUILDER_DAILY_CAPTURE_QUOTA ?? '100')
  ) {
    fs.mkdirSync(this.workspacesRoot, { recursive: true });
    this.ownershipGuard = new OwnershipAndAbuseGuard(this.workspacesRoot);
    this.db = new DatabaseSync(path.join(this.workspacesRoot, 'webrebuilder.db'));
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS captures (
        id TEXT PRIMARY KEY,
        owner_id TEXT NOT NULL,
        status TEXT NOT NULL,
        workspace_dir TEXT NOT NULL,
        options_json TEXT NOT NULL,
        tags_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `);
    this.loadPersistedJobs();
  }

  private loadPersistedJobs(): void {
    const rows = this.db
      .prepare('SELECT id, owner_id, status, workspace_dir, options_json, tags_json, created_at, updated_at FROM captures')
      .all() as Array<{
      id: string;
      owner_id: string;
      status: CaptureStatus;
      workspace_dir: string;
      options_json: string;
      tags_json: string;
      created_at: string;
      updated_at: string;
    }>;
    for (const r of rows) {
      if (!fs.existsSync(r.workspace_dir)) continue;
      const readJson = <T>(rel: string): T | undefined => {
        const p = path.join(r.workspace_dir, rel);
        if (!fs.existsSync(p)) return undefined;
        try {
          return JSON.parse(fs.readFileSync(p, 'utf8')) as T;
        } catch {
          return undefined;
        }
      };

      const manifest = readJson<CaptureManifest>('manifest.json');
      const technologyReport = readJson<TechnologyReport>('reports/technology-report.json');
      const languageReport = readJson<LanguageReport>('reports/language-report.json');
      const designSystem = readJson<DesignSystemReport>('reports/design-system.json');
      const apiMapReport = readJson<ApiMapReport>('reports/api-map.json');
      const qualityReport = readJson<QualityReport>('reports/quality-report.json');
      const harLog = readJson<HarLog>('reports/network.har');

      this.jobs.set(r.id, {
        id: r.id,
        ownerId: r.owner_id,
        status: r.status,
        workspaceDir: r.workspace_dir,
        options: JSON.parse(r.options_json) as CaptureOptions,
        tags: JSON.parse(r.tags_json) as string[],
        createdAt: r.created_at,
        updatedAt: r.updated_at,
        ...(manifest ? { manifest } : {}),
        ...(technologyReport ? { technologyReport } : {}),
        ...(languageReport ? { languageReport } : {}),
        ...(designSystem ? { designSystem } : {}),
        ...(apiMapReport ? { apiMapReport } : {}),
        ...(qualityReport ? { qualityReport } : {}),
        ...(harLog ? { harLog } : {}),
        progress: {
          phase: r.status,
          message: `Loaded persisted job (${r.status})`,
          pagesCaptured: manifest?.pages.length ?? 0,
          assetsCaptured: manifest?.assets.length ?? 0
        }
      });
    }
  }

  saveJobState(job: CaptureJobState): void {
    this.db
      .prepare(
        `INSERT INTO captures (id, owner_id, status, workspace_dir, options_json, tags_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET status = excluded.status, tags_json = excluded.tags_json, updated_at = excluded.updated_at`
      )
      .run(
        job.id,
        job.ownerId,
        job.status,
        job.workspaceDir,
        JSON.stringify(job.options),
        JSON.stringify(job.tags),
        job.createdAt,
        job.updatedAt
      );
  }

  getJob(id: string): CaptureJobState | undefined {
    return this.jobs.get(id);
  }

  listJobs(): CaptureJobState[] {
    return [...this.jobs.values()];
  }

  deleteJob(id: string, requesterId?: string): boolean {
    const job = this.jobs.get(id);
    if (!job) return false;
    if (requesterId && job.ownerId !== requesterId) return false;
    fs.rmSync(job.workspaceDir, { recursive: true, force: true });
    this.db.prepare('DELETE FROM captures WHERE id = ?').run(id);
    return this.jobs.delete(id);
  }

  cancelJob(id: string, requesterId?: string): boolean {
    const job = this.jobs.get(id);
    if (!job) return false;
    if (requesterId && job.ownerId !== requesterId) return false;
    if (job.status === 'completed' || job.status === 'failed') return false;
    job.status = 'cancelled';
    job.updatedAt = new Date().toISOString();
    return true;
  }

  createCaptureJobQueued(options: CaptureOptions, requesterId = 'anonymous'): Promise<CaptureJobState> {
    return this.initAndMaybeRun(options, requesterId, false);
  }

  async createAndRunCapture(options: CaptureOptions, requesterId = 'anonymous'): Promise<CaptureJobState> {
    return this.initAndMaybeRun(options, requesterId, true);
  }

  private async initAndMaybeRun(
    options: CaptureOptions,
    requesterId: string,
    waitForCompletion: boolean
  ): Promise<CaptureJobState> {
    const { url: validatedUrl } = await validateUrlSecurity(options.url, this.ssrfOptions);
    this.ownershipGuard.checkAndIncrementDailyQuota(requesterId, this.dailyCaptureQuota);
    this.ownershipGuard.checkSensitivePageAbuse(validatedUrl.toString(), requesterId);

    const isVerified = this.ownershipGuard.isDomainVerified(validatedUrl.hostname, requesterId);
    const allowUnverifiedRecon = Boolean(this.ssrfOptions.allowUnverifiedReconstructionForTest);

    if (
      !isVerified &&
      !allowUnverifiedRecon &&
      (options.mode === 'editable-reconstruction' || options.reconstruct === true)
    ) {
      this.ownershipGuard.appendAudit({
        requesterId,
        domain: validatedUrl.hostname,
        action: 'capture_start:editable-reconstruction',
        status: 'blocked',
        reason: 'Domain ownership verification required for editable-reconstruction'
      });
      throw new SecurityError(
        `Domain "${validatedUrl.hostname}" must be verified before running editable-reconstruction.`
      );
    }

    const resolvedMode =
      options.mode ??
      (isVerified || (allowUnverifiedRecon && options.reconstruct === true)
        ? 'editable-reconstruction'
        : 'analyze-only');

    const normalizedOptions: CaptureOptions = { ...options, mode: resolvedMode };

    this.ownershipGuard.appendAudit({
      requesterId,
      domain: validatedUrl.hostname,
      action: `capture_start:${resolvedMode}`,
      status: 'allowed'
    });

    const id = `cap_${crypto.randomBytes(6).toString('hex')}`;
    const workspaceDir = resolveSafeWorkspacePath(this.workspacesRoot, id);
    fs.mkdirSync(workspaceDir, { recursive: true });

    const job: CaptureJobState = {
      id,
      ownerId: requesterId,
      options: normalizedOptions,
      status: 'queued',
      tags: [],
      workspaceDir,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      progress: {
        phase: 'queued',
        message: 'Capture job initialized',
        pagesCaptured: 0,
        assetsCaptured: 0
      }
    };
    this.jobs.set(id, job);
    this.saveJobState(job);

    if (waitForCompletion) {
      await this.executeJob(job);
    } else {
      setImmediate(() => {
        void this.executeJob(job);
      });
    }
    return job;
  }

  async executeJob(job: CaptureJobState): Promise<void> {
    try {
      job.status = 'crawling';
      job.updatedAt = new Date().toISOString();

      const mode = job.options.mode ?? 'editable-reconstruction';
      const skipOfflineWrite = mode === 'analyze-only' || mode === 'archive';
      const canOverrideForms = Boolean(job.options.allowSensitiveFormsOverride);

      const crawl = await runStaticCrawl({
        captureId: job.id,
        rootUrl: job.options.url,
        workspaceDir: job.workspaceDir,
        maxPages: job.options.maxPages ?? 25,
        maxDepth: job.options.maxDepth ?? 2,
        ...(job.options.scope ? { scope: job.options.scope } : {}),
        neutralizeForms: !canOverrideForms,
        skipOfflineWrite,
        ssrfOptions: this.ssrfOptions,
        onProgress: (p) => {
          job.progress = p;
          job.updatedAt = new Date().toISOString();
        }
      });
      job.manifest = crawl.manifest;

      if ((job.status as CaptureStatus) === 'cancelled') return;

      let networkObservations = [] as Awaited<ReturnType<typeof runBrowserCapture>>['networkObservations'];
      let browserPagesVisited: string[] = [];
      let browserDomByUrl: Record<string, string> = {};
      let browserConsoleErrors: string[] = [];
      let behaviorsRun: Awaited<ReturnType<typeof runBrowserCapture>>['behaviors'] = [];
      let bannersDismissed: string[] = [];

      if (job.options.enableBrowser) {
        const discoveredUrls = crawl.manifest.pages.map((p) => p.canonicalUrl);
        const browserRes = await runBrowserCapture(
          discoveredUrls.length > 0 ? discoveredUrls : [job.options.url],
          job.workspaceDir,
          this.ssrfOptions
        );
        networkObservations = browserRes.networkObservations;
        job.screenshots = browserRes.screenshots;
        browserPagesVisited = browserRes.pagesVisited;
        browserDomByUrl = browserRes.finalDomHtmlByUrl;
        browserConsoleErrors = browserRes.consoleErrors;
        behaviorsRun = browserRes.behaviors;
        bannersDismissed = browserRes.bannersDismissed;
      }

      const harLog = buildHar12(networkObservations);
      job.harLog = harLog;
      this.writeReport(job.workspaceDir, 'reports/network.har', harLog);

      job.status = 'analyzing';
      job.progress = {
        phase: 'analyzing',
        message: 'Running technology, language, and design-system analysis',
        pagesCaptured: crawl.manifest.pages.length,
        assetsCaptured: crawl.manifest.assets.length
      };

      const pagesList = crawl.manifest.pages.map((p) => ({
        url: p.canonicalUrl,
        html: browserDomByUrl[p.canonicalUrl] ?? crawl.pageContents.get(p.canonicalUrl) ?? '',
        headers: p.headers
      }));
      const scriptsList = [...crawl.scriptContents.entries()].map(([url, content]) => ({ url, content }));
      const stylesheetsList = [...crawl.stylesheetContents.entries()].map(([url, content]) => ({ url, content }));

      const techReport = await this.techEngine.analyze(job.id, {
        rootUrl: job.options.url,
        pages: pagesList,
        scripts: scriptsList,
        stylesheets: stylesheetsList,
        networkUrls: networkObservations.map((n) => n.url)
      });
      job.technologyReport = techReport;
      this.writeReport(job.workspaceDir, 'reports/technology-report.json', techReport);

      const langReport = this.langEngine.analyzePages(job.id, pagesList);
      job.languageReport = langReport;
      this.writeReport(job.workspaceDir, 'reports/language-report.json', langReport);

      const design = extractDesignSystem(job.id, pagesList, stylesheetsList);
      job.designSystem = design.report;
      this.writeReport(job.workspaceDir, 'reports/design-system.json', design.report);
      fs.writeFileSync(resolveSafeWorkspacePath(job.workspaceDir, 'reports/design-system.md'), design.markdown);
      fs.writeFileSync(
        resolveSafeWorkspacePath(job.workspaceDir, 'reports/components-analysis.md'),
        design.componentsMarkdown
      );

      job.status = 'generating_api';
      const apiIntel = analyzeAndGenerateApi({
        captureId: job.id,
        rootUrl: job.options.url,
        workspaceDir: job.workspaceDir,
        pages: pagesList,
        scripts: scriptsList,
        networkObservations,
        technologyReport: techReport
      });
      job.apiMapReport = apiIntel.report;

      const signalCheck = isAiAndReconstructionAllowedBySignals(crawl.robotsRules);
      const shouldReconstruct =
        mode === 'editable-reconstruction' &&
        job.options.reconstruct !== false &&
        signalCheck.allowed;

      if (shouldReconstruct) {
        job.status = 'reconstructing';
        const recon = await this.builderRegistry.reconstruct({
          captureId: job.id,
          workspaceDir: job.workspaceDir,
          technologyReport: techReport,
          languageReport: langReport,
          designSystem: design.report,
          pages: pagesList,
          ...(job.options.targetStackOverride ? { targetStackOverride: job.options.targetStackOverride } : {})
        });
        job.reconstruction = recon;
        const reconDir = resolveSafeWorkspacePath(job.workspaceDir, 'reconstructed');
        job.buildValidation = validateReconstructedProject(reconDir);
      }

      job.status = 'validating';
      const storageBytes =
        crawl.manifest.assets.reduce((sum, a) => sum + a.sizeBytes, 0) +
        crawl.manifest.pages.reduce((sum, p) => sum + p.sizeBytes, 0);

      if (
        job.options.costLimits?.maxStorageBytes !== undefined &&
        storageBytes > job.options.costLimits.maxStorageBytes
      ) {
        throw new SecurityError(
          `Captured storage (${storageBytes} bytes) exceeded costLimits.maxStorageBytes (${job.options.costLimits.maxStorageBytes}).`
        );
      }

      // Compare original HTML against actual offline/reconstructed target (never against itself)
      let targetHtmlForFidelity: string | null = null;
      if (mode === 'editable-reconstruction') {
        for (const rel of [
          'reconstructed/index.html',
          'reconstructed/src/app/page.tsx',
          'reconstructed/pages/index.vue',
          'reconstructed/src/App.vue',
          'reconstructed/index.php'
        ]) {
          const p = resolveSafeWorkspacePath(job.workspaceDir, rel);
          if (fs.existsSync(p)) {
            targetHtmlForFidelity = fs.readFileSync(p, 'utf8');
            break;
          }
        }
      } else if (mode === 'faithful-offline') {
        const offlineHtmlPath = resolveSafeWorkspacePath(job.workspaceDir, 'offline/pages/index.html');
        if (fs.existsSync(offlineHtmlPath)) {
          targetHtmlForFidelity = fs.readFileSync(offlineHtmlPath, 'utf8');
        }
      }

      const fidelity =
        targetHtmlForFidelity !== null
          ? measureDomFidelity({
              fidelityLevel: job.options.fidelityLevel ?? 'structural',
              originalHtml: pagesList[0]?.html ?? '',
              targetHtml: targetHtmlForFidelity,
              assetsCaptured: crawl.manifest.assets.length,
              assetsMissing: crawl.manifest.missingResources.length
            })
          : {
              fidelityLevelRequested: job.options.fidelityLevel ?? 'structural',
              structuralSimilarity: 0,
              domTextSimilarity: 0,
              assetPresenceRatio:
                crawl.manifest.assets.length + crawl.manifest.missingResources.length === 0
                  ? 100
                  : Math.round(
                      (crawl.manifest.assets.length /
                        (crawl.manifest.assets.length + crawl.manifest.missingResources.length)) *
                        100
                    ),
              notMeasured: [
                'dom_and_structural_similarity: not applicable in analyze-only/archive mode',
                'pixel_diff: planned'
              ],
              notes: [`Mode "${mode}" does not generate a reconstructed or offline HTML copy.`]
            };
      job.fidelityReport = fidelity;

      const quality = evaluateCaptureQuality({
        captureId: job.id,
        mode,
        manifest: crawl.manifest,
        technologyReport: techReport,
        languageReport: langReport,
        apiMapReport: apiIntel.report,
        ...(targetHtmlForFidelity !== null
          ? {
              textSimilarity: fidelity.domTextSimilarity,
              structuralSimilarity: fidelity.structuralSimilarity
            }
          : {}),
        ...(job.reconstruction ? { reconstruction: job.reconstruction } : {})
      });
      job.qualityReport = quality;
      this.writeReport(job.workspaceDir, 'reports/quality-report.json', quality);
      this.writeReport(job.workspaceDir, 'reports/capture-report.json', {
        captureId: job.id,
        mode,
        modeLimitations:
          mode === 'analyze-only'
            ? 'Analysis only: no offline or reconstructed copy was generated.'
            : mode === 'archive'
              ? 'Archive mode: original resources captured without offline rewriting or code reconstruction.'
              : mode === 'faithful-offline'
                ? 'Faithful offline mode: path-rewritten copy generated with sensitive forms neutralized.'
                : 'Editable reconstruction mode: approximate DOM/asset scaffold generated; not original source.',
        contentSignalDecision: evaluateContentSignals(crawl.robotsRules),
        neutralizedFormsCount: crawl.neutralizedFormsCount,
        fidelityLevel: job.options.fidelityLevel ?? 'structural',
        scope: job.options.scope ?? null,
        costEstimate: {
          browserMinutes: job.options.enableBrowser ? Number(((browserPagesVisited.length || 1) * 0.25).toFixed(2)) : 0,
          storageBytes: crawl.manifest.assets.reduce((sum, a) => sum + a.sizeBytes, 0) +
            crawl.manifest.pages.reduce((sum, p) => sum + p.sizeBytes, 0),
          llmTokens: 0,
          limits: job.options.costLimits ?? null
        },
        pagesOpenedInBrowser: browserPagesVisited,
        pagesStaticOnly: crawl.manifest.pages
          .map((p) => p.canonicalUrl)
          .filter((u) => !browserPagesVisited.includes(u)),
        behaviorsRun,
        bannersDismissed,
        consoleErrors: browserConsoleErrors,
        buildValidation: job.buildValidation ?? null,
        fidelity,
        skippedOrFailedResources: crawl.manifest.missingResources,
        cannotReproduce: [
          'Private server-side source code, databases, and payment processors are not accessible from public URLs.'
        ]
      });

      job.status = 'completed';
      job.progress = {
        phase: 'completed',
        message: 'Capture, analysis, and reconstruction completed',
        pagesCaptured: crawl.manifest.pages.length,
        assetsCaptured: crawl.manifest.assets.length
      };
      job.updatedAt = new Date().toISOString();
      this.saveJobState(job);
    } catch (err) {
      job.status = 'failed';
      job.error = err instanceof Error ? err.message : 'Unknown capture error';
      job.updatedAt = new Date().toISOString();
      this.saveJobState(job);
    }
  }

  private writeReport(workspaceDir: string, relPath: string, data: unknown): void {
    const full = resolveSafeWorkspacePath(workspaceDir, relPath);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, JSON.stringify(data, null, 2), 'utf8');
  }

  createExportZipStream(id: string): Readable {
    const job = this.jobs.get(id);
    if (!job) {
      throw new Error(`Capture job not found: ${id}`);
    }

    auditWorkspaceForExport(job.workspaceDir);

    const passThrough = new PassThrough();
    const archive = archiver('zip', { zlib: { level: 6 } });
    archive.on('error', (err) => passThrough.destroy(err));
    archive.pipe(passThrough);
    archive.directory(job.workspaceDir, false);
    void archive.finalize();
    return passThrough;
  }

  createExportWaczStream(id: string): Readable {
    const job = this.jobs.get(id);
    if (!job || !job.manifest) {
      throw new Error(`Capture manifest not found: ${id}`);
    }
    auditWorkspaceForExport(job.workspaceDir);
    return createWaczExportStream({
      manifest: job.manifest,
      workspaceDir: job.workspaceDir
    });
  }

  async createExportZipBuffer(id: string): Promise<Buffer> {
    const stream = this.createExportZipStream(id);
    return new Promise((resolve, reject) => {
      const chunks: Buffer[] = [];
      stream.on('data', (chunk: Buffer) => chunks.push(chunk));
      stream.on('end', () => resolve(Buffer.concat(chunks)));
      stream.on('error', reject);
    });
  }
}
