import { test } from 'node:test'
import assert from 'node:assert/strict'
import { packageOf, rendererChunk } from '../lib/renderer-chunks.mjs'

const mac = (p) => `/Users/me/natively/node_modules/${p}`
const win = (p) => `C:\\Users\\me\\natively\\node_modules\\${p.replaceAll('/', '\\')}`

test('packages are read from macOS and Windows paths, nested ones by the innermost', () => {
  for (const at of [mac, win]) {
    assert.equal(packageOf(at('react/index.js')), 'react')
    assert.equal(packageOf(at('@radix-ui/react-toast/dist/index.mjs')), '@radix-ui/react-toast')
    assert.equal(packageOf(at('rehype-katex/node_modules/katex/dist/katex.mjs')), 'katex')
  }
  assert.equal(packageOf('/Users/me/natively/src/App.tsx'), null)
})

test('each package goes to its own vendor chunk', () => {
  for (const at of [mac, win]) {
    for (const [file, chunk] of [
      ['react/cjs/react.production.js', 'react-vendor'],
      ['react/jsx-runtime.js', 'react-vendor'],
      ['react-dom/client.js', 'react-vendor'],
      ['framer-motion/dist/es/index.mjs', 'animation-vendor'],
      ['motion-dom/dist/es/index.mjs', 'animation-vendor'],
      ['lucide-react/dist/esm/icons/x.js', 'icon-vendor'],
      ['@radix-ui/react-dialog/dist/index.mjs', 'radix-vendor'],
      ['@tanstack/query-core/build/modern/index.js', 'data-vendor'],
      ['katex/dist/katex.mjs', 'markdown-vendor'],
      ['react-markdown/index.js', 'markdown-vendor'],
      ['mdast-util-gfm/index.js', 'markdown-vendor'],
    ]) assert.equal(rendererChunk(at(file)), chunk, at(file))
  }
})

test('React and the shared helpers never travel with markdown', () => {
  for (const id of ['\0vite/preload-helper.js', '\0commonjsHelpers.js', mac('react/index.js'), mac('scheduler/index.js')]) {
    assert.equal(rendererChunk(id), 'react-vendor')
  }
})

test('our own files and unlisted packages are left to Rollup', () => {
  for (const id of ['/Users/me/natively/src/App.tsx', mac('mermaid/dist/mermaid.core.mjs'), mac('jspdf/dist/jspdf.es.min.js'), mac('react-colorful/dist/index.mjs')]) {
    assert.equal(rendererChunk(id), undefined)
  }
})
