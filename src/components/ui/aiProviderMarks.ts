/**
 * AI-provider brand marks — the single source for every surface that names a
 * cloud MODEL provider.
 *
 * Extracted from AIProvidersSettings.tsx, which still re-exports all three maps
 * under their original `AIP_*` names. It moved here because a second surface
 * needs them: the overlay's model picker rendered a generic <Cloud> glyph for
 * every provider except Gemini, so "Llama 3.1 8B (Nvidia Nim)" and every OpenAI,
 * Claude, DeepSeek and Groq entry shipped with no brand at all. Duplicating the
 * registry there is exactly the drift src/assets/provider-logos/README.md warns
 * about, so there is one map and two renderers over it:
 *
 *   <AipProviderMark>  tiled,      Settings > AI Providers (needs AIP_CSS)
 *   <ProviderMark>     tile-less,  anywhere else (the model picker)
 *
 * Adding a provider means adding it HERE, once. See the README for licence rules
 * and for why some brands stay monograms.
 *
 * Imported with `?raw` and inlined rather than used as <img src>: most of these
 * paint with `fill="currentColor"`, which does not resolve inside an <img> — a
 * separate document context — so the monochrome marks would render black and
 * disappear against the dark theme.
 */
import geminiMark from '../../assets/provider-logos/gemini.svg?raw';
import claudeMark from '../../assets/provider-logos/claude.svg?raw';
import deepseekMark from '../../assets/provider-logos/deepseek.svg?raw';
import groqMark from '../../assets/provider-logos/groq.svg?raw';
import openaiMark from '../../assets/provider-logos/openai.svg?raw';
import ollamaMark from '../../assets/provider-logos/ollama.svg?raw';
import nvidiaMark from '../../assets/provider-logos/nvidia.svg?raw';
import openrouterMark from '../../assets/provider-logos/openrouter.svg?raw';
import voyageMark from '../../assets/provider-logos/voyage.svg?raw';
import jinaMark from '../../assets/provider-logos/jina.svg?raw';
// Sidrune AI (Fluxion AI until Oct 2026): their own one-colour logomark, from
// the logo pack they sent, recoloured to currentColor like the marks above.
import sidruneMark from '../../assets/provider-logos/sidrune.svg?raw';
// LiteLLM ships its mark only as a raster favicon (160x160 PNG), so this one is a
// URL rather than inlined markup. No currentColor to resolve in a PNG, so <img>
// loses nothing here. Vendored from BerriAI/litellm — MIT, and outside the
// `enterprise/` directory that their LICENSE carves out.
import litellmMark from '../../assets/provider-logos/litellm.png';
import ninerouterMark from '../../assets/provider-logos/ninerouter.png';
// AgentRouter's own site icon (agentrouter.org/logo.png): a pink/blue
// gradient disc with a four-point star. Full-colour, so an <img> like the
// two above, and a simple disc, so it stays recognisable at the tile's 16px.
import agentrouterMark from '../../assets/provider-logos/agentrouter.png';
// OpenCode's own site icon (opencode.ai/favicon-v3.svg), background dropped and
// recoloured to currentColor like the other inlined monochrome SVGs. See the
// README's provenance note.
import opencodeMark from '../../assets/provider-logos/opencode.svg?raw';
import opendesignMark from '../../assets/provider-logos/opendesign.svg?raw';
// Our own app icon, for the Natively API row. Raster and full-colour, so it is a
// URL rendered with <img> for the same reason as litellm.
import nativelyIcon from '../../../assets/icon-512.png';

/**
 * Monogram letters + the tile wash colour, for providers with no vendored mark
 * (and as the safety net behind every provider that has one).
 */
