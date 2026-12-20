// Public keys the app trusts for server notices. Shipped inside the app: a
// mistake here cannot be fixed in apps already installed.
//
// Evin pastes the `keygen` output here: rank 1 = current signing key,
// rank 2 = next key. Signing a notice with rank 2 retires rank 1 on every
// device that sees it. An empty list means nothing verifies (fail closed).
//
// Entry shape: { id: 'k1', rank: 1, x: '<base64url raw 32-byte Ed25519 key (JWK x)>' }
export const NOTICE_PUBLIC_KEYS = Object.freeze([]);

// The only origin notice pictures may come from (Supabase public bucket).
export const NOTICE_IMAGE_BASE =
  'https://fvflvlobvwbywjhzifng.supabase.co/storage/v1/object/public/notice-images/';
