export type TextDirection = 'ltr' | 'rtl';

export interface LanguageEvidence {
  source:
    | 'html_lang'
    | 'xml_lang'
    | 'hreflang'
    | 'meta_language'
    | 'url_route'
    | 'subdomain'
    | 'json_ld'
    | 'language_switcher'
    | 'text_analysis'
    | 'i18n_config';
  observedValue: string;
  url?: string;
}

export interface PageLanguageResult {
  url: string;
  detectedCode: string;
  locale?: string;
  languageName: string;
  direction: TextDirection;
  confidence: number;
  uncertain: boolean;
  evidence: LanguageEvidence[];
  secondaryLanguages?: Array<{
    code: string;
    confidence: number;
  }>;
}

export interface SupportedLocaleSummary {
  code: string;
  locale: string;
  name: string;
  direction: TextDirection;
  routes: string[];
}

export interface LanguageReport {
  captureId: string;
  generatedAt: string;
  primaryLanguage: {
    code: string;
    name: string;
    confidence: number;
    uncertain: boolean;
  };
  supportedLanguages: SupportedLocaleSummary[];
  internationalization: {
    enabled: boolean;
    framework: string;
    routing: 'subpath' | 'subdomain' | 'query' | 'single_locale' | 'unknown';
    defaultLocale: string;
    hreflangLinks: Array<{ hreflang: string; href: string }>;
  };
  pages: PageLanguageResult[];
}

export interface LanguageDetector {
  id: string;
  name: string;
  detectText(text: string): { code: string; name: string; confidence: number; uncertain: boolean };
}
