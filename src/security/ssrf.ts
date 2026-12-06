import dns from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import path from 'node:path';

export const FIXED_CRAWLER_USER_AGENT =
  'WebRebuilderBot/0.1 (+https://rebuildweb.github.io/crawler/)';

export class SecurityError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SecurityError';
  }
}

export type DnsLookupFn = (hostname: string) => Promise<Array<{ address: string; family: number }>>;

export interface SsrfOptions {
  allowPrivateNetworkForTest?: boolean;
  allowUnverifiedReconstructionForTest?: boolean;
  allowedDomains?: string[];
  maxRedirects?: number;
  timeoutMs?: number;
  maxBytes?: number;
  dnsLookup?: DnsLookupFn;
}

const BLOCKED_HOSTNAMES = new Set([
  'localhost',
  'localhost.localdomain',
  'metadata.google.internal',
  '169.254.169.254'
]);

function ipv4ToInt(ip: string): number {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((p) => Number.isNaN(p) || p < 0 || p > 255)) {
    return -1;
  }
  return (((parts[0]! << 24) >>> 0) + (parts[1]! << 16) + (parts[2]! << 8) + parts[3]!) >>> 0;
}

function inCidr4(ip: string, base: string, prefixLen: number): boolean {
  const ipInt = ipv4ToInt(ip);
  const baseInt = ipv4ToInt(base);
  if (ipInt < 0 || baseInt < 0) return false;
  const mask = prefixLen === 0 ? 0 : (~0 << (32 - prefixLen)) >>> 0;
  return (ipInt & mask) === (baseInt & mask);
}

export function isPrivateIp(ipRaw: string): boolean {
  const ip = ipRaw.trim().toLowerCase();

  if (ip.startsWith('::ffff:')) {
    const mapped = ip.slice(7);
    if (net.isIPv4(mapped)) {
      return isPrivateIp(mapped);
    }
    const hexMatch = mapped.match(/^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
    if (hexMatch) {
      const hi = parseInt(hexMatch[1]!, 16);
      const lo = parseInt(hexMatch[2]!, 16);
      const dotted = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
      return isPrivateIp(dotted);
    }
  }

  if (net.isIPv4(ip)) {
    return (
      inCidr4(ip, '0.0.0.0', 8) ||
      inCidr4(ip, '10.0.0.0', 8) ||
      inCidr4(ip, '100.64.0.0', 10) ||
      inCidr4(ip, '127.0.0.0', 8) ||
      inCidr4(ip, '169.254.0.0', 16) ||
      inCidr4(ip, '172.16.0.0', 12) ||
      inCidr4(ip, '192.0.0.0', 24) ||
      inCidr4(ip, '192.0.2.0', 24) ||
      inCidr4(ip, '192.168.0.0', 16) ||
      inCidr4(ip, '198.18.0.0', 15) ||
      inCidr4(ip, '198.51.100.0', 24) ||
      inCidr4(ip, '203.0.113.0', 24) ||
      inCidr4(ip, '224.0.0.0', 4) ||
      inCidr4(ip, '240.0.0.0', 4)
    );
  }

  if (net.isIPv6(ip)) {
    if (ip === '::' || ip === '::1') return true;
    if (ip.startsWith('fc') || ip.startsWith('fd')) return true;
    if (ip.startsWith('fe8') || ip.startsWith('fe9') || ip.startsWith('fea') || ip.startsWith('feb')) {
      return true;
    }
    if (ip.startsWith('ff')) return true;
    return false;
  }

  return true;
}

export async function validateUrlSecurity(
  rawUrl: string,
  options: SsrfOptions = {}
): Promise<{ url: URL; pinnedIp: string; pinnedFamily: number }> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new SecurityError(`Invalid URL: ${rawUrl}`);
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new SecurityError(`Blocked protocol "${parsed.protocol}". Only http and https are allowed.`);
  }

  if (parsed.username || parsed.password) {
    throw new SecurityError('URLs with embedded credentials are not allowed.');
  }

  const rawHost = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  const hostname = rawHost.replace(/\.+$/, '');
  if (!hostname) {
    throw new SecurityError('URL must contain a valid hostname.');
  }

  if (options.allowedDomains && options.allowedDomains.length > 0) {
    const allowed = options.allowedDomains.some(
      (d) => hostname === d.toLowerCase() || hostname.endsWith(`.${d.toLowerCase()}`)
    );
    if (!allowed) {
      throw new SecurityError(`Hostname "${hostname}" is not in WEBREBUILDER_ALLOWED_DOMAINS.`);
    }
  }

  if (options.allowPrivateNetworkForTest) {
    const family = net.isIPv6(hostname) ? 6 : 4;
    const pinnedIp = net.isIP(hostname) ? hostname : '127.0.0.1';
    return { url: parsed, pinnedIp, pinnedFamily: family };
  }

  if (
    BLOCKED_HOSTNAMES.has(hostname) ||
    hostname.endsWith('.local') ||
    hostname.endsWith('.internal') ||
    hostname.endsWith('.localhost') ||
    hostname.endsWith('.nip.io') ||
    hostname.endsWith('.sslip.io')
  ) {
    throw new SecurityError(`Blocked internal or wildcard-DNS hostname: ${hostname}`);
  }

  if (net.isIP(hostname)) {
    if (isPrivateIp(hostname)) {
      throw new SecurityError(`Blocked private or reserved IP address: ${hostname}`);
    }
    return { url: parsed, pinnedIp: hostname, pinnedFamily: net.isIPv6(hostname) ? 6 : 4 };
  }

  const lookupFn: DnsLookupFn =
    options.dnsLookup ?? ((h) => dns.lookup(h, { all: true }));

  let addresses: Array<{ address: string; family: number }>;
  try {
    addresses = await lookupFn(hostname);
  } catch {
    throw new SecurityError(`DNS resolution failed for hostname: ${hostname}`);
  }

  if (addresses.length === 0) {
    throw new SecurityError(`No DNS records found for hostname: ${hostname}`);
  }

  for (const record of addresses) {
    if (isPrivateIp(record.address)) {
      throw new SecurityError(
        `Blocked DNS resolution to private/reserved IP (${record.address}) for ${hostname}`
      );
    }
  }

  const primary = addresses[0]!;
  return { url: parsed, pinnedIp: primary.address, pinnedFamily: primary.family };
}

