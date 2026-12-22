// The picture type of a notice image, from its bytes (never its file name).
// One sniffer for the tools: sign.mjs names the stored file by it and
// notice.mjs upload-image sends it as the content type. natively-api decides
// the same three types for an upload (routes.js sniffImageType) and stores
// the file as `<sha256>.<png|jpg|webp>`.

const PNG_SIGNATURE = Object.freeze([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** 'image/png' | 'image/jpeg' | 'image/webp', or null for anything else. */
export function sniffImageType(bytes) {
  const b = bytes;
  if (!b || typeof b.length !== 'number') return null;
  // all 8 bytes of the PNG signature, not only "\x89PNG"
  if (b.length >= 8 && PNG_SIGNATURE.every((v, i) => b[i] === v)) return 'image/png';
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.length >= 12 && ascii(b, 0, 4) === 'RIFF' && ascii(b, 8, 12) === 'WEBP') return 'image/webp';
  return null;
}

/** The stored file extension for those bytes: png, jpg (for JPEG) or webp; null for anything else. */
export function imageExtFor(bytes) {
  const type = sniffImageType(bytes);
  return type === 'image/png' ? 'png' : type === 'image/jpeg' ? 'jpg' : type === 'image/webp' ? 'webp' : null;
}

function ascii(b, from, to) {
  let s = '';
  for (let i = from; i < to; i++) s += String.fromCharCode(b[i]);
  return s;
}
