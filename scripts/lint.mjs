import fs from 'node:fs';
import path from 'node:path';

const srcDir = path.resolve(process.cwd(), 'src');
let issues = 0;

function scan(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      scan(full);
    } else if (entry.name.endsWith('.ts')) {
      const content = fs.readFileSync(full, 'utf8');
      if (/\bany\b/.test(content.replace(/\/\/.*$/gm, ''))) {
        // allow explicit Record<string, unknown> etc., flag ': any'
        if (/:\s*any\b/.test(content)) {
          console.error(`Lint error: explicit 'any' in ${path.relative(process.cwd(), full)}`);
          issues++;
        }
      }
    }
  }
}

scan(srcDir);
if (issues > 0) process.exit(1);
console.log('Lint passed with 0 issues.');
