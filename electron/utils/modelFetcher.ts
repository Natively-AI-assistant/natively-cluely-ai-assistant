/**
 * modelFetcher.ts - Dynamic Model Discovery
 * Fetches available models from AI provider APIs
 */

import axios from 'axios';
import { DEEPSEEK_DEFAULT_MODEL, DEEPSEEK_PRO_MODEL, isDeepseekModelId } from '../llm/deepseekModels';
import { isOpenAiModelId } from '../llm/openaiModels';
import { AGENTROUTER_MODELS_URL, agentRouterCatalogue, agentRouterHttpHeaders } from '../llm/agentRouter';
import { getVisionCapabilityStore } from '../llm/visionCapabilityStore';
import { parseOpenRouterVision } from '../llm/providerVisionData';
import {
    OPENCODE_GO_MODELS_URL,
    OPENCODE_MODELS_URL,
} from '../llm/opencode/constants';
import {
    isFreeOpencodeModel,
    mergeOpencodeCatalogues,
    opencodeDisplayName,
    opencodeOfferedIds,
    parseOpencodeCatalogue,
} from '../llm/opencode/catalog';
import type { OpencodeGoAccess, OpencodeModelMeta } from '../llm/opencode/types';
import { probeOpencodeGoAccess } from '../llm/opencode/probe';

export interface ProviderModel {
    id: string;
    label: string;
}

type Provider = 'gemini' | 'groq' | 'openai' | 'claude' | 'deepseek' | 'nvidia_nim' | 'openrouter' | 'fluxion' | 'agentrouter' | 'opencode' | 'opendesign';

/**
 * Fetch available models from a provider's API.
 * Returns a filtered, sorted array of { id, label } objects.
 */
export async function fetchProviderModels(
    provider: Provider,
    apiKey: string
): Promise<ProviderModel[]> {
    switch (provider) {
        case 'openai':
            return fetchOpenAIModels(apiKey);
        case 'groq':
            return fetchGroqModels(apiKey);
        case 'claude':
            return fetchAnthropicModels(apiKey);
        case 'gemini':
            return fetchGeminiModels(apiKey);
        case 'deepseek':
            return fetchDeepSeekModels(apiKey);
        case 'nvidia_nim':
            return fetchNvidiaNimModels(apiKey);
        case 'openrouter':
            return fetchOpenRouterModels(apiKey);
        case 'fluxion':
            return fetchFluxionModels(apiKey);
        case 'agentrouter':
            return fetchAgentRouterModels(apiKey);
        case 'opencode':
            return (await fetchOpencodeCatalogue(apiKey)).models;
        case 'opendesign':
            return fetchOpenDesignModels(apiKey);
        default:
            throw new Error(`Unknown provider: ${provider}`);
    }
}

/**
 * OpenRouter's catalogue — the authoritative list for an account, and the reason
 * OpenRouter is an opt-in provider (isOptInModelProvider in modelUtils.ts): the
 * endpoint answered with 444 models on 2026-09-17.
 *
 * Unauthenticated on OpenRouter's side — GET /models is public — but the key is
 * still sent, because this is reached from "Refresh" on a card whose key the
 * user just saved and an eventual per-account catalogue should Just Work.
 *
 * `:batch` ids are dropped. They are not distinct models: every one is a
 * duplicate of the base id exposed on OpenRouter's asynchronous batch endpoint
 * (`anthropic/claude-sonnet-5:batch` carries the same description as
 * `anthropic/claude-sonnet-5`), and Natively only ever issues streaming or
 * blocking chat calls. Keeping them would have put 74 look-alike rows in the
 * picker, each one a way to pick a model that cannot answer this app.
 * `:free` variants are NOT dropped — those are real, callable routes.
 *
 * The label is OpenRouter's own `name` ("Anthropic: Claude Sonnet 5"), not the
 * raw id: unlike NVIDIA's catalogue this one ships display names, and a
 * vendor-prefixed name is what makes a 400-row list scannable.
 */
