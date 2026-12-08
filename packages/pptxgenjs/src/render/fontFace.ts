// toHtml()'s `embedFonts: "subset"` (#688): an @font-face rule per installed face, weight and style the deck's text is
// drawn in, its `src` a data: URI of the face subset to the characters it draws, so the HTML renders in the same faces on
// a machine that does not have them (docs/HTML_PROFILE.md, "Embedded fonts").
import type { NormalizedPresentation, NormalizedTextBox } from "@pdflapas/model";
import type { FontFileResult, UnreadableFont } from "#src/defaults";
import { sfntTables, unicodeGlyphs } from "#src/fontMetrics";
import { subsetFont } from "#src/fontSubset";
import { woffFont } from "#src/fontWoff";
import { dataUri } from "#src/normalize/image";
import { fontFamilyCSS } from "./text";

/** Looks up the font file a face is drawn with in a weight and style (PuppeteerGenOptions.resolveFontFile). */
export type FontFileLookup = (fontFace: string, bold: boolean, italic: boolean) => FontFileResult | UnreadableFont;

/** The @font-face rules of a deck, one per line, or what is wrong with a lookup's result. */
export type EmbeddedFontFaces = { kind: "css"; css: string } | { kind: "invalid"; message: string };

// OS/2 uint16 usWeightClass at 4, uint16 fsType at 8, uint16 fsSelection at 62 (bit 0 italic); head uint16 macStyle at 44 (bit 1 italic).
const OS2_WEIGHT_CLASS = 4;
const OS2_FS_TYPE = 8;
const OS2_FS_SELECTION = 62;
const HEAD_MAC_STYLE = 44;
const ITALIC_BITS = 0x0002;
// fsType bits (OpenType OS/2): 1 restricted licence embedding, 8 no subsetting, 9 bitmap embedding only.
const FS_TYPE_RESTRICTED = 0x0002;
const FS_TYPE_NO_SUBSETTING = 0x0100;
const FS_TYPE_BITMAP_ONLY = 0x0200;
// CSS font-weight's range.
const MIN_WEIGHT = 1;
const MAX_WEIGHT = 1000;
// U+2011 is drawn as U+002D or U+2010 (NormalizedTextRun.nonBreakingHyphen); a bullet ends in a no-break space (render/text.ts).
const NON_BREAKING_HYPHEN = 0x2011;
const HYPHEN_SUBSTITUTES: readonly number[] = [0x002d, 0x2010];
const NO_BREAK_SPACE = 0x00a0;
/** A run's text in the clusters a browser picks one face for. */
const GRAPHEMES = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/**
 * The @font-face rules that embed the deck's faces: for each face, weight and style its text runs, bullets and line
 * starts ask for (their fallback faces included), the font `resolve` finds, subset to the characters drawn in it, in
 * order of face name, weight and style, so the same deck gives the same bytes. A face `resolve` does not find is left to
 * the renderer's fonts; one whose licence forbids embedding (OS/2 fsType bit 1 or 9), or that cannot be read, is left
 * out and reported through `warn`; one whose licence forbids subsetting (bit 8) is embedded whole.
 */
