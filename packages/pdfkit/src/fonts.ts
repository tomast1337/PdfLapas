// The renderer's fonts: parsed once with fontkit when the renderer is created, matched to each run's face, and
// searched per character for a face that has its glyph (Chromium's and pdf-core's per-character fallback).
import { create, type Font } from "fontkit";

/** Where a face comes from, as a component display list names it: face `index` of the caller's font file `file`, or the deck's `font`th embedded font. */
/**
 * Font buffers a renderer may read without copying them: a pool worker's views of the pool's shared memory, which no
 * caller can write. Not exported from the package.
 */
export const OWNED_FONTS = new WeakSet<Uint8Array>();

export type FaceSource = { readonly kind: "file"; readonly file: number; readonly index: number } | { readonly kind: "embedded"; readonly font: number };

/** One face of the caller's font files. `key` names it in the PDFKit document. */
export type Face = {
    readonly key: string;
    readonly font: Font;
    readonly families: readonly string[];
    readonly bold: boolean;
    readonly italic: boolean;
    readonly source: FaceSource;
    /** Outline glyphs PDFKit embeds, or colour bitmaps (CBLC and CBDT) a component draws as images: fontkit gives such a face no glyphs, so no run is shaped in it. */
    readonly glyphs: { readonly kind: "outline" } | { readonly kind: "bitmap"; readonly cblc: Uint8Array; readonly cbdt: Uint8Array };
};

/** What a run asks for: `font-family` (its face, then the target's fallback faces), `lang`, `font-weight: bold`, `font-style: italic`. */
export type FaceRequest = {
    readonly family: string;
    readonly fallbacks: readonly string[];
    readonly lang?: string;
    readonly bold: boolean;
    readonly italic: boolean;
};

/** The faces a run's characters are looked up in, in order, and whether its own face (or alias) was among them. */
export type FaceChain = {
    readonly faces: readonly Face[];
    readonly found: boolean;
};

/** A face's upright ascent and descent per em, from its vhea table: what an upright glyph steps (pdf-core's `vertical_metrics`). */
export type UprightMetrics = { readonly kind: "vhea"; readonly ascent: number; readonly descent: number } | { readonly kind: "none" };

/** The face's vhea ascender and descender per em; none without a vhea table or with an ascender of 0 or less. */
export function uprightMetrics(face: Face): UprightMetrics {
    // `as`: fontkit parses vhea but does not declare it. It reads the table's Fixed version as a uint16, so each field
    // it names is the one before it in the table: its `descent` is the ascender and its `lineGap` the descender.
    const vhea = (face.font as unknown as { vhea?: { descent: number; lineGap: number } }).vhea;
    const units = face.font.unitsPerEm;

    if (!vhea || vhea.descent <= 0 || units <= 0) {
        return { kind: "none" };
    }

    return { kind: "vhea", ascent: vhea.descent / units, descent: Math.abs(vhea.lineGap) / units };
}

// The metric-compatible face the visual image's fontconfig (30-metric-aliases.conf) picks for an Office face, and the
// faces tried after it: the same table as crates/pdf-core/src/text/font.rs, so both renderers draw a deck in one face.
const METRIC_ALIASES: Readonly<Record<string, string>> = Object.freeze({
    calibri: "carlito",
    "calibri light": "carlito",
    cambria: "caladea",
    arial: "liberation sans",
    helvetica: "liberation sans",
    "arial narrow": "liberation sans narrow",
    "times new roman": "liberation serif",
    times: "liberation serif",
    "courier new": "liberation mono",
    courier: "liberation mono",
});
const FALLBACK_FAMILIES: readonly string[] = Object.freeze(["dejavu sans", "liberation sans", "noto sans cjk jp"]);
/** The CJK face tried for a run's `lang` before FALLBACK_FAMILIES: pdf-core's CJK_FALLBACK_BY_LANG, after Chromium. */
const CJK_FALLBACK_BY_LANG: Readonly<Record<string, string>> = Object.freeze({
    ja: "noto sans cjk jp",
    ko: "noto sans cjk kr",
    "zh-cn": "noto sans cjk sc",
    "zh-tw": "noto sans cjk tc",
    "zh-hk": "noto sans cjk hk",
});
/** Tables that hold glyph outlines; a face without them is drawn only from its colour bitmaps (CBLC and CBDT), if it has them. */
const OUTLINE_TABLES: readonly string[] = Object.freeze(["glyf", "CFF ", "CFF2"]);
/** Tables fontkit reads to lay out and PDFKit to embed a face (`loca` with `glyf` only); a face without one fails mid-render. */
const REQUIRED_TABLES: readonly string[] = Object.freeze(["head", "hhea", "maxp", "hmtx", "cmap", "loca"]);
/** The character whose outline is read when a face is loaded ('A', or .notdef where the face has none). */
const SAMPLE_CODE_POINT = 0x41;
const BOLD_WEIGHT = 600;
/**
 * Name table ids a run's face matches, as PowerPoint finds a face: the legacy family (1), which names a weight beyond
 * regular and bold on its own ("Calibri Light", "Arial Black"), the full name (4) and the typographic family (16).
 */