function pinnedRequest(
  target: URL,
  pinnedIp: string,
  pinnedFamily: number,
  timeoutMs: number,
  maxBytes: number
): Promise<{ status: number; headers: Headers; bodyBuffer: Buffer }> {
  return new Promise((resolve, reject) => {
    const isHttps = target.protocol === 'https:';
    const lib = isHttps ? https : http;

    const req = lib.request(
      {
        protocol: target.protocol,
        hostname: target.hostname,
        port: target.port || (isHttps ? 443 : 80),
        path: `${target.pathname}${target.search}`,
        method: 'GET',
        timeout: timeoutMs,
        headers: {
          'User-Agent': FIXED_CRAWLER_USER_AGENT,
          Host: target.host
        },
        lookup: (_hostname, opts, cb) => {
          if (opts && typeof opts === 'object' && opts.all) {
            (cb as unknown as (err: null, addresses: Array<{ address: string; family: number }>) => void)(
              null,
              [{ address: pinnedIp, family: pinnedFamily }]
            );
            return;
          }
          cb(null, pinnedIp, pinnedFamily);
        }
      },
      (res) => {
        const headers = new Headers();
        for (const [k, v] of Object.entries(res.headers)) {
          if (Array.isArray(v)) headers.set(k, v.join(', '));
          else if (v !== undefined) headers.set(k, v);
        }

        const contentLength = Number(headers.get('content-length') ?? '0');
        if (contentLength > maxBytes) {
          res.destroy();
          reject(new SecurityError(`Response size (${contentLength} bytes) exceeds limit (${maxBytes} bytes).`));
          return;
        }

        const chunks: Buffer[] = [];
        let total = 0;
        res.on('data', (chunk: Buffer) => {
          total += chunk.byteLength;
          if (total > maxBytes) {
            res.destroy();
            reject(new SecurityError(`Streamed response exceeded ${maxBytes} bytes limit.`));
            return;
          }
          chunks.push(chunk);
        });
        res.on('end', () => {
          resolve({
            status: res.statusCode ?? 500,
            headers,
            bodyBuffer: Buffer.concat(chunks)
          });
        });
        res.on('error', reject);
      }
    );

    req.on('timeout', () => {
      req.destroy(new Error(`Request timed out after ${timeoutMs}ms`));
    });
    req.on('error', reject);
    req.end();
  });
}