async function fetchOpenRouterModels(apiKey: string): Promise<ProviderModel[]> {
    const response = await axios.get('https://openrouter.ai/api/v1/models', {
        headers: { Authorization: `Bearer ${apiKey}` }, timeout: 15000,
    });
    // The same response says which models read images (2026-10-01): Refresh in
    // Settings updates the saved answers too.
    const vision = parseOpenRouterVision(response.data);
    if (vision.size > 0) getVisionCapabilityStore().replaceProviderAnswers('openrouter', '', vision);
    return (response.data?.data || [])
        .filter((m: any) => m?.id && !String(m.id).endsWith(':batch'))
        // `openrouter/` is Natively's own routing prefix and is NOT optional:
        // OpenRouter ids are vendor-namespaced (`openai/gpt-oss-120b`), which
        // collides head-on with Groq's catalogue and with providerFamily()'s
        // `includes('openai')` catch-all in ipcHandlers.ts. Without the prefix
        // an OpenRouter model would be billed to the wrong provider's key.
        .map((m: any) => ({ id: `openrouter/${m.id}`, label: m.name || m.id }))
        .sort((a: ProviderModel, b: ProviderModel) => a.label.localeCompare(b.label));
}

/**
 * Fluxion AI's catalogue. GET /v1/models is UNDOCUMENTED — the published docs
 * tell users to copy model names out of the console's Model Marketplace by hand
 * — but it exists and is group-scoped, which is what makes it the right source:
 * it returns the models THIS key can actually reach, so the picker cannot offer
 * one that answers `model_not_found`.
 *
 * Group scoping CONFIRMED on two keys: a Claude-group key saw exactly its own
 * 11 models of the 36 in the public catalogue (2026-09-18), and a GLM-group key
 * saw exactly 1 (2026-09-19). Out-of-group ids are a clean HTTP 404
 * `model_not_found` on both. That is why Fluxion is not an opt-in provider — a
 * fetched catalogue contains no unreachable rows.
 *
 * Non-chat ids are dropped. Fluxion's image models answer on
 * /v1/images/generations, NOT chat/completions (its Help Center §5 says so
 * explicitly and warns that channel monitoring only probes text endpoints), so
 * leaving them in would put rows in the picker that cannot answer this app.
 * `codex-auto-review` is an internal review route, not a chat model.
 *
 * The `fluxion/` prefix is NOT optional and NOT cosmetic. Fluxion resells the
 * real vendors, so its ids are byte-identical to Natively's own defaults —
 * `claude-sonnet-4-6` and `gpt-5.4` are literally this app's fallback-ladder
 * entries. Unprefixed, providerFamily() would classify a Fluxion model as
 * Anthropic/OpenAI/Gemini and the request would be billed to the user's own
 * key for that vendor, succeed, and look completely normal.
 */
const FLUXION_NON_CHAT_MODEL_IDS = new Set([
    'gpt-image-2',
    'nano-banana-2',
    'grok-imagine',
    'codex-auto-review',
]);

async function fetchFluxionModels(apiKey: string): Promise<ProviderModel[]> {
    const response = await axios.get('https://fluxionai.world/v1/models', {
        headers: { Authorization: `Bearer ${apiKey}` }, timeout: 15000,
    });
    return (response.data?.data || [])
        .filter((m: any) => m?.id && !FLUXION_NON_CHAT_MODEL_IDS.has(String(m.id)))
        .map((m: any) => ({ id: `fluxion/${m.id}`, label: String(m.id) }))
        .sort((a: ProviderModel, b: ProviderModel) => a.label.localeCompare(b.label));
}

/**
 * OpenDesign Go's catalogue: OpenAI-compatible GET /v1/models carrying
 * `architecture.input_modalities` and `architecture.output_modalities`.
 * Models that do not output text (e.g. video generation models) are excluded
 * from the chat picker, and vision capabilities are stored for the vision
 * resolver. The `opendesign/` routing prefix isolates bare upstream ids from
 * direct vendor keys.
 */
async function fetchOpenDesignModels(apiKey: string): Promise<ProviderModel[]> {
    const response = await axios.get('https://amr-link.open-design.ai/v1/models', {
        headers: { Authorization: `Bearer ${apiKey}` }, timeout: 15000,
    });
    const vision = parseOpenRouterVision(response.data);
    if (vision.size > 0) getVisionCapabilityStore().replaceProviderAnswers('opendesign', '', vision);
    return (response.data?.data || [])
        .filter((m: any) => {
            if (!m?.id || m.enabled === false) return false;
            const out = m?.architecture?.output_modalities;
            if (Array.isArray(out) && !out.includes('text')) return false;
            return true;
        })
        .map((m: any) => ({ id: `opendesign/${m.id}`, label: String(m.id) }))
        .sort((a: ProviderModel, b: ProviderModel) => a.label.localeCompare(b.label));
}