const FAMILY_NAMES: readonly string[] = Object.freeze(["fontFamily", "fullName", "preferredFamily"]);

/** Font files that cannot be drawn: `message` names the file and why, for the renderer's error. */
export type InvalidFonts = { readonly kind: "invalid"; readonly message: string; readonly cause?: unknown };

/** Parses the caller's font files (TTF, OTF or TTC); `invalid` names the file that holds no usable face. */
export function parseFonts(files: readonly Uint8Array[]): { readonly kind: "faces"; readonly faces: Face[] } | InvalidFonts {
    const faces: Face[] = [];

    for (const [index, bytes] of files.entries()) {
        let parsed: ReturnType<typeof create>;

        try {
            parsed = create(bytes as Buffer); // `as`: fontkit reads any Uint8Array; its types name Node's Buffer
        } catch (error) {
            return { kind: "invalid", message: `Font #${index} is not a TTF, OTF or TTC font file`, cause: error };
        }

        const fonts = "fonts" in parsed ? parsed.fonts : [parsed];
        const drawable: { font: Font; index: number; glyphs: Face["glyphs"] }[] = [];

        for (const [face, font] of fonts.entries()) {
            // `as`: fontkit keeps the table directory on the font, each table's place in the file; @types/fontkit does not declare it.
            const tables = (font as unknown as { directory?: { tables?: Record<string, { offset: number; length: number }> } }).directory?.tables ?? {};
            const { CBLC: cblc, CBDT: cbdt } = tables;

            if (OUTLINE_TABLES.some(tag => tag in tables)) {
                drawable.push({ font, index: face, glyphs: { kind: "outline" } });
            } else if (cblc && cbdt) {
                drawable.push({ font, index: face, glyphs: { kind: "bitmap", cblc: bytes.subarray(cblc.offset, cblc.offset + cblc.length), cbdt: bytes.subarray(cbdt.offset, cbdt.offset + cbdt.length) } });
            }
        }

        if (!drawable.length) {
            return { kind: "invalid", message: `Font #${index} contains no usable font faces (PDFKit draws outline glyphs and CBDT colour bitmaps, not sbix, COLR or SVG colour fonts)` };
        }

        for (const { font, index: face, glyphs } of drawable) {
            // `as`: as above, the table directory @types/fontkit does not declare.
            const tables = (font as unknown as { directory?: { tables?: Record<string, unknown> } }).directory?.tables ?? {};
            const missing = REQUIRED_TABLES.filter(tag => !(tag in tables) && (tag !== "loca" || "glyf" in tables));

            if (missing.length) {
                return { kind: "invalid", message: `Font #${index} has no '${missing.join("', '")}' table, which PDFKit needs to lay out and embed its glyphs; pass the complete font file` };
            }

            const families: string[] = [];

            for (const name of FAMILY_NAMES) {
                const family = font.getName(name, "en")?.toLowerCase();

                if (family) {
                    families.push(family);
                }
            }

            if (!families.length) {
                return { kind: "invalid", message: `Font #${index} has no family name in its 'name' table, so no run's font-family can select it; pass a font with a name table` };
            }

            // fontkit reads a table only when it is first used: one outline and the style tables now fail here, naming the
            // file, not mid-render.
            let style: { readonly bold: boolean; readonly italic: boolean };

            try {
                // fontkit gives a bitmap face no glyph objects.
                if (glyphs.kind === "outline") {
                    void font.glyphForCodePoint(SAMPLE_CODE_POINT).path;
                }

                const os2 = font["OS/2"] as { usWeightClass?: number; fsSelection?: { italic?: boolean; bold?: boolean } } | undefined; // `as`: the declared Os2Table omits these fields

                style = { bold: (os2?.fsSelection?.bold ?? false) || (os2?.usWeightClass ?? 0) >= BOLD_WEIGHT, italic: (os2?.fsSelection?.italic ?? false) || font.italicAngle !== 0 };
            } catch (error) {
                return { kind: "invalid", message: `Font #${index} cannot draw its glyphs (${error instanceof Error ? error.message : String(error)}); the file is damaged`, cause: error };
            }

            faces.push({ key: `F${faces.length}`, font, families: [...new Set(families)], ...style, source: { kind: "file", file: index, index: face }, glyphs });
        }
    }

    return { kind: "faces", faces };
}

/** One `@font-face` rule as toHtml() writes it (docs/HTML_PROFILE.md, "Embedded fonts"): family, style, weight, base64 font. */
const FONT_FACE_RULE = /^@font-face \{ font-family: "((?:[^"\\]|\\.)*)"; font-style: (normal|italic); font-weight: (\d{1,4}); src: url\(data:font\/(?:ttf|otf|woff2?);base64,([A-Za-z0-9+/]*={0,2})\); \}$/;
const MAX_FONT_WEIGHT = 1000;

