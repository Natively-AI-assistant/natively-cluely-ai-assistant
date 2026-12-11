export const STANDARD_CLOUD_MODELS: Record<string, {
    hasKeyCheck: (creds: any) => boolean;
    ids: string[];
    names: string[];
    descs: string[];
    pmKey: 'geminiPreferredModel' | 'openaiPreferredModel' | 'claudePreferredModel' | 'groqPreferredModel' | 'deepseekPreferredModel' | 'nvidia_nimPreferredModel' | 'openrouterPreferredModel' | 'fluxionPreferredModel' | 'agentrouterPreferredModel' | 'opencodePreferredModel' | 'opendesignPreferredModel';
}> = {
    gemini: {
        hasKeyCheck: (creds) => !!creds?.hasGeminiKey,
        // ids and names are zipped positionally by the picker — they must be
        // bumped together or a row shows one model's label and selects another.
        ids: ['gemini-3.8-flash', 'gemini-3.1-flash-lite', 'gemini-3.1-pro-preview'],
        names: ['Gemini 3.8 Flash', 'Gemini 3.1 Flash Lite', 'Gemini 3.1 Pro'],
        descs: ['Fastest • Multimodal', 'Reasoning • High Quality'],
        pmKey: 'geminiPreferredModel'
    },
    openai: {
        hasKeyCheck: (creds) => !!creds?.hasOpenaiKey,
        ids: ['gpt-5.4'],
        names: ['GPT 5.4'],
        descs: ['OpenAI'],
        pmKey: 'openaiPreferredModel'
    },
    claude: {
        hasKeyCheck: (creds) => !!creds?.hasClaudeKey,
        ids: ['claude-sonnet-4-6'],
        names: ['Sonnet 4.6'],
        descs: ['Anthropic'],
        pmKey: 'claudePreferredModel'
    },
    groq: {
        hasKeyCheck: (creds) => !!creds?.hasGroqKey,
        // Groq retired every Llama id it hosted (llama-3.3-70b-versatile on
        // 2026-08-16, llama-4-scout on 2026-07-17), then qwen3.6-27b on
        // 2026-09-14. qwen3.8-27b leads because it is the only Groq model that
        // still accepts images, so it covers both the text and the screenshot
        // paths; the GPT-OSS pair is here so a user who wants a text-only
        // production-tier model can switch the default.
        ids: ['qwen/qwen3.8-27b', 'openai/gpt-oss-120b', 'openai/gpt-oss-20b'],
        names: ['Groq Qwen 3.8', 'Groq GPT-OSS 120B', 'Groq GPT-OSS 20B'],
        descs: ['Ultra Fast • Multimodal', 'Highest Quality • Text-only', 'Fastest • Text-only'],
        pmKey: 'groqPreferredModel'
    },
    deepseek: {
        hasKeyCheck: (creds) => !!creds?.hasDeepseekKey,
        // DeepSeek retired deepseek-v4-flash on 2026-09-10; deepseek-flash is
        // V4.1-Flash (api-docs.deepseek.com/updates). Mirrors
        // electron/llm/deepseekModels.ts.
        ids: ['deepseek-flash', 'deepseek-v4-pro'],
        names: ['DeepSeek V4.1 Flash', 'DeepSeek V4 Pro'],
        descs: ['Fast • Text-only', 'Reasoning • Text-only'],
        pmKey: 'deepseekPreferredModel'
    },
    nvidia_nim: {
        hasKeyCheck: (creds) => !!creds?.hasNvidiaNimKey,
        // NVIDIA retired BOTH ids this list used to offer — z-ai/glm4.7 on
        // 2026-05-14 and meta/llama-3.1-8b-instruct in the 2026-08-26 batch EOL
        // that also took every meta/* chat id — so the picker was offering two
        // models that answer 410 Gone to any request. The retired set itself
        // lives in electron/llm/nvidiaNimModels.ts.
        //
        // These presets are BEST-EFFORT, and cannot be more than that: NVIDIA's
        // catalogue lists ids that /chat/completions refuses, `GET /v1/models`
        // answers 200 to an invalid key, and there is no public signal for which
        // ids a given account may actually call. "Refresh" on the provider card
        // reads the account's own catalogue and is the authoritative list; a
        // preset that turns out to be unservable is handled at runtime, where a
        // 404/410 classifies as model_gone.
        ids: [
            'nvidia_nim/nvidia/llama-3.1-nemotron-70b-instruct',
            'nvidia_nim/nvidia/nemotron-3-super-120b-a12b',
            'nvidia_nim/openai/gpt-oss-20b',
        ],
        names: ['Llama 3.1 Nemotron 70B (Nvidia Nim)', 'Nemotron 3 Super (Nvidia Nim)', 'GPT-OSS 20B (Nvidia Nim)'],
        descs: ['Llama • Nvidia hosted', 'Reasoning • Nvidia hosted', 'Open weights • Nvidia hosted'],
        pmKey: 'nvidia_nimPreferredModel'
    },
    openrouter: {
        hasKeyCheck: (creds) => !!creds?.hasOpenrouterKey,
        // NOT a curated set. OpenRouter is a gateway — its catalogue was 444
        // models when this was written — so these three exist only so the card
        // and the overlay picker have SOMETHING to show before the account's own
        // catalogue is fetched. "Refresh" on the provider card reads
        // GET /api/v1/models and is the authoritative list.
        //
        // OpenRouter is an OPT-IN provider (isOptInModelProvider): an empty
        // allow-list means NOTHING is selected, so these rows start unticked and
        // "Set default" on one is the one-click way to put it into routing.
        // Seeding the allow-list instead would create a selection the user
        // cannot clear.
        //
        // All three take images, so the screenshot path works on a fresh setup;
        // each also survives stripProviderRoutingPrefix() into a bare id the
        // capability table already knows (claude-/gpt-/gemini-), which is what
        // keeps Code Hint from refusing them. Verified against the live
        // catalogue 2026-09-17.
        ids: [
            'openrouter/anthropic/claude-sonnet-5',
            'openrouter/openai/gpt-5.6-terra',
            'openrouter/google/gemini-3.8-flash',
        ],
        names: ['Claude Sonnet 5 (OpenRouter)', 'GPT-5.6 Terra (OpenRouter)', 'Gemini 3.8 Flash (OpenRouter)'],
        descs: ['Balanced • Multimodal', 'Reasoning • Multimodal', 'Fastest • Multimodal'],
        pmKey: 'openrouterPreferredModel'
    },
    fluxion: {
        hasKeyCheck: (creds) => !!creds?.hasFluxionKey,
        // Like OpenRouter's, these exist only so the card and the overlay picker
        // have something to show before the account's own catalogue is fetched.
        // "Refresh" reads GET /v1/models, which on Fluxion is GROUP-SCOPED — it
        // returns what this key can actually reach — and is authoritative.
        //
        // Fluxion is NOT opt-in (deliberately, unlike OpenRouter): its public
        // catalogue was 36 models on 2026-09-17, and the group scoping means a
        // fetched list contains no unreachable rows. That puts it in nvidia_nim
        // territory, not gateway-flood territory.
        //
        // ORDER: Claude leads. An earlier version led with the GPT preset on the
        // theory that a Claude model was unreachable until the user flipped the
        // protocol selector — driving a real Claude-group key on 2026-09-18
        // disproved that (it answered on /v1/chat/completions, the default
        // protocol, without touching the selector).
        //
        // With that constraint gone the tie-break is which group a new user is
        // most likely on, and Claude is 5 of Fluxion's 11 groups and the whole
        // of its cheapest tier. The first entry is what "Set default" tends to
        // land on, and a preset outside the key's group is a hard 404
        // `model_not_found` until Refresh replaces these with the real list.
        //
        // Every id here is a REAL entry in the live catalogue (verified against
        // /api/v1/model-plaza/public, 2026-09-17) and each strips to a bare id
        // the capability table already knows, which is what keeps Code Hint
        // from refusing them.
        ids: [
            'fluxion/claude-sonnet-5',
            'fluxion/gpt-5.6-terra',
            'fluxion/gemini-3.7-flash',
        ],
        names: ['Claude Sonnet 5 (Sidrune)', 'GPT-5.6 Terra (Sidrune)', 'Gemini 3.7 Flash (Sidrune)'],
        descs: ['Balanced • Multimodal', 'Reasoning • Multimodal', 'Fastest • Multimodal'],
        pmKey: 'fluxionPreferredModel'
    },
    agentrouter: {
        hasKeyCheck: (creds) => !!creds?.hasAgentRouterKey,
        // A FIRST-RUN PLACEHOLDER only. AgentRouter turns its catalogue over
        // between releases (2026-10-28: claude-opus-5, claude-opus-4-8 and
        // deepseek-v4-flash all gone, three GPTs in their place), so once the
        // key's own GET /v1/models has been fetched that list REPLACES these
        // everywhere (LIVE_CATALOGUE_PROVIDERS, cloudModelRows). The catalogue
        // re-fetches on key save and in the background (LiveModelCatalogService).
        //
        // These three are the whole list a default-group key got on
        // 2026-10-28. gpt-5.6-sol leads: it is AGENTROUTER_DEFAULT_MODEL, the
        // fastest of the three (first text 1.8-2.2 s against 5 s and up), and
        // "Set default" tends to land on the first row. All three read images
        // through the gpt-5/gpt-6 capability entries.
        ids: [
            'agentrouter/gpt-5.6-sol',
            'agentrouter/gpt-6-astra',
            'agentrouter/gpt-6.1-sol',
        ],
        names: ['GPT-5.6 Sol (AgentRouter)', 'GPT-6 Astra (AgentRouter)', 'GPT-6.1 Sol (AgentRouter)'],
        descs: ['Fastest • Multimodal', 'Reasoning • Multimodal', 'Newest • Multimodal'],
        pmKey: 'agentrouterPreferredModel'
    },
    opencode: {
        hasKeyCheck: (creds) => !!creds?.hasOpencodeKey,
        // Six presets, one per wire protocol at minimum, so a fresh key can
        // exercise every adapter from the overlay picker before the 89-model
        // catalogue is fetched. NOT a LIVE_CATALOGUE_PROVIDERS entry: 89 rows in
        // a 140px dropdown is the flooding the LiteLLM comment warns about.
        // The full catalogue lives in Settings, exactly like NVIDIA NIM's.
        //
        // Free-tier ids (`-free`) are deliberately absent: OpenCode answers 403
        // outside the OpenCode app for those, so a row would be a promise the
        // provider cannot keep. The main-process catalogue drops them too.
        ids: [
            'opencode/deepseek-v4.1-flash',
            'opencode/kimi-k3',
            'opencode/claude-sonnet-5',
            'opencode/gpt-6.1-sol',
            'opencode/gemini-3.8-flash',
            'opencode/glm-5.3',
        ],
        names: [
            'DeepSeek V4.1 Flash (OpenCode)',
            'Kimi K3 (OpenCode)',
            'Claude Sonnet 5 (OpenCode)',
            'GPT-6.1 Sol (OpenCode)',
            'Gemini 3.8 Flash (OpenCode)',
            'GLM 5.3 (OpenCode)',
        ],
        descs: [
            'Fast • Multimodal',
            'Long context • Multimodal',
            'Balanced • Multimodal',
            'Reasoning • Multimodal',
            'Fastest • Multimodal',
            'Coding • Text',
        ],
        pmKey: 'opencodePreferredModel'
    },
    opendesign: {
        hasKeyCheck: (creds) => !!creds?.hasOpendesignKey,
        // Curated OpenAI-compatible gateway presets; Refresh loads the live
        // catalogue from GET https://amr-link.open-design.ai/v1/models.
        ids: [
            'opendesign/deepseek-v4.1-flash',
            'opendesign/claude-haiku-5.5',
            'opendesign/gpt-6-luna',
        ],
        names: [
            'DeepSeek V4.1 Flash (OpenDesign Go)',
            'Claude Haiku 5.5 (OpenDesign Go)',
            'GPT-6 Luna (OpenDesign Go)',
        ],
        descs: [
            'Default • Multimodal',
            'Fast • Multimodal',
            'Balanced • Multimodal',
        ],
        pmKey: 'opendesignPreferredModel'
    },
};

