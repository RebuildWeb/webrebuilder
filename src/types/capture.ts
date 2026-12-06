export type CaptureStatus =
  | 'queued'
  | 'crawling'
  | 'analyzing'
  | 'generating_api'
  | 'reconstructing'
  | 'validating'
  | 'completed'
  | 'failed'
  | 'cancelled';

export type FidelityLevel = 'structural' | 'high-fidelity' | 'pixel-perfect';

export type CaptureMode =
  | 'analyze-only'
  | 'archive'
  | 'faithful-offline'
  | 'editable-reconstruction';

export interface CaptureOptions {
  url: string;
  mode?: CaptureMode;
  maxPages?: number;
  maxDepth?: number;
  enableBrowser?: boolean;
  detectLanguages?: boolean;
  detectTechnologies?: boolean;
  generateApi?: boolean;
  reconstruct?: boolean;
  targetStackOverride?: string;
  fidelityLevel?: FidelityLevel;
  aiConsent?: boolean;
  allowSensitiveFormsOverride?: boolean;
  costLimits?: {
    maxBrowserMinutes?: number;
    maxStorageBytes?: number;
    maxLlmTokens?: number;
  };
  scope?: {
    includePaths?: string[];
    excludePaths?: string[];
  };
}

export interface CapturedPage {
  url: string;
  canonicalUrl: string;
  localPath: string;
  offlinePath: string;
  statusCode: number;
  contentType: string;
  title: string;
  sizeBytes: number;
  sha256: string;
  depth: number;
  capturedAt: string;
  captureMethod: 'static' | 'browser';
  headers: Record<string, string>;
  links: string[];
  assetUrls: string[];
}

export interface CapturedAsset {
  url: string;
  localPath: string;
  mimeType: string;
  resourceType:
    | 'html'
    | 'css'
    | 'javascript'
    | 'typescript'
    | 'image'
    | 'icon'
    | 'font'
    | 'media'
    | 'document'
    | 'data'
    | 'other';
  sizeBytes: number;
  sha256: string;
  statusCode: number;
  referringPage: string;
  captureMethod: 'static' | 'browser';
  originStatus: 'original' | 'generated';
  capturedAt: string;
}

export interface MissingResource {
  url: string;
  referringPage: string;
  resourceType: string;
  reason: string;
  statusCode?: number;
}

export interface CaptureManifest {
  captureId: string;
  rootUrl: string;
  mode?: CaptureMode;
  createdAt: string;
  completedAt?: string;
  fidelityLevel?: FidelityLevel;
  scope?: CaptureOptions['scope'];
  pages: CapturedPage[];
  assets: CapturedAsset[];
  missingResources: MissingResource[];
}

export interface NetworkObservation {
  url: string;
  method: string;
  statusCode: number;
  mimeType: string;
  requestHeaders: Record<string, string>;
  responseHeaders: Record<string, string>;
  requestBodySample?: string;
  responseBodySample?: string;
  responseBodySizeBytes?: number;
  responseBodySha256?: string;
  responseBodyLocalPath?: string;
  responseBodySkippedReason?: string;
  initiator: string;
  timestamp: string;
}

export interface ScreenshotRecord {
  viewport: string;
  width: number;
  height: number;
  pageUrl: string;
  filePath: string;
}
