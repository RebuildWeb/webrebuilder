import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { PassThrough, type Readable } from 'node:stream';
import archiver from 'archiver';
import type { CaptureManifest } from '../types/capture.js';

function sha256Hex(data: Buffer | string): string {
  return crypto.createHash('sha256').update(data).digest('hex');
}

function buildWarcRecord(params: {
  type: 'warcinfo' | 'response';
  targetUri?: string;
  dateIso: string;
  recordId: string;
  contentType: string;
  payload: Buffer;
}): Buffer {
  const lines = [
    'WARC/1.1',
    `WARC-Type: ${params.type}`,
    `WARC-Date: ${params.dateIso}`,
    `WARC-Record-ID: <urn:uuid:${params.recordId}>`,
    ...(params.targetUri ? [`WARC-Target-URI: ${params.targetUri}`] : []),
    `Content-Type: ${params.contentType}`,
    `Content-Length: ${params.payload.byteLength}`,
    '',
    ''
  ].join('\r\n');

  return Buffer.concat([Buffer.from(lines, 'utf8'), params.payload, Buffer.from('\r\n\r\n', 'utf8')]);
}

export function createWaczExportStream(params: {
  manifest: CaptureManifest;
  workspaceDir: string;
}): Readable {
  const { manifest, workspaceDir } = params;
  const nowIso = new Date().toISOString();

  // 1. Build WARC/1.1 payload + CDX index lines
  const warcChunks: Buffer[] = [];
  const cdxLines: string[] = [' CDX N b a m s k r M S V g'];
  let offset = 0;

  const warcInfoPayload = Buffer.from(
    `software: WebRebuilder/0.1.0\r\nformat: WARC File Format 1.1\r\n`,
    'utf8'
  );
  const infoRec = buildWarcRecord({
    type: 'warcinfo',
    dateIso: nowIso,
    recordId: crypto.randomUUID(),
    contentType: 'application/warc-fields',
    payload: warcInfoPayload
  });
  warcChunks.push(infoRec);
  offset += infoRec.byteLength;

  const appendResource = (url: string, localRelPath: string, mimeType: string, statusCode: number) => {
    const fullPath = path.join(workspaceDir, localRelPath);
    if (!fs.existsSync(fullPath)) return;
    const body = fs.readFileSync(fullPath);
    const httpHeaders = `HTTP/1.1 ${statusCode} OK\r\nContent-Type: ${mimeType}\r\nContent-Length: ${body.byteLength}\r\n\r\n`;
    const payload = Buffer.concat([Buffer.from(httpHeaders, 'utf8'), body]);
    const rec = buildWarcRecord({
      type: 'response',
      targetUri: url,
      dateIso: nowIso,
      recordId: crypto.randomUUID(),
      contentType: 'application/http; msgtype=response',
      payload
    });
    const ts = nowIso.replace(/[-:TZ.]/g, '').slice(0, 14);
    const digest = sha256Hex(body);
    cdxLines.push(`${url} ${ts} ${url} ${mimeType.split(';')[0]!.trim()} ${statusCode} ${digest} - - ${rec.byteLength} ${offset} data.warc`);
    warcChunks.push(rec);
    offset += rec.byteLength;
  };

  for (const page of manifest.pages) {
    appendResource(page.canonicalUrl, page.localPath, page.contentType, page.statusCode);
  }
  for (const asset of manifest.assets) {
    appendResource(asset.url, path.posix.join('original', asset.localPath), asset.mimeType, asset.statusCode);
  }

  const warcBuffer = Buffer.concat(warcChunks);
  const cdxBuffer = Buffer.from(cdxLines.join('\n') + '\n', 'utf8');

  // 2. pages/pages.jsonl
  const pagesJsonl =
    manifest.pages
      .map((p) => JSON.stringify({ id: sha256Hex(p.canonicalUrl).slice(0, 12), url: p.canonicalUrl, title: p.title, ts: p.capturedAt }))
      .join('\n') + '\n';
  const pagesBuffer = Buffer.from(pagesJsonl, 'utf8');

  // 3. datapackage.json + datapackage-digest.json (WACZ 1.1.1)
  const resources = [
    { name: 'data.warc', path: 'archive/data.warc', hash: `sha256:${sha256Hex(warcBuffer)}`, bytes: warcBuffer.byteLength },
    { name: 'index.cdx', path: 'indexes/index.cdx', hash: `sha256:${sha256Hex(cdxBuffer)}`, bytes: cdxBuffer.byteLength },
    { name: 'pages.jsonl', path: 'pages/pages.jsonl', hash: `sha256:${sha256Hex(pagesBuffer)}`, bytes: pagesBuffer.byteLength }
  ];

  const datapackageBuffer = Buffer.from(
    JSON.stringify(
      {
        profile: 'data-package',
        wacz_version: '1.1.1',
        title: `WebRebuilder Archive (${manifest.captureId})`,
        created: nowIso,
        software: 'WebRebuilder/0.1.0',
        resources
      },
      null,
      2
    ),
    'utf8'
  );

  const digestBuffer = Buffer.from(
    JSON.stringify(
      {
        path: 'datapackage.json',
        hash: `sha256:${sha256Hex(datapackageBuffer)}`
      },
      null,
      2
    ),
    'utf8'
  );

  const passThrough = new PassThrough();
  const archive = archiver('zip', { zlib: { level: 6 } });
  archive.on('error', (err) => passThrough.destroy(err));
  archive.pipe(passThrough);

  archive.append(warcBuffer, { name: 'archive/data.warc' });
  archive.append(cdxBuffer, { name: 'indexes/index.cdx' });
  archive.append(pagesBuffer, { name: 'pages/pages.jsonl' });
  archive.append(datapackageBuffer, { name: 'datapackage.json' });
  archive.append(digestBuffer, { name: 'datapackage-digest.json' });

  void archive.finalize();
  return passThrough;
}
