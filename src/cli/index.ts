#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { CaptureOrchestrator } from '../capture/orchestrator.js';

async function main() {
  const args = process.argv.slice(2);
  const command = args[0];

  if (!command || command === '--help' || command === '-h') {
    console.log(`WebRebuilder CLI
Usage:
  webrebuilder capture <url> [--mode analyze-only|archive|faithful-offline|editable-reconstruction] [--max-pages 10] [--max-depth 1] [--out ./workspaces] [--zip]
`);
    process.exit(0);
  }

  if (command === 'capture') {
    const url = args[1];
    if (!url) {
      console.error('Error: URL is required.');
      process.exit(1);
    }

    const getFlag = (name: string, fallback: string) => {
      const idx = args.indexOf(name);
      return idx !== -1 && args[idx + 1] ? args[idx + 1]! : fallback;
    };

    const maxPages = Number(getFlag('--max-pages', '10'));
    const maxDepth = Number(getFlag('--max-depth', '1'));
    const modeFlag = getFlag('--mode', '');
    const outDir = path.resolve(getFlag('--out', './workspaces'));
    const writeZip = args.includes('--zip');

    const orchestrator = new CaptureOrchestrator(outDir);
    const job = await orchestrator.createAndRunCapture({
      url,
      maxPages,
      maxDepth,
      ...(modeFlag ? { mode: modeFlag as 'analyze-only' | 'archive' | 'faithful-offline' | 'editable-reconstruction' } : {})
    });

    if (job.status === 'failed') {
      console.error(`Capture failed: ${job.error}`);
      process.exit(1);
    }

    console.log(`Capture ID: ${job.id}`);
    console.log(`Workspace:  ${job.workspaceDir}`);
    console.log(`Pages:      ${job.manifest?.pages.length ?? 0}`);
    console.log(`Assets:     ${job.manifest?.assets.length ?? 0}`);
    console.log(`Stack:      ${JSON.stringify(job.technologyReport?.primaryStack)}`);
    console.log(`Language:   ${job.languageReport?.primaryLanguage.name} (${job.languageReport?.primaryLanguage.code})`);
    console.log(`Quality:    ${job.qualityReport?.overallScore ?? 0}/100`);

    if (writeZip) {
      const zipBuf = await orchestrator.createExportZipBuffer(job.id);
      const zipPath = path.join(outDir, `${job.id}.zip`);
      fs.writeFileSync(zipPath, zipBuf);
      console.log(`ZIP Export: ${zipPath}`);
    }
    return;
  }

  console.error(`Unknown command: ${command}`);
  process.exit(1);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
