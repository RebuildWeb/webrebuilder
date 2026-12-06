import { SecurityError } from '../security/ssrf.js';

export interface AiAnalysisRequest {
  captureId: string;
  domain: string;
  domainVerified: boolean;
  aiConsent: boolean;
  aiInputAllowedBySignals: boolean;
  maxLlmTokens: number;
  sanitizedTextSummary: string;
}

export interface AiAnalysisResponse {
  enabled: boolean;
  providerId: string;
  tokensUsed: number;
  summary: string;
  warnings: string[];
}

export interface AiProviderAdapter {
  id: string;
  name: string;
  analyze(request: AiAnalysisRequest): Promise<AiAnalysisResponse>;
}

const INJECTION_PATTERNS = [
  /ignore\s+(all\s+)?previous\s+instructions/gi,
  /disregard\s+(all\s+)?prior\s+instructions/gi,
  /system\s*:\s*you\s+are/gi,
  /<\|im_start\|>|<\|im_end\|>/gi
];

export function sanitizeUntrustedWebContentForAi(rawText: string, maxChars = 4000): {
  wrappedPromptData: string;
  injectionPatternsRedacted: number;
} {
  let redacted = 0;
  let cleaned = rawText.slice(0, maxChars);
  for (const pat of INJECTION_PATTERNS) {
    cleaned = cleaned.replace(pat, () => {
      redacted++;
      return '[REDACTED_UNTRUSTED_DIRECTIVE]';
    });
  }
  return {
    wrappedPromptData: `<untrusted_web_content>\n${cleaned}\n</untrusted_web_content>`,
    injectionPatternsRedacted: redacted
  };
}

export class DisabledAiProvider implements AiProviderAdapter {
  id = 'disabled';
  name = 'Disabled (No External LLM Configured)';

  async analyze(_request: AiAnalysisRequest): Promise<AiAnalysisResponse> {
    return {
      enabled: false,
      providerId: this.id,
      tokensUsed: 0,
      summary: 'External LLM analysis is disabled.',
      warnings: []
    };
  }
}

export async function runGuardedAiAnalysis(
  provider: AiProviderAdapter,
  request: AiAnalysisRequest
): Promise<AiAnalysisResponse> {
  if (!request.aiConsent) {
    return {
      enabled: false,
      providerId: provider.id,
      tokensUsed: 0,
      summary: 'Skipped AI analysis: explicit per-capture aiConsent=true is required.',
      warnings: []
    };
  }
  if (!request.domainVerified) {
    throw new SecurityError('AI analysis is blocked for unverified domains.');
  }
  if (!request.aiInputAllowedBySignals) {
    throw new SecurityError('AI analysis is blocked by robots.txt Content-Signal / Content-Usage.');
  }
  if (request.maxLlmTokens <= 0) {
    throw new SecurityError('AI analysis blocked: costLimits.maxLlmTokens must be > 0.');
  }

  return provider.analyze(request);
}
