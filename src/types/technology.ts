export type DetectionConfidenceStatus =
  | 'confirmed'
  | 'probable'
  | 'possible'
  | 'unknown';

export type TechnologyCategory =
  | 'frontend'
  | 'meta_framework'
  | 'language'
  | 'css'
  | 'css_framework'
  | 'ui_library'
  | 'backend'
  | 'backend_framework'
  | 'cms'
  | 'ecommerce'
  | 'build_tool'
  | 'database'
  | 'hosting_cdn'
  | 'api'
  | 'authentication'
  | 'i18n';

export interface DetectionEvidence {
  source: 'http_header' | 'html_meta' | 'html_dom' | 'script_src' | 'bundle_content' | 'css_pattern' | 'cookie' | 'network' | 'manifest';
  description: string;
  url?: string;
  observedValue?: string;
}

export interface TechnologyDetection {
  name: string;
  category: TechnologyCategory;
  version?: string;
  confidence: number;
  status: DetectionConfidenceStatus;
  evidence: DetectionEvidence[];
  limitations?: string[];
}

export interface TechnologyConflict {
  category: TechnologyCategory;
  candidates: string[];
  reason: string;
}

export interface TechnologyReport {
  captureId: string;
  rootUrl: string;
  generatedAt: string;
  detections: TechnologyDetection[];
  conflicts: TechnologyConflict[];
  primaryStack: {
    frontend: string;
    metaFramework: string;
    language: string;
    styling: string;
    backend: string;
    database: string;
    buildTool: string;
    cms: string;
  };
  notes: string[];
}

export interface DetectionContext {
  rootUrl: string;
  pages: Array<{
    url: string;
    html: string;
    headers: Record<string, string>;
  }>;
  scripts: Array<{
    url: string;
    content: string;
  }>;
  stylesheets: Array<{
    url: string;
    content: string;
  }>;
  networkUrls: string[];
}

export interface TechnologyDetector {
  id: string;
  name: string;
  detect(context: DetectionContext): Promise<TechnologyDetection[]>;
}
