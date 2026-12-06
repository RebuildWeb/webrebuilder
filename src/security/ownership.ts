import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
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
  private readonly tokens = new Map<string, VerificationToken>();

  constructor(
    private readonly workspacesRoot: string,
    private readonly dnsTxtResolver?: (domain: string) => Promise<string[]>
  ) {}

  issueToken(domain: string, requesterId: string, ttlMs = 30 * 60 * 1000): VerificationToken {
    const cleanDomain = domain.toLowerCase().trim();
    const token = `rw-verify-${crypto.randomBytes(12).toString('hex')}`;
    const record: VerificationToken = {
      token,
      domain: cleanDomain,
      requesterId,
      expiresAt: new Date(Date.now() + ttlMs).toISOString()
    };
    this.tokens.set(`${requesterId}:${cleanDomain}`, record);
    return record;
  }

  isDomainVerified(domain: string, requesterId: string): boolean {
    const record = this.tokens.get(`${requesterId}:${domain.toLowerCase().trim()}`);
    if (!record || !record.verifiedAt) return false;
    return Date.now() <= Date.parse(record.expiresAt);
  }

  async verifyDomainOwnership(params: {
    domain: string;
    requesterId: string;
    originUrl?: string;
    ssrfOptions?: SsrfOptions;
  }): Promise<VerificationToken> {
    const cleanDomain = params.domain.toLowerCase().trim();
    const record = this.tokens.get(`${params.requesterId}:${cleanDomain}`);
    if (!record) {
      throw new SecurityError(`No verification token issued for ${cleanDomain}`);
    }
    if (Date.now() > Date.parse(record.expiresAt)) {
      throw new SecurityError(`Verification token expired for ${cleanDomain}`);
    }

    // 1. Check DNS TXT if resolver provided
    if (this.dnsTxtResolver) {
      try {
        const txtRecords = await this.dnsTxtResolver(`_rebuildweb.${cleanDomain}`);
        if (txtRecords.some((r) => r.includes(record.token))) {
          record.verifiedAt = new Date().toISOString();
          record.method = 'dns-txt';
          this.appendAudit({ requesterId: params.requesterId, domain: cleanDomain, action: 'verify_dns_txt', status: 'allowed' });
          return record;
        }
      } catch {
        // continue to HTTP checks
      }
    }

    const baseOrigin = params.originUrl ?? `https://${cleanDomain}`;

    // 2. Check /.well-known/rebuildweb-verify.txt
    try {
      const wellKnownUrl = new URL('/.well-known/rebuildweb-verify.txt', baseOrigin).toString();
      const res = await safeFetchWithSsrf(wellKnownUrl, params.ssrfOptions);
      if (res.response.ok && res.bodyBuffer.toString('utf8').includes(record.token)) {
        record.verifiedAt = new Date().toISOString();
        record.method = 'well-known';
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
        record.verifiedAt = new Date().toISOString();
        record.method = 'meta-tag';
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