export async function safeFetchWithSsrf(
  rawUrl: string,
  options: SsrfOptions = {}
): Promise<{ response: { ok: boolean; status: number; headers: Headers }; finalUrl: string; bodyBuffer: Buffer }> {
  const maxRedirects = options.maxRedirects ?? 5;
  const timeoutMs = options.timeoutMs ?? 15_000;
  const maxBytes = options.maxBytes ?? 10 * 1024 * 1024;

  let currentUrl = rawUrl;
  for (let hop = 0; hop <= maxRedirects; hop++) {
    const { url, pinnedIp, pinnedFamily } = await validateUrlSecurity(currentUrl, options);
    const res = await pinnedRequest(url, pinnedIp, pinnedFamily, timeoutMs, maxBytes);

    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get('location');
      if (!location) {
        throw new SecurityError(`Redirect (${res.status}) missing Location header.`);
      }
      currentUrl = new URL(location, url).toString();
      continue;
    }

    return {
      response: {
        ok: res.status >= 200 && res.status < 300,
        status: res.status,
        headers: res.headers
      },
      finalUrl: url.toString(),
      bodyBuffer: res.bodyBuffer
    };
  }

  throw new SecurityError(`Exceeded maximum redirect limit (${maxRedirects}).`);
}

export function resolveSafeWorkspacePath(workspaceRoot: string, unsafeRelativePath: string): string {
  if (unsafeRelativePath.includes('\0')) {
    throw new SecurityError('Path contains null byte.');
  }
  const normalizedRoot = path.resolve(workspaceRoot);
  const cleanedRelative = unsafeRelativePath.replace(/^[/\\]+/, '');
  const resolved = path.resolve(normalizedRoot, cleanedRelative);
  if (resolved !== normalizedRoot && !resolved.startsWith(normalizedRoot + path.sep)) {
    throw new SecurityError(`Path traversal blocked: ${unsafeRelativePath}`);
  }
  return resolved;
}

const SECRET_HEADER_KEYS = new Set([
  'authorization',
  'cookie',
  'set-cookie',
  'x-api-key',
  'x-auth-token',
  'proxy-authorization'
]);

export function redactHeaders(headers: Record<string, string>): {
  headers: Record<string, string>;
  redactedCount: number;
} {
  const out: Record<string, string> = {};
  let redactedCount = 0;
  for (const [key, value] of Object.entries(headers)) {
    const lower = key.toLowerCase();
    if (
      SECRET_HEADER_KEYS.has(lower) ||
      lower.includes('token') ||
      lower.includes('secret') ||
      lower.includes('password')
    ) {
      out[key] = '[REDACTED]';
      redactedCount++;
    } else {
      out[key] = value;
    }
  }
  return { headers: out, redactedCount };
}

export function redactSecretText(text: string): { text: string; redactedCount: number } {
  let count = 0;
  let result = text.replace(/(Bearer\s+)[A-Za-z0-9\-._~+/]+=*/gi, (_m, prefix: string) => {
    count++;
    return `${prefix}[REDACTED]`;
  });
  result = result.replace(
    /("(?:api[_-]?key|token|secret|password|access[_-]?token|refresh[_-]?token)"\s*:\s*)"[^"]*"/gi,
    (_m, prefix: string) => {
      count++;
      return `${prefix}"[REDACTED]"`;
    }
  );
  return { text: result, redactedCount: count };
}
