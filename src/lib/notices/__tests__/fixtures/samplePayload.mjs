import { NOTICE_IMAGE_BASE } from '../../noticeKeys.mjs';

// A valid sale notice: eyebrow, heading, price, list, countdown, buttons and an
// image side panel. Returns a fresh object on every call so tests may mutate it.
const HEX = 'a'.repeat(64);

export function samplePayload() {
  return {
    campaign_id: 'new-year-sale-2027',
    schema_version: 1,
    issued_at: '2026-12-28T12:00:00Z',
    starts_at: '2027-01-01T00:00:00Z',
    ends_at: '2027-01-03T00:00:00Z',
    trigger: 'launcher_shown',
    images: [
      {
        id: 'hero',
        url: `${NOTICE_IMAGE_BASE}${HEX}.png`,
        sha256: HEX,
      },
    ],
    message: {
      style: {},
      side_panel: { kind: 'image', image_id: 'hero' },
      blocks: [
        { type: 'eyebrow', text: 'New Year sale' },
        { type: 'heading', text: 'Half price for two days', size: 'lg' },
        { type: 'price', amount: '$9.99', was: '$19.99', period: 'per month' },
        { type: 'list', items: ['Unlimited answers', 'Every mode', 'Cancel any time'] },
        { type: 'countdown', label: 'Ends in' },
        {
          type: 'buttons',
          items: [
            { id: 'plans', label: 'See plans', style: 'primary', action: { type: 'open_app', target: 'plans' } },
            { id: 'later', label: 'Not now', style: 'plain', retires: false, action: { type: 'open_url', url: 'https://heynatively.com/sale' } },
          ],
        },
      ],
    },
  };
}
