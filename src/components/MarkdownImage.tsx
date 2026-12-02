import React from 'react';
import { isInlineMarkdownImageSrc, refusedMarkdownImageText } from '../lib/markdown/markdownImagePolicy.mjs';

/**
 * The `img` renderer for every ReactMarkdown that draws model text (audit
 * 2026-12-02). A remote image in an AI answer is never fetched: it is shown as
 * its alt text, inert. See lib/markdown/markdownImagePolicy.ts for why.
 */
export const MarkdownImage = ({ node, src, alt, ...props }: any) => {
    if (isInlineMarkdownImageSrc(src)) {
        return <img src={src} alt={alt ?? ''} {...props} />;
    }
    const text = refusedMarkdownImageText(alt);
    return text ? <span className="italic opacity-80">{text}</span> : null;
};