export const AI_PROVIDER_BRANDS: Record<string, { mono: string; brand: string }> = {
    gemini:   { mono: 'GE', brand: '#7C9CF5' },
    antigravity: { mono: 'AG', brand: '#7C9CF5' },
    groq:     { mono: 'GQ', brand: '#F2755C' },
    openai:   { mono: 'OA', brand: '#10A37F' },
    claude:   { mono: 'CL', brand: '#D97757' },
    deepseek: { mono: 'DS', brand: '#4D6BFE' },
    // Mark is vendored (nvidia.svg), so `mono` is only a safety net; `brand`
    // still drives the tile wash. Hex is NVIDIA green as shipped in the mark.
    nvidia_nim: { mono: 'NV', brand: '#76B900' },
    codex:    { mono: 'CX', brand: '#10A37F' },
    litellm:  { mono: 'LL', brand: '#8B5CF6' },
    // Mark is vendored (ninerouter.png), so `mono` is only a safety net. The hex
    // is the start stop of 9Router's own favicon gradient (#f97815 -> #c2590a);
    // the start is the lighter of the two and so the one that stays legible as a
    // tile wash on the dark theme.
    ninerouter: { mono: '9R', brand: '#F97815' },
    ollama:   { mono: 'OL', brand: '#9CA3AF' },
    // Marks are vendored, so `mono` is only a safety net. The brand hexes drive
    // the tile wash and are the published brand colours from lobehub's -color
    // variants: OpenRouter lime, Voyage deep teal. The MARKS themselves take the
    // monochrome variant — see the README's "Colour vs monochrome".
    openrouter: { mono: 'OR', brand: '#C8FF00' },
    // Sidrune's brand is black and white (their logo pack has no colour), so
    // the wash is the same neutral grey as Ollama's, another one-colour mark.
    fluxion:  { mono: 'SR', brand: '#9CA3AF' },
    // Sampled from the shipping asset: the dominant saturated pixel of the
    // disc's pink half.
    agentrouter: { mono: 'AR', brand: '#F868B8' },
    opencode: { mono: 'OC', brand: '#14B8A6' },
    opendesign: { mono: 'OD', brand: '#3B82F6' },
    voyage:   { mono: 'VY', brand: '#012E33' },
    // Jina's teal, taken from their own favicon (dominant non-neutral pixel,
    // 5758 of them) and confirmed against api.jina.ai's docs theme. NOT
    // lobehub's published COLOR_PRIMARY for this brand, which is '#000' — a
    // black wash is invisible on the dark tile, the exact failure the README's
    // legibility rule describes.
    jina:     { mono: 'JI', brand: '#009191' },
    natively: { mono: 'NA', brand: '#7C9CF5' },
};

/**
 * Raster marks whose artwork is WHITE on transparency, so they need the
 * `.brand-mark-raster` light-theme flatten (`filter: brightness(0)`) to be
 * visible on a light tile.
 *
 * It is opt-IN because the filter destroys a full-colour mark: it repaints every
 * pixel black, which turned Fluxion's blue mark into a black smudge and was
 * quietly doing the same to LiteLLM's. Only art that is genuinely white belongs
 * here.
 *
 * NOT named `AI_PROVIDER_MARKS_*`: ModelPickerProviderMarkCoverage.test.mjs
 * locates the registries by `indexOf('AI_PROVIDER_MARKS')` and brace-matching,
 * so a constant sharing that prefix is found FIRST and parsed instead of the
 * real map — every provider then reads as having no mark.
 */
export const WHITE_ON_TRANSPARENT_MARKS = new Set(['natively', 'ninerouter']);

/** Raster marks, rendered as <img>. See AI_PROVIDER_MARKS for the inlined SVGs. */
export const AI_PROVIDER_MARK_IMAGES: Record<string, string> = {
    litellm: litellmMark,
    ninerouter: ninerouterMark,
    agentrouter: agentrouterMark,
    natively: nativelyIcon,
};

/**
 * Provider id → inlined brand mark. Absent keys fall through to
 * AI_PROVIDER_MARK_IMAGES, then to a monogram (tiled renderer) or the caller's
 * fallback glyph (tile-less renderer). Custom providers are user-defined
 * endpoints with no brand, so they always land on the fallback.
 * `codex` maps to the OpenAI mark and `anthropic` to Claude's — same brands.
 */
export const AI_PROVIDER_MARKS: Record<string, string> = {
    gemini: geminiMark,
    antigravity: geminiMark,
    claude: claudeMark,
    anthropic: claudeMark,
    deepseek: deepseekMark,
    groq: groqMark,
    openai: openaiMark,
    codex: openaiMark,
    ollama: ollamaMark,
    nvidia_nim: nvidiaMark,
    openrouter: openrouterMark,
    voyage: voyageMark,
    jina: jinaMark,
    fluxion: sidruneMark,
    opencode: opencodeMark,
    opendesign: opendesignMark,
};

/** True when this provider resolves to a real mark rather than a fallback. */
export const hasAiProviderMark = (provider: string): boolean => {
    const key = (provider || '').toLowerCase();
    return Boolean(AI_PROVIDER_MARKS[key] || AI_PROVIDER_MARK_IMAGES[key]);
};