/**
 * `<style id="pdflapas-fonts">`'s fonts ahead of `faces`, each family in place of the caller's faces of that family, as a
 * browser's @font-face family hides the local one. `invalid` names the family for a rule outside the profile's form or a
 * font PDFKit cannot draw; the bytes are checked as parseFonts() checks the caller's.
 */
export function withEmbeddedFaces(css: string, faces: readonly Face[]): { readonly kind: "faces"; readonly faces: readonly Face[] } | InvalidFonts {
    const embedded: Face[] = [];
    let rules = 0;

    for (const rule of css.split("\n")) {
        if (!rule.trim()) {
            continue;
        }

        const font = rules++;

        const match = FONT_FACE_RULE.exec(rule.trim());
        const weight = Number(match?.[3]);

        if (!match || weight < 1 || weight > MAX_FONT_WEIGHT) {
            return { kind: "invalid", message: `invalid PdfLapas HTML: <style id="pdflapas-fonts"> holds ${JSON.stringify(rule.slice(0, 80))}, not an @font-face rule of the profile's form` };
        }

        // `\3c ` is `<`; any other `\` escapes the next character.
        const family = (match[1] ?? "").replace(/\\(?:3c |(.))/g, (_, character: string | undefined) => character ?? "<");
        const cannotDraw = `invalid PdfLapas HTML: the @font-face font of ${JSON.stringify(family)} cannot be drawn: `;
        let bytes: Uint8Array;

        try {
            bytes = Uint8Array.from(atob(match[4] ?? ""), character => character.charCodeAt(0));
        } catch (error) {
            return { kind: "invalid", message: `${cannotDraw}${error instanceof Error ? error.message : String(error)}`, cause: error };
        }

        const parsed = parseFonts([bytes]);

        if (parsed.kind === "invalid") {
            // The cause is the Error parseFonts' message went into before, so `cause.message` reads as it did.
            return { kind: "invalid", message: `${cannotDraw}${parsed.message}`, cause: new Error(parsed.message, { cause: parsed.cause }) };
        }

        for (const face of parsed.faces) {
            embedded.push({ ...face, key: `E${embedded.length}`, families: [family.toLowerCase()], bold: weight >= BOLD_WEIGHT, italic: match[2] === "italic", source: { kind: "embedded", font } });
        }
    }

    const hidden = new Set<string>();

    for (const face of embedded) {
        hidden.add(face.families[0] ?? "");
    }

    const kept: Face[] = [];

    for (const face of faces) {
        const families = face.families.filter(family => !hidden.has(family));

        if (families.length) {
            kept.push(families.length === face.families.length ? face : { ...face, families });
        }
    }

    return { kind: "faces", faces: [...embedded, ...kept] };
}

/** The face of `family` that best matches the requested style: exact, then the same weight, then any. */
function bestFace(faces: readonly Face[], family: string, bold: boolean, italic: boolean): { kind: "face"; face: Face } | { kind: "none" } {
    const candidates = faces.filter(face => face.families.includes(family));
    const face = candidates.find(candidate => candidate.bold === bold && candidate.italic === italic) ?? candidates.find(candidate => candidate.bold === bold) ?? candidates[0];

    return face === undefined ? { kind: "none" } : { kind: "face", face };
}

/** A family's face, or its metric alias's when the family has none: fontconfig aliases only a face it has no font for. */
function familyFace(faces: readonly Face[], family: string, bold: boolean, italic: boolean): { kind: "face"; face: Face } | { kind: "none" } {
    const name = family.toLowerCase();
    // Own keys only: a family from the HTML such as `constructor` must not find Object's prototype.
    const alias = Object.hasOwn(METRIC_ALIASES, name) ? METRIC_ALIASES[name] : undefined;
    const own = bestFace(faces, name, bold, italic);

    if (own.kind === "face" || !alias) {
        return own;
    }

    return bestFace(faces, alias, bold, italic);
}

/**
 * The lookup chain for a request, as pdf-core's `family_stack`: its face (or metric alias), its fallback faces (each
 * or its alias), the CJK face of its `lang`, then the fallback families. Outline faces only.
 */
export function faceChain(all: readonly Face[], { family, fallbacks, lang, bold, italic }: FaceRequest): FaceChain {
    // A bitmap face has no glyphs fontkit can shape: only a component's display list draws in it.
    const faces = all.filter(face => face.glyphs.kind === "outline");
    const own = familyFace(faces, family, bold, italic);
    const byLang = lang !== undefined && Object.hasOwn(CJK_FALLBACK_BY_LANG, lang.toLowerCase()) ? CJK_FALLBACK_BY_LANG[lang.toLowerCase()] : undefined;
    const chain: Face[] = own.kind === "face" ? [own.face] : [];

    for (const name of [...fallbacks, ...(byLang ? [byLang] : []), ...FALLBACK_FAMILIES]) {
        const fallback = familyFace(faces, name, bold, italic);

        if (fallback.kind === "face") {
            chain.push(fallback.face);
        }
    }

    if (faces[0] !== undefined) {
        chain.push(faces[0]);
    }

    return { faces: [...new Set(chain)], found: own.kind === "face" };
}
