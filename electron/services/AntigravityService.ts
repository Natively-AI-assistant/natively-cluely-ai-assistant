/**
 * Google Antigravity OAuth and Code Assist transport.
 *
 * This is deliberately self contained.  The Android Voice-app is the wire
 * reference; Electron only replaces its intent callback and token store with
 * a loopback HTTP server and CredentialsManager.
 */

import { EventEmitter } from 'events';
import * as fs from 'fs';
import * as http from 'http';
import * as crypto from 'crypto';
import * as path from 'path';
import { setTimeout as wait } from 'node:timers/promises';
import { shell } from 'electron';
import type { CredentialsManager } from './CredentialsManager';
import { describeOAuthError, renderOAuthCallbackPage } from './oauth/callbackPage';

export const ANTIGRAVITY_CLIENT_ID =
  '1071006060591-tmhssin2h21lcre235vtolojh4g403ep.apps.googleusercontent.com';
// This is the installed client's public OAuth credential from the reference
// app.  It is not a user's bearer token and is required by Google's exchange.
export const ANTIGRAVITY_CLIENT_SECRET = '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';
export const ANTIGRAVITY_AUTHORIZE_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
export const ANTIGRAVITY_TOKEN_URL = 'https://oauth2.googleapis.com/token';
export const ANTIGRAVITY_REDIRECT_URI = 'http://localhost:51121/oauth-callback';
export const ANTIGRAVITY_CALLBACK_PATH = '/oauth-callback';
export const ANTIGRAVITY_CALLBACK_PORT = 51121;
export const ANTIGRAVITY_SCOPES = [
  'openid',
  'https://www.googleapis.com/auth/cloud-platform',
  'https://www.googleapis.com/auth/userinfo.email',
  'https://www.googleapis.com/auth/userinfo.profile',
  'https://www.googleapis.com/auth/cclog',
  'https://www.googleapis.com/auth/experimentsandconfigs',
] as const;
export const GOOGLE_API_USER_AGENT = 'google-api-nodejs-client/9.15.1';
export const ANTIGRAVITY_SETUP_CLIENT = 'google-cloud-sdk vscode_cloudshelleditor/0.1';
export const ANTIGRAVITY_PROD_ENDPOINT = 'https://cloudcode-pa.googleapis.com';
export const ANTIGRAVITY_DAILY_ENDPOINT = 'https://daily-cloudcode-pa.googleapis.com';
// Voice-app's configured project is usable independently of Code Assist onboarding.
export const ANTIGRAVITY_DEFAULT_PROJECT_ID = 'rising-fact-p41fc';
export const ANTIGRAVITY_REFRESH_LEAD_MS = 60_000;
export const ANTIGRAVITY_STREAM_URL =
  `${ANTIGRAVITY_DAILY_ENDPOINT}/v1internal:streamGenerateContent?alt=sse`;

export type AntigravityErrorCode =
  | 'cancelled'
  | 'browser'
  | 'callback'
  | 'token_exchange'
  | 'token_refresh'
  | 'auth_required'
  | 'auth_revoked'
  | 'setup'
  /**
   * Onboarding COMPLETED and the account still has no project — the one
   * condition the Voice-app project fallback is meant for. Distinct from
   * 'setup', which responseJson also stamps on 401/403/429/5xx/invalid-JSON:
   * those mean the call to find out failed, not that there is nothing to find,
   * and diverting them to the shared project pins the user there permanently
   * (saveToStorage persists it and nothing re-runs discovery short of a
   * sign-out).
   */
  | 'setup_no_project'
  /** Google answered 403 VALIDATION_REQUIRED: the account must be verified in a browser first. */
  | 'verification_required'
  | 'models'
  | 'request'
  | 'response'
  | 'storage';

export class AntigravityError extends Error {
  public readonly code: AntigravityErrorCode;
  public readonly status?: number;
  /** Google's own verification page, for 'verification_required' only. */
  public readonly verificationUrl?: string;

  constructor(code: AntigravityErrorCode, message: string, status?: number, verificationUrl?: string) {
    super(message);
    this.name = 'AntigravityError';
    this.code = code;
    this.status = status;
    this.verificationUrl = verificationUrl;
  }
}

export const ANTIGRAVITY_VERIFY_MESSAGE =
  'Google needs you to verify this account before Antigravity can answer. Open Settings → AI Providers → Google Antigravity and choose Verify account.';

/** Only Google's sign-in host is ever opened from a Google error body. */
export function isGoogleVerificationUrl(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && url.hostname === 'accounts.google.com';
  } catch { return false; }
}

/**
 * A 403 whose body carries reason VALIDATION_REQUIRED (measured 2026-12-13 on
 * both cloudcode-pa hosts: "Verify your account to continue.", with
 * metadata.validation_url). Returns null for any other 403.
 */
export function parseAntigravityVerification(body: string): { url?: string } | null {
  let details: unknown;
  try { details = JSON.parse(body)?.error?.details; } catch { return null; }
  if (!Array.isArray(details)) return null;
  for (const detail of details) {
    if (!detail || typeof detail !== 'object' || (detail as Record<string, unknown>).reason !== 'VALIDATION_REQUIRED') continue;
    const metadata = (detail as Record<string, unknown>).metadata as Record<string, unknown> | undefined;
    const url = metadata?.validation_url;
    return isGoogleVerificationUrl(url) ? { url } : {};
  }
  return null;
}

export interface AntigravityOAuthTokens {
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
  projectId: string;
}

export interface AntigravityModel {
  id: string;
  label: string;
}

export interface AntigravityStatus {
  signedIn: boolean;
  inProgress: boolean;
  expiresAt?: number;
  projectId?: string;
  error?: string;
  /** Google wants the account verified before it answers; openVerification() opens its page. */
  verificationRequired?: boolean;
}

export interface AntigravityImage {
  mimeType: string;
  data: string;
}

export interface AntigravityStreamInput {
  model: string;
  userPrompt: string;
  systemPrompt?: string;
  images?: readonly AntigravityImage[];
  maxOutputTokens?: number;
  signal?: AbortSignal;
}

const EFFORT_SUFFIX = /-(minimal|low|medium|high|xhigh|max)$/i;

function catalogRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

function readAntigravityPicker(value: unknown) {
  const catalog = catalogRecord(value);
  const models = catalogRecord(catalog.models);
  const selectable = new Set<string>();
  const addIds = (ids: unknown) => {
    if (Array.isArray(ids)) for (const id of ids) if (typeof id === 'string') selectable.add(id);
  };
  if (Array.isArray(catalog.agentModelSorts)) {
    for (const sort of catalog.agentModelSorts) {
      const { groups } = catalogRecord(sort);
      if (Array.isArray(groups)) for (const group of groups) addIds(catalogRecord(group).modelIds);
    }
  }
  const defaultId = catalog.defaultAgentModelId;
  const variants = new Map<string, { family: string; name: string; effort: string; order: number }>();
  const pickerAliases = new Map<string, string>();
  for (const [family, raw] of Object.entries(catalogRecord(catalog.groupedModels))) {
    const { displayName, supportedThinkingLevels } = catalogRecord(raw);
    if (!Array.isArray(supportedThinkingLevels)) continue;
    for (const [order, rawLevel] of supportedThinkingLevels.entries()) {
      const { thinkingSuffix, thinkingDisplayName } = catalogRecord(rawLevel);
      if (typeof thinkingSuffix !== 'string' || EFFORT_SUFFIX.exec(`-${thinkingSuffix}`)?.index !== 0) continue;
      const level = thinkingSuffix.toLowerCase();
      const id = `${family}-${level}`;
      // Some catalogues advertise a group member in the picker without a
      // separate models entry. In either shape, use Google's exact variant ID.
      if (!Object.hasOwn(models, id) && !selectable.has(id) && !selectable.has(family)
        && id !== defaultId && family !== defaultId) continue;
      variants.set(id, {
        family,
        name: typeof displayName === 'string' ? displayName.trim() : '',
        effort: typeof thinkingDisplayName === 'string' && thinkingDisplayName.trim()
          ? thinkingDisplayName.trim()
          : antigravityEffortLabel(level),
        order,
      });
      // Google also returns named routing aliases alongside the selectable
      // effort IDs. An alias explicitly advertised in the picker stays visible.
      const alias = `${family}-tiered-${level}`;
      if (Object.hasOwn(models, alias) && !selectable.has(alias)) pickerAliases.set(alias, id);
    }
  }
  // 3.3.2 and 3.3.3 listed a family's unnamed entry (gemini-4-hydrogen-sonar,
  // gemini-3.8-flash-tiered) and sent it at low effort. Once the family is
  // grouped, a saved pick of that entry moves to the family's Low row.
  const families = [...new Set(Array.from(variants.values(), ({ family }) => family))].sort((a, b) => b.length - a.length);
  for (const [id, raw] of Object.entries(models)) {
    if (variants.has(id) || pickerAliases.has(id) || selectable.has(id) || catalogRecord(raw).displayName) continue;
    const low = `${families.find(family => id.startsWith(`${family}-`))}-low`;
    if (variants.has(low)) pickerAliases.set(id, low);
  }
  return { models, variants, pickerAliases };
}

