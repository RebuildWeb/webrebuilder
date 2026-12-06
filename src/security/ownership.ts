import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import * as cheerio from 'cheerio';
import { redactSecretText, safeFetchWithSsrf, SecurityError, type SsrfOptions } from './ssrf.js';

export interface VerificationToken {
  token: string;
  domain: string;
  requesterId: string;
  expiresAt: string;
  verifiedAt?: string;
  method?: 'well-known' | 'meta-tag' | 'dns-txt';
}

export interface AuditLogEntry {
  timestamp: string;
  requesterId: string;
  domain: string;
  action: string;
  status: 'allowed' | 'blocked';
  reason?: string;
}

const SENSITIVE_PATH_PATTERNS = [
  /\/(login|signin|sign-in|auth|oauth|sso)\b/i,
  /\/(checkout|payment|billing|card|bank|wire|transfer)\b/i
];

export class OwnershipAndAbuseGuard {
  private readonly db: DatabaseSync;

  constructor(
    private readonly workspacesRoot: string,
    private readonly dnsTxtResolver?: (domain: string) => Promise<string[]>
  ) {
    fs.mkdirSync(this.workspacesRoot, { recursive: true });
    this.db = new DatabaseSync(path.join(this.workspacesRoot, 'webrebuilder.db'));
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS verification_tokens (
        requester_id TEXT NOT NULL,
        domain TEXT NOT NULL,
        token TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        verified_at TEXT,
        method TEXT,
        PRIMARY KEY (requester_id, domain)
      );
      CREATE TABLE IF NOT EXISTS daily_quotas (
        requester_id TEXT NOT NULL,
        quota_date TEXT NOT NULL,
        count INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (requester_id, quota_date)
      );
    `);
  }

  checkAndIncrementDailyQuota(requesterId: string, maxPerDay: number): void {
    const today = new Date().toISOString().slice(0, 10);
    const row = this.db
      .prepare('SELECT count FROM daily_quotas WHERE requester_id = ? AND quota_date = ?')
      .get(requesterId, today) as { count: number } | undefined;

    const current = row?.count ?? 0;
    if (current >= maxPerDay) {
      this.appendAudit({
        requesterId,
        domain: '*',
        action: 'daily_quota_check',
        status: 'blocked',
        reason: `Exceeded daily capture quota (${maxPerDay}/day)`
      });
      throw new SecurityError(`Daily capture quota exceeded (${maxPerDay} captures/day).`);
    }

    this.db
      .prepare(
        `INSERT INTO daily_quotas (requester_id, quota_date, count) VALUES (?, ?, 1)
         ON CONFLICT(requester_id, quota_date) DO UPDATE SET count = count + 1`
      )
      .run(requesterId, today);
  }

  issueToken(domain: string, requesterId: string, ttlMs = 30 * 60 * 1000): VerificationToken {
    const cleanDomain = domain.toLowerCase().trim();
    const token = `rw-verify-${crypto.randomBytes(12).toString('hex')}`;
    const expiresAt = new Date(Date.now() + ttlMs).toISOString();
    this.db
      .prepare(
        `INSERT INTO verification_tokens (requester_id, domain, token, expires_at, verified_at, method)
         VALUES (?, ?, ?, ?, NULL, NULL)
         ON CONFLICT(requester_id, domain) DO UPDATE SET token = excluded.token, expires_at = excluded.expires_at, verified_at = NULL, method = NULL`
      )
      .run(requesterId, cleanDomain, token, expiresAt);

    return { token, domain: cleanDomain, requesterId, expiresAt };
  }

  isDomainVerified(domain: string, requesterId: string): boolean {
    const cleanDomain = domain.toLowerCase().trim();
    const row = this.db
      .prepare('SELECT expires_at, verified_at FROM verification_tokens WHERE requester_id = ? AND domain = ?')
      .get(requesterId, cleanDomain) as { expires_at: string; verified_at: string | null } | undefined;
    if (!row || !row.verified_at) return false;
    return Date.now() <= Date.parse(row.expires_at);
  }

  async verifyDomainOwnership(params: {
    domain: string;
    requesterId: string;
    originUrl?: string;
    ssrfOptions?: SsrfOptions;
  }): Promise<VerificationToken> {
    const cleanDomain = params.domain.toLowerCase().trim();
    const row = this.db
      .prepare('SELECT token, expires_at FROM verification_tokens WHERE requester_id = ? AND domain = ?')
      .get(params.requesterId, cleanDomain) as { token: string; expires_at: string } | undefined;

    if (!row) {
      throw new SecurityError(`No verification token issued for ${cleanDomain}`);
    }
    if (Date.now() > Date.parse(row.expires_at)) {
      throw new SecurityError(`Verification token expired for ${cleanDomain}`);
    }

    const record: VerificationToken = {
      token: row.token,
      domain: cleanDomain,
      requesterId: params.requesterId,
      expiresAt: row.expires_at
    };

    const markVerified = (method: VerificationToken['method']) => {
      const verifiedAt = new Date().toISOString();
      this.db
        .prepare('UPDATE verification_tokens SET verified_at = ?, method = ? WHERE requester_id = ? AND domain = ?')
        .run(verifiedAt, method ?? null, params.requesterId, cleanDomain);
      record.verifiedAt = verifiedAt;
      if (method) record.method = method;
    };

    // 1. Check DNS TXT if resolver provided
    if (this.dnsTxtResolver) {
      try {
        const txtRecords = await this.dnsTxtResolver(`_rebuildweb.${cleanDomain}`);
        if (txtRecords.some((r) => r.includes(record.token))) {
          markVerified('dns-txt');
          this.appendAudit({ requesterId: params.requesterId, domain: cleanDomain, action: 'verify_dns_txt', status: 'allowed' });
          return record;
        }
      } catch {
        // continue to HTTP checks
      }
    }

    const baseOrigin = params.originUrl ?? `https://${cleanDomain}`;
    const parsedOrigin = new URL(baseOrigin);
    if (parsedOrigin.hostname.toLowerCase().replace(/\.+$/, '') !== cleanDomain) {
      throw new SecurityError(
        `Verification originUrl hostname "${parsedOrigin.hostname}" must match target domain "${cleanDomain}".`
      );
    }

    // 2. Check /.well-known/rebuildweb-verify.txt
    try {
      const wellKnownUrl = new URL('/.well-known/rebuildweb-verify.txt', baseOrigin).toString();
      const res = await safeFetchWithSsrf(wellKnownUrl, params.ssrfOptions);
      if (res.response.ok && res.bodyBuffer.toString('utf8').includes(record.token)) {
        markVerified('well-known');
        this.appendAudit({ requesterId: params.requesterId, domain: cleanDomain, action: 'verify_well_known', status: 'allowed' });
        return record;
      }
    } catch {
      // continue to meta tag check
    }

    // 3. Check <meta name="rebuildweb-verify" content="...">
    try {
      const res = await safeFetchWithSsrf(baseOrigin, params.ssrfOptions);
      const html = res.bodyBuffer.toString('utf8');
      if (html.includes(`name="rebuildweb-verify"`) && html.includes(record.token)) {
        markVerified('meta-tag');
        this.appendAudit({ requesterId: params.requesterId, domain: cleanDomain, action: 'verify_meta_tag', status: 'allowed' });
        return record;
      }
    } catch {
      // fall through
    }

    this.appendAudit({
      requesterId: params.requesterId,
      domain: cleanDomain,
      action: 'verify_ownership',
      status: 'blocked',
      reason: 'Token not found via DNS TXT, well-known file, or meta tag'
    });
    throw new SecurityError(`Domain ownership verification failed for ${cleanDomain}`);
  }

