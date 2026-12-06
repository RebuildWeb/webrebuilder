import fs from 'node:fs';
import zlib from 'node:zlib';

export interface PixelDiffResult {
  comparable: boolean;
  reason?: string;
  widthA?: number;
  heightA?: number;
  widthB?: number;
  heightB?: number;
  mismatchRatio?: number;
  passed?: boolean;
}

interface DecodedPng {
  width: number;
  height: number;
  rawScanlines: Buffer;
}

function decodePngBasic(buf: Buffer): DecodedPng | null {
  const PNG_SIG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  if (buf.byteLength < 33 || !buf.subarray(0, 8).equals(PNG_SIG)) {
    return null;
  }

  let offset = 8;
  let width = 0;
  let height = 0;
  const idatChunks: Buffer[] = [];

  while (offset + 12 <= buf.byteLength) {
    const length = buf.readUInt32BE(offset);
    const type = buf.subarray(offset + 4, offset + 8).toString('ascii');
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (dataEnd + 4 > buf.byteLength) break;

    if (type === 'IHDR' && length >= 13) {
      width = buf.readUInt32BE(dataStart);
      height = buf.readUInt32BE(dataStart + 4);
    } else if (type === 'IDAT') {
      idatChunks.push(buf.subarray(dataStart, dataEnd));
    } else if (type === 'IEND') {
      break;
    }

    offset = dataEnd + 4;
  }

  if (width === 0 || height === 0 || idatChunks.length === 0) return null;

  try {
    const rawScanlines = zlib.inflateSync(Buffer.concat(idatChunks));
    return { width, height, rawScanlines };
  } catch {
    return null;
  }
}

export function comparePngFiles(
  filePathA: string,
  filePathB: string,
  maxMismatchRatio = 0.05
): PixelDiffResult {
  if (!fs.existsSync(filePathA) || !fs.existsSync(filePathB)) {
    return { comparable: false, reason: 'One or both screenshot files do not exist.' };
  }

  const bufA = fs.readFileSync(filePathA);
  const bufB = fs.readFileSync(filePathB);
  const pngA = decodePngBasic(bufA);
  const pngB = decodePngBasic(bufB);

  if (!pngA || !pngB) {
    return { comparable: false, reason: 'Invalid or unsupported PNG data.' };
  }

  if (pngA.width !== pngB.width || pngA.height !== pngB.height) {
    return {
      comparable: false,
      widthA: pngA.width,
      heightA: pngA.height,
      widthB: pngB.width,
      heightB: pngB.height,
      mismatchRatio: 1,
      passed: false,
      reason: `Dimension mismatch: ${pngA.width}x${pngA.height} vs ${pngB.width}x${pngB.height}`
    };
  }

  const len = Math.min(pngA.rawScanlines.byteLength, pngB.rawScanlines.byteLength);
  let diffBytes = Math.abs(pngA.rawScanlines.byteLength - pngB.rawScanlines.byteLength);
  for (let i = 0; i < len; i++) {
    if (Math.abs(pngA.rawScanlines[i]! - pngB.rawScanlines[i]!) > 4) {
      diffBytes++;
    }
  }

  const total = Math.max(pngA.rawScanlines.byteLength, pngB.rawScanlines.byteLength, 1);
  const mismatchRatio = Number((diffBytes / total).toFixed(4));

  return {
    comparable: true,
    widthA: pngA.width,
    heightA: pngA.height,
    widthB: pngB.width,
    heightB: pngB.height,
    mismatchRatio,
    passed: mismatchRatio <= maxMismatchRatio
  };
}
