import { describe, expect, it } from 'vitest';
import {
  isPrivateIp,
  redactHeaders,
  redactSecretText,
  resolveSafeWorkspacePath,
  SecurityError,
  validateUrlSecurity
} from '../src/security/ssrf.js';

describe('Security: SSRF & Path Traversal', () => {
  it('blocks private IPv4 and IPv6 addresses', () => {
    expect(isPrivateIp('127.0.0.1')).toBe(true);
    expect(isPrivateIp('10.0.0.5')).toBe(true);
    expect(isPrivateIp('172.16.10.1')).toBe(true);
    expect(isPrivateIp('192.168.1.1')).toBe(true);
    expect(isPrivateIp('169.254.169.254')).toBe(true);
    expect(isPrivateIp('::1')).toBe(true);
    expect(isPrivateIp('fe80::1')).toBe(true);
    expect(isPrivateIp('::ffff:127.0.0.1')).toBe(true);
    expect(isPrivateIp('93.184.216.34')).toBe(false);
  });

  it('rejects non-HTTP(S) schemes and internal hostnames', async () => {
    await expect(validateUrlSecurity('file:///etc/passwd')).rejects.toThrow(SecurityError);
    await expect(validateUrlSecurity('http://localhost:3000')).rejects.toThrow(SecurityError);
    await expect(validateUrlSecurity('http://127.0.0.1/admin')).rejects.toThrow(SecurityError);
    await expect(validateUrlSecurity('http://169.254.169.254/latest/meta-data')).rejects.toThrow(SecurityError);
    await expect(validateUrlSecurity('https://user:pass@example.com')).rejects.toThrow(SecurityError);
  });

  it('blocks Zip Slip and path traversal', () => {
    expect(() => resolveSafeWorkspacePath('/tmp/ws', '../../etc/passwd')).toThrow(SecurityError);
    expect(() => resolveSafeWorkspacePath('/tmp/ws', 'sub/\0bad')).toThrow(SecurityError);
    expect(resolveSafeWorkspacePath('/tmp/ws', 'original/pages/index.html')).toBe('/tmp/ws/original/pages/index.html');
  });

  it('redacts sensitive headers and bearer tokens', () => {
    const { headers, redactedCount } = redactHeaders({
      authorization: 'Bearer secret-jwt-token',
      'content-type': 'application/json',
      cookie: 'session=abc'
    });
    expect(redactedCount).toBe(2);
    expect(headers.authorization).toBe('[REDACTED]');
    expect(headers.cookie).toBe('[REDACTED]');
    expect(headers['content-type']).toBe('application/json');

    const textRes = redactSecretText('{"api_key":"sk_live_12345","ok":true}');
    expect(textRes.redactedCount).toBe(1);
    expect(textRes.text).toContain('"[REDACTED]"');
    expect(textRes.text).not.toContain('sk_live_12345');
  });
});
