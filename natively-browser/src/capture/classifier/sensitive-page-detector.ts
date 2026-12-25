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

/** Banks of another kind: data.worldbank.org, question-bank.collegeboard.org, nationalevacaturebank.nl, and a "Datenbank". The short words count only as the whole name: volkswagenbank.de ends like a gene bank, eastwestbank.com like a west bank. */
const NO_BANK = /^\w*(?:world|data|daten|food|voedsel|question|quiz|exam|problem|blood|bio|power|test|item|word|phrase|kennis|seed|job|vacature|image|beeld|sound|werk|soft|garten|hantel|sitz|eck|holz|dreh|hobel|schlaf|idee|ideen)bank$|^(?:gene?|bur|eye|milk|tissue|sperm|tool|time|memory|clothes|baby|river|west|left|right|sand|ew|fair|mounte)bank$/;
/** A university or an authority is no bank either, unless it says "banking": internetbanking.caixa.gov.br is a state bank's. */
const NO_BANK_HOST = /\.(?:edu|gov|mil)(?:\.[a-z]{2})?$|\.ac\.[a-z]{2}$/;
/** Sites that show anybody's project: simple-bank.vercel.app is a demo. */
const SHARED_HOSTS = /(?:^|\.)(?:vercel\.app|netlify\.app|github\.io|gitlab\.io|pages\.dev|workers\.dev|web\.app|firebaseapp\.com|herokuapp\.com|onrender\.com|replit\.app|surge\.sh|localhost)$/;
const saysBank = (host: string): boolean => !SHARED_HOSTS.test(host)
  && host.split('.').some((label) => (/(?:banking|sparkasse)(?:-|$)/.test(label) && label !== 'openbanking')
    || (/bank(?:-|$)/.test(label) && !NO_BANK_HOST.test(host) && !/^bank-holidays?$/.test(label)
      && !NO_BANK.test(label.replace(/-/g, '').replace(/bank(?!.*bank).*/, 'bank'))));

/** Hosts that say what they are: a bank or a mailbox no rule names (netbanking.example-bank.com, webmail.example.org). */
const SENSITIVE_HOSTS: ReadonlyArray<{ is: (host: string, path: string) => boolean; category: BrowserContextCategory; reason: string }> = [
  { is: saysBank, category: 'banking', reason: 'bank host' },
  // The archive of a mailing list is public (mail.python.org/archives, mail.openjdk.org/pipermail).
  { is: (host, path) => /^(web)?mail\d*\./.test(host) && !/^\/(?:archives?|pipermail|mailman\d*)\//.test(path), category: 'email', reason: 'mail host' },
];

/** "Careers" as the banks above write it on their own sites. */
const CAREERS = '(?:global-)?careers?|karriere?|karriar|kariera|tyopaikat|stellen(?:angebote|markt)|recrutement|carrieres?|emplois?(?:-carriere)?|carreiras?|vagas|lavora-con-noi|trabaja-con-nosotros|trabalhe-conosco|jobba-hos-oss|werken-bij(?:-[a-z]+)?';
/** "Stellen" is also what one does with an application, "empleo" also a field of one: /antrag/stellen is no job page. */
const CAREERS_FIRST = `${CAREERS}|stellen|empleos?`;
const JOB_HOST = new RegExp(`^(?:jobs?|docs|(?:[a-z-]+\\.)?developers?|opendocs|tech|research|${CAREERS_FIRST})\\.`);
/** Under a country, a language or "about us": /en/careers, /global/en/careers.html, /ueber-uns/karriere.html, a Sparkasse's /de/home/. "jobs" may also be what an account is at work on, so it stands first. */
const JOB_PATH = new RegExp(`^(?:/(?:global|[a-z]{2}(?:-[a-z]{2})?)){0,2}(?:(?<=/[a-z]{2})/home)?/(?:jobs?|blog|newsroom|developers?|${CAREERS_FIRST}|[a-z-]+/(?:${CAREERS}))(?:[/.]|$)|/(?:${CAREERS})(?:[/.]|$)`);

/** A bank's job postings, blog and developer pages are public: no account is on them. */
const isPublicBankPage = (host: string, path: string): boolean => JOB_HOST.test(host) || JOB_PATH.test(path);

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
  let path = '';
  try { path = new URL(url).pathname.toLowerCase(); } catch { /* no address to go by */ }
  const openPage = isPublicBankPage(host, path);
  const blocked = findBlocked(registry, host, problemPage ? '' : url);
  if (blocked && !(openPage && blocked.id === 'more_banks')) {
    reasons.push(`registry blocked host/url rule: ${blocked.id}`);
    return {
      sensitive: true,
      category: blocked.category,
      sensitivity: 'critical',
      label: blocked.label,
      reasons,
    };
  }

  const named = SENSITIVE_HOSTS.find((s) => s.is(host, path) && !(openPage && s.category === 'banking'));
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
