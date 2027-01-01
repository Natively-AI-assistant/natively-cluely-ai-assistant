// Vite plugin: the built page files in plain ASCII (scripts/ascii-source.cjs says why). Each window's process holds the
// text of the files it loaded: 4 to 5 MB per window less (2026-12-29). A file that would grow, the translations, stays.
import { createRequire } from 'node:module';

const { asciiSourceIfSmaller } = createRequire(import.meta.url)('../ascii-source.cjs');

export function asciiChunks() {
    return {
        name: 'natively-ascii-chunks',
        apply: 'build',
        generateBundle: {
            order: 'post', // after the minifier
            handler(_options, bundle) {
                for (const [fileName, chunk] of Object.entries(bundle)) {
                    if (chunk.type !== 'chunk') continue;
                    try {
                        chunk.code = asciiSourceIfSmaller(chunk.code, { module: true }) ?? chunk.code;
                    } catch (err) {
                        this.warn(`${fileName} keeps its characters beyond ASCII and takes twice the memory: ${err.message}`);
                    }
                }
            },
        },
    };
}