export function resolveAntigravityWireModel(
  model: string,
  wireAliases?: ReadonlyMap<string, string>,
): string {
  const normalized = model.toLowerCase().replace(/^models\//, '');
  // Modern grouped entries already are request IDs, including Flash variants.
  if (wireAliases?.get(normalized) === normalized) return normalized;
  // The catalogue carries a `-tiered` twin for each of these families, and its
  // own tieredModelIds.flash names gemini-3.8-flash-tiered.
  const family = normalized.replace(EFFORT_SUFFIX, '');
  if (/^gemini-3\.[678]-flash$/.test(family)) return `${family}-tiered`;
  if (normalized === 'gemini-3.1-pro-high' || normalized === 'gemini-3.1-pro') {
    return 'gemini-pro-agent';
  }
  // Families without a measured rule above (Gemini 4+) take their wire id from
  // the fetched catalogue. The measured rules stay first so a catalogue field
  // can never re-route a model that already works.
  return wireAliases?.get(normalized) ?? normalized;
}

export function parseAntigravityWireModelMap(value: unknown): Map<string, string> {
  const { models, variants } = readAntigravityPicker(value);
  const aliases = new Map<string, string>();
  for (const id of variants.keys()) {
    const normalized = id.toLowerCase().replace(/^models\//, '');
    aliases.set(normalized, normalized);
  }
  const entries = Object.entries(models);
  const knownIds = new Set(entries.map(([id]) => id.toLowerCase().replace(/^models\//, '')));
  for (const [id, raw] of entries) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
    const normalized = id.toLowerCase().replace(/^models\//, '');
    if (aliases.has(normalized)) continue;
    const item = raw as Record<string, unknown>;
    const explicit = typeof item.model === 'string' ? item.model.trim().toLowerCase().replace(/^models\//, '') : '';
    // Google also uses `model` for internal enums. Accept a wire alias only
    // when it names another entry in the catalogue.
    if (explicit && explicit !== normalized && knownIds.has(explicit)) {
      aliases.set(normalized, explicit);
      continue;
    }
    const family = normalized.replace(EFFORT_SUFFIX, '');
    if (family !== normalized && knownIds.has(`${family}-tiered`)) {
      aliases.set(normalized, `${family}-tiered`);
    }
  }
  return aliases;
}

export function generateAntigravityPkce(): {
  verifier: string;
  challenge: string;
  state: string;
} {
  const verifier = crypto.randomBytes(32).toString('base64url');
  const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
  return { verifier, challenge, state: crypto.randomUUID() };
}

export function buildAntigravityAuthorizationUrl(
  pkce: { challenge: string; state: string },
): string {
  const params: Array<[string, string]> = [
    ['client_id', ANTIGRAVITY_CLIENT_ID],
    ['response_type', 'code'],
    ['redirect_uri', ANTIGRAVITY_REDIRECT_URI],
    ['scope', ANTIGRAVITY_SCOPES.join(' ')],
    ['code_challenge', pkce.challenge],
    ['code_challenge_method', 'S256'],
    ['state', pkce.state],
    ['access_type', 'offline'],
    ['prompt', 'consent'],
  ];
  return `${ANTIGRAVITY_AUTHORIZE_URL}?${new URLSearchParams(params)}`;
}

function metadata(ideType: 'ANTIGRAVITY' | 'IDE_UNSPECIFIED'): Record<string, string> {
  return { ideType, platform: 'PLATFORM_UNSPECIFIED', pluginType: 'GEMINI' };
}

export function antigravitySetupHeaders(accessToken: string): Record<string, string> {
  return {
    Authorization: `Bearer ${accessToken}`,
    'User-Agent': GOOGLE_API_USER_AGENT,
    'X-Goog-Api-Client': ANTIGRAVITY_SETUP_CLIENT,
    'Client-Metadata': JSON.stringify(metadata('IDE_UNSPECIFIED')),
  };
}

// Google gates the model catalogue on this version. As `antigravity/1.23.2` an
// account was served nothing newer than Gemini 3.6 Flash; as `2.5.5` it got
// 3.7 and 3.8 Flash; newer models (such as Gemini 4 Hydrogen) require a current
// Antigravity client version. Still a fallback constant if the Antigravity app
// isn't installed locally, so keep it bumped to a current release and prefer
// any newer local IDE `product.json` `ideVersion` when present.
export const DEFAULT_ANTIGRAVITY_CLIENT_VERSION = '2.43.1';

function parseSemverTuple(version: string): [number, number, number] | null {
  const match = version.trim().match(/^(\d+)\.(\d+)\.(\d+)/);
  if (!match) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

function compareSemver(a: string, b: string): number {
  const pa = parseSemverTuple(a);
  const pb = parseSemverTuple(b);
  if (!pa || !pb) return 0;
  for (let i = 0; i < 3; i += 1) {
    if (pa[i] !== pb[i]) return pa[i] - pb[i];
  }
  return 0;
}

function installedAntigravityProductPaths(platform: NodeJS.Platform, env: NodeJS.ProcessEnv): string[] {
  if (platform === 'darwin') {
    const home = env.HOME || '';
    return [
      '/Applications/Antigravity IDE.app/Contents/Resources/app/product.json',
      '/Applications/Antigravity.app/Contents/Resources/app/product.json',
      ...(home ? [
        path.join(home, 'Applications/Antigravity IDE.app/Contents/Resources/app/product.json'),
        path.join(home, 'Applications/Antigravity.app/Contents/Resources/app/product.json'),
      ] : []),
    ];
  }
  if (platform === 'win32') {
    const roots = [env.LOCALAPPDATA, env.ProgramFiles, env['ProgramFiles(x86)']].filter(
      (dir): dir is string => Boolean(dir && dir.trim()),
    );
    return roots.flatMap((dir) => [
      path.join(dir, 'Programs', 'Antigravity IDE', 'resources', 'app', 'product.json'),
      path.join(dir, 'Programs', 'Antigravity', 'resources', 'app', 'product.json'),
      path.join(dir, 'Antigravity IDE', 'resources', 'app', 'product.json'),
      path.join(dir, 'Antigravity', 'resources', 'app', 'product.json'),
    ]);
  }
  return [
    '/usr/share/antigravity-ide/resources/app/product.json',
    '/usr/share/antigravity/resources/app/product.json',
    '/opt/Antigravity IDE/resources/app/product.json',
    '/opt/Antigravity/resources/app/product.json',
  ];
}

export function resolveAntigravityClientVersion(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): string {
  const override = env.NATIVELY_ANTIGRAVITY_CLIENT_VERSION?.trim();
  if (override && parseSemverTuple(override)) return override;

  let best = DEFAULT_ANTIGRAVITY_CLIENT_VERSION;
  for (const candidatePath of installedAntigravityProductPaths(platform, env)) {
    try {
      if (!fs.existsSync(candidatePath)) continue;
      const parsed = JSON.parse(fs.readFileSync(candidatePath, 'utf8')) as Record<string, unknown>;
      const ideVersion = typeof parsed?.ideVersion === 'string' ? parsed.ideVersion.trim() : '';
      if (ideVersion && parseSemverTuple(ideVersion) && compareSemver(ideVersion, best) > 0) {
        best = ideVersion;
      }
    } catch {
      // Ignore unreadable or malformed external product.json files.
    }
  }
  return best;
}

export const ANTIGRAVITY_CLIENT_VERSION = resolveAntigravityClientVersion();

/**
 * The Hub catalogue format, `antigravity/hub/<version> <os>/<arch>`, with its Go-style
 * names: Windows is `windows` (not `win32`), x64 is `amd64`, ia32 is `386`.
 */
export function buildAntigravityUserAgent(
  platform: NodeJS.Platform,
  arch: string,
  clientVersion: string = ANTIGRAVITY_CLIENT_VERSION,
): string {
  const os = platform === 'win32' ? 'windows' : platform;
  const cpu = arch === 'x64' ? 'amd64' : arch === 'ia32' ? '386' : arch;
  return `antigravity/hub/${clientVersion} ${os}/${cpu}`;
}

const ANTIGRAVITY_USER_AGENT = buildAntigravityUserAgent(process.platform, process.arch);

function supportsMinimalThinking(wireModel: string): boolean {
  // Gemini 3.0-3.6 Flash accept MINIMAL; 3.7, 3.8, 3.1-pro/gemini-pro-agent,
  // and Gemini 4+ (such as gemini-4-hydrogen) require at least LOW.
  return wireModel === 'gemini-3-flash'
    || wireModel.startsWith('gemini-3.0-')
    || wireModel.startsWith('gemini-3.5-')
    || wireModel.startsWith('gemini-3.6-');
}

export function buildAntigravityRequestPayload(input: {
  projectId: string;
  model: string;
  userPrompt: string;
  systemPrompt?: string;
  images?: readonly AntigravityImage[];
  maxOutputTokens?: number;
  wireAliases?: ReadonlyMap<string, string>;
}): Record<string, unknown> {
  const projectId = input.projectId.trim();
  if (!projectId) throw new AntigravityError('request', 'Google account setup has no project yet. Sign in again.');

  const contents: Array<Record<string, unknown>> = [
    {
      role: 'user',
      parts: [{ text: `System instruction: ${input.systemPrompt || ''}` }],
    },
  ];
  const parts: Array<Record<string, unknown>> = [{ text: input.userPrompt }];
  for (const image of input.images || []) {
    if (image.mimeType && image.data) {
      parts.push({ inlineData: { mimeType: image.mimeType, data: image.data } });
    }
  }
  contents.push({ role: 'user', parts });

  const wireModel = resolveAntigravityWireModel(input.model, input.wireAliases);
  const generationConfig: Record<string, unknown> = {
    candidateCount: 1,
    maxOutputTokens: Math.max(1, Math.floor(input.maxOutputTokens || 192)),
    temperature: 0.45,
  };
  if (wireModel.startsWith('gemini')) {
    // 3.8 rejects MINIMAL outright (HTTP 400 "Thinking level MINIMAL is not
    // supported for this model", measured 2026-09-25); LOW answers. 3.7 was
    // already sent LOW, and Gemini 4+ models start at LOW too.
    const selectedEffort = input.model.toLowerCase().match(EFFORT_SUFFIX)?.[1];
    generationConfig.thinkingConfig = wireModel.startsWith('gemini-2.5')
      ? { thinkingBudget: 0 }
      : { thinkingLevel: selectedEffort ?? (supportsMinimalThinking(wireModel) ? 'minimal' : 'low') };
    // Thinking counts toward maxOutputTokens, and a reply that runs out while
    // still thinking comes back cut or empty. Google asks for at least 32,768.
    if (selectedEffort && !/^(?:minimal|low)$/.test(selectedEffort)) {
      generationConfig.maxOutputTokens = Math.max(generationConfig.maxOutputTokens as number, 32_768);
    }
  }

  return {
    model: wireModel,
    userAgent: 'antigravity',
    requestType: 'agent',
    project: projectId,
    requestId: `agent-${crypto.randomUUID()}`,
    request: { contents, generationConfig },
  };
}

function antigravityEffortLabel(effort: string): string {
  return effort === 'xhigh' ? 'Extra High' : effort.charAt(0).toUpperCase() + effort.slice(1);
}

export function parseAntigravityModels(value: unknown): AntigravityModel[] {
  return parseAntigravityModelList(value).models;
}

function parseAntigravityModelList(value: unknown) {
  const { models, variants, pickerAliases } = readAntigravityPicker(value);
  // Image generators (Nano Banana) are not chat models. The catalogue names
  // them in imageGenerationModelIds; the name check covers a catalogue without it.
  const imageModels = new Set<string>();
  const imageIds = catalogRecord(value).imageGenerationModelIds;
  if (Array.isArray(imageIds)) for (const id of imageIds) if (typeof id === 'string') imageModels.add(id);
  // Google sends some models only as an unnamed entry (gemini-3.8-flash-tiered,
  // gemini-4-hydrogen-sonar; live catalogue 2026-12-13). One that tieredModelIds
  // point at, or Gemini 4 and newer, is listed under a generated name unless the
  // same model has a named or grouped entry.
  const tiers = catalogRecord(catalogRecord(value).tieredModelIds);
  const pointedAt = new Set<unknown>([tiers.flash, tiers.pro].flatMap(ids => Array.isArray(ids) ? ids : []));
  const named = [
    ...Object.keys(models).filter(id => catalogRecord(models[id]).displayName),
    ...Array.from(variants.values(), ({ family }) => family),
  ];
  const unnamedLabel = (id: string): string => {
    if (EFFORT_SUFFIX.test(id) || !(pointedAt.has(id) || /^gemini-(?:[4-9]|\d{2,})(?:[.-]|$)/.test(id))) return '';
    const family = id.replace(/-tiered$/, '');
    if (named.some(other => other === family || other.startsWith(`${family}-`) || family.startsWith(`${other}-`))) return '';
    return family.split('-').filter(Boolean).map(word => word.charAt(0).toUpperCase() + word.slice(1)).join(' ');
  };
  const result: AntigravityModel[] = [];
  for (const id of new Set([...Object.keys(models), ...variants.keys()])) {
    if (pickerAliases.has(id)) continue;
    const variant = variants.get(id);
    const entry = catalogRecord(models[id]);
    const item = variant && !Object.hasOwn(models, id) ? catalogRecord(models[variant.family]) : entry;
    // A catalogue key can be a routing alias. Show names from Google's
    // display metadata, and keep the original keys for requests.
    const label = variant?.name
      ? `${variant.name} (${variant.effort})`
      : (typeof entry.displayName === 'string' && entry.displayName.trim()) || unnamedLabel(id);
    const quota = catalogRecord(item.quotaInfo).remainingFraction;
    if (!label || item.isInternal === true || !id || id.startsWith('gemini-3.5-flash')) continue;
    // The live catalogue (2026-12-13) lists claude-*-disabled entries with
    // `disabled: true` and no quotaInfo; they must not reach the picker.
    if (item.disabled === true) continue;
    if (id.toLowerCase().includes('image') || label.toLowerCase().includes('flash lite')) continue;
    if (imageModels.has(id) || /nano[\s-]?banana/i.test(`${id} ${label}`)) continue;
    if (quota != null && (typeof quota !== 'number' || !Number.isFinite(quota) || quota <= 0)) continue;
    result.push({ id, label });
  }
  result.sort((a, b) => {
    const variantA = variants.get(a.id);
    const variantB = variants.get(b.id);
    const rank = (id: string) => id === 'gemini-3.6-flash-low' ? 0
      : id === 'gemini-3-flash' ? 1
        : id.includes('flash') ? 2 : 3;
    return rank(a.id) - rank(b.id)
      || (variantA?.family ?? a.id).localeCompare(variantB?.family ?? b.id)
      || (variantA?.order ?? -1) - (variantB?.order ?? -1)
      || a.id.localeCompare(b.id);
  });
  const listed = new Set(result.map(({ id }) => id));
  for (const [alias, id] of pickerAliases) if (!listed.has(id)) pickerAliases.delete(alias);
  return { models: result, pickerAliases };
}

export function parseAntigravityEvent(data: string): string {
  let response: any;
  try { response = JSON.parse(data)?.response; } catch { throw new AntigravityError('response', 'Google returned malformed streaming data.'); }
  if (!response || typeof response !== 'object' || Array.isArray(response)) {
    throw new AntigravityError('response', 'Google returned an invalid streaming response.');
  }
  if (!Array.isArray(response.candidates) || !response.candidates.length) return '';
  const candidate = response.candidates[0];
  if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) {
    throw new AntigravityError('response', 'Google returned an invalid candidate.');
  }
  const parts = candidate.content?.parts;
  if (parts !== undefined && !Array.isArray(parts)) {
    throw new AntigravityError('response', 'Google returned invalid response parts.');
  }
  return (parts || []).map((part: any) => part?.thought !== true && typeof part?.text === 'string' ? part.text : '').join('');
}

function parseAntigravitySse(buffer: string, final = false): { events: string[]; remainder: string } {
  if (buffer.length > 2 * 1024 * 1024) throw new AntigravityError('response', 'Google returned an oversized streaming response.');
  const records = buffer.split(/\r?\n\r?\n/);
  const remainder = final ? '' : records.pop()!;
  const events = records.map(record => record.split(/\r?\n/)
    .filter(line => line.startsWith('data:'))
    .map(line => line.slice(5).replace(/^ /, '')).join('\n').trim()).filter(Boolean);
  return { events, remainder };
}

// Voice-app parity: UnknownHostException retries are 4 normally and 12 for
// model discovery, using 250/500/1000/2000 ms backoff. HTTP errors are not retried.
function isDnsError(error: unknown): boolean {
  let current: any = error;
  for (let i = 0; i < 5 && current; i += 1) {
    const code = typeof current.code === 'string' ? current.code : '';
    if (code === 'ENOTFOUND' || code === 'EAI_AGAIN' || code === 'EAI_FAIL') return true;
    if (typeof current.message === 'string' && /\b(?:ENOTFOUND|EAI_AGAIN|EAI_FAIL)\b/i.test(current.message)) return true;
    current = current.cause;
  }
  return false;
}

export function dnsRetryDelayMillis(remainingRetries: number): number {
  return 250 << Math.max(0, Math.min(3, 4 - remainingRetries));
}

const ANTIGRAVITY_FETCH_TIMEOUT_MS = 30_000;
/** An answer may be silent for this long, and take this long in all. 60 s in all cut every answer that was still being
 *  written then: a long solution or the notes of a meeting on a slower model (2026-12-26). */
const ANTIGRAVITY_STREAM_SILENCE_MS = 60_000;
const ANTIGRAVITY_STREAM_TIMEOUT_MS = 180_000;

async function fetchWithDnsRetry(
  url: string,
  init: RequestInit,
  remainingRetries: number,
  timeoutMs = ANTIGRAVITY_FETCH_TIMEOUT_MS,
): Promise<Response> {
  let retries = remainingRetries;
  const externalSignal = init.signal ?? undefined;
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  const requestSignal = externalSignal
    ? AbortSignal.any([externalSignal, timeoutSignal])
    : timeoutSignal;
  const requestInit = { ...init, signal: requestSignal };
  while (true) {
    try {
      return await fetch(url, requestInit);
    } catch (error) {
      if (externalSignal?.aborted) throw new AntigravityError('cancelled', 'Google request cancelled.');
      if (timeoutSignal.aborted) throw new AntigravityError('request', 'Google request timed out.');
      if (!isDnsError(error) || retries <= 0) throw error;
      try {
        await wait(dnsRetryDelayMillis(retries), undefined, { signal: requestSignal });
      } catch (waitError) {
        if (timeoutSignal.aborted) throw new AntigravityError('request', 'Google request timed out.');
        throw waitError;
      }
      retries -= 1;
    }
  }
}

async function responseJson(response: Response, phase: AntigravityErrorCode): Promise<any> {
  // fetchWithDnsRetry's AbortSignal deadline also covers consuming the body.
  const body = await response.text();
  if (!response.ok) {
    const status = response.status;
    let oauthError: unknown;
    try { oauthError = JSON.parse(body)?.error; } catch { /* Non-JSON errors are transient session failures. */ }
    const verification = status === 403 ? parseAntigravityVerification(body) : null;
    if (verification) throw new AntigravityError('verification_required', ANTIGRAVITY_VERIFY_MESSAGE, status, verification.url);
    const permanent = phase === 'token_refresh' && (status === 400 || status === 401) && oauthError === 'invalid_grant';
    const message = permanent
      ? 'Google session expired. Sign in again.'
      : status === 401
        ? 'Google access was rejected. Refresh the session or sign in again.'
        : status === 403
          ? 'This Google account is not permitted to use Antigravity.'
        : status === 429
          ? 'Google quota is exhausted or temporarily limited. Try again later.'
          : status >= 500
            ? 'Google is temporarily unavailable. Try again shortly.'
            : `${phase === 'models' ? 'Google model discovery' : 'Google request'} failed (HTTP ${status}).`;
    throw new AntigravityError(
      permanent ? 'auth_revoked' : phase,
      message,
      status,
    );
  }
  try { return JSON.parse(body); } catch { throw new AntigravityError(phase, 'Google returned invalid JSON.'); }
}

interface CallbackServer {
  portReady: Promise<void>;
  callback: Promise<{ code?: string; state?: string; error?: string }>;
  close(reason?: Error): void;
}

function startCallbackServer(expectedState: string): CallbackServer {
  let resolveCallback!: (value: { code?: string; state?: string; error?: string }) => void;
  let rejectCallback!: (error: Error) => void;
  let settled = false;
  const callback = new Promise<{ code?: string; state?: string; error?: string }>((resolve, reject) => {
    resolveCallback = resolve;
    rejectCallback = reject;
  });
  // A bind failure can close the server before startLogin awaits the callback;
  // keep that cleanup rejection from becoming an unhandled promise rejection.
  void callback.catch(() => undefined);
  const server = http.createServer((request, response) => {
    if (request.method !== 'GET') {
      response.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8', Allow: 'GET' });
      response.end('Method Not Allowed');
      return;
    }
    const host = (request.headers.host || '').replace(/:\d+$/, '').toLowerCase();
    if (host !== 'localhost' && host !== '127.0.0.1') {
      response.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
      response.end('Invalid callback host');
      return;
    }
    let url: URL;
    try { url = new URL(request.url || '/', 'http://localhost'); } catch {
      response.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
      response.end('Invalid callback');
      return;
    }
    // Absolute HTTP request targets can disagree with Host; validate both.
    if (url.protocol !== 'http:' || (url.hostname !== 'localhost' && url.hostname !== '127.0.0.1') ||
      (url.port && url.port !== String(ANTIGRAVITY_CALLBACK_PORT))) {
      response.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
      response.end('Invalid callback origin');
      return;
    }
    if (url.pathname !== ANTIGRAVITY_CALLBACK_PATH) {
      response.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      response.end('Not Found');
      return;
    }
    if (url.searchParams.get('state') !== expectedState) {
      response.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
      response.end('Invalid callback state');
      return;
    }
    const oauthError = url.searchParams.get('error');
    const page = renderOAuthCallbackPage(
      'antigravity',
      oauthError || !url.searchParams.get('code')
        ? { kind: 'error', reason: describeOAuthError(oauthError, url.searchParams.get('error_description')) }
        : { kind: 'returned' },
      process.platform,
    );
    response.writeHead(200, page.headers);
    response.end(page.body);
    if (settled) return;
    settled = true;
    resolveCallback({
      code: url.searchParams.get('code') || undefined,
      state: url.searchParams.get('state') || undefined,
      error: url.searchParams.get('error') || undefined,
    });
  });
  const portReady = new Promise<void>((resolve, reject) => {
    const onError = (error: Error) => { server.off('listening', onListening); reject(error); };
    const onListening = () => { server.off('error', onError); resolve(); };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(ANTIGRAVITY_CALLBACK_PORT, '127.0.0.1');
  });
  return {
    portReady,
    callback,
    close(reason) {
      if (!settled) {
        settled = true;
        rejectCallback(reason || new AntigravityError('cancelled', 'Google sign-in cancelled.'));
      }
      try { (server as any).closeAllConnections?.(); } catch { /* noop */ }
      try { server.close(); } catch { /* already closed */ }
    },
  };
}

function extractProjectId(value: unknown): string | undefined {
  if (typeof value === 'string' && value.trim()) return value.trim();
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const id = (value as Record<string, unknown>).id;
    if (typeof id === 'string' && id.trim()) return id.trim();
  }
  return undefined;
}

async function discoverProject(accessToken: string, signal: AbortSignal): Promise<string> {
  const headers = antigravitySetupHeaders(accessToken);
  const loadResponse = await fetchWithDnsRetry(
    `${ANTIGRAVITY_PROD_ENDPOINT}/v1internal:loadCodeAssist`,
    { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify({ metadata: metadata('ANTIGRAVITY') }), signal },
    4,
  );
  const loaded = await responseJson(loadResponse, 'setup');
  const existing = extractProjectId(loaded?.cloudaicompanionProject);
  if (existing) return existing;

  let tierId = 'legacy-tier';
  if (Array.isArray(loaded?.allowedTiers)) {
    const tier = loaded.allowedTiers.find((item: any) => item?.isDefault === true && typeof item?.id === 'string' && item.id.trim());
    if (tier) tierId = tier.id.trim();
  }
  for (let attempt = 1; attempt <= 5; attempt += 1) {
    const onboardResponse = await fetchWithDnsRetry(
      `${ANTIGRAVITY_PROD_ENDPOINT}/v1internal:onboardUser`,
      { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify({ tierId, metadata: metadata('ANTIGRAVITY') }), signal },
      4,
    );
    const onboarded = await responseJson(onboardResponse, 'setup');
    const project = onboarded?.done === true
      ? extractProjectId(onboarded?.response?.cloudaicompanionProject) : undefined;
    if (project) return project;
    if (onboarded?.done === true) {
      const reasons = Array.isArray(loaded?.ineligibleTiers)
        ? loaded.ineligibleTiers
          .filter((tier: any) => typeof tier?.reasonMessage === 'string' && tier.reasonMessage.trim())
          .map((tier: any) => tier.reasonMessage.trim()) : [];
      throw new AntigravityError('setup_no_project', reasons.length
        ? `Google account setup failed: ${reasons.join(' ')}`
        : 'Google completed account setup without providing a project ID. This account may require a Google Cloud project.');
    }
    if (attempt < 5) await wait(1_500, undefined, { signal });
  }
  throw new AntigravityError('setup_no_project', 'Google account setup did not finish. Try signing in again.');
}

export class AntigravityService extends EventEmitter {
  private cachedTokens: AntigravityOAuthTokens | null = null;
  private cachedModels: AntigravityModel[] | null = null;
  private cachedWireModels: Map<string, string> | null = null;
  private refreshInFlight: Promise<AntigravityOAuthTokens | null> | null = null;
  private refreshController: AbortController | null = null;
  private refreshTimer: ReturnType<typeof setTimeout> | null = null;
  private activeLogin: { generation: number; server: CallbackServer; controller: AbortController } | null = null;
  private requestControllers = new Set<AbortController>();
  private generation = 0;
  private signedOut = false;
  private backgroundRefreshFailures = 0;
  private lastError: string | undefined;
  /** Set by a 403 VALIDATION_REQUIRED; cleared by the next answer, sign-in or sign-out. */
  private verificationRequired = false;
  private verificationUrl: string | null = null;

  private constructor() { super(); }

  public static getInstance(): AntigravityService {
    const global = globalThis as unknown as Record<string, AntigravityService | undefined>;
    if (!global.__nativelyAntigravityServiceV1__) global.__nativelyAntigravityServiceV1__ = new AntigravityService();
    return global.__nativelyAntigravityServiceV1__;
  }

  public initialize(): void {
    this.signedOut = false;
    this.backgroundRefreshFailures = 0;
    this.stopRefreshTimer();
    this.cachedTokens = this.loadFromStorage();
    this.lastError = undefined;
    this.scheduleRefresh();
    this.emit('status-changed', this.getStatus());
  }

  public dispose(): void {
    this.generation += 1;
    this.stopRefreshTimer();
    this.activeLogin?.controller.abort();
    this.activeLogin?.server.close(new AntigravityError('cancelled', 'Google sign-in cancelled.'));
    this.activeLogin = null;
    this.refreshController?.abort();
    this.refreshController = null;
    for (const controller of this.requestControllers) controller.abort();
    this.requestControllers.clear();
    this.refreshInFlight = null;
  }

  public getStatus(): AntigravityStatus {
    const tokens = this.signedOut ? null : (this.cachedTokens || this.loadFromStorage());
    return {
      signedIn: Boolean(tokens?.accessToken && tokens.refreshToken && tokens.projectId),
      inProgress: Boolean(this.activeLogin),
      ...(tokens ? { expiresAt: tokens.expiresAt, projectId: tokens.projectId } : {}),
      ...(this.lastError ? { error: this.lastError } : {}),
      ...(this.verificationRequired ? { verificationRequired: true } : {}),
    };
  }

  /** Opens Google's verification page for this account (only accounts.google.com). */
  public async openVerification(): Promise<{ success: boolean; error?: string }> {
    const url = this.verificationUrl && isGoogleVerificationUrl(this.verificationUrl)
      ? this.verificationUrl : 'https://accounts.google.com/';
    try {
      await shell.openExternal(url);
      return { success: true };
    } catch {
      return { success: false, error: 'Could not open the Google verification page.' };
    }
  }

  private noteVerification(error: AntigravityError): void {
    this.verificationRequired = true;
    if (isGoogleVerificationUrl(error.verificationUrl)) this.verificationUrl = error.verificationUrl;
    this.lastError = error.message;
    this.emit('status-changed', this.getStatus());
  }

  private clearVerification(): void {
    if (!this.verificationRequired) return;
    this.verificationRequired = false;
    this.verificationUrl = null;
    if (this.lastError === ANTIGRAVITY_VERIFY_MESSAGE) this.lastError = undefined;
    this.emit('status-changed', this.getStatus());
  }

  public cancelLogin(): boolean {
    if (!this.activeLogin) return false;
    this.generation += 1;
    const active = this.activeLogin;
    active.controller.abort();
    active.server.close(new AntigravityError('cancelled', 'Google sign-in cancelled.'));
    this.activeLogin = null;
    this.lastError = 'Google sign-in cancelled.';
    this.emit('status-changed', this.getStatus());
    return true;
  }

  public async startLogin(): Promise<AntigravityOAuthTokens> {
    if (this.activeLogin) throw new AntigravityError('callback', 'Google sign-in is already in progress.');
    const generation = ++this.generation;
    this.signedOut = false;
    this.verificationRequired = false;
    this.verificationUrl = null;
    const pkce = generateAntigravityPkce();
    const server = startCallbackServer(pkce.state);
    const controller = new AbortController();
    const active = { generation, server, controller };
    this.activeLogin = active;
    this.lastError = undefined;
    this.emit('status-changed', this.getStatus());
    let timeout: ReturnType<typeof setTimeout> | null = null;
    try {
      try {
        await server.portReady;
      } catch (error) {
        if ((error as any)?.code === 'EADDRINUSE') {
          throw new AntigravityError('callback', 'Google sign-in callback port is busy. Close the other sign-in window and try again.');
        }
        throw error;
      }
      this.assertGeneration(generation);
      await shell.openExternal(buildAntigravityAuthorizationUrl(pkce)).catch(() => {
        throw new AntigravityError('browser', 'Could not open the Google sign-in page.');
      });
      const callback = await new Promise<{ code?: string; state?: string; error?: string }>((resolve, reject) => {
        timeout = setTimeout(() => reject(new AntigravityError('callback', 'Google sign-in timed out.')), 5 * 60_000);
        server.callback.then(resolve, reject);
      });
      this.assertGeneration(generation);
      if (callback.error) throw new AntigravityError('callback', 'Google sign-in was denied.');
      if (callback.state !== pkce.state) throw new AntigravityError('callback', 'Google sign-in state did not match. Start again.');
      if (!callback.code?.trim()) throw new AntigravityError('callback', 'Google returned no authorization code.');

      const exchanged = await this.exchangeCode(callback.code, pkce.verifier, controller.signal);
      this.assertGeneration(generation);
      let projectId: string;
      try {
        projectId = await discoverProject(exchanged.accessToken, controller.signal);
      } catch (error) {
        this.assertGeneration(generation);
        controller.signal.throwIfAborted();
        // ONLY the no-project outcome. A transient Google 500, a 429, a 401 or an
        // invalid-JSON body during sign-in are all 'setup' too, and adopting the
        // shared project for those pinned a user who owns a perfectly good Code
        // Assist project to it forever.
        if (!(error instanceof AntigravityError) || error.code !== 'setup_no_project') throw error;
        // Voice-app keeps its configured project when optional discovery fails.
        // Validate that project's model access before adopting the new session.
        const response = await fetchWithDnsRetry(`${ANTIGRAVITY_DAILY_ENDPOINT}/v1internal:fetchAvailableModels`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${exchanged.accessToken}`, 'Content-Type': 'application/json', 'User-Agent': ANTIGRAVITY_USER_AGENT },
          body: JSON.stringify({ project: ANTIGRAVITY_DEFAULT_PROJECT_ID }), signal: controller.signal,
        }, 12);
        const models = parseAntigravityModels(await responseJson(response, 'models'));
        if (!models.length) throw new AntigravityError('models', 'The Voice-app project returned no available Antigravity models.');
        projectId = ANTIGRAVITY_DEFAULT_PROJECT_ID;
      }
      this.assertGeneration(generation);
      const tokens = { ...exchanged, projectId };
      if (!this.saveToStorage(tokens)) throw new AntigravityError('storage', 'Google sign-in could not be saved. Check credential storage and try again.');
      this.cachedTokens = tokens;
      this.cachedModels = null;
      this.cachedWireModels = null;
      this.lastError = undefined;
      this.scheduleRefresh();
      this.emit('status-changed', this.getStatus());
      return tokens;
    } catch (error) {
      const normalized = this.normalizeError(error, 'Google sign-in failed.');
      if (generation === this.generation) {
        this.lastError = normalized.message;
        this.emit('status-changed', this.getStatus());
      }
      throw normalized;
    } finally {
      if (timeout) clearTimeout(timeout);
      controller.abort();
      server.close();
      if (this.activeLogin === active) this.activeLogin = null;
      this.emit('status-changed', this.getStatus());
    }
  }

  public signOut(): { success: boolean; error?: string } {
    // Commit the durable change first. A failed disconnect must not appear to
    // succeed in memory and then silently reconnect from retained tokens on restart.
    if (!this.clearStorage()) {
      this.lastError = 'Disconnect failed: Google credentials could not be cleared. Try disconnecting again.';
      this.emit('status-changed', this.getStatus());
      return { success: false, error: this.lastError };
    }
    this.generation += 1;
    this.signedOut = true;
    this.stopRefreshTimer();
    this.refreshController?.abort();
    this.refreshController = null;
    this.activeLogin?.controller.abort();
    this.activeLogin?.server.close(new AntigravityError('cancelled', 'Google sign-in cancelled.'));
    this.activeLogin = null;
    for (const controller of this.requestControllers) controller.abort();
    this.requestControllers.clear();
    this.cachedTokens = null;
    this.cachedModels = null;
    this.cachedWireModels = null;
    this.lastError = undefined;
    this.verificationRequired = false;
    this.verificationUrl = null;
    this.emit('models-changed', []);
    this.emit('status-changed', this.getStatus());
    return { success: true };
  }

  public async getAccessToken(): Promise<string | null> {
    if (this.signedOut) return null;
    const tokens = this.cachedTokens || this.loadFromStorage();
    if (!tokens?.refreshToken) return null;
    if (tokens.accessToken && tokens.expiresAt - Date.now() > ANTIGRAVITY_REFRESH_LEAD_MS) return tokens.accessToken;
    return (await this.refreshTokens())?.accessToken || null;
  }

  public async refreshTokens(): Promise<AntigravityOAuthTokens | null> {
    if (this.refreshInFlight) return this.refreshInFlight;
    if (this.signedOut) return null;
    const generation = this.generation;
    const controller = new AbortController();
    this.refreshController = controller;
    const run = (async () => {
      const previous = this.signedOut ? null : (this.cachedTokens || this.loadFromStorage());
      if (!previous?.refreshToken) return null;
      let response: Response;
      try {
        response = await fetchWithDnsRetry(ANTIGRAVITY_TOKEN_URL, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json', 'User-Agent': GOOGLE_API_USER_AGENT },
          body: new URLSearchParams({
            client_id: ANTIGRAVITY_CLIENT_ID,
            client_secret: ANTIGRAVITY_CLIENT_SECRET,
            refresh_token: previous.refreshToken.trim(),
            grant_type: 'refresh_token',
          }).toString(),
          signal: controller.signal,
        }, 4);
      } catch (error) {
        throw this.normalizeError(error, 'Google token refresh failed.');
      }
      let bundle: any;
      try { bundle = await responseJson(response, 'token_refresh'); } catch (error) {
        if (error instanceof AntigravityError && error.code === 'auth_revoked' && generation === this.generation) {
          this.markSignedOut(error.message);
        }
        throw error;
      }
      if (generation !== this.generation) throw new AntigravityError('cancelled', 'Google request cancelled.');
      if (typeof bundle?.access_token !== 'string' || !bundle.access_token) {
        throw new AntigravityError('token_refresh', 'Google token refresh returned no access token.');
      }
      const refreshToken = typeof bundle.refresh_token === 'string' && bundle.refresh_token.trim()
        ? bundle.refresh_token.trim() : previous.refreshToken;
      const expiresIn = typeof bundle.expires_in === 'number' && Number.isFinite(bundle.expires_in)
        ? bundle.expires_in : 3600;
      if (expiresIn <= 0) throw new AntigravityError('token_refresh', 'Google returned an expired access token.');
      const next = {
        accessToken: bundle.access_token,
        refreshToken,
        expiresAt: Date.now() + expiresIn * 1000,
        projectId: previous.projectId,
      };
      if (!this.saveToStorage(next)) throw new AntigravityError('storage', 'Google token refresh could not be saved.');
      if (generation !== this.generation) throw new AntigravityError('cancelled', 'Google request cancelled.');
      this.cachedTokens = next;
      this.signedOut = false;
      this.backgroundRefreshFailures = 0;
      this.lastError = undefined;
      this.scheduleRefresh();
      this.emit('status-changed', this.getStatus());
      return next;
    })();
    let wrapped!: Promise<AntigravityOAuthTokens | null>;
    const handled = run.catch((error) => {
      const normalized = this.normalizeError(error, 'Google token refresh failed.');
      if (generation === this.generation && normalized.code !== 'cancelled') {
        this.lastError = normalized.message;
        this.emit('status-changed', this.getStatus());
      }
      throw normalized;
    });
    wrapped = handled.finally(() => {
      if (this.refreshInFlight === wrapped) this.refreshInFlight = null;
      if (this.refreshController === controller) this.refreshController = null;
    });
    this.refreshInFlight = wrapped;
    return wrapped;
  }

  private async authenticatedFetch(url: string, init: RequestInit, token: string, retries: number, timeoutMs = ANTIGRAVITY_FETCH_TIMEOUT_MS): Promise<Response> {
    const generation = this.generation;
    const send = (accessToken: string) => fetchWithDnsRetry(url, {
      ...init, headers: { 'Content-Type': 'application/json', 'User-Agent': ANTIGRAVITY_USER_AGENT,
        ...init.headers, Authorization: `Bearer ${accessToken}` },
    }, retries, timeoutMs);
    try {
      init.signal?.throwIfAborted();
      const response = await send(token);
      if (response.status !== 401) return response;
      try { await response.body?.cancel(); } catch { /* noop */ }
      this.assertGeneration(generation);
      init.signal?.throwIfAborted();
      const refreshed = await this.refreshTokens();
      this.assertGeneration(generation);
      init.signal?.throwIfAborted();
      if (!refreshed) throw new AntigravityError('auth_required', 'Sign in with Google Antigravity first.');
      return await send(refreshed.accessToken);
    } catch (error) { throw this.normalizeError(error, 'Google request failed.'); }
  }

  /**
   * The last discovered catalogue, or null if discovery has not run this
   * session. Synchronous on purpose: LLMHelper builds its fallback rungs
   * inline and cannot await, and a rung that cannot NAME a model must not be
   * seated at all — sending an arbitrary id to Antigravity would fail at the
   * wire rather than fall through to the next provider.
   */
  public getCachedModels(): AntigravityModel[] | null {
    return this.cachedModels ? this.cachedModels.map(model => ({ ...model })) : null;
  }

  public async getModels(force = false): Promise<AntigravityModel[]> {
    if (this.signedOut) throw new AntigravityError('auth_required', 'Sign in with Google Antigravity first.');
    if (!force && this.cachedModels) return this.cachedModels.map(model => ({ ...model }));
    const generation = this.generation;
    const token = await this.getAccessToken();
    this.assertGeneration(generation);
    if (!token) throw new AntigravityError('auth_required', this.lastError || 'Sign in with Google Antigravity first.');
    const projectId = this.cachedTokens?.projectId || this.loadFromStorage()?.projectId;
    if (!projectId) throw new AntigravityError('setup', 'Google account setup has no project. Sign in again.');
    const request = this.registerRequest();
    try {
      const response = await this.authenticatedFetch(`${ANTIGRAVITY_DAILY_ENDPOINT}/v1internal:fetchAvailableModels`, {
        method: 'POST', body: JSON.stringify({ project: projectId }), signal: request.signal,
      }, token, 12);
      const catalog = await responseJson(response, 'models');
      if (generation !== this.generation || this.signedOut) throw new AntigravityError('cancelled', 'Google request cancelled.');
      const { models, pickerAliases } = parseAntigravityModelList(catalog);
      this.cachedWireModels = parseAntigravityWireModelMap(catalog);
      this.cachedModels = models;
      this.emit('models-changed', models.map(model => ({ ...model })), pickerAliases);
      return models.map(model => ({ ...model }));
    } finally {
      request.dispose();
    }
  }

  public async *stream(input: AntigravityStreamInput): AsyncGenerator<string, void, unknown> {
    if (this.signedOut) throw new AntigravityError('auth_required', 'Sign in with Google Antigravity first.');
    const generation = this.generation;
    const token = await this.getAccessToken();
    this.assertGeneration(generation);
    if (!token) throw new AntigravityError('auth_required', this.lastError || 'Sign in with Google Antigravity first.');
    const projectId = this.cachedTokens?.projectId || this.loadFromStorage()?.projectId || '';
    // On the first turn after restart, load the catalogue so a saved effort
    // pick can resolve to its grouped ID or a legacy routing alias.
    if (!this.cachedWireModels && EFFORT_SUFFIX.test(input.model)) {
      await this.getModels().catch(() => {
        if (generation === this.generation) this.cachedWireModels ??= new Map();
      });
      this.assertGeneration(generation);
    }
    const payload = buildAntigravityRequestPayload({
      ...input,
      projectId,
      wireAliases: this.cachedWireModels ?? undefined,
    });
    const request = this.registerRequest(input.signal);
    let streamTimedOut = false;
    let streamDeadline: ReturnType<typeof setTimeout> | undefined;
    const waitForMore = () => {
      clearTimeout(streamDeadline);
      streamDeadline = setTimeout(() => { streamTimedOut = true; request.abort(); }, ANTIGRAVITY_STREAM_SILENCE_MS);
      (streamDeadline as any).unref?.();
    };
    waitForMore();
    let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
    try {
      const response = await this.authenticatedFetch(ANTIGRAVITY_STREAM_URL, {
        method: 'POST', headers: { Accept: 'text/event-stream', 'x-request-source': 'local' },
        body: JSON.stringify(payload), signal: request.signal,
      }, token, 4, ANTIGRAVITY_STREAM_TIMEOUT_MS);
      if (!response.ok) {
        const status = response.status;
        const verification = status === 403 ? parseAntigravityVerification(await response.text().catch(() => '')) : null;
        if (verification) throw new AntigravityError('verification_required', ANTIGRAVITY_VERIFY_MESSAGE, status, verification.url);
        const message = status === 401
          ? 'Google access was rejected. Refresh the session or sign in again.'
          : status === 403
            ? 'This Google account is not permitted to use Antigravity.'
          : status === 429
            ? 'Google quota is exhausted or temporarily limited. Try again later.'
            : `Google request failed (HTTP ${status}).`;
        const error = new AntigravityError('request', message, status);
        throw error;
      }
      if (!response.body) throw new AntigravityError('response', 'Google returned an empty response.');

      // The Voice-app reference also accepts a single JSON Code Assist response.
      if (response.headers.get('content-type')?.includes('application/json')) {
        const text = parseAntigravityEvent(await response.text());
        this.assertGeneration(generation);
        if (!text) throw new AntigravityError('response', 'Google returned no answer.');
        this.clearVerification();
        yield text;
        return;
      }

      reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let emitted = false;
      streamLoop: while (true) {
        const item = await reader.read();
        waitForMore();
        this.assertGeneration(generation);
        if (request.signal.aborted) throw new AntigravityError('cancelled', 'Google request cancelled.');
        buffer += item.done ? decoder.decode() : decoder.decode(item.value, { stream: true });
        const parsed = parseAntigravitySse(buffer, item.done);
        buffer = parsed.remainder;
        for (const data of parsed.events) {
          if (data === '[DONE]') break streamLoop;
          const text = parseAntigravityEvent(data);
          if (text) { emitted = true; yield text; }
        }
        if (item.done) break;
      }
      if (generation !== this.generation || this.signedOut) throw new AntigravityError('cancelled', 'Google request cancelled.');
      if (!emitted) throw new AntigravityError('response', 'Google returned no answer.');
      this.clearVerification();
    } catch (error) {
      if (error instanceof AntigravityError && error.code === 'auth_revoked') throw error;
      if (error instanceof AntigravityError && error.code === 'verification_required') {
        this.noteVerification(error);
        throw error;
      }
      if (input.signal?.aborted || (request.signal.aborted && !streamTimedOut && this.generation !== generation)) {
        throw new AntigravityError('cancelled', 'Google request cancelled.');
      }
      if (streamTimedOut || (error as { name?: string } | null)?.name === 'TimeoutError') throw new AntigravityError('request', 'Google request timed out.');
      throw this.normalizeError(error, 'Google returned malformed streaming data.');
    } finally {
      try { await reader?.cancel(); } catch { /* noop */ }
      try { reader?.releaseLock(); } catch { /* noop */ }
      clearTimeout(streamDeadline);
      request.dispose();
    }
  }

  private assertGeneration(generation: number): void {
    if (generation !== this.generation) throw new AntigravityError('cancelled', 'Google request cancelled.');
  }

  private normalizeError(error: unknown, fallback: string): AntigravityError {
    if (error instanceof AntigravityError) return error;
    if ((error as any)?.name === 'AbortError') return new AntigravityError('cancelled', 'Google request cancelled.');
    return new AntigravityError('request', fallback);
  }

  private registerRequest(externalSignal?: AbortSignal): {
    signal: AbortSignal;
    abort: () => void;
    dispose: () => void;
  } {
    const controller = new AbortController();
    const forwardAbort = () => controller.abort();
    if (externalSignal?.aborted) controller.abort();
    else externalSignal?.addEventListener('abort', forwardAbort, { once: true });
    this.requestControllers.add(controller);
    return {
      signal: controller.signal,
      abort: () => controller.abort(),
      dispose: () => {
        externalSignal?.removeEventListener('abort', forwardAbort);
        this.requestControllers.delete(controller);
      },
    };
  }

  private markSignedOut(message: string): void {
    this.generation += 1;
    this.signedOut = true;
    this.verificationRequired = false;
    this.verificationUrl = null;
    this.cachedTokens = null;
    this.cachedModels = null;
    this.cachedWireModels = null;
    this.stopRefreshTimer();
    for (const controller of this.requestControllers) controller.abort();
    this.lastError = message;
    this.clearStorage();
    this.emit('models-changed', []);
    this.emit('status-changed', this.getStatus());
  }

  private getCredentialsManager(): CredentialsManager {
    // CredentialsManager reads app.getPath at module load; LLMHelper is also
    // imported outside Electron, so defer that side effect until storage is used.
    return (require('./CredentialsManager') as typeof import('./CredentialsManager')).CredentialsManager.getInstance();
  }

  private loadFromStorage(): AntigravityOAuthTokens | null {
    return this.getCredentialsManager().getAntigravityOAuthTokens();
  }

  private saveToStorage(tokens: AntigravityOAuthTokens): boolean {
    return this.getCredentialsManager().setAntigravityOAuthTokens(tokens);
  }

  private clearStorage(): boolean {
    return this.getCredentialsManager().clearAntigravityOAuthTokens();
  }

  private scheduleRefresh(retryDelay?: number): void {
    this.stopRefreshTimer();
    const tokens = this.signedOut ? null : (this.cachedTokens || this.loadFromStorage());
    if (!tokens) return;
    const delay = retryDelay ?? Math.max(1_000, tokens.expiresAt - Date.now() - ANTIGRAVITY_REFRESH_LEAD_MS);
    this.refreshTimer = setTimeout(() => {
      this.refreshTimer = null;
      this.refreshTokens().catch(() => {
        // A temporary outage should get a few bounded retries, while a revoked
        // account is already cleared by refreshTokens(). Never create a hot loop.
        if (!this.signedOut && this.cachedTokens && this.backgroundRefreshFailures < 3) {
          this.backgroundRefreshFailures += 1;
          this.scheduleRefresh(Math.min(30_000 * (2 ** (this.backgroundRefreshFailures - 1)), 120_000));
        }
      });
    }, delay);
    (this.refreshTimer as any).unref?.();
  }

  private stopRefreshTimer(): void {
    if (this.refreshTimer) clearTimeout(this.refreshTimer);
    this.refreshTimer = null;
  }

  private async exchangeCode(code: string, verifier: string, signal: AbortSignal): Promise<Omit<AntigravityOAuthTokens, 'projectId'>> {
    let response: Response;
    try {
      response = await fetchWithDnsRetry(ANTIGRAVITY_TOKEN_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json', 'User-Agent': GOOGLE_API_USER_AGENT },
        body: new URLSearchParams({
          client_id: ANTIGRAVITY_CLIENT_ID,
          client_secret: ANTIGRAVITY_CLIENT_SECRET,
          code,
          grant_type: 'authorization_code',
          redirect_uri: ANTIGRAVITY_REDIRECT_URI,
          code_verifier: verifier,
        }).toString(),
        signal,
      }, 4);
    } catch (error) { throw this.normalizeError(error, 'Google token exchange failed.'); }
    const bundle = await responseJson(response, 'token_exchange');
    if (typeof bundle?.access_token !== 'string' || !bundle.access_token) {
      throw new AntigravityError('token_exchange', 'Google token exchange returned no access token.');
    }
    if (typeof bundle.refresh_token !== 'string' || !bundle.refresh_token.trim()) {
      throw new AntigravityError('token_exchange', 'Google did not return a refresh token. Sign in again.');
    }
    const expiresIn = typeof bundle.expires_in === 'number' && Number.isFinite(bundle.expires_in)
      ? bundle.expires_in : 3600;
    if (expiresIn <= 0) throw new AntigravityError('token_exchange', 'Google returned an expired access token.');
    return {
      accessToken: bundle.access_token,
      refreshToken: bundle.refresh_token.trim(),
      expiresAt: Date.now() + expiresIn * 1000,
    };
  }
}

let cleanupAntigravityLifecycle: (() => void) | undefined;

export function initializeAntigravityLifecycle(
  app: EventEmitter,
  onStatus: (status: AntigravityStatus) => void,
  onModels: (models: AntigravityModel[], pickerAliases?: ReadonlyMap<string, string>) => void,
): void {
  const service = AntigravityService.getInstance();
  cleanupAntigravityLifecycle?.();
  service.initialize();
  const onQuit = () => service.dispose();
  app.once('before-quit', onQuit);
  service.on('status-changed', onStatus);
  service.on('models-changed', onModels);
  cleanupAntigravityLifecycle = () => {
    app.off('before-quit', onQuit);
    service.off('status-changed', onStatus);
    service.off('models-changed', onModels);
  };
}
