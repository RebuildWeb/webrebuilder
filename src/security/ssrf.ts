import dns from 'node:dns/promises';
import net from 'node:net';
import path from 'node:path';

export class SecurityError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SecurityError';
  }
}

export interface SsrfOptions {
  allowPrivateNetworkForTest?: boolean;
  allowedDomains?: string[];
  maxRedirects?: number;
  timeoutMs?: number;
  maxBytes?: number;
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

  // Handle IPv4-mapped IPv6 (e.g. ::ffff:127.0.0.1)
  if (ip.startsWith('::ffff:')) {
    const mapped = ip.slice(7);
    if (net.isIPv4(mapped)) {
      return isPrivateIp(mapped);
    }
  }

  if (net.isIPv4(ip)) {
    return (
      inCidr4(ip, '0.0.0.0', 8) ||
      inCidr4(ip, '10.0.0.0', 8) ||
      inCidr4(ip, '100.64.0.0', 10) || // CGNAT
      inCidr4(ip, '127.0.0.0', 8) || // Loopback
      inCidr4(ip, '169.254.0.0', 16) || // Link-local & cloud metadata
      inCidr4(ip, '172.16.0.0', 12) || // Private RFC 1918
      inCidr4(ip, '192.0.0.0', 24) ||
      inCidr4(ip, '192.0.2.0', 24) ||
      inCidr4(ip, '192.168.0.0', 16) || // Private RFC 1918
      inCidr4(ip, '198.18.0.0', 15) ||
      inCidr4(ip, '198.51.100.0', 24) ||
      inCidr4(ip, '203.0.113.0', 24) ||
      inCidr4(ip, '224.0.0.0', 4) || // Multicast
      inCidr4(ip, '240.0.0.0', 4) // Reserved
    );
  }

  if (net.isIPv6(ip)) {
    if (ip === '::' || ip === '::1') return true;
    // Unique local (fc00::/7)
    if (ip.startsWith('fc') || ip.startsWith('fd')) return true;
    // Link-local (fe80::/10)
    if (ip.startsWith('fe8') || ip.startsWith('fe9') || ip.startsWith('fea') || ip.startsWith('feb')) {
      return true;
    }
    // Multicast (ff00::/8)
    if (ip.startsWith('ff')) return true;
    return false;
  }

  return true;
}

export async function validateUrlSecurity(rawUrl: string, options: SsrfOptions = {}): Promise<URL> {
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

  const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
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
    return parsed;
  }

  if (
    BLOCKED_HOSTNAMES.has(hostname) ||
    hostname.endsWith('.local') ||
    hostname.endsWith('.internal') ||
    hostname.endsWith('.localhost')
  ) {
    throw new SecurityError(`Blocked internal hostname: ${hostname}`);
  }

  if (net.isIP(hostname)) {
    if (isPrivateIp(hostname)) {
      throw new SecurityError(`Blocked private or reserved IP address: ${hostname}`);
    }
    return parsed;
  }

  let addresses: Array<{ address: string; family: number }>;
  try {
    addresses = await dns.lookup(hostname, { all: true });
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

  return parsed;
}

export async function safeFetchWithSsrf(
  rawUrl: string,
  options: SsrfOptions = {}
): Promise<{ response: Response; finalUrl: string; bodyBuffer: Buffer }> {
  const maxRedirects = options.maxRedirects ?? 5;
  const timeoutMs = options.timeoutMs ?? 15_000;
  const maxBytes = options.maxBytes ?? 10 * 1024 * 1024;

  let currentUrl = rawUrl;
  for (let hop = 0; hop <= maxRedirects; hop++) {
    const validated = await validateUrlSecurity(currentUrl, options);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    let response: Response;
    try {
      response = await fetch(validated.toString(), {
        method: 'GET',
        redirect: 'manual',
        signal: controller.signal,
        headers: {
          'User-Agent': 'RebuildWeb-WebRebuilder/0.1 (+https://rebuildweb.github.io)'
        }
      });
    } finally {
      clearTimeout(timer);
    }

    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location');
      if (!location) {
        throw new SecurityError(`Redirect (${response.status}) missing Location header.`);
      }
      currentUrl = new URL(location, validated).toString();
      continue;
    }

    const contentLength = Number(response.headers.get('content-length') ?? '0');
    if (contentLength > maxBytes) {
      throw new SecurityError(`Response size (${contentLength} bytes) exceeds limit (${maxBytes} bytes).`);
    }

    const reader = response.body?.getReader();
    if (!reader) {
      return { response, finalUrl: validated.toString(), bodyBuffer: Buffer.alloc(0) };
    }

    const chunks: Uint8Array[] = [];
    let total = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel();
          throw new SecurityError(`Streamed response exceeded ${maxBytes} bytes limit.`);
        }
        chunks.push(value);
      }
    }

    return {
      response,
      finalUrl: validated.toString(),
      bodyBuffer: Buffer.concat(chunks)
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
