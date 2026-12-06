import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { detectAntiBotChallenge, isPathAllowedByRobots, parseRobotsTxt } from '../src/capture/robots.js';
import { validateArchiveEntry } from '../src/security/archive-guard.js';
import { OwnershipAndAbuseGuard } from '../src/security/ownership.js';
import { SecurityError, validateUrlSecurity } from '../src/security/ssrf.js';

describe('Phase 1: Advanced SSRF, Archive Limits & RFC 9309 Etiquette', () => {
  it('blocks alternative IP encodings and wildcard DNS hostnames', async () => {
    const blockedUrls = [
      'http://0x7f.1/',
      'http://2130706433/',
      'http://0177.0.0.1/',
      'http://[::ffff:127.0.0.1]/',
      'http://[::1]/',
      'http://localhost./',
      'http://169.254.169.254/latest/meta-data',
      'http://metadata.google.internal/',
      'http://127.0.0.1.nip.io/'
    ];
    for (const u of blockedUrls) {
      await expect(validateUrlSecurity(u)).rejects.toThrow(SecurityError);
    }
  });

  it('blocks DNS resolution returning private IP (rebinding stub) and pins public IP', async () => {
    await expect(
      validateUrlSecurity('https://rebind.example.com/', {
        dnsLookup: async () => [{ address: '127.0.0.1', family: 4 }]
      })
    ).rejects.toThrow(SecurityError);

    const ok = await validateUrlSecurity('https://public.example.com/', {
      dnsLookup: async () => [{ address: '93.184.216.34', family: 4 }]
    });
    expect(ok.pinnedIp).toBe('93.184.216.34');
    expect(ok.pinnedFamily).toBe(4);
  });

  it('blocks zip bombs, oversized entries, traversal, and symlinks', () => {
    expect(() =>
      validateArchiveEntry({
        entryName: 'bomb.txt',
        uncompressedBytes: 5_000_000,
        compressedBytes: 1000
      })
    ).toThrow(SecurityError);

    expect(() =>
      validateArchiveEntry({ entryName: 'link', uncompressedBytes: 10, isSymlink: true })
    ).toThrow(SecurityError);

    expect(() =>
      validateArchiveEntry({ entryName: '../escape.txt', uncompressedBytes: 10 })
    ).toThrow(SecurityError);
  });

  it('parses RFC 9309 robots.txt and stops on anti-bot challenges', () => {
    const rules = parseRobotsTxt(`
User-agent: *
Disallow: /private/
Allow: /private/public-doc
Crawl-delay: 2
Sitemap: https://example.com/sitemap.xml
`);
    expect(isPathAllowedByRobots('/about', rules)).toBe(true);
    expect(isPathAllowedByRobots('/private/secret', rules)).toBe(false);
    expect(isPathAllowedByRobots('/private/public-doc', rules)).toBe(true);
    expect(rules.crawlDelayMs).toBe(2000);

    expect(detectAntiBotChallenge(403, '<html><div class="cf-turnstile"></div>Just a moment</html>')).toContain('Turnstile');
    expect(detectAntiBotChallenge(200, '<html><div class="g-recaptcha"></div></html>')).toContain('reCAPTCHA');
    expect(detectAntiBotChallenge(200, '<html><body>Normal page</body></html>')).toBeNull();
  });
});

describe('Phase 2: Ownership Verification, Abuse Blocklist & Audit Log', () => {
  let server: http.Server;
  let baseUrl: string;
  let tempRoot: string;
  let activeToken = '';

  beforeAll(async () => {
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'webrebuilder-own-'));
    server = http.createServer((req, res) => {
      if (req.url === '/.well-known/rebuildweb-verify.txt') {
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        res.end(activeToken);
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end(`<html><head><meta name="rebuildweb-verify" content="${activeToken}"></head><body>OK</body></html>`);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address();
    if (typeof addr === 'object' && addr) baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  it('blocks unverified sensitive /login or /checkout paths and allows after well-known verification', async () => {
    const guard = new OwnershipAndAbuseGuard(tempRoot);
    expect(() => guard.checkSensitivePageAbuse(`${baseUrl}/checkout`, 'user_1')).toThrow(SecurityError);

    const issued = guard.issueToken('127.0.0.1', 'user_1');
    activeToken = issued.token;

    const verified = await guard.verifyDomainOwnership({
      domain: '127.0.0.1',
      requesterId: 'user_1',
      originUrl: baseUrl,
      ssrfOptions: { allowPrivateNetworkForTest: true }
    });
    expect(verified.method).toBe('well-known');
    expect(() => guard.checkSensitivePageAbuse(`${baseUrl}/checkout`, 'user_1')).not.toThrow();

    const auditContent = fs.readFileSync(path.join(tempRoot, 'audit-log.jsonl'), 'utf8');
    expect(auditContent).toContain('verify_well_known');
    expect(auditContent).toContain('sensitive_page_capture');
  });
});
