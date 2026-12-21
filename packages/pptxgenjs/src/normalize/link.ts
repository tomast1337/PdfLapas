import type PptxGenJS from "pptxgenjs";
import { LINK_URL_SCHEME, type NormalizedTextLink } from "@pdflapas/model";

export type HyperlinkResult = { kind: "link"; link: NormalizedTextLink } | { kind: "invalid"; message: string };

/**
 * The model link of a text run, shape or image `hyperlink` option: its `url`, else a jump to its 1-based `slide`; or
 * why the option is no link. The caller reads a falsy option as no link, as PptxGenJS does.
 */
export function normalizeHyperlink(hyperlink: PptxGenJS.HyperlinkProps): HyperlinkResult {
    const { url, slide, tooltip } = hyperlink;

    if (url) {
        if (!LINK_URL_SCHEME.test(url)) {
            return { kind: "invalid", message: `hyperlink url '${url}' is not supported: use an http:, https: or mailto: URL` };
        }

        return { kind: "link", link: { href: url, tooltip } };
    }

    if (slide !== undefined) {
        if (!Number.isInteger(slide) || slide < 1) {
            return { kind: "invalid", message: `hyperlink slide '${slide}' is not a slide number: use an integer from 1` };
        }

        return { kind: "link", link: { href: `#slide-${slide}`, tooltip, slide } };
    }

    return { kind: "invalid", message: "hyperlink requires either url or slide" };
}
