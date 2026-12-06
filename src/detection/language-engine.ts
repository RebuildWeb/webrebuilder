import * as cheerio from 'cheerio';
import type {
  LanguageDetector,
  LanguageEvidence,
  LanguageReport,
  PageLanguageResult,
  SupportedLocaleSummary,
  TextDirection
} from '../types/language.js';

const LANGUAGE_NAMES: Record<string, string> = {
  en: 'English',
  tr: 'Turkish',
  de: 'German',
  fr: 'French',
  es: 'Spanish',
  ar: 'Arabic',
  ja: 'Japanese',
  zh: 'Chinese',
  ru: 'Russian',
  pt: 'Portuguese',
  he: 'Hebrew',
  fa: 'Persian'
};

const RTL_CODES = new Set(['ar', 'he', 'fa', 'ur']);

const STOPWORDS: Record<string, string[]> = {
  en: ['the', 'and', 'for', 'that', 'with', 'this', 'from', 'are', 'was', 'you', 'your', 'not'],
  tr: ['ve', 'bir', 'bu', 'için', 'ile', 'olan', 'olarak', 'daha', 'gibi', 'çok', 'ama', 'nasıl'],
  de: ['der', 'die', 'das', 'und', 'ist', 'für', 'mit', 'nicht', 'ein', 'eine', 'auf', 'sind'],
  fr: ['les', 'des', 'est', 'pour', 'une', 'dans', 'que', 'qui', 'avec', 'sur', 'pas', 'nous'],
  es: ['los', 'las', 'una', 'para', 'con', 'que', 'por', 'como', 'más', 'pero', 'esta', 'son', 'del'],
  pt: ['que', 'para', 'com', 'uma', 'não', 'por', 'mais', 'como', 'dos', 'das', 'são', 'está', 'em', 'do', 'da', 'os', 'as']
};

export function normalizeLangCode(raw: string): { code: string; locale: string } {
  const cleaned = raw.trim().replace(/_/g, '-');
  const [base = 'und', region] = cleaned.split('-');
  const code = base.toLowerCase();
  const locale = region ? `${code}-${region.toUpperCase()}` : code;
  return { code, locale };
}

export class HeuristicLanguageDetector implements LanguageDetector {
  id = 'heuristic-script-stopword';
  name = 'Multi-Script & Stopword Language Detector';

  detectText(text: string): { code: string; name: string; confidence: number; uncertain: boolean } {
    const trimmed = text.trim();
    if (trimmed.length < 20) {
      return { code: 'und', name: 'Undetermined', confidence: 0.2, uncertain: true };
    }

    // Non-Latin script detection
    if (/[\u0600-\u06FF]{5,}/.test(trimmed)) {
      return { code: 'ar', name: 'Arabic', confidence: 0.94, uncertain: false };
    }
    if (/[\u3040-\u30FF]{3,}/.test(trimmed)) {
      return { code: 'ja', name: 'Japanese', confidence: 0.95, uncertain: false };
    }
    if (/[\u4E00-\u9FFF]{4,}/.test(trimmed)) {
      return { code: 'zh', name: 'Chinese', confidence: 0.92, uncertain: false };
    }
    if (/[\u0400-\u04FF]{5,}/.test(trimmed)) {
      return { code: 'ru', name: 'Russian', confidence: 0.93, uncertain: false };
    }

    // Latin-script stopword + diacritic scoring
    const words = trimmed.toLowerCase().match(/[\p{L}]+/gu) ?? [];
    if (words.length < 4) {
      return { code: 'und', name: 'Undetermined', confidence: 0.25, uncertain: true };
    }

    let bestCode = 'en';
    let bestScore = 0;

    for (const [lang, stops] of Object.entries(STOPWORDS)) {
      let hits = 0;
      for (const w of words) {
        if (stops.includes(w)) hits++;
      }
      if (lang === 'tr' && /[ğüşöçıİĞÜŞÖÇ]/.test(trimmed)) hits += 3;
      if (lang === 'de' && /[äöüßÄÖÜ]/.test(trimmed)) hits += 2;
      if (lang === 'fr' && /[éèêëàâçîïôûù]/i.test(trimmed)) hits += 2;
      if (lang === 'es' && /[ñ¿¡]/.test(trimmed)) hits += 3;
      if (lang === 'pt' && /[ãõÃÕ]/.test(trimmed)) hits += 4;

      if (hits > bestScore) {
        bestScore = hits;
        bestCode = lang;
      }
    }

    if (bestScore === 0) {
      return { code: 'und', name: 'Undetermined', confidence: 0.3, uncertain: true };
    }

    const confidence = Math.min(0.97, Number((0.55 + bestScore * 0.06).toFixed(2)));
    return {
      code: bestCode,
      name: LANGUAGE_NAMES[bestCode] ?? bestCode.toUpperCase(),
      confidence,
      uncertain: confidence < 0.6
    };
  }
}

export class LanguageDetectionEngine {
  constructor(private readonly detector: LanguageDetector = new HeuristicLanguageDetector()) {}

