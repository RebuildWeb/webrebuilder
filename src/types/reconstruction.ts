export interface DesignSystemReport {
  captureId: string;
  generatedAt: string;
  colors: {
    primary: string[];
    background: string[];
    text: string[];
    allObserved: string[];
  };
  typography: {
    fontFamilies: string[];
    fontSizes: string[];
    fontWeights: string[];
    lineHeights: string[];
  };
  layout: {
    breakpoints: string[];
    borderRadii: string[];
    shadows: string[];
  };
  components: {
    hasNavbar: boolean;
    hasHeader: boolean;
    hasFooter: boolean;
    hasSidebar: boolean;
    buttonCount: number;
    formCount: number;
    tableCount: number;
    modalMarkers: number;
  };
}

export interface ReconstructionResult {
  captureId: string;
  adapterId: string;
  adapterName: string;
  detectedStack: string;
  outputDir: string;
  generatedFiles: string[];
  preservedLocales: string[];
  limitations: string[];
  generatedAt: string;
}

export interface QualityCategoryScore {
  category: string;
  weight: number;
  score: number;
  details: string;
}

export interface QualityReport {
  captureId: string;
  generatedAt: string;
  overallScore: number;
  categories: QualityCategoryScore[];
  checks: Array<{
    name: string;
    passed: boolean;
    details: string;
  }>;
  warnings: string[];
}
