export interface ContentSignals {
  aiTrain?: boolean;
  aiInput?: boolean;
  search?: boolean;
  raw: string[];
}

export interface RobotsRules {
  disallow: string[];
  allow: string[];
  crawlDelayMs: number;
  sitemaps: string[];
  contentSignals: ContentSignals;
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
          contentSignals: { raw: [] }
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
        bucket.contentSignals.raw.push(value);
        for (const pair of value.split(',')) {
          const [k, v] = pair.split('=').map((s) => s.trim().toLowerCase());
          if (k === 'ai-train' && (v === 'yes' || v === 'no')) bucket.contentSignals.aiTrain = v === 'yes';
          if (k === 'ai-input' && (v === 'yes' || v === 'no')) bucket.contentSignals.aiInput = v === 'yes';
          if (k === 'search' && (v === 'yes' || v === 'no')) bucket.contentSignals.search = v === 'yes';
        }
      }
    }
  }

  const matched =
    rulesByAgent.get(userAgent.toLowerCase()) ??
    rulesByAgent.get('*') ?? { disallow: [], allow: [], crawlDelayMs: 0, contentSignals: { raw: [] } };

  return {
    disallow: matched.disallow,
    allow: matched.allow,
    crawlDelayMs: matched.crawlDelayMs,
    sitemaps,
    contentSignals: matched.contentSignals
  };
}

export function isAiAndReconstructionAllowedBySignals(rules: RobotsRules): {
  allowed: boolean;
  reason?: string;
} {
  if (rules.contentSignals.aiTrain === false || rules.contentSignals.aiInput === false) {
    return {
      allowed: false,
      reason: `Blocked by robots.txt Content-Signal (${rules.contentSignals.raw.join('; ')})`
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
