export interface ContentSignals {
  aiTrain?: boolean;
  aiInput?: boolean;
  search?: boolean;
  raw: string[];
  unrecognizedDirectives: string[];
}

export interface ContentUsageDecision {
  archivingAllowed: boolean;
  searchIndexingAllowed: boolean;
  aiTrainingAllowed: boolean;
  aiInputAndReconstructionAllowed: boolean;
  reasons: string[];
  unrecognizedDirectives: string[];
}

export interface RobotsRules {
  disallow: string[];
  allow: string[];
  crawlDelayMs: number;
  sitemaps: string[];
  contentSignals: ContentSignals;
}

function parseSignalPairs(
  rawValue: string,
  target: ContentSignals,
  isIetfUsage: boolean
): void {
  target.raw.push(`${isIetfUsage ? 'Content-Usage' : 'Content-Signal'}: ${rawValue}`);
  for (const part of rawValue.split(',')) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx === -1) {
      target.unrecognizedDirectives.push(trimmed);
      continue;
    }
    const k = trimmed.slice(0, eqIdx).trim().toLowerCase();
    const v = trimmed.slice(eqIdx + 1).trim().toLowerCase();
    const boolVal = v === 'yes' || v === 'y' ? true : v === 'no' || v === 'n' ? false : undefined;

    if (boolVal === undefined) {
      target.unrecognizedDirectives.push(trimmed);
      continue;
    }

    if (k === 'ai-train' || k === 'train-ai') {
      target.aiTrain = boolVal;
    } else if (k === 'ai-input' || k === 'ai-use' || k === 'genai') {
      target.aiInput = boolVal;
    } else if (k === 'search') {
      target.search = boolVal;
    } else {
      target.unrecognizedDirectives.push(trimmed);
    }
  }
}

export function parseRobotsTxt(content: string, userAgent = 'WebRebuilderBot'): RobotsRules {
  const lines = content.split(/\r?\n/);
  const rulesByAgent = new Map<
    string,
    { disallow: string[]; allow: string[]; crawlDelayMs: number; contentSignals: ContentSignals }
  >();
  const sitemaps: string[] = [];

  let activeAgents: string[] = [];
  let sawRuleInGroup = false;

  for (const rawLine of lines) {
    const line = rawLine.split('#')[0]?.trim() ?? '';
    if (!line) {
      if (sawRuleInGroup) {
        activeAgents = [];
        sawRuleInGroup = false;
      }
      continue;
    }

    const colon = line.indexOf(':');
    if (colon === -1) continue;

    const directive = line.slice(0, colon).trim().toLowerCase();
    const value = line.slice(colon + 1).trim();

    if (directive === 'sitemap' && value) {
      sitemaps.push(value);
      continue;
    }

    if (directive === 'user-agent') {
      const ua = value.toLowerCase();
      if (!rulesByAgent.has(ua)) {
        rulesByAgent.set(ua, {
          disallow: [],
          allow: [],
          crawlDelayMs: 0,
          contentSignals: { raw: [], unrecognizedDirectives: [] }
        });
      }
      if (sawRuleInGroup) {
        activeAgents = [ua];
        sawRuleInGroup = false;
      } else {
        activeAgents.push(ua);
      }
      continue;
    }

    sawRuleInGroup = true;
    for (const ua of activeAgents) {
      const bucket = rulesByAgent.get(ua);
      if (!bucket) continue;
      if (directive === 'disallow' && value) bucket.disallow.push(value);
      else if (directive === 'allow' && value) bucket.allow.push(value);
      else if (directive === 'crawl-delay') {
        const secs = Number(value);
        if (!Number.isNaN(secs) && secs >= 0) bucket.crawlDelayMs = Math.min(secs * 1000, 10_000);
      } else if (directive === 'content-signal' && value) {
        parseSignalPairs(value, bucket.contentSignals, false);
      } else if (directive === 'content-usage' && value) {
        parseSignalPairs(value, bucket.contentSignals, true);
      }
    }
  }

  const matched =
    rulesByAgent.get(userAgent.toLowerCase()) ??
    rulesByAgent.get('*') ?? {
      disallow: [],
      allow: [],
      crawlDelayMs: 0,
      contentSignals: { raw: [], unrecognizedDirectives: [] }
    };

  return {
    disallow: matched.disallow,
    allow: matched.allow,
    crawlDelayMs: matched.crawlDelayMs,
    sitemaps,
    contentSignals: matched.contentSignals
  };
}