export function embeddedFontFaces(model: NormalizedPresentation, resolve: FontFileLookup, warn: (message: string) => void): EmbeddedFontFaces {
    // The characters drawn in each face, weight and style, keyed by lower-case face name, bold and italic.
    const requests = new Map<string, { face: string; bold: boolean; italic: boolean; characters: Set<number> }>();
    const request = (face: string, bold: boolean, italic: boolean, text: string) => {
        const key = `${face.toLowerCase()}\u0000${bold}\u0000${italic}`;
        const entry = requests.get(key) ?? { face, bold, italic, characters: new Set<number>() };

        requests.set(key, entry);

        for (const character of text) {
            const codePoint = character.codePointAt(0) ?? 0;

            entry.characters.add(codePoint);

            if (codePoint === NON_BREAKING_HYPHEN) {
                for (const substitute of HYPHEN_SUBSTITUTES) {
                    entry.characters.add(substitute);
                }
            }
        }
    };
    // The code points each face, weight and style's font maps, by the same key; none for a face left to the renderer.
    const coverage = new Map<string, ReadonlyMap<number, number>>();
    const boxes: NormalizedTextBox[] = [];

    for (const slide of model.slides) {
        for (const object of slide.hidden ? [] : slide.objects) {
            if (object.kind === "text") {
                boxes.push(object.text);
            } else if (object.kind === "table") {
                for (const row of object.table.rows) {
                    for (const cell of row.cells) {
                        boxes.push(cell.text);
                    }
                }
            }
        }
    }

    // shortcut: chart text (SVG <text>) is not embedded; add it when charts leave the unimplemented list (AGENTS.md).
    for (const box of boxes) {
        for (const paragraph of box.paragraphs) {
            const lineStartFaces: string[] = [];

            for (const start of paragraph.lineStartFaces ?? []) {
                for (const { face } of start.faces) {
                    lineStartFaces.push(face);
                }
            }

            for (const run of paragraph.runs) {
                // The run's face is embedded even without characters: its metrics set the line's height.
                for (const face of [run.fontFace, ...lineStartFaces]) {
                    request(face, run.bold, run.italic, face === run.fontFace ? "" : run.text);
                }

                // A cluster goes to the run's faces in order up to the first whose font maps all of it: a browser
                // draws it there, so the faces after it never do (a CJK face's fallback CJK face would otherwise
                // carry the same ideographs again). A non-breaking hyphen is drawn as another character: all faces.
                for (const { segment } of GRAPHEMES.segment(run.text)) {
                    for (const face of [run.fontFace, ...(run.fallbackFaces ?? [])]) {
                        request(face, run.bold, run.italic, segment);
                        const key = `${face.toLowerCase()}\u0000${run.bold}\u0000${run.italic}`;
                        let cmap = coverage.get(key);

                        if (cmap === undefined) {
                            const found = resolve(face, run.bold, run.italic);

                            cmap = new Map();
                            try {
                                if (typeof found === "object" && found !== null && found.kind === "font") {
                                    const { field, field32 } = sfntTables(found.bytes, found.index, "subsetFont");

                                    cmap = unicodeGlyphs(field, field32, "subsetFont");
                                }
                            } catch {
                                // An unreadable font maps nothing here; the loop below reports it.
                            }

                            coverage.set(key, cmap);
                        }

                        let covered = !segment.includes(String.fromCodePoint(NON_BREAKING_HYPHEN));

                        for (const character of segment) {
                            covered &&= cmap.has(character.codePointAt(0) ?? 0);
                        }

                        if (covered) {
                            break;
                        }
                    }
                }
            }

            const [first] = paragraph.runs;

            // The marker is drawn in the first run's faces, at the box's weight and style.
            if (paragraph.bullet && first) {
                for (const face of [first.fontFace, ...(first.fallbackFaces ?? [])]) {
                    request(face, false, false, `${paragraph.bullet.marker}${String.fromCodePoint(NO_BREAK_SPACE)}`);
                }
            }
        }
    }

    // Each embedded face by face name and its own weight and style: a bold request that resolves to the regular file
    // shares that face, which Chromium then emboldens as it does the installed one.
    const faces = new Map<string, { face: string; weight: number; italic: boolean; bytes: Uint8Array; index: number; characters: Set<number>; whole: boolean }>();
    const sorted = [...requests.values()].sort((a, b) => (a.face.toLowerCase() < b.face.toLowerCase() ? -1 : a.face.toLowerCase() > b.face.toLowerCase() ? 1 : Number(a.bold) - Number(b.bold) || Number(a.italic) - Number(b.italic)));
    const style = (bold: boolean, italic: boolean) => (bold ? (italic ? "bold italic" : "bold") : italic ? "italic" : "regular");

    for (const { face, bold, italic, characters } of sorted) {
        const found = resolve(face, bold, italic);

        if (typeof found !== "object" || found === null || !["font", "unknown", "unreadable"].includes(found.kind)) {
            return {
                kind: "invalid",
                message: `PuppeteerGen option \`resolveFontFile\` returned ${JSON.stringify(found)} for ${JSON.stringify(face)}; return { kind: "font", bytes, index }, { kind: "unknown" } or { kind: "unreadable", face, path, reason }.`,
            };
        }

        if (found.kind === "unknown") {
            continue;
        }

        if (found.kind === "unreadable") {
            warn(`embedFonts: the ${style(bold, italic)} font of "${face}" is not embedded: ${found.path} could not be read (${found.reason})`);
            continue;
        }

        if (!(found.bytes instanceof Uint8Array) || !Number.isInteger(found.index) || found.index < 0) {
            return { kind: "invalid", message: `PuppeteerGen option \`resolveFontFile\` returned a font for ${JSON.stringify(face)} whose bytes are not a Uint8Array or whose index is not a non-negative integer.` };
        }

        // The face's weight, style and licence; a font without them cannot be embedded.
        let descriptor: { weight: number; italic: boolean; fsType: number };

        try {
            const { field } = sfntTables(found.bytes, found.index, "subsetFont");
            const italicBits = (field("OS/2", OS2_FS_SELECTION, "fsSelection") & 1) !== 0 || (field("head", HEAD_MAC_STYLE, "macStyle") & ITALIC_BITS) !== 0;

            descriptor = { weight: Math.min(MAX_WEIGHT, Math.max(MIN_WEIGHT, field("OS/2", OS2_WEIGHT_CLASS, "usWeightClass"))), italic: italicBits, fsType: field("OS/2", OS2_FS_TYPE, "fsType") };
        } catch (error) {
            warn(`embedFonts: the ${style(bold, italic)} font of "${face}" is not embedded: ${error instanceof Error ? error.message : String(error)}`);
            continue;
        }

        const forbidden = descriptor.fsType & FS_TYPE_RESTRICTED ? "1 (restricted licence embedding)" : descriptor.fsType & FS_TYPE_BITMAP_ONLY ? "9 (bitmap embedding only)" : undefined;

        if (forbidden !== undefined) {
            warn(`embedFonts: the ${style(bold, italic)} font of "${face}" is not embedded: its licence forbids it (OS/2 fsType bit ${forbidden}); the renderer draws the face from its own fonts`);
            continue;
        }

        const key = `${face.toLowerCase()}\u0000${descriptor.weight}\u0000${descriptor.italic}`;
        const existing = faces.get(key);

        if (existing) {
            for (const codePoint of characters) {
                existing.characters.add(codePoint);
            }
        } else {
            faces.set(key, { face, weight: descriptor.weight, italic: descriptor.italic, bytes: found.bytes, index: found.index, characters: new Set(characters), whole: (descriptor.fsType & FS_TYPE_NO_SUBSETTING) !== 0 });
        }
    }

    const rules: string[] = [];

    for (const face of faces.values()) {
        const subset = subsetFont(face.bytes, face.index, face.whole ? "whole" : face.characters);

        if (subset.kind === "invalid") {
            warn(`embedFonts: the font of "${face.face}" (weight ${face.weight}${face.italic ? ", italic" : ""}) is not embedded: ${subset.reason}`);
            continue;
        }

        // `<` escaped as CSS reads it, so a face name cannot close the <style> element it is written in.
        rules.push(`@font-face { font-family: ${fontFamilyCSS(face.face).replaceAll("<", "\\3c ")}; font-style: ${face.italic ? "italic" : "normal"}; font-weight: ${face.weight}; src: url(${dataUri(woffFont(subset.bytes), "font/woff")}); }`);
    }

    return { kind: "css", css: rules.join("\n") };
}
