import fs from 'node:fs';
import path from 'node:path';
import { SecurityError } from './ssrf.js';

export interface ArchiveLimits {
  maxFiles: number;
  maxTotalUncompressedBytes: number;
  maxSingleFileBytes: number;
  maxCompressionRatio: number;
}

export const DEFAULT_ARCHIVE_LIMITS: ArchiveLimits = {
  maxFiles: 2000,
  maxTotalUncompressedBytes: 100 * 1024 * 1024, // 100 MiB
  maxSingleFileBytes: 15 * 1024 * 1024, // 15 MiB
  maxCompressionRatio: 100
};

export function validateArchiveEntry(params: {
  entryName: string;
  uncompressedBytes: number;
  compressedBytes?: number;
  isSymlink?: boolean;
  limits?: Partial<ArchiveLimits>;
}): void {
  const limits = { ...DEFAULT_ARCHIVE_LIMITS, ...params.limits };

  if (params.isSymlink) {
    throw new SecurityError(`Blocked symlink entry in archive: ${params.entryName}`);
  }
  if (params.entryName.includes('\0') || params.entryName.includes('..')) {
    throw new SecurityError(`Blocked unsafe archive entry path: ${params.entryName}`);
  }
  if (params.uncompressedBytes > limits.maxSingleFileBytes) {
    throw new SecurityError(
      `Archive entry "${params.entryName}" (${params.uncompressedBytes} bytes) exceeds per-file limit (${limits.maxSingleFileBytes} bytes).`
    );
  }
  if (params.compressedBytes && params.compressedBytes > 0) {
    const ratio = params.uncompressedBytes / params.compressedBytes;
    if (ratio > limits.maxCompressionRatio) {
      throw new SecurityError(
        `Potential zip bomb detected on "${params.entryName}" (compression ratio ${ratio.toFixed(1)}:1 > ${limits.maxCompressionRatio}:1).`
      );
    }
  }
}

export function auditWorkspaceForExport(
  workspaceDir: string,
  limits: Partial<ArchiveLimits> = {}
): { fileCount: number; totalBytes: number } {
  const cfg = { ...DEFAULT_ARCHIVE_LIMITS, ...limits };
  let fileCount = 0;
  let totalBytes = 0;

  function walk(dir: string) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isSymbolicLink()) {
        throw new SecurityError(`Blocked symlink in workspace export: ${full}`);
      }
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile()) {
        const stat = fs.statSync(full);
        fileCount++;
        totalBytes += stat.size;
        if (fileCount > cfg.maxFiles) {
          throw new SecurityError(`Workspace exceeds max file count (${cfg.maxFiles}).`);
        }
        if (stat.size > cfg.maxSingleFileBytes) {
          throw new SecurityError(`File "${entry.name}" exceeds per-file export limit.`);
        }
        if (totalBytes > cfg.maxTotalUncompressedBytes) {
          throw new SecurityError(`Workspace exceeds total export size limit (${cfg.maxTotalUncompressedBytes} bytes).`);
        }
      }
    }
  }

  walk(workspaceDir);
  return { fileCount, totalBytes };
}
