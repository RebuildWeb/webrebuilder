export interface BehaviorLogEntry {
  behavior: 'autoscroll' | 'lazy_load' | 'safe_expand' | 'consent_banner';
  status: 'completed' | 'timed_out' | 'skipped' | 'blocked_denylist';
  details: string;
  durationMs: number;
}

const DESTRUCTIVE_ACTION_DENYLIST = [
  /\b(buy|purchase|checkout|pay|order|place\s+order)\b/i,
  /\b(delete|remove|destroy|deactivate|close\s+account)\b/i,
  /\b(submit|confirm\s+payment|transfer|wire|unsubscribe)\b/i
];

export function isActionAllowedBySafetyDenylist(labelOrSelector: string): boolean {
  return !DESTRUCTIVE_ACTION_DENYLIST.some((pattern) => pattern.test(labelOrSelector));
}

export const CONSENT_BANNER_SELECTORS = [
  '#onetrust-accept-btn-handler',
  '[data-testid="cookie-policy-dialog-accept-button"]',
  'button[aria-label*="Accept cookies" i]',
  'button[aria-label*="Accept all" i]',
  '.cc-dismiss',
  '.cookie-consent-accept'
];

export const SAFE_EXPAND_SELECTORS = [
  'button[aria-expanded="false"]',
  '[role="tab"][aria-selected="false"]',
  'details > summary'
];
