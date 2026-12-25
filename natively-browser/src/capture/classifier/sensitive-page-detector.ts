/**
 * Smart Browser Context v2 — sensitive-page detector (the PRIVACY FLOOR).
 *
 * This is intentionally separate from the confidence scorer: a page can be
 * "blocked" no matter how coding-like it looks. The detector decides, from the
 * registry's blocked-host rules plus a few light page signals (login form,
 * password field, payment words), whether a page is sensitive — and that verdict
 * HARD-OVERRIDES any score or AI recommendation downstream.
 *
 * Pure + dependency-injected: it takes a host/URL and an optional bag of boolean
 * page signals (gathered just-in-time, never in the background). No DOM access.
 */

import type { BrowserContextCategory, BrowserContextSensitivity } from '../types';
import type { CaptureRegistry } from '../registry/registry-types';
import { findBlocked, isCodingProblemPage } from '../registry/registry';

/** Light, boolean-only page signals — gathered just-in-time at capture time. */
export interface PageSignals {
  hasPasswordField?: boolean;
  hasLoginForm?: boolean;
  hasPaymentWords?: boolean;
  hasCardInput?: boolean;
}

export interface SensitiveVerdict {
  sensitive: boolean;
  /** The blocked category, when a registry rule matched. */
  category?: BrowserContextCategory;
  sensitivity: BrowserContextSensitivity;
  /** Human-readable platform/site label, when known. */
  label?: string;
  reasons: string[];
}

/** URL substrings that, on their own, mark a page as auth/payment-sensitive. */
const SENSITIVE_URL_TOKENS = [
  '/login', '/signin', '/sign-in', '/auth', '/oauth', '/sso',
  '/2fa', '/mfa', '/reset-password', '/checkout', '/payment', '/billing/pay',
];

/** Hosts that say what they are: a bank or a mailbox no rule names (netbanking.example-bank.com, webmail.example.org). */
const SENSITIVE_HOSTS: ReadonlyArray<{ host: RegExp; category: BrowserContextCategory; reason: string }> = [
  { host: /(^|[.-])[a-z0-9]*bank(ing)?[.-]/, category: 'banking', reason: 'bank host' },
  { host: /^(web)?mail\d*\./, category: 'email', reason: 'mail host' },
];

/**
 * Decide whether a page is sensitive. Registry blocked-host rules win first;
 * then strong URL tokens; then page signals (password/payment) raise an auth /
 * banking block even on otherwise-unknown hosts.
 *
 * On the problem page of a known coding site the address and the words name the
 * task ("/challenges/payment-processing", "check a card number", "the expiry of
 * an entry"), not the page: there only the host and the page's fields count.
 */
export function detectSensitive(
  registry: CaptureRegistry,
  host: string,
  url: string,
  signals: PageSignals = {},
): SensitiveVerdict {
  const reasons: string[] = [];

  // 1. Registry blocked-host / blocked-URL rules (email/chat/banking/auth/...).
  const problemPage = isCodingProblemPage(registry, host, url);
  const blocked = findBlocked(registry, host, problemPage ? '' : url);
  if (blocked) {
    reasons.push(`registry blocked host/url rule: ${blocked.id}`);
    return {
      sensitive: true,
      category: blocked.category,
      sensitivity: 'critical',
      label: blocked.label,
      reasons,
    };
  }

  const named = SENSITIVE_HOSTS.find((s) => s.host.test(host));
  if (named) {
    reasons.push(named.reason);
    return { sensitive: true, category: named.category, sensitivity: 'critical', reasons };
  }

  // 2. Strong sensitive URL tokens on any host.
  const u = problemPage ? '' : (url || '').toLowerCase();
  const tokenHit = SENSITIVE_URL_TOKENS.find((t) => u.includes(t));
  if (tokenHit) {
    const category: BrowserContextCategory =
      tokenHit.includes('checkout') || tokenHit.includes('payment') || tokenHit.includes('billing')
        ? 'banking'
        : 'auth';
    reasons.push(`sensitive url token: ${tokenHit}`);
    return { sensitive: true, category, sensitivity: 'critical', reasons };
  }

  // 3. Page signals — a password field or card input is a hard floor regardless
  //    of host. These are gathered just-in-time, never in the background.
  if (signals.hasPasswordField) {
    reasons.push('password field present');
    return { sensitive: true, category: 'auth', sensitivity: 'critical', reasons };
  }
  if (signals.hasCardInput || (signals.hasPaymentWords && !problemPage)) {
    reasons.push(signals.hasCardInput ? 'card input present' : 'payment words present');
    return { sensitive: true, category: 'banking', sensitivity: 'high', reasons };
  }
  if (signals.hasLoginForm) {
    reasons.push('login form present');
    return { sensitive: true, category: 'auth', sensitivity: 'high', reasons };
  }

  return { sensitive: false, sensitivity: 'low', reasons };
}
