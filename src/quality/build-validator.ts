import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export interface BuildValidationResult {
  valid: boolean;
  checksRun: string[];
  errors: string[];
}

export function validateReconstructedProject(reconstructedDir: string): BuildValidationResult {
  const checksRun: string[] = [];
  const errors: string[] = [];

  if (!fs.existsSync(reconstructedDir)) {
    return { valid: false, checksRun, errors: ['reconstructed/ directory does not exist.'] };
  }

  const pkgPath = path.join(reconstructedDir, 'package.json');
  if (fs.existsSync(pkgPath)) {
    checksRun.push('package.json syntax');
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as { scripts?: Record<string, string> };
      if (!pkg.scripts?.build) {
        errors.push('package.json is missing scripts.build');
      }
    } catch (err) {
      errors.push(`Invalid package.json: ${err instanceof Error ? err.message : 'parse error'}`);
    }
  }

  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.name.endsWith('.json')) {
        checksRun.push(`json:${entry.name}`);
        try {
          JSON.parse(fs.readFileSync(full, 'utf8'));
        } catch (err) {
          errors.push(`Invalid JSON in ${entry.name}: ${err instanceof Error ? err.message : 'error'}`);
        }
      } else if (entry.name.endsWith('.js') || entry.name.endsWith('.mjs')) {
        checksRun.push(`node --check:${entry.name}`);
        try {
          execFileSync(process.execPath, ['--check', full], { stdio: 'pipe' });
        } catch (err) {
          errors.push(`Syntax error in ${entry.name}: ${err instanceof Error ? err.message : 'error'}`);
        }
      }
    }
  };

  walk(reconstructedDir);

  return {
    valid: errors.length === 0,
    checksRun,
    errors
  };
}