/**
 * AgentRouter's catalogue: GET /v1/models, key-scoped (401 `无效的令牌` on a
 * bad key), carrying `supported_endpoint_types` per model. Returned 4 ids on
 * 2026-09-30 (claude-opus-4-8, claude-opus-5, deepseek-v4-flash, gpt-6-astra)
 * and a different 3 on 2026-10-28 (gpt-5.6-sol, gpt-6-astra, gpt-6.1-sol), the
 * first three of the old list by then answering 503 "no available channel".
 * So this list, not the docs or the presets, is the source: the pickers show
 * it in place of the presets (LIVE_CATALOGUE_PROVIDERS) and the default repair
 * follows it (pickAgentRouterModel).
 *
 * Needs the client-identity header like every AgentRouter route (see
 * AGENTROUTER_CLIENT_HEADERS); without it this is a 401
 * `unauthorized_client_error` whatever the key.
 *
 * The `agentrouter/` prefix is load-bearing for Fluxion's reason: these are
 * the vendors' own ids, so unprefixed they would be classified — and billed —
 * as the user's own Anthropic/OpenAI/DeepSeek models.
 *
 * The ORDER is load-bearing (unrationed default first) — see
 * agentRouterCatalogue for why.
 */
async function fetchAgentRouterModels(apiKey: string): Promise<ProviderModel[]> {
    const response = await axios.get(AGENTROUTER_MODELS_URL, {
        headers: agentRouterHttpHeaders(apiKey), timeout: 15000,
    });
    return agentRouterCatalogue((response.data?.data || []).map((m: any) => m?.id));
}

/**
 * Which wire protocol does THIS Fluxion key's group accept?
 *
 * Replaces a manual toggle the user had to get right from information they did
 * not have: the group is a property of the key, the console does not surface it
 * in the key string, and picking wrong produced a 403 that reads like a dead
 * key. Probing is deterministic, so there is nothing to guess.
 *
 * Measured rule (two real keys, 2026-09-19): `/v1/chat/completions` is
 * UNIVERSAL — a Claude-group key and a GLM-group key both answered 200 — while
 * `/v1/messages` is the restricted one (Claude group 200, GLM group 403
 * "This group does not allow /v1/messages dispatch"). So the OpenAI endpoint is
 * tried FIRST and the common case costs exactly one probe.
 *
 * The probes send `max_tokens: 1`, and a permission refusal is rejected BEFORE
 * forwarding (Fluxion's own terms: no model-usage fee for a platform rejection),
 * so the cost of a detection is at most one 1-token completion.
 */
