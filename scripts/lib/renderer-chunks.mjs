/**
 * Which vendor chunk a renderer module goes to (vite.config.mts manualChunks).
 *
 * A function of the module, not the object form that lists packages. With the
 * list, Rollup put each package's shared dependencies and Vite's own helpers in
 * whichever listed chunk reached them first: React ended up in data-vendor and
 * the preload helper in markdown-vendor, so the entry imported both, and every
 * window (the 36 px resize toggle too) loaded KaTeX, the syntax highlighter and
 * the markdown parser. It also built @huggingface/transformers, which nothing in
 * src imports, only because the list named it: a 21 MB wasm file in every
 * installer (2026-12-24).
 *
 * A module that is not named here is left to Rollup, which keeps it with the
 * code that imports it.
 */
const VENDOR_CHUNKS = [
  ['react-vendor', /^(react|react-dom|scheduler|use-sync-external-store)$/],
  ['animation-vendor', /^(framer-motion|motion-dom|motion-utils)$/],
  ['icon-vendor', /^(lucide-react|react-icons)$/],
  ['radix-vendor', /^@radix-ui\//],
  ['data-vendor', /^@tanstack\//],
  ['markdown-vendor', /^(react-markdown|remark-.+|rehype-.+|katex|react-syntax-highlighter|refractor|prismjs|highlight\.js|lowlight|marked|unified|micromark.*|mdast-util-.+|hast-util-.+|hastscript|unist-util-.+|vfile.*)$/],
]

/** The package a module belongs to: 'react', '@radix-ui/react-toast', or null for our own code. */
export function packageOf(id) {
  const parts = id.replace(/\\/g, '/').split('/node_modules/')
  if (parts.length < 2) return null
  const [first, second] = parts.at(-1).split('/')
  return first.startsWith('@') ? `${first}/${second}` : first
}

export function rendererChunk(id) {
  // Vite's preload helper and Rollup's CommonJS helpers: every chunk may need
  // them, so they live with React, which every window loads.
  if (id.startsWith('\0') && /vite\/preload-helper|commonjsHelpers/.test(id)) return 'react-vendor'
  const pkg = packageOf(id)
  if (!pkg) return undefined
  return VENDOR_CHUNKS.find(([, packages]) => packages.test(pkg))?.[0]
}
