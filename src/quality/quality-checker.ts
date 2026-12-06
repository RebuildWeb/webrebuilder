import type { ApiMapReport } from '../types/api.js';
import type { CaptureManifest, CaptureMode } from '../types/capture.js';
import type { LanguageReport } from '../types/language.js';
import type { QualityCategoryScore, QualityReport, ReconstructionResult } from '../types/reconstruction.js';
import type { TechnologyReport } from '../types/technology.js';

export function evaluateCaptureQuality(params: {
  captureId: string;
  mode?: CaptureMode;
  manifest: CaptureManifest;
  technologyReport: TechnologyReport;
  languageReport: LanguageReport;
  apiMapReport: ApiMapReport;
  reconstruction?: ReconstructionResult;
  textSimilarity?: number;
  structuralSimilarity?: number;
}): QualityReport {
  const { manifest, technologyReport, languageReport, apiMapReport, reconstruction } = params;
  const mode = params.mode ?? 'editable-reconstruction';

  const totalAssetsAttempted = manifest.assets.length + manifest.missingResources.length;
  const assetCoverage =
    totalAssetsAttempted === 0
      ? 100
      : Math.round((manifest.assets.length / totalAssetsAttempted) * 100);

  const failedHtmlCount = manifest.missingResources.filter((r) => r.resourceType === 'html').length;
  const totalPagesAttempted = manifest.pages.length + failedHtmlCount;
  const pageCoverage =
    totalPagesAttempted === 0
      ? 0
      : Math.round((manifest.pages.length / totalPagesAttempted) * 100);

  const avgTechConfidence =
    technologyReport.detections.length === 0
      ? 0
      : Math.round(
          technologyReport.detections.reduce((sum, d) => sum + d.confidence, 0) /
            technologyReport.detections.length
        );

  const langConfidence = Math.round((languageReport.primaryLanguage.confidence || 0) * 100);

  const apiScore =
    apiMapReport.endpoints.length === 0
      ? 0
      : Math.round(
          (apiMapReport.endpoints.filter((e) => e.classification !== 'UNAVAILABLE').length /
            apiMapReport.endpoints.length) *
            100
        );

  // Cap reconstruction score at 75 until real build & visual pixel-diff validation run
  const reconScore =
    !reconstruction || reconstruction.generatedFiles.length === 0
      ? 0
      : Math.min(75, Math.round((manifest.pages.length > 0 ? 50 : 25) + (reconstruction.preservedLocales.length > 0 ? 25 : 0)));

  const categories: QualityCategoryScore[] =
    mode === 'analyze-only'
      ? [
          { category: 'Page discovery', weight: 0.4, score: pageCoverage, details: `${manifest.pages.length} page(s) inspected.` },
          { category: 'Technology evidence', weight: 0.35, score: avgTechConfidence, details: `${technologyReport.detections.length} detection(s).` },
          { category: 'Language detection', weight: 0.25, score: langConfidence, details: `Primary: ${languageReport.primaryLanguage.name}.` }
        ]
      : mode === 'archive'
        ? [
            { category: 'Page coverage', weight: 0.5, score: pageCoverage, details: `${manifest.pages.length} page(s) archived.` },
            { category: 'Asset capture coverage', weight: 0.5, score: assetCoverage, details: `${manifest.assets.length} captured, ${manifest.missingResources.length} missing.` }
          ]
        : [
            { category: 'Page coverage', weight: 0.2, score: pageCoverage, details: `${manifest.pages.length} page(s) captured.` },
            { category: 'Asset capture coverage', weight: 0.2, score: assetCoverage, details: `${manifest.assets.length} captured, ${manifest.missingResources.length} missing.` },
            { category: 'Technology detection', weight: 0.2, score: avgTechConfidence, details: `${technologyReport.detections.length} detection(s) with evidence.` },
            { category: 'Language detection', weight: 0.15, score: langConfidence, details: `Primary: ${languageReport.primaryLanguage.name} (${languageReport.primaryLanguage.code}).` },
            { category: 'API completeness', weight: 0.1, score: apiScore, details: `${apiMapReport.endpoints.length} endpoint(s) analyzed.` },
            { category: 'Reconstruction scaffold', weight: 0.15, score: reconScore, details: reconstruction ? `${reconstruction.adapterName} (${reconstruction.generatedFiles.length} files)` : 'Not run' }
          ];

  const overallScore = Math.round(
    categories.reduce((acc, c) => acc + c.score * c.weight, 0)
  );

  const checks = [
    { name: 'At least one HTML page captured', passed: manifest.pages.length > 0, details: `${manifest.pages.length} page(s)` },
    { name: 'Zero missing resources', passed: manifest.missingResources.length === 0, details: `${manifest.missingResources.length} missing` },
    { name: 'Technology evidence attached', passed: technologyReport.detections.every((d) => d.evidence.length > 0), details: 'All detections include evidence' },
    { name: 'Reconstructed output generated', passed: Boolean(reconstruction && reconstruction.generatedFiles.length > 0), details: reconstruction ? reconstruction.outputDir : 'Not generated' }
  ];

  const warnings: string[] = [];
  if (manifest.missingResources.length > 0) {
    warnings.push(`${manifest.missingResources.length} resource(s) failed to download and are listed in missing-resources.json.`);
  }
  if (technologyReport.primaryStack.backend === 'UNKNOWN') {
    warnings.push('Backend technology could not be confirmed from public HTTP/DOM signals and is marked UNKNOWN.');
  }

  return {
    captureId: params.captureId,
    mode,
    generatedAt: new Date().toISOString(),
    overallScore,
    dimensions: {
      resourceCoverage: assetCoverage,
      textSimilarity: params.textSimilarity ?? null,
      structuralSimilarity: params.structuralSimilarity ?? null,
      visualDiffStatus: 'not_measured'
    },
    categories,
    checks,
    warnings
  };
}