export async function detectFluxionProtocol(apiKey: string): Promise<'openai' | 'anthropic'> {
    // `stream: true` is NOT incidental. Measured 2026-09-19: Fluxion's
    // NON-streaming /v1/chat/completions hangs on the GLM group (1 of 5 requests
    // completed; the rest were still open at 45s) while the streaming endpoint
    // answered 5/5 in ~4s. A non-streaming probe therefore burned its full
    // timeout on exactly the group it was meant to identify, turning a key save
    // into a 21s stall. Streaming also surfaces the accept/refuse decision in
    // the response STATUS, which is all this needs.
    const probeBody = (model: string) => ({
        model, max_tokens: 1, stream: true, messages: [{ role: 'user', content: 'hi' }],
    });
    let model = '';
    try {
        const models = await fetchFluxionModels(apiKey);
        // Already `fluxion/`-prefixed and already filtered of non-chat ids.
        model = (models[0]?.id || '').replace(/^fluxion\//, '');
    } catch { /* fall through to the default below */ }
    // No reachable model means no probe is possible — not that a protocol failed.
    if (!model) return 'openai';

    // `responseType: 'stream'` resolves as soon as the RESPONSE HEADERS arrive,
    // which is the whole answer here: an accepted protocol is a 200 and a
    // refused one is a 403, and both are known before a single token is
    // generated. Waiting for the body instead meant paying the model's full TTFT
    // per probe — ~5s on the GLM group — for information already in the status
    // line. The stream is destroyed immediately, so nothing is generated and
    // nothing is billed.
    const probe = async (url: string, headers: Record<string, string>) => {
        const res = await axios.post(url, probeBody(model), {
            headers, timeout: 12000, responseType: 'stream',
        });
        try { (res.data as any)?.destroy?.(); } catch { /* already closed */ }
    };

    try {
        await probe('https://fluxionai.world/v1/chat/completions', { Authorization: `Bearer ${apiKey}` });
        return 'openai';
    } catch { /* fall through and try the Anthropic endpoint */ }

    try {
        await probe('https://fluxionai.world/v1/messages', { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' });
        return 'anthropic';
    } catch { /* neither probe succeeded */ }

    // Both failed: the key, the plan or the network is the problem, not the
    // protocol. Return the universal one so a transient failure cannot strand
    // the user on the restricted endpoint.
    return 'openai';
}

async function fetchNvidiaNimModels(apiKey: string): Promise<ProviderModel[]> {
    const response = await axios.get('https://integrate.api.nvidia.com/v1/models', {
        headers: { Authorization: `Bearer ${apiKey}` }, timeout: 15000,
    });
    // NVIDIA's catalogue is authoritative. Keep every model returned by the
    // platform so users can choose newly published NIM models without waiting
    // for an app release. Non-chat entries may be rejected by chat/completions,
    // but they remain visible exactly as NVIDIA reports them.
    return (response.data?.data || [])
        .filter((m: any) => m?.id)
        .map((m: any) => ({ id: `nvidia_nim/${m.id}`, label: m.id }))
        .sort((a: ProviderModel, b: ProviderModel) => a.label.localeCompare(b.label));
}

// ─── OpenAI ──────────────────────────────────────────────────────────────────

export function filterOpenAIModels(models: any[]): ProviderModel[] {
    // /v1/models lists everything the key can reach, and most of it cannot
    // answer a chat completion: image, speech, transcription, search and
    // moderation models, plus the Responses-only family (`*-pro`, `*-codex`,
    // `*-deep-research`), which 400 on /chat/completions. Each one listed here
    // would sit in the picker and fail the turn it is picked for.
    const excludePatterns = [
        'embedding', 'whisper', 'tts', 'dall-e', 'realtime', 'audio', 'transcribe',
        'image', 'search', 'deep-research', 'codex', 'computer-use',
        'babbage', 'davinci', 'moderation', 'canary', 'instruct',
    ];
    const ids = new Set((models || []).map((m: any) => (m?.id || '').toLowerCase()));
    const filtered = (models || []).filter((m: any) => {
        const id = (m?.id || '').toLowerCase();
        if (!isOpenAiModelId(id)) return false;
        if (excludePatterns.some(p => id.includes(p))) return false;
        if (/-pro(?:-|$)/.test(id)) return false;
        // Floor: gpt-4o and newer. gpt-3.5 and the original gpt-4 / gpt-4-turbo
        // are still listed but superseded by everything above them.
        if (/^gpt-(?:3|4(?:-|$))/.test(id)) return false;
        // `gpt-4o-2024-11-20` is a pinned copy of `gpt-4o`; when the alias is in
        // the list the snapshot only doubles the row.
        const snapshot = id.match(/^(.*)-\d{4}-\d{2}-\d{2}$/);
        if (snapshot && ids.has(snapshot[1])) return false;
        return true;
    });

    return filtered
        .map((m: any) => ({ id: m.id, label: m.id }))
        .sort((a, b) => a.label.localeCompare(b.label));
}

async function fetchOpenAIModels(apiKey: string): Promise<ProviderModel[]> {
    const response = await axios.get('https://api.openai.com/v1/models', {
        headers: { Authorization: `Bearer ${apiKey}` },
        timeout: 15000,
    });

    return filterOpenAIModels(response.data?.data || []);
}

// ─── Groq ────────────────────────────────────────────────────────────────────

export function filterGroqModels(models: any[]): ProviderModel[] {
    const excludePatterns = [
        'whisper', 'distil', 'guard', 'tool-use',
        'vision-preview', 'tts', 'playai', 'speech', 'embedding',
    ];

    const filtered = (models || []).filter((m: any) => {
        const id = (m?.id || '').toLowerCase();
        if (!id) return false;
        return !excludePatterns.some(p => id.includes(p));
    });

    return filtered
        .map((m: any) => ({ id: m.id, label: m.id }))
        .sort((a, b) => a.label.localeCompare(b.label));
}

async function fetchGroqModels(apiKey: string): Promise<ProviderModel[]> {
    const response = await axios.get('https://api.groq.com/openai/v1/models', {
        headers: { Authorization: `Bearer ${apiKey}` },
        timeout: 15000,
    });

    return filterGroqModels(response.data?.data || []);
}

// ─── Anthropic ───────────────────────────────────────────────────────────────

/**
 * A readable label for a Claude model id — "Claude Sonnet 4.6", never
 * "claude-sonnet-4-6-20251114". Only used when /v1/models omits `display_name`;
 * Anthropic's own label is already in this shape and is preferred.
 *
 * Anthropic ids come in two shapes, and BOTH are live on /v1/models:
 *   current  claude-sonnet-4-6 / claude-opus-5 / claude-haiku-4-5-20251001
 *            → claude-<family>-<major>[-<minor>][-<date>]
 *   legacy   claude-3-5-sonnet-20241022
 *            → claude-<major>-<minor>-<family>-<date>
 *
 * THE BUG THIS REPLACES: the old catalog filter matched /claude-(\d+)-(\d+)?/,
 * which requires digits immediately after "claude-". That is the LEGACY shape
 * only, so every current-generation id — including the plain, undated
 * `claude-sonnet-4-6` — was dropped and the catalog came back empty. The
 * caller's `models.length > 0` persist guard then skipped it, and Settings fell
 * back to the single hardcoded STANDARD_CLOUD_MODELS preset with no error.
 *
 * Exported for tests.
 */
export function formatClaudeLabel(modelId: string): string {
    const id = (modelId || '').toLowerCase();
    // Drop the release-date snapshot suffix: claude-haiku-4-5-20251001 → claude-haiku-4-5
    const base = id.replace(/-\d{8}$/, '');

    const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
    // Any remaining trailing segments ("-latest") become title-cased words.
    const tag = (rest?: string) => (rest ? ' ' + rest.slice(1).split('-').map(cap).join(' ') : '');

    // Current shape. The family segment is alphabetic, so this cannot match a
    // legacy id, whose first segment is a digit.
    let m = base.match(/^claude-([a-z]+)-(\d+)(?:-(\d+))?(-.+)?$/);
    if (m) {
        return `Claude ${cap(m[1])} ${m[3] ? `${m[2]}.${m[3]}` : m[2]}${tag(m[4])}`;
    }

    // Legacy shape.
    m = base.match(/^claude-(\d+)(?:-(\d+))?-([a-z]+)(-.+)?$/);
    if (m) {
        return `Claude ${m[2] ? `${m[1]}.${m[2]}` : m[1]} ${cap(m[3])}${tag(m[4])}`;
    }

    return base.split('-').map(cap).join(' ');
}

async function fetchAnthropicModels(apiKey: string): Promise<ProviderModel[]> {
    // /v1/models is newest-first and defaults to a page size of 20 — the old
    // call passed no limit, so a key with a long model history got truncated at
    // 20 with no indication. `limit` is documented as ranging 1..1000, so one
    // page covers any real catalog; the loop is a formality that follows
    // has_more/last_id if the cap ever moves.
    const models: any[] = [];
    let afterId: string | null = null;

    for (let page = 0; page < 5; page++) {
        const url: string = afterId
            ? `https://api.anthropic.com/v1/models?limit=1000&after_id=${encodeURIComponent(afterId)}`
            : 'https://api.anthropic.com/v1/models?limit=1000';

        const response = await axios.get(url, {
            headers: {
                'x-api-key': apiKey,
                'anthropic-version': '2023-06-01',
            },
            timeout: 15000,
        });

        models.push(...(response.data?.data || []));

        if (response.data?.has_more !== true) break;
        afterId = response.data?.last_id || null;
        if (!afterId) break;
    }

    // No version filter. /v1/models already returns exactly the models this key
    // can use, and the old "Claude 3.5+" regex is what dropped the entire
    // current generation. Everything the endpoint offers is offered here.
    const claudeModels = models.filter((m: any) => (m.id || '').toLowerCase().includes('claude'));

    return pickLatestSnapshotPerModel(claudeModels).map((m: any) => ({
        id: m.id,
        // display_name is Anthropic's own label and is already date-free
        // ("Claude Sonnet 4.6"). Derive one only when the field is absent.
        label: m.display_name || formatClaudeLabel(m.id),
    }));
}

/**
 * One row per model, keeping the newest release when a model ships under
 * several dated snapshots (claude-3-5-sonnet-20240620 vs -20241022).
 *
 * Identity is the date-stripped id, NOT the label. An earlier version of this
 * deduped on `display_name`, which fails the moment two snapshots of one model
 * carry different display names — and it kept whichever came first rather than
 * comparing the dates. `created_at` is documented as an RFC 3339 datetime, so
 * compare that and fall back to the id's own YYYYMMDD suffix when it is absent.
 *
 * Note this also folds a pre-4.6 alias into its snapshot (`claude-sonnet-4-5`
 * and `claude-sonnet-4-5-20250929` share a key) — correct, since the alias is
 * documented as a pointer to the most recent snapshot for that version. The
 * dateless 4.6-generation ids are NOT aliases; each is its own model and gets
 * its own key.
 *
 * Input order is preserved (the API returns newest-first). Exported for tests.
 */
export function pickLatestSnapshotPerModel<T extends { id?: string; created_at?: string }>(
    models: T[],
): T[] {
    // Sorts lexicographically in the same order it sorts chronologically, for
    // both RFC 3339 timestamps and bare YYYYMMDD suffixes.
    const releasedAt = (m: T): string =>
        m?.created_at || (m?.id || '').match(/-(\d{8})$/)?.[1] || '';

    const bestByModel = new Map<string, T>();
    const order: string[] = [];

    for (const m of models) {
        const id = (m?.id || '').toLowerCase();
        if (!id) continue;
        const key = id.replace(/-\d{8}$/, '');

        const incumbent = bestByModel.get(key);
        if (!incumbent) {
            bestByModel.set(key, m);
            order.push(key);
            continue;
        }
        // Strictly-newer only: on a tie the incumbent wins, which preserves the
        // API's newest-first ordering as the tiebreak.
        if (releasedAt(m) > releasedAt(incumbent)) bestByModel.set(key, m);
    }

    return order.map(key => bestByModel.get(key) as T);
}

// ─── DeepSeek ────────────────────────────────────────────────────────────────

// Documented current DeepSeek models (api-docs.deepseek.com/quick_start/pricing);
// used as fallback if /models call fails or returns an unexpected shape.
// deepseek-chat / deepseek-reasoner were discontinued 2026-07-24, and
// deepseek-v4-flash was retired 2026-09-10 in favour of deepseek-flash — all
// intentionally excluded (see llm/deepseekModels.ts).
const DEEPSEEK_DEFAULT_MODELS: ProviderModel[] = [
    { id: DEEPSEEK_DEFAULT_MODEL, label: DEEPSEEK_DEFAULT_MODEL },
    { id: DEEPSEEK_PRO_MODEL, label: DEEPSEEK_PRO_MODEL },
];

async function fetchDeepSeekModels(apiKey: string): Promise<ProviderModel[]> {
    try {
        const response = await axios.get('https://api.deepseek.com/models', {
            headers: { Authorization: `Bearer ${apiKey}` },
            timeout: 15000,
        });

        const models: any[] = response.data?.data || [];
        if (!Array.isArray(models) || models.length === 0) {
            return DEEPSEEK_DEFAULT_MODELS;
        }

        const excludePatterns = [
            'embedding', 'embed', 'vision', 'image', 'audio',
            'tts', 'speech', 'whisper', 'stt',
        ];

        const filtered = models.filter((m: any) => {
            const id = (m.id || '').toLowerCase();
            if (!isDeepseekModelId(id)) return false;
            if (excludePatterns.some(p => id.includes(p))) return false;
            return true;
        });

        if (filtered.length === 0) return DEEPSEEK_DEFAULT_MODELS;

        return filtered
            .map((m: any) => ({ id: m.id, label: m.id }))
            .sort((a, b) => a.label.localeCompare(b.label));
    } catch (error: any) {
        const status = error?.response?.status;
        if (status === 401 || status === 403) {
            throw new Error('Invalid or unauthorized DeepSeek API key');
        }
        return DEEPSEEK_DEFAULT_MODELS;
    }
}

// ─── Gemini ──────────────────────────────────────────────────────────────────

export function filterGeminiModels(models: any[]): ProviderModel[] {
    const excludePatterns = ['nano', 'custom', 'computer-use', 'banana', 'tts', 'embedding', 'aqa', 'vision', 'image'];

    const filtered = (models || []).filter((m: any) => {
        const name = (m?.name || '').toLowerCase();
        const displayName = (m?.displayName || '').toLowerCase();
        const combined = name + ' ' + displayName;

        // Must support generateContent
        const supportsChat = m?.supportedGenerationMethods?.includes('generateContent');
        if (!supportsChat) return false;

        // Must NOT match any exclude patterns
        if (excludePatterns.some(p => combined.includes(p))) return false;

        // Gemini 2.5 and above (gemini-2.5-*, gemini-3-*, ...). 1.5 is retired and
        // 2.0 is the experimental and image-generation generation; both were
        // left out on purpose before this list was fetched automatically.
        return /gemini-([3-9]|2\.5)/.test(combined);
    });

    return filtered
        .map((m: any) => {
            const id = (m.name || '').replace(/^models\//, '');
            return { id, label: m.displayName || id };
        })
        .sort((a, b) => a.label.localeCompare(b.label));
}

async function fetchGeminiModels(apiKey: string): Promise<ProviderModel[]> {
    const response = await axios.get(
        `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(apiKey)}`,
        {
            timeout: 15000,
        }
    );

    return filterGeminiModels(response.data?.models || []);
}

// ── OpenCode ────────────────────────────────────────────────────────────────

export interface OpencodeCatalogueResult {
    /** Prefixed ids for the picker (`opencode/<id>`). */
    models: ProviderModel[];
    /** Unprefixed ids → routing metadata, as the catalogue reported it. */
    meta: Record<string, OpencodeModelMeta>;
    /** Unprefixed wire ids whose catalogue entry reads images. */
    vision: string[];
    /** How many free-tier ids were withheld (they answer 403 outside OpenCode). */
    freeSkipped: number;
    /**
     * Whether THIS key has OpenCode Go, from Go's usage endpoint, read beside
     * the catalogues. `unknown` when it could not be read.
     */
    goAccess: OpencodeGoAccess;
    /** False when the Go list could not be read, so `meta` has no Go routes. */
    goListRead: boolean;
}

interface OpencodeCatalogueCacheEntry {
    apiKey: string;
    at: number;
    result: OpencodeCatalogueResult;
}

/** Short-lived, keyed by credential: a save path and a card refresh usually
 *  fire back-to-back, and this is two GETs each time without it. */
let opencodeCatalogueCache: OpencodeCatalogueCacheEntry | null = null;
const OPENCODE_CATALOGUE_CACHE_MS = 15_000;

/** Test seam: a cached catalogue must never leak between cases. */
export function __resetOpencodeCatalogueCache(): void {
    opencodeCatalogueCache = null;
}

/**
 * Where the fetcher reads the saved key's Go access when the usage endpoint
 * could not be read this time, so every list it returns (including the
 * background LiveModelCatalogService refresh) still hides Go-only models from
 * a key known to lack Go. Installed by ipcHandlers; this module stays free of
 * Electron.
 */
let opencodeGoAccessReader: () => OpencodeGoAccess = () => 'unknown';
export function setOpencodeGoAccessReader(reader: () => OpencodeGoAccess): void {
    opencodeGoAccessReader = reader;
}

/** The picker list for this key: Go-only models dropped once Go is known absent. */
function offeredOpencodeModels(result: OpencodeCatalogueResult, goAccess: OpencodeGoAccess): OpencodeCatalogueResult {
    if (goAccess !== 'no') return result;
    const offered = new Set(opencodeOfferedIds(result.meta, goAccess).map((id) => `opencode/${id}`));
    return { ...result, models: result.models.filter((m) => offered.has(m.id)) };
}

function countFreeModels(payload: unknown): number {
    const raw: unknown = Array.isArray(payload)
        ? payload
        : (payload as { data?: unknown } | null)?.data;
    if (!Array.isArray(raw)) return 0;
    return raw.filter((m: any) => typeof m?.id === 'string' && isFreeOpencodeModel(m.id)).length;
}

/**
 * Read BOTH OpenCode catalogues and merge them.
 *
 * The paid list is required: a failure there is a real failure and propagates
 * to the caller (the IPC layer sanitises it into a user-facing message). The
 * Go list is optional, so a failure is ignored rather than blocking the
 * provider. It is also PUBLIC (200 with no key, checked live 2026-11-25), so
 * reading it proves nothing about the key: the merge keeps Go as a separate
 * route, and LLMHelper learns from real requests whether this key may use it.
 *
 * Writes nothing to credentials: the caller applies the routing metadata
 * (ipcHandlers' applyOpencodeCatalogue, the one writer). Like
 * fetchOpenRouterModels it DOES publish the per-model vision answers to the
 * vision store, because those are facts about models, not about a key.
 */
export async function fetchOpencodeCatalogue(
    apiKey: string,
    opts: {
        goAccess?: OpencodeGoAccess;
        /** Test seams: the catalogue GET and the usage-probe fetch. */
        getImpl?: (url: string, config: { headers: Record<string, string>; timeout: number }) => Promise<{ data: unknown }>;
        fetchImpl?: typeof fetch;
    } = {},
): Promise<OpencodeCatalogueResult> {
    const key = (apiKey || '').trim();
    // The list is filtered with THIS key's own answer when the usage endpoint
    // gave one; the saved answer (or the caller's) only stands in for it.
    const accessFor = (result: OpencodeCatalogueResult): OpencodeGoAccess => {
        if (result.goAccess !== 'unknown') return result.goAccess;
        if (opts.goAccess) return opts.goAccess;
        try { return opencodeGoAccessReader(); } catch { return 'unknown'; }
    };
    if (opencodeCatalogueCache && opencodeCatalogueCache.apiKey === key
        && Date.now() - opencodeCatalogueCache.at < OPENCODE_CATALOGUE_CACHE_MS) {
        const cached = opencodeCatalogueCache.result;
        return offeredOpencodeModels(cached, accessFor(cached));
    }

    const headers = { Authorization: `Bearer ${key}` };
    // Both reads at once. A dead main key still fails the whole call — the main
    // read is awaited as-is, and the Go read can only ever resolve to null — so
    // a Go read that happened to succeed cannot mask it.
    const get = opts.getImpl || ((url: string, config: { headers: Record<string, string>; timeout: number }) => axios.get(url, config));
    const [mainResponse, goResponse, probedGo] = await Promise.all([
        get(OPENCODE_MODELS_URL, { headers, timeout: 15000 }),
        get(OPENCODE_GO_MODELS_URL, { headers, timeout: 15000 }).catch(() => null),
        probeOpencodeGoAccess(key, { timeoutMs: 8000, fetchImpl: opts.fetchImpl }).catch(() => 'unknown' as OpencodeGoAccess),
    ]);

    const main = parseOpencodeCatalogue(mainResponse.data);
    const go = goResponse ? parseOpencodeCatalogue(goResponse.data, { go: true }) : {};
    const meta = mergeOpencodeCatalogues(main, go);

    const models: ProviderModel[] = Object.entries(meta)
        .map(([id, m]) => ({
            id: `opencode/${id}`,
            label: m.name || opencodeDisplayName(id),
        }))
        .sort((a, b) => a.label.localeCompare(b.label));

    const result: OpencodeCatalogueResult = {
        models,
        meta,
        vision: Object.entries(meta).filter(([, m]) => m.vision === true).map(([id]) => id),
        freeSkipped: countFreeModels(mainResponse.data) + (goResponse ? countFreeModels(goResponse.data) : 0),
        goAccess: probedGo,
        goListRead: !!goResponse,
    };

    // Publish the per-model answer where the vision resolver reads it. Without
    // this the catalogue's "no" never reaches `gatewaySeatReadsImages`, which
    // falls back to the NAME table — and absence from that table is "unknown",
    // not "no". A text-only GLM would then be seated for a screenshot and
    // answer it HTTP 200 without having seen the image.
    //
    // Both directions are recorded (true AND false): the store is a replace, so
    // a model the catalogue marks text-only is refused rather than merely not
    // claimed.
    try {
        if (Object.keys(meta).length > 0) {
            const answers = new Map<string, boolean>();
            for (const [id, m] of Object.entries(meta)) answers.set(id, m.vision === true);
            getVisionCapabilityStore().replaceProviderAnswers('opencode', '', answers);
        }
    } catch (e: any) {
        console.warn('[modelFetcher] could not publish OpenCode vision answers:', e?.message);
    }

    // Cached whole: the routing metadata keeps Go-only entries either way, and
    // only the picker list depends on the key's Go access.
    opencodeCatalogueCache = { apiKey: key, at: Date.now(), result };
    return offeredOpencodeModels(result, accessFor(result));
}