export function evaluateContentSignals(rules: RobotsRules): ContentUsageDecision {
  const reasons: string[] = [];
  const aiTrainingAllowed = rules.contentSignals.aiTrain !== false;
  const aiInputAndReconstructionAllowed = rules.contentSignals.aiInput !== false;
  const searchIndexingAllowed = rules.contentSignals.search !== false;

  if (!aiTrainingAllowed) {
    reasons.push('Model training disallowed (ai-train=no / train-ai=n); standard archiving remains unaffected.');
  }
  if (!aiInputAndReconstructionAllowed) {
    reasons.push('LLM/AI input disallowed (ai-input=no / ai-use=n); AI analysis and reconstruction are disabled.');
  }
  if (!searchIndexingAllowed) {
    reasons.push('Search indexing disallowed (search=no).');
  }

  return {
    archivingAllowed: true,
    searchIndexingAllowed,
    aiTrainingAllowed,
    aiInputAndReconstructionAllowed,
    reasons,
    unrecognizedDirectives: rules.contentSignals.unrecognizedDirectives
  };
}

export function isAiAndReconstructionAllowedBySignals(rules: RobotsRules): {
  allowed: boolean;
  reason?: string;
} {
  const decision = evaluateContentSignals(rules);
  if (!decision.aiInputAndReconstructionAllowed) {
    return {
      allowed: false,
      reason: decision.reasons.join(' ')
    };
  }
  return { allowed: true };
}

export function isPathAllowedByRobots(pathname: string, rules: RobotsRules): boolean {
  let longestAllow = -1;
  for (const a of rules.allow) {
    if (pathname.startsWith(a) && a.length > longestAllow) {
      longestAllow = a.length;
    }
  }

  let longestDisallow = -1;
  for (const d of rules.disallow) {
    if (d === '/' || pathname.startsWith(d)) {
      if (d.length > longestDisallow) longestDisallow = d.length;
    }
  }

  if (longestDisallow === -1) return true;
  return longestAllow >= longestDisallow;
}

export function parseRetryAfterMs(headerValue: string | null): number {
  if (!headerValue) return 1000;
  const trimmed = headerValue.trim();
  const secs = Number(trimmed);
  if (!Number.isNaN(secs) && secs >= 0) {
    return Math.min(secs * 1000, 10_000);
  }
  const dateMs = Date.parse(trimmed);
  if (!Number.isNaN(dateMs)) {
    return Math.min(Math.max(0, dateMs - Date.now()), 10_000);
  }
  return 1000;
}

export function detectAntiBotChallenge(statusCode: number, html: string): string | null {
  const lower = html.toLowerCase();
  if (
    lower.includes('cf-turnstile') ||
    lower.includes('challenges.cloudflare.com') ||
    (statusCode === 403 && lower.includes('just a moment'))
  ) {
    return 'Cloudflare Turnstile / bot challenge detected';
  }
  if (lower.includes('g-recaptcha') || lower.includes('www.google.com/recaptcha')) {
    return 'reCAPTCHA challenge detected';
  }
  if (lower.includes('hcaptcha.com/1/api.js') || lower.includes('h-captcha')) {
    return 'hCaptcha challenge detected';
  }
  if (lower.includes('verify you are human')) {
    return 'Human verification gate detected';
  }
  return null;
}
