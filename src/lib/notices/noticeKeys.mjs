// Public keys the app trusts for server notices. Shipped inside the app: a
// mistake here cannot be fixed in apps already installed.
//
// Evin pastes the `keygen` output here: rank 1 = current signing key,
// rank 2 = next key. A validly signed envelope from rank 2 retires rank 1 on
// every device that sees it, even if the message itself cannot be shown
// (schema too new, bad image origin, ...). An empty list means nothing verifies (fail closed).
//
// Entry shape: { id: 'k1', rank: 1, x: '<base64url raw 32-byte Ed25519 key (JWK x)>' }
export const NOTICE_PUBLIC_KEYS = Object.freeze([
  Object.freeze({ id: '6c4852ae123ec7a3', rank: 1, x: 'RLD5AUIW0-rZMqEvu2Nnu4fe3ZgK0UtohyRh62NTuV4' }),
  Object.freeze({ id: 'd8a8ec3e3f4969e2', rank: 2, x: 'vjJV-9DpXMt-EcLkw8xxuh4HRvgXP6F76B6ySYEf6bE' }),
]);

// The only origin notice pictures may come from (Supabase public bucket).
export const NOTICE_IMAGE_BASE =
  'https://fvflvlobvwbywjhzifng.supabase.co/storage/v1/object/public/notice-images/';