  checkSensitivePageAbuse(urlStr: string, requesterId: string): void {
    const parsed = new URL(urlStr);
    const isSensitive = SENSITIVE_PATH_PATTERNS.some((p) => p.test(parsed.pathname));
    if (isSensitive && !this.isDomainVerified(parsed.hostname, requesterId)) {
      this.appendAudit({
        requesterId,
        domain: parsed.hostname,
        action: 'sensitive_page_capture',
        status: 'blocked',
        reason: `Unverified requester attempted sensitive path ${parsed.pathname}`
      });
      throw new SecurityError(
        `Sensitive path "${parsed.pathname}" requires verified domain ownership.`
      );
    }
  }

  appendAudit(entry: Omit<AuditLogEntry, 'timestamp'>): void {
    fs.mkdirSync(this.workspacesRoot, { recursive: true });
    const logPath = path.join(this.workspacesRoot, 'audit-log.jsonl');
    const cleanReason = entry.reason ? redactSecretText(entry.reason).text : undefined;
    const line: AuditLogEntry = {
      timestamp: new Date().toISOString(),
      requesterId: entry.requesterId,
      domain: entry.domain,
      action: entry.action,
      status: entry.status,
      ...(cleanReason ? { reason: cleanReason } : {})
    };
    fs.appendFileSync(logPath, JSON.stringify(line) + '\n', 'utf8');
  }
}

export function neutralizeSensitiveForms(html: string): { html: string; neutralizedCount: number } {
  const $ = cheerio.load(html);
  let neutralizedCount = 0;

  $('form').each((_i, el) => {
    const form = $(el);
    const action = form.attr('action') ?? '';
    const hasPassword = form.find('input[type="password"]').length > 0;
    const looksSensitive =
      hasPassword ||
      /login|signin|sign-in|auth|checkout|payment|billing|card|bank/i.test(action) ||
      form.find('input[name*="card" i], input[name*="password" i], input[name*="cvv" i]').length > 0;

    if (looksSensitive) {
      neutralizedCount++;
      if (action) {
        form.attr('data-disabled-action', action);
      }
      form.attr('action', '#neutralized');
      form.attr('onsubmit', 'return false;');
      form.find('button[type="submit"], input[type="submit"]').attr('disabled', 'disabled');
      form.prepend(
        '<div role="alert" style="background:#fef2f2;color:#991b1b;border:1px solid #fecaca;padding:8px 12px;margin-bottom:8px;font-size:13px;"><strong>WebRebuilder Notice:</strong> Credential and payment forms are neutralized by default in captured copies.</div>'
      );
    }
  });

  return { html: $.html(), neutralizedCount };
}