  analyzePages(
    captureId: string,
    pages: Array<{ url: string; html: string }>
  ): LanguageReport {
    const pageResults: PageLanguageResult[] = [];
    const allHreflang: Array<{ hreflang: string; href: string }> = [];
    const localeRoutesMap = new Map<string, { code: string; locale: string; routes: Set<string> }>();

    for (const page of pages) {
      const $ = cheerio.load(page.html);
      const evidence: LanguageEvidence[] = [];

      const htmlLang = $('html').attr('lang')?.trim();
      if (htmlLang) {
        evidence.push({ source: 'html_lang', observedValue: htmlLang, url: page.url });
      }

      const xmlLang = $('html').attr('xml:lang')?.trim();
      if (xmlLang) {
        evidence.push({ source: 'xml_lang', observedValue: xmlLang, url: page.url });
      }

      const metaLang = $('meta[http-equiv="content-language"]').attr('content')?.trim() ||
        $('meta[name="language"]').attr('content')?.trim();
      if (metaLang) {
        evidence.push({ source: 'meta_language', observedValue: metaLang, url: page.url });
      }

      $('link[rel="alternate"][hreflang]').each((_i, el) => {
        const hreflang = $(el).attr('hreflang')?.trim();
        const href = $(el).attr('href')?.trim();
        if (hreflang && href) {
          allHreflang.push({ hreflang, href });
          evidence.push({ source: 'hreflang', observedValue: `${hreflang} -> ${href}`, url: page.url });
        }
      });

      // URL subpath check e.g. /tr/about
      const pathname = new URL(page.url).pathname;
      const routeMatch = pathname.match(/^\/([a-z]{2}(?:-[a-zA-Z]{2})?)(?:\/|$)/);
      if (routeMatch && LANGUAGE_NAMES[routeMatch[1]!.toLowerCase().split('-')[0]!]) {
        evidence.push({ source: 'url_route', observedValue: `/${routeMatch[1]}/`, url: page.url });
      }

      // Extract visible text (excluding script/style)
      $('script, style, noscript').remove();
      const visibleText = $('body').text().replace(/\s+/g, ' ').trim();
      const textGuess = this.detector.detectText(visibleText);
      if (textGuess.code !== 'und') {
        evidence.push({
          source: 'text_analysis',
          observedValue: `${textGuess.code} (${textGuess.confidence})`,
          url: page.url
        });
      }

      // Decide page language: prefer text analysis when strong, cross-checked with route & html lang
      let chosenCode = 'und';
      let chosenLocale = 'und';
      let confidence = 0.3;
      let uncertain = true;

      if (!textGuess.uncertain && textGuess.code !== 'und') {
        chosenCode = textGuess.code;
        chosenLocale = htmlLang ? normalizeLangCode(htmlLang).locale : chosenCode;
        confidence = textGuess.confidence;
        uncertain = false;
      } else if (routeMatch) {
        const norm = normalizeLangCode(routeMatch[1]!);
        chosenCode = norm.code;
        chosenLocale = norm.locale;
        confidence = 0.78;
        uncertain = false;
      } else if (htmlLang) {
        const norm = normalizeLangCode(htmlLang);
        chosenCode = norm.code;
        chosenLocale = norm.locale;
        confidence = 0.65;
        uncertain = visibleText.length < 20;
      }

      const dirAttr = $('html').attr('dir')?.toLowerCase();
      const direction: TextDirection =
        dirAttr === 'rtl' || RTL_CODES.has(chosenCode) ? 'rtl' : 'ltr';

      if (chosenCode !== 'und') {
        const entry = localeRoutesMap.get(chosenCode) ?? {
          code: chosenCode,
          locale: chosenLocale,
          routes: new Set<string>()
        };
        entry.routes.add(pathname);
        localeRoutesMap.set(chosenCode, entry);
      }

      pageResults.push({
        url: page.url,
        detectedCode: chosenCode,
        locale: chosenLocale,
        languageName: LANGUAGE_NAMES[chosenCode] ?? (chosenCode === 'und' ? 'Undetermined' : chosenCode.toUpperCase()),
        direction,
        confidence,
        uncertain,
        evidence
      });
    }

    const supportedLanguages: SupportedLocaleSummary[] = [...localeRoutesMap.values()].map((entry) => ({
      code: entry.code,
      locale: entry.locale,
      name: LANGUAGE_NAMES[entry.code] ?? entry.code.toUpperCase(),
      direction: RTL_CODES.has(entry.code) ? 'rtl' : 'ltr',
      routes: [...entry.routes]
    }));

    const primary = pageResults[0] ?? {
      detectedCode: 'und',
      languageName: 'Undetermined',
      confidence: 0,
      uncertain: true
    };

    const hasSubpathRouting = pageResults.some((p) =>
      p.evidence.some((e) => e.source === 'url_route')
    );

    return {
      captureId,
      generatedAt: new Date().toISOString(),
      primaryLanguage: {
        code: primary.detectedCode,
        name: primary.languageName,
        confidence: primary.confidence,
        uncertain: primary.uncertain
      },
      supportedLanguages,
      internationalization: {
        enabled: supportedLanguages.length > 1 || allHreflang.length > 0,
        framework: 'none-detected',
        routing: hasSubpathRouting ? 'subpath' : supportedLanguages.length <= 1 ? 'single_locale' : 'unknown',
        defaultLocale: primary.detectedCode,
        hreflangLinks: allHreflang
      },
      pages: pageResults
    };
  }
}