/**
 * Providers whose FETCHED catalogue replaces the presets once one exists,
 * instead of only adding to them in Settings.
 *
 * Only for a gateway whose catalogue is small and scoped to the key, so the
 * fetched list is exactly what the key can call: it cannot flood the overlay
 * picker the way NVIDIA's 80 or OpenRouter's 444 would (see
 * ModelPickerIgnoresFetchedCatalogue2026_10_14), and a preset it no longer
 * lists is a model that 503s. AgentRouter is that case.
 */
export const LIVE_CATALOGUE_PROVIDERS: ReadonlySet<string> = new Set(['agentrouter']);

/**
 * A display name for an AgentRouter catalogue id the presets do not name:
 * `gpt-6.1-sol` → `GPT-6.1 Sol`, `claude-opus-5-5` → `Claude Opus 5.5`,
 * `deepseek-v4-flash` → `DeepSeek V4 Flash`.
 */
export const agentRouterModelName = (id: string): string => {
    const bare = id.replace(/^agentrouter\//, '');
    const gpt = /^gpt-(\d+(?:\.\d+)?)(?:-(.+))?$/i.exec(bare);
    if (gpt) return `GPT-${gpt[1]}${gpt[2] ? ` ${prettifyModelId(gpt[2])}` : ''}`;
    const vendors: Record<string, string> = { claude: 'Claude', deepseek: 'DeepSeek', glm: 'GLM', gemini: 'Gemini', qwen: 'Qwen', kimi: 'Kimi' };
    const [vendor, ...rest] = bare.split('-');
    // Claude writes versions with dashes (`opus-5-5`); join trailing digit runs with dots.
    const words: string[] = [];
    for (const part of rest) {
        if (/^\d+$/.test(part) && words.length && /^\d+(?:\.\d+)*$/.test(words[words.length - 1])) words[words.length - 1] += `.${part}`;
        else words.push(part);
    }
    const tail = words.map(w => /^v?\d/i.test(w) ? w.toUpperCase() : w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
    const head = vendors[vendor.toLowerCase()] ?? prettifyModelId(vendor);
    return tail ? `${head} ${tail}` : head;
};

/**
 * The model rows a cloud provider offers: its presets, or, for a
 * LIVE_CATALOGUE_PROVIDERS entry with a non-empty fetched catalogue, that
 * catalogue (named from the presets where they match, otherwise derived).
 */
export const cloudModelRows = (
    provider: string,
    fetched?: Record<string, { id: string; label?: string }[]> | null,
): { id: string; name: string; desc: string }[] => {
    const cfg = STANDARD_CLOUD_MODELS[provider];
    if (!cfg) return [];
    const presets = cfg.ids.map((id, i) => ({ id, name: cfg.names[i] || id, desc: cfg.descs[i] || '' }));
    const live = LIVE_CATALOGUE_PROVIDERS.has(provider) ? (fetched?.[provider] || []).filter(m => m?.id) : [];
    if (!live.length) return presets;
    return live.map(m => presets.find(p => p.id === m.id)
        ?? { id: m.id, name: `${agentRouterModelName(m.id)} (AgentRouter)`, desc: 'AgentRouter' });
};

// The id stays 'codex-cli' (persisted in settings and routing), but the provider
// is not a CLI: Natively calls the ChatGPT Codex backend with its own ChatGPT
// sign-in and never runs the `codex` binary (issue #558).
export const CODEX_CLI_MODEL = {
    id: 'codex-cli',
    name: 'OpenAI Codex',
    desc: 'ChatGPT sign-in',
};

/**
 * Built-in Codex models, used when the user has no Codex CLI catalogue to read
 * (see codexModelOptions) — which is most users, since Natively does not need
 * the CLI. Also the name source for surfaces that only have a selector id
 * (getCodexCliModelDisplayName).
 *
 * All five answered a live request with a ChatGPT sign-in on 2026-10-25.
 * gpt-6-astra and gpt-5.6-sol were added for issue #573 (PR #591) from the
 * provider's current list-visible models. gpt-5.5 (the default until then) and
 * the earlier gpt-5.4 / gpt-5.3-codex / gpt-5.3-codex-spark presets are
 * rejected for a ChatGPT account (CHATGPT_UNSUPPORTED_CODEX_MODELS in
 * electron/services/CodexModelCatalog.ts); a test keeps the two apart.
 *
 * Order is the list order in the picker; GPT-5.6 Luna is first because it is
 * the default (fastest measured TTFT).
 */
export const CODEX_CLI_MODEL_PRESETS = [
    { id: 'gpt-5.6-luna', name: 'GPT-5.6 Luna' },
    { id: 'gpt-6-astra', name: 'GPT-6 Astra' },
    { id: 'gpt-5.6-sol', name: 'GPT-5.6 Sol' },
    { id: 'gpt-5.6-terra', name: 'GPT-5.6 Terra' },
];

/** Result of the `codex-cli:models` IPC — CodexModelCatalog in the main process. */
export interface CodexModelCatalogResult {
    source: 'codex-cli' | 'unavailable';
    models: { id: string; name: string }[];
    fetchedAt?: string;
    clientVersion?: string;
}

/**
 * The Codex models to offer: the installed Codex CLI's own catalogue when one
 * was found, otherwise the built-in presets. `undefined`/`null` covers an older
 * preload without the IPC.
 */
export const codexModelOptions = (catalog: CodexModelCatalogResult | null | undefined): { id: string; name: string }[] =>
    catalog?.source === 'codex-cli' && catalog.models.length > 0 ? catalog.models : CODEX_CLI_MODEL_PRESETS;

export const codexCliSelectorId = (modelId: string): string => `codex-cli:${modelId}`;

export const getCodexCliModelDisplayName = (id: string): string | null => {
    if (id === CODEX_CLI_MODEL.id) return CODEX_CLI_MODEL.name;
    if (!id.startsWith('codex-cli:')) return null;

    const modelId = id.slice('codex-cli:'.length);
    const preset = CODEX_CLI_MODEL_PRESETS.find(model => model.id === modelId);
    return preset?.name || prettifyModelId(modelId);
};

export const prettifyModelId = (id: string): string => {
    if (!id) return '';
    return id.replace(/[-_]/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
};

/** Provider names the chip drops when a label carries one ("Groq Qwen 3.8", "x (Antigravity)"). */
const CHIP_PROVIDER_SUFFIX = /\s*\((?:Antigravity|AgentRouter|9Router|OpenRouter|LiteLLM|Fluxion|Sidrune AI|NVIDIA NIM|NIM|Groq|Ollama)\)$/i;
const CHIP_PROVIDER_PREFIX = /^Groq\s+/;
/** Words a plain capital would get wrong. */
const CHIP_WORDS: Record<string, string> = {
    gpt: 'GPT', glm: 'GLM', oss: 'OSS', deepseek: 'DeepSeek', minimax: 'MiniMax', openai: 'OpenAI',
    xai: 'xAI', vl: 'VL', it: 'IT',
};

/**
 * The model selector chip's text, in every meeting style: the model's own
 * name and nothing else (the owner, 2026-10-30). No routing or vendor prefix,
 * no provider name, no slug punctuation:
 * `agentrouter/claude-haiku-5-5` → "Claude Haiku 5.5",
 * `ninerouter/minimax/MiniMax-M3` → "MiniMax M3", `gpt-4o` → "GPT 4o",
 * "Groq Qwen 3.8" → "Qwen 3.8", `gemini-3-flash (Antigravity)` → "Gemini 3 Flash".
 *
 * A label already written for people (it has a space) keeps its spelling, so
 * "GPT-5.6 Luna", "Natively API" and a custom provider's own name pass through.
 * Only the chip uses this; the dropdown rows keep their provider groups.
 */
export const modelChipName = (label: string): string => {
    const name = (label || '').trim().replace(CHIP_PROVIDER_SUFFIX, '').replace(CHIP_PROVIDER_PREFIX, '');
    if (!name || /\s/.test(name)) return name || label;
    // A slug: its last path segment, without a Bedrock-style `vendor.` prefix.
    const slug = (name.split('/').filter(Boolean).pop() ?? name)
        .replace(/^(?:anthropic|meta|amazon|cohere|mistral|ai21|google|openai)\./i, '');
    const parts = slug.split(/[-_:\s]+/).filter(Boolean);
    // A trailing `latest`, `preview` or snapshot date (`-20241022`, `-2024-08-06`) says nothing
    // about the model, and the chip shows 16 characters.
    if (parts.length > 1 && /^(?:latest|preview)$/i.test(parts[parts.length - 1])) parts.pop();
    if (parts.length > 3 && /^\d{4}-\d{2}-\d{2}$/.test(parts.slice(-3).join('-'))) parts.splice(-3);
    else if (parts.length > 1 && /^\d{8}$/.test(parts[parts.length - 1])) parts.pop();
    const words: string[] = [];
    for (const part of parts) {
        const prev = words[words.length - 1];
        // Claude writes versions with dashes (`haiku-5-5`): join short digit runs with dots.
        if (prev && /^\d{1,2}(?:\.\d+)*$/.test(prev) && /^\d{1,2}$/.test(part)) words[words.length - 1] = `${prev}.${part}`;
        else words.push(part);
    }
    return words.map((w) => {
        if (/[A-Z]/.test(w)) return w; // the vendor's own casing: MiniMax, M3
        if (/^\d+(?:\.\d+)?[bkm]$/i.test(w)) return w.toUpperCase(); // 8b → 8B
        if (/^[a-z]\d/i.test(w) && w.length <= 4) return w.toUpperCase(); // v4 → V4
        const lead = /^([a-z]+)(.*)$/i.exec(w);
        if (!lead) return w;
        return (CHIP_WORDS[lead[1].toLowerCase()] ?? lead[1].charAt(0).toUpperCase() + lead[1].slice(1)) + lead[2];
    }).join(' ');
};

/**
 * Providers whose model allow-list is OPT-IN: an empty list means NOTHING is
 * selected, not "everything".
 *
 * Every other provider ships a curated handful of preset models, so "empty =
 * all" is the right default there and stays. A GATEWAY fronts the upstream's
 * entire catalogue — a LiteLLM proxy runs to 300+ models, OpenRouter answered
 * 444 on 2026-09-17 — and defaulting that to "all" floods the meeting-overlay
 * picker with a list nobody chose.
 *
 * OpenRouter needs this even more than LiteLLM does, because ProviderCard
 * auto-fetches the catalogue on the model list's FIRST OPEN (`onFirstOpen`,
 * gated on `hasStoredKey && !hasCatalog`). Under "empty = all" a user who
 * merely opened the list once would have put all 444 into routing without ever
 * pressing Refresh.
 *
 * MIRRORED in ipcHandlers.ts modelAvailable(). The two must agree: this one
 * decides what the user can pick, that one decides what routing will accept.
 * A drift guard test pins them together.
 */
// Fluxion is deliberately ABSENT: 36 models, and its /v1/models is scoped to
// the key's group, so the auto-fetch cannot flood routing the way OpenRouter's
// 444 would. Adding it here would also need the mirror in modelAvailable().
// 9Router is opt-in for the plainest version of the reason: it exists to
// aggregate 40+ upstreams, and a stock local instance already answers
// /v1/models with 47 models across 6 aliases from one user's connected
// accounts. "Empty = all" would put a catalogue nobody chose into the
// picker. Adding a member here REQUIRES the mirror in modelAvailable()
// (ipcHandlers.ts); a drift-guard test pins the two together.
export const isOptInModelProvider = (provider: string): boolean => provider === 'litellm' || provider === 'openrouter' || provider === 'ninerouter';

/**
 * Does `modelId` survive `provider`'s allow-list?
 *
 * The single definition of the allow-list contract, so the settings panel, the
 * meeting-overlay picker and routing cannot disagree about what "empty" means.
 */
export const isModelAllowed = (provider: string, modelId: string, allowList: string[]): boolean => {
    // Opt-in: nothing is permitted until the user ticks it.
    if (isOptInModelProvider(provider)) return allowList.includes(modelId);
    // Everyone else: empty means no filter at all.
    return allowList.length === 0 || allowList.includes(modelId);
};

/**
 * The display label for a LiteLLM-proxied model.
 *
 * TWO prefixes stack on these ids, and neither is identity:
 *   1. `litellm/` — Natively's own routing prefix. providerFamily() and
 *      modelAvailable() (ipcHandlers.ts) key off it, so it can never be
 *      dropped from the ID; it just has no business being on screen.
 *   2. `<upstream>/` — the PROXY's own model id. Most LiteLLM configs name
 *      models `openai/gpt-4o`, `anthropic/claude-3-5-sonnet`, `bedrock/...`,
 *      so a raw id reads `litellm/openai/gpt-4o`.
 *
 * The label is therefore the LAST segment. Accepts prefixed and bare ids
 * alike, because the two callers hold different forms: the picker and the
 * allow-list hold `litellm/<id>`, while the discovery cache
 * (getAvailableLiteLLMModels) holds the proxy's `<id>` verbatim.
 *
 * Deliberately NOT prettifyModelId(): that is built for our own hyphenated
 * ids and mangles proxy ids — `bedrock/anthropic.claude-v2` came out as
 * "Bedrock/Anthropic.Claude V2". A proxy model id is a literal the user typed
 * into their own config, so it renders verbatim.
 *
 * KNOWN, ACCEPTED: two upstreams can expose the same model name, so
 * `openai/gpt-4o` and `azure/gpt-4o` both label as "gpt-4o" and are
 * indistinguishable in a list. Showing the bare name was chosen with that
 * trade-off understood; disambiguating is a change to this one function.
 */
export const litellmModelLabel = (id: string): string => {
    if (!id) return '';
    const segments = id.replace(/^litellm\//, '').split('/').filter(Boolean);
    // Degenerate ids ("litellm/", "///") keep the input rather than becoming
    // an empty label — a blank row is worse than an ugly one.
    return segments.length ? segments[segments.length - 1] : id;
};

/**
 * The display label for any gateway-routed model id.
 *
 * Identical rule to litellmModelLabel — drop Natively's routing prefix, drop
 * the gateway's own upstream segment, show the last one — but it strips ANY
 * known routing prefix rather than the literal `litellm/`.
 *
 * That difference is small and real. litellmModelLabel returns the right
 * answer for `ninerouter/gemini/gemini-3.6-flash` only because it takes the
 * last segment and `ninerouter/` happens to be a segment worth dropping. A
 * single-segment id breaks the coincidence: `ninerouter/vip` — 9Router's
 * combos are single-segment — would label as "vip" correctly, but a bare
 * `ninerouter` would label as "ninerouter". Relying on the accident also
 * leaves a function whose NAME tells the next reader it does not apply.
 */

/** What 9Router's catalogue says about one model's reasoning behaviour. */
export interface NinerouterThinkingCaps {
    reasoning?: boolean;
    thinkingCanDisable?: boolean;
    /** 9Router's own enum: openai | claude-adaptive | claude-budget | gemini-level | … */
    thinkingFormat?: string | null;
}

/**
 * 9Router's per-format level vocabulary, mirrored from FORMAT_LEVELS in
 * `open-sse/providers/thinkingLevels.js`.
 *
 * WHY A TABLE AND NOT ONE LIST — this is the thing an earlier version of this
 * file got wrong. 9Router does not pass `reasoning_effort` through to the
 * upstream: `extractThinking()` reads it as client INTENT, `applyFormat()`
 * deletes it, and rewrites that intent into whatever the backend speaks —
 * `thinking: {budget_tokens}` for claude-budget, `setGeminiThinking({
 * thinkingLevel })` for gemini-level, a clamp to high|max for deepseek.
 *
 * That translation is exactly why ONE control can drive every backend. But the
 * legal levels differ per format, so a flat none/low/medium/high both invents
 * levels that do not exist (minimax and zai are BINARY — none or thinking) and
 * hides ones that do (claude's `max`, openai's `xhigh`).
 */
const NINEROUTER_FORMAT_LEVELS: Readonly<Record<string, readonly string[]>> = {
    openai: ['none', 'minimal', 'low', 'medium', 'high', 'xhigh'],
    'claude-adaptive': ['none', 'low', 'medium', 'high', 'max'],
    'claude-budget': ['none', 'low', 'medium', 'high', 'xhigh', 'max'],
    // No 'none' upstream either: gemini-3's thinkingLevel starts at minimal.
    'gemini-level': ['minimal', 'low', 'medium', 'high'],
    'gemini-budget': ['none', 'low', 'medium', 'high'],
    zai: ['none', 'thinking'],
    qwen: ['none', 'low', 'medium', 'high'],
    kimi: ['none', 'low', 'medium', 'high', 'max'],
    deepseek: ['none', 'high', 'max'],
    minimax: ['none', 'thinking'],
    hunyuan: ['none', 'low', 'medium', 'high'],
    step: ['none', 'low', 'medium', 'high'],
    commandcode: ['none', 'low', 'medium', 'high', 'xhigh', 'max'],
};

/** Their `L.base` — the fallback for a format this table has not seen. */
const NINEROUTER_BASE_LEVELS: readonly string[] = ['none', 'low', 'medium', 'high'];

const NINEROUTER_LEVEL_LABELS: Readonly<Record<string, string>> = {
    none: 'Off',
    minimal: 'Minimal',
    thinking: 'Thinking on',
    low: 'Low',
    medium: 'Medium',
    high: 'High',
    xhigh: 'Very high',
    max: 'Maximum — slowest',
};

/**
 * The thinking levels worth offering for ONE 9Router model.
 *
 * `reasoning: false` -> no control at all; gemini/gemma-4-31b-it is the only
 * such chat model on a stock instance and a picker for it would do nothing.
 *
 * `thinkingCanDisable === false` -> 'none' is filtered out, which is precisely
 * what their own `getThinkingLevels()` does. Note this leaves gemini-level
 * starting at 'minimal', which is both their vocabulary and the honest label:
 * that model can be turned DOWN but not off.
 *
 * `reasoning_effort` is genuinely honoured rather than accepted-and-ignored —
 * latency moves monotonically across the scale, reproduced on two models. How
 * much it buys is model- and prompt-dependent, and 'auto' is a reasonable
 * default rather than something to escape: on Gemini, which varies its own
 * effort per prompt, auto was the fastest setting measured.
 */
export const ninerouterThinkingOptions = (
    caps?: NinerouterThinkingCaps | null,
): { id: string; name: string }[] => {
    if (caps && caps.reasoning === false) return [];
    const format = caps?.thinkingFormat || '';
    let levels = NINEROUTER_FORMAT_LEVELS[format] || NINEROUTER_BASE_LEVELS;
    if (caps?.thinkingCanDisable === false) levels = levels.filter(l => l !== 'none');
    // The FLOOR of the format is the default — 'none' for most, 'minimal' for
    // gemini-level, which has no off. It leads the list and says so, because a
    // dropdown whose default is not its first entry reads as broken.
    //
    // Auto sits at the end rather than the top: it is a deliberate opt-out for
    // "let the model decide", not the recommended setting. That ordering is the
    // product choice, not a claim that Auto is bad — on Gemini it was the
    // fastest setting measured.
    return [
        ...levels.map((id, i) => ({
            id,
            name: i === 0
                ? `${NINEROUTER_LEVEL_LABELS[id] || id} — fastest (default)`
                : (NINEROUTER_LEVEL_LABELS[id] || id),
        })),
        { id: 'auto', name: 'Auto (let the model decide)' },
    ];
};

/**
 * Every level any format can yield. The wire validator checks against this, so
 * it must be the UNION of the table above — a level the picker offers and the
 * validator drops is a silent no-op. A test pins the two together.
 */
export const NINEROUTER_THINKING_LEVELS = [
    'none', 'minimal', 'thinking', 'low', 'medium', 'high', 'xhigh', 'max',
] as const;

export const gatewayModelLabel = (id: string): string => {
    if (!id) return '';
    const segments = id.replace(/^(?:litellm|ninerouter|openrouter|nvidia_nim|fluxion|agentrouter|opencode|opendesign)\//, '').split('/').filter(Boolean);
    return segments.length ? segments[segments.length - 1] : id;
};
