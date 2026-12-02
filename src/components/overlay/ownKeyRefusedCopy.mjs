// src/components/overlay/ownKeyRefusedCopy.mjs
//
// The overlay banner for one of the user's own AI keys that its provider
// refused for good: invalid, or out of credit (2026-12-02; main:
// LLMHelper.onOwnKeyRefused). The app skips such a key, and it did so in
// silence: Auto Answer's question check timed out on every question behind a
// Gemini key that was invalid and an OpenAI key with no credits, and nothing
// said why.
//
// Says only what is known: which key, and why. Every string is a whole t()
// key, the provider name filled in after.
//
// Pure. The same on macOS and Windows.

/** @param {string} s */
const same = (s) => s;

const PROVIDER_NAMES = Object.freeze({
  gemini: 'Gemini',
  groq: 'Groq',
  openai: 'OpenAI',
  deepseek: 'DeepSeek',
  claude: 'Claude',
});

/**
 * @param {{ provider: string, reason: 'no_credit' | 'invalid' } | null | undefined} notice
 * @param {(s: string) => string} [t]
 * @returns {{ title: string, message: string, action: string, tab: 'ai-providers' } | null}
 */
export function ownKeyRefusedCopy(notice, t = same) {
  if (!notice) return null;
  const name = PROVIDER_NAMES[/** @type {keyof typeof PROVIDER_NAMES} */ (notice.provider)];
  if (!name) return null;
  if (notice.reason === 'no_credit') {
    return {
      title: t('Your {{provider}} key is out of credit').replace('{{provider}}', name),
      message: t('Natively skips it for now. Add credit with {{provider}}, or change the key in AI Providers.').replaceAll('{{provider}}', name),
      action: t('AI Providers'),
      tab: 'ai-providers',
    };
  }
  return {
    title: t('Your {{provider}} key was refused').replace('{{provider}}', name),
    message: t('Natively skips it for now. Check the key in AI Providers.'),
    action: t('AI Providers'),
    tab: 'ai-providers',
  };
}
