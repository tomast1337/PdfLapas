// The core spec drawn through the compatibility layer (#459, phase 1): each spec value resolved through core's
// inheritance chain and handed to PuppeteerGen as an explicit PptxGenJS option, so no PptxGenJS default or quirk decides it.
import type PptxGenJS from "pptxgenjs";
import { type ComponentProps, type LayoutWarning, type LayoutWarningCode, POINTS_PER_INCH, type PresentationRenderer } from "@pdflapas/model";
import type { ComponentDefinition } from "#src/components/types";
import { PPTX_DEFAULTS } from "#src/defaults";
import type { ImageSourceOptions } from "#src/normalize/image";
import { KEEP_RUN_TEXT } from "#src/normalize/table/pagination";
import { PAGE_SIZES, type PageSizeInput } from "#src/pageLayouts";
import type { PuppeteerGen, TextMeasurement } from "#src/PuppeteerGen";
import { CORE_RENDERING_TARGET, RENDERING_TARGETS, type RenderingTarget } from "#src/target/index";
import { ALIGN_LAST, PAGE_NUMBER_FORMAT, PARAGRAPH_ID, ROW_ID, SPEC_ID } from "#src/normalize/specId";
import { specRegions, type SpecRegion } from "./regions";
import { checkedExpansion, type ExpandOptions } from "./expand";
import { checkedSpec, CoreValidationError, rowCells, specIdIndex } from "./schema";
import { type FlowLayout, layoutFlows } from "./flow";
import { LayoutError } from "#src/LayoutError";
import type { BoxStyle, CellLine, Coord, DocumentInput, DocumentSpec, Frame, Link, Paragraph, ParagraphStyle, TextSpec, TextStyle } from "./spec";

/**
 * What CoreOptions `components` registers definitions with, as PuppeteerGen registerComponent() does; the React adapter's
 * registerReactComponent() takes it.
 *
 * @experimental The core spec may change in a minor release.
 */
export type ComponentRegistrar = {
    registerComponent<Props extends object = ComponentProps>(type: string, version: number, definition: ComponentDefinition<Props>): ComponentRegistrar;
};

/**
 * The values a spec leaves unset, before a text box's `style`, the paragraph and the run override them. A text box is
 * top-aligned with PowerPoint's Normal inset (top, right, bottom, left, in points), wraps, and has no fill or line; a
 * table cell takes the same text style, `valign` and `inset`, and has no fill or border. A paginated table repeats no
 * header rows and continues 0.5in from the top of each new page. A bullet is "•", a number "1." counting from 1, both
 * with a 27pt hanging indent at level 0; a tab stop is left-aligned.
 *
 * @experimental The core spec may change in a minor release.
 */
export const CORE_DEFAULTS = Object.freeze({
    font: PPTX_DEFAULTS.theme.bodyFontFace,
    size: PPTX_DEFAULTS.text.fontSizePt,
    color: "#000000",
    bold: false,
    italic: false,
    underline: false,
    strike: false,
    baseline: "normal",
    align: "left",
    lineSpacing: Object.freeze({ multiple: 1 }),
    spaceBefore: 0,
    spaceAfter: 0,
    valign: "top",
    inset: Object.freeze(PPTX_DEFAULTS.text.marginIn.map(side => side * POINTS_PER_INCH)) as readonly [number, number, number, number],
    wrap: true,
    paginate: Object.freeze({ headerRows: 0, startY: PPTX_DEFAULTS.slide.marginIn, lineWeight: 0, charWeight: 0 }),
    shadow: Object.freeze({ type: "outer", color: "#000000", opacity: 0.75, blur: 8, offset: 4, angle: 270 }),
    bulletChar: PPTX_DEFAULTS.bullet.character,
    numberStyle: PPTX_DEFAULTS.bullet.numberType,
    numberStart: PPTX_DEFAULTS.bullet.numberStartAt,
    bulletIndent: PPTX_DEFAULTS.bullet.indentPt,
    bulletLevel: 0,
    tabAlign: "left",
} as const);

/**
 * Options of toModel(), toHtml() and toPdf().
 *
 * @experimental The core spec may change in a minor release.
 */
export type CoreOptions = ExpandOptions & {
    /** Whose rendering the layout matches: "powerpoint" (the default) or "libreoffice". */
    target?: RenderingTarget;
    /** Draws the HTML in toPdf(). Default under Node: the shared WASM renderer; the browser build needs one. */
    renderer?: PresentationRenderer;
    /**
     * Limits and confinement of image paths and URLs, as PuppeteerGen's option: `baseDir`, `allowLocalPaths`,
     * `allowRemote`, `allowedHosts` and the size and time limits. A server building specs it did not write sets them.
     */
    imageSources?: ImageSourceOptions;
    /**
     * Registers the definitions of the spec's components, called once per build. A component whose type and version it
     * does not register is a CoreValidationError.
     */
    components?: (registrar: ComponentRegistrar) => void;
    /** Layout warning codes that are errors: toHtml() and toPdf() throw a LayoutError listing them (PuppeteerGen `layoutErrors`). */
    layoutErrors?: readonly LayoutWarningCode[];
    /** Also return `regions`: where each spec node with an `id` lies on the pages (SpecRegion). Default false. */
    regions?: boolean;
};

/**
 * A result, what was laid out differently than asked without failing (PuppeteerGen `warnings()`), the layout that is
 * clearly broken (PuppeteerGen `measuredLayoutWarnings()` for toHtml() and toPdf(), `layoutWarnings()` for the
 * synchronous toModel(), docs/SNAPSHOTS.md) and, with CoreOptions `regions`, where each spec node with an `id` lies on
 * the pages.
 *
 * @experimental The core spec may change in a minor release.
 */
export type Built<T> = { value: T; warnings: readonly string[]; layoutWarnings: readonly LayoutWarning[]; regions?: readonly SpecRegion[]; flows?: readonly FlowLayout[] };

/** A document's flows as layoutFlows() laid them out. */
type Layout = { flows: FlowLayout[]; continued: ReadonlyMap<string, string> };

/**
 * `value` with the deck's warnings, its layout warnings and, when asked, the regions of the spec's ids; with the
 * document's flows when it has any, their overflow in the layout warnings.
 */
export function built<T>(value: T, deck: PuppeteerGen, spec: DocumentSpec, options: CoreOptions, layoutWarnings: readonly LayoutWarning[], layout?: Layout): Built<T> {
    return {
        value,
        warnings: deck.warnings(),
        layoutWarnings: layout ? withFlowWarnings(layoutWarnings, deck, layout) : layoutWarnings,
        ...(options.regions ? { regions: specRegions(deck.frozenModel(), specIdIndex(spec), layout?.continued) } : {}),
        ...(layout ? { flows: drawnFlows(layout.flows, deck) } : {}),
    };
}

/** `flows` with each box's `page` the deck's slide that draws it, which a paginated table's continuation pages push on. */
function drawnFlows(flows: readonly FlowLayout[], deck: PuppeteerGen): FlowLayout[] {
    const slideOf = new Map<string, number>();

    for (const [slide, { objects }] of deck.frozenModel().slides.entries()) {
        for (const object of objects) {
            if (object.style.id !== undefined) {
                slideOf.set(object.style.id, slide);
            }
        }
    }

    const drawn: FlowLayout[] = [];

    for (const flow of flows) {
        const boxes = [];

        for (const box of flow.boxes) {
            boxes.push({ ...box, page: slideOf.get(box.id) ?? box.page });
        }

        drawn.push({ ...flow, boxes });
    }

    return drawn;
}

/**
 * `warnings` with a `textOverflow` for each flow whose text did not all fit, on its last box, in page and paint order,
 * unless `warnings` has it. The box is found in the model, where a paginated table's continuation pages count.
 */
export function withFlowWarnings(warnings: readonly LayoutWarning[], deck: PuppeteerGen, layout: Layout): LayoutWarning[] {
    const merged = [...warnings];
    const slides = deck.frozenModel().slides;

    for (const flow of layout.flows) {
        const last = flow.boxes.at(-1);

        if (flow.overflow.length === 0 || last === undefined) {
            continue;
        }

        for (const [slide, { objects }] of slides.entries()) {
            const object = objects.findIndex(drawn => drawn.style.id === last.id);

            // A box the measured warnings already report overflows once.
            if (object < 0 || merged.some(other => other.code === "textOverflow" && other.page === slide + 1 && other.object === object)) {
                continue;
            }

            const warning: LayoutWarning = { code: "textOverflow", page: slide + 1, object, id: last.id };
            const at = merged.findIndex(other => other.page > warning.page || (other.page === warning.page && other.object > object));

            merged.splice(at < 0 ? merged.length : at, 0, warning);
        }
    }

    return merged;
}

const PAGE_SIZE_NAMES = {
    "16:9": PAGE_SIZES.SCREEN_16X9.landscape,
    "16:10": PAGE_SIZES.SCREEN_16X10.landscape,
    "4:3": PAGE_SIZES.SCREEN_4X3.landscape,
    A4: PAGE_SIZES.A4.landscape,
    letter: PAGE_SIZES.LETTER.landscape,
} as const;

const LINE_FEED = /\r\n?|\n/;

/** Inches of a frame value: a percentage is of `page` inches, as PptxGenJS reads it. */
function inches(value: Coord, page: number): number {
    return typeof value === "number" ? value : (Number.parseFloat(value) / 100) * page;
}
const STRIKES = { single: "sngStrike", double: "dblStrike" } as const;
const TAB_ALIGNMENTS = { left: "l", center: "ctr", right: "r", decimal: "dec" } as const;

/** A link as a PptxGenJS `hyperlink`. */
function hyperlink(link: Link): PptxGenJS.HyperlinkProps {
    return "url" in link ? { url: link.url } : { slide: link.page };
}

/** A frame and box style as PptxGenJS options; a fill and line only when the spec has them. */
function placed(frame: Frame, box: BoxStyle | undefined): PptxGenJS.ShapeProps {
    const line = box?.line;

    return {
        x: frame.x,
        y: frame.y,
        w: frame.w,
        h: frame.h,
        rotate: frame.rotate ?? 0,
        flipH: frame.flipH ?? false,
        flipV: frame.flipV ?? false,
        ...(box?.fill ? { fill: { type: "solid", color: box.fill.slice(1), transparency: 0 } } : {}),
        ...(line ? { line: { type: "solid", color: line.color.slice(1), width: line.width, dashType: line.dash ?? "solid" } } : {}),
    };
}

/** `style` without its undefined fields, so spreading it over an inherited style keeps the inherited values. */
function setFields<T extends object>(style: T): Partial<T> {
    const set: Partial<T> = {};

    // `as`: Object.keys lists the own keys of `style`, a T.
    for (const key of Object.keys(style) as (keyof T)[]) {
        if (style[key] !== undefined) {
            set[key] = style[key];
        }
    }

    return set;
}

/** Content as addText() runs: one per piece of text, each with its own options object holding every inherited value (no #645 sharing). */
function textRuns(content: string | readonly Paragraph[], base: Required<Omit<TextStyle & ParagraphStyle, "letterSpacing" | "highlight" | "link" | "bullet" | "tabStops">> & TextStyle & ParagraphStyle): PptxGenJS.TextProps[] {
    // A string is one paragraph per line feed.
    const paragraphs: readonly Paragraph[] = typeof content === "string" ? content.split(LINE_FEED).map(line => ({ runs: [line] })) : content;
    const runs: PptxGenJS.TextProps[] = [];

    for (const [paragraphIndex, { runs: paragraphRuns, id, alignLast, ...paragraphStyle }] of paragraphs.entries()) {
        const inherited = { ...base, ...setFields(paragraphStyle) };
        const lastParagraph = paragraphIndex === paragraphs.length - 1;
        const { bullet, tabStops } = inherited;
        // A bullet and tab stops as PptxGenJS reads them, only when set, so a paragraph without them is drawn from the
        // options it always was. PptxGenJS 4.0.1 reads a number's style from `style`, not `numberType`, and writes no
        // bullet at all for an object with `type: "bullet"`, so a character bullet goes without a type.
        const paragraphOptions: PptxGenJS.TextPropsOptions = {
            ...(bullet
                ? {
                      bullet:
                          bullet.type === "number"
                              ? { type: "number", style: bullet.style ?? CORE_DEFAULTS.numberStyle, numberStartAt: bullet.start ?? CORE_DEFAULTS.numberStart, indent: bullet.indent ?? CORE_DEFAULTS.bulletIndent }
                              : { characterCode: (bullet.char ?? CORE_DEFAULTS.bulletChar).charCodeAt(0).toString(16).toUpperCase().padStart(4, "0"), indent: bullet.indent ?? CORE_DEFAULTS.bulletIndent },
                      indentLevel: bullet.level ?? CORE_DEFAULTS.bulletLevel,
                  }
                : {}),
            ...(tabStops === undefined ? {} : { tabStops: tabStops.map(stop => ({ position: stop.position, alignment: TAB_ALIGNMENTS[stop.align ?? CORE_DEFAULTS.tabAlign] })) }),
        };

        for (const [runIndex, run] of paragraphRuns.entries()) {
            const { text, ...runStyle } = typeof run === "string" ? { text: run } : run;
            const style = { ...inherited, ...setFields(runStyle) };
            const spacing = style.lineSpacing;
            // A line feed inside a run is a line break in the paragraph: the next piece starts a new line.
            const pieces = text.split(LINE_FEED);

            for (const [pieceIndex, piece] of pieces.entries()) {
                runs.push({
                    text: piece,
                    options: {
                        fontFace: style.font,
                        fontSize: style.size,
                        color: style.color.slice(1),
                        bold: style.bold,
                        italic: style.italic,
                        underline: { style: style.underline ? "sng" : "none" },
                        strike: style.strike === false ? false : STRIKES[style.strike],
                        superscript: style.baseline === "super",
                        subscript: style.baseline === "sub",
                        align: style.align,
                        ...("exact" in spacing ? { lineSpacing: spacing.exact } : { lineSpacingMultiple: spacing.multiple }),
                        paraSpaceBefore: style.spaceBefore,
                        paraSpaceAfter: style.spaceAfter,
                        // The last piece of a paragraph ends it, but in the last paragraph.
                        breakLine: !lastParagraph && runIndex === paragraphRuns.length - 1 && pieceIndex === pieces.length - 1,
                        softBreakBefore: pieceIndex > 0,
                        // Absent means none; PptxGenJS writes kern="0" for any charSpacing, so 0 is not the same as unset.
                        ...(style.letterSpacing === undefined ? {} : { charSpacing: style.letterSpacing }),
                        ...(style.highlight === undefined ? {} : { highlight: style.highlight.slice(1) }),
                        ...(style.link === undefined ? {} : { hyperlink: hyperlink(style.link) }),
                        ...paragraphOptions,
                        ...(id === undefined ? {} : { [PARAGRAPH_ID]: id }),
                        ...(alignLast ? { [ALIGN_LAST]: true } : {}),
                    },
                });
            }
        }
    }

    return runs;
}

/** A text box spec as addText()'s runs and options, each value resolved through core's inheritance chain. */
function textBox(object: TextSpec): { runs: PptxGenJS.TextProps[]; options: PptxGenJS.TextPropsOptions } {
    const { frame, content, style: boxStyle = {}, valign = CORE_DEFAULTS.valign, inset = CORE_DEFAULTS.inset, wrap = CORE_DEFAULTS.wrap, box } = object;
    const base = { ...CORE_DEFAULTS, ...setFields(boxStyle) };
    const [top, right, bottom, left] = typeof inset === "number" ? [inset, inset, inset, inset] : inset;

    // The box's size, face and colour mark its empty paragraphs; PptxGenJS writes them onto runs that leave them
    // falsy, which no run does. `margin` is read as [left, right, bottom, top] in points (textMarginPixels).
    return { runs: textRuns(content, base), options: { ...placed(frame, box), fontFace: base.font, fontSize: base.size, color: base.color.slice(1), valign, margin: [left, right, bottom, top], wrap, fit: "none" } };
}

/**
 * Options of measureText(): the text box's `width` in inches (a number, not a percentage), and its `style`, `inset`
 * and `wrap` as a text spec has them, with the `target` and `renderer` of toPdf().
 *
 * @experimental The core spec may change in a minor release.
 */
export type MeasureTextOptions = Pick<TextSpec, "style" | "inset" | "wrap"> & Pick<CoreOptions, "target" | "renderer"> & { width: number };

/**
 * The lines of `content` in a top-aligned text box `options.width` inches wide, as toPdf() draws a text spec of that
 * content and options: the spec checked, then measured by the deck (PuppeteerGen measureText()). Throws
 * CoreValidationError for invalid content or options.
 */
export async function measureSpecText<T extends PuppeteerGen>(
    content: TextSpec["content"],
    options: MeasureTextOptions,
    Deck: new (pageSize: PageSizeInput, options: { target: RenderingTarget; renderer?: PresentationRenderer }) => T,
): Promise<TextMeasurement> {
    const { width, style, inset, wrap, target, renderer } = options;
    // The box is as tall as the page; top-aligned and never shrunk, its height moves none of its lines.
    const height = PAGE_SIZE_NAMES["16:9"].height;
    const object: TextSpec = { kind: "text", frame: { x: 0, y: 0, w: width, h: height }, content, ...(style === undefined ? {} : { style }), ...(inset === undefined ? {} : { inset }), ...(wrap === undefined ? {} : { wrap }) };
    const checked = checkedSpec({ version: 1, pageSize: { width, height }, pages: [{ objects: [object] }] });

    if (checked.kind === "invalid") {
        // Each problem named by the argument it is in: the box's `content`, `style`, `inset` or `wrap`, or the `width`.
        const issues = [];

        for (const { path, message } of checked.issues) {
            const inBox = "pages[0].objects[0].";
            let named = path;

            if (path === `${inBox}frame.w` || path === "pageSize.width") {
                named = "width";
            } else if (path.startsWith(inBox)) {
                named = path.slice(inBox.length);
            }

            issues.push({ path: named, message });
        }

        throw new CoreValidationError(issues);
    }

    const [page] = checked.spec.pages;
    const [checkedObject] = page?.objects ?? [];

    // The checked copy of the spec holds the one text box it was given.
    if (checkedObject?.kind !== "text") {
        throw new Error("measureText(): the checked spec lost its text box");
    }

    const deck = new Deck({ width, height, name: "Custom" }, { target: target ?? CORE_RENDERING_TARGET, ...(renderer ? { renderer } : {}) });
    const { runs, options: textOptions } = textBox(checkedObject);

    return deck.measureText(runs, textOptions);
}

/** The constructor of the core or the Node PuppeteerGen, with the options the core passes it. */
type DeckClass<T extends PuppeteerGen> = new (pageSize: PageSizeInput, options: { target: RenderingTarget; renderer?: PresentationRenderer; imageSources?: ImageSourceOptions; layoutErrors?: readonly LayoutWarningCode[] }) => T;

/** The document expanded (expandSpec) and checked. Throws its CoreValidationError, listing every problem. */
export function checkedDocument(input: DocumentInput, options: CoreOptions): DocumentSpec {
    const checked = checkedExpansion(input, options);

    if (checked.kind === "invalid") {
        throw new CoreValidationError(checked.issues);
    }

    return checked.spec;
}

/** The page size of a spec as PuppeteerGen takes it. */
function deckPageSize(spec: DocumentSpec): PageSizeInput & { width: number; height: number } {
    return typeof spec.pageSize === "string" ? PAGE_SIZE_NAMES[spec.pageSize] : { ...spec.pageSize, name: "Custom" };
}

/**
 * The checked document with its flows laid out (layoutFlows()), measured by the `Deck`'s measureText() on the
 * document's target: by `options.renderer` when it measures, else by the Deck's default. The laid-out spec is checked
 * again, for ids its continuation pages name. Without flows, the spec as it is.
 */
export async function laidOutSpec<T extends PuppeteerGen>(spec: DocumentSpec, options: CoreOptions, Deck: DeckClass<T>): Promise<{ spec: DocumentSpec; layout?: Layout }> {
    let flows = false;

    for (const page of spec.pages) {
        for (const object of page.objects) {
            flows ||= object.kind === "flow";
        }
    }

    if (!flows) {
        return { spec };
    }

    const pageSize = deckPageSize(spec);
    const renderer = options.renderer?.measureText ? { renderer: options.renderer } : {};
    const measurer = new Deck(pageSize, { target: options.target ?? CORE_RENDERING_TARGET, ...renderer });
    const emptyNumbered = RENDERING_TARGETS[options.target ?? CORE_RENDERING_TARGET].emptyNumberedParagraph;
    const laid = await layoutFlows(spec, { page: pageSize, inset: CORE_DEFAULTS.inset, emptyNumbered }, async box => {
        const { runs, options: textOptions } = textBox(box);

        return (await measurer.measureText(runs, textOptions)).lines;
    });
    const checked = checkedSpec(laid.spec);

    if (checked.kind === "invalid") {
        throw new CoreValidationError(checked.issues);
    }

    return { spec: checked.spec, layout: { flows: laid.flows, continued: laid.continued } };
}

/**
 * The document expanded, checked, its flows laid out and drawn into a new `Deck`, for toHtml(), toPdf() and snapshot().
 * Throws the LayoutError of `options.layoutErrors` for a flow's overflow here, with the deck's own warnings of those
 * codes, since the deck does not see it.
 */
export async function laidOutDeck<T extends PuppeteerGen>(input: DocumentInput, options: CoreOptions, Deck: DeckClass<T>): Promise<{ deck: T; spec: DocumentSpec; layout?: Layout }> {
    const { spec, layout } = await laidOutSpec(checkedDocument(input, options), options, Deck);
    const deck = specDeck(spec, options, Deck);

    if (layout && options.layoutErrors?.length) {
        const errors = [];

        for (const warning of withFlowWarnings(deck.layoutWarnings(), deck, layout)) {
            if (options.layoutErrors.includes(warning.code)) {
                errors.push(warning);
            }
        }

        if (errors.length) {
            throw new LayoutError(errors);
        }
    }

    return { deck, spec, ...(layout ? { layout } : {}) };
}

/** Refuses a document with flows where the layout cannot measure: toModel(), which is synchronous. */
export function refuseFlows(spec: DocumentSpec): void {
    const issues = [];

    for (const [pageIndex, page] of spec.pages.entries()) {
        for (const [objectIndex, object] of page.objects.entries()) {
            if (object.kind === "flow") {
                issues.push({
                    path: `pages[${pageIndex}].objects[${objectIndex}]`,
                    message: "a flow is laid out by measuring its text, which is asynchronous: pass the spec of await layoutSpec(spec, options) to toModel(), or use toHtml(), toPdf() or snapshot(), which lay it out",
                });
            }
        }
    }

    if (issues.length) {
        throw new CoreValidationError(issues);
    }
}

/**
 * The checked, flow-free spec drawn into a new `Deck` (the core or the Node PuppeteerGen), for toModel(), toHtml() and
 * toPdf(), which let its CoreValidationError through to the caller.
 */
export function specDeck<T extends PuppeteerGen>(spec: DocumentSpec, options: CoreOptions, Deck: DeckClass<T>): T {
    const pageSize = deckPageSize(spec);
    const deck = new Deck(pageSize, {
        target: options.target ?? CORE_RENDERING_TARGET,
        ...(options.renderer ? { renderer: options.renderer } : {}),
        ...(options.imageSources ? { imageSources: options.imageSources } : {}),
        ...(options.layoutErrors ? { layoutErrors: options.layoutErrors } : {}),
    });
    const registered = new Set<string>();
    const registrar: ComponentRegistrar = {
        registerComponent(type, version, definition) {
            deck.registerComponent(type, version, definition);
            registered.add(`${type}@${version}`);

            return registrar;
        },
    };

    options.components?.(registrar);
    // Every component the spec draws must be registered, checked before any page is laid out.
    const unregistered = [];

    for (const [pageIndex, page] of spec.pages.entries()) {
        for (const [objectIndex, object] of page.objects.entries()) {
            const name = object.kind === "component" ? `${object.component.type}@${object.component.version}` : "";

            if (object.kind === "component" && !registered.has(name)) {
                unregistered.push({ path: `pages[${pageIndex}].objects[${objectIndex}].component`, message: `no component ${name} is registered; register it through the "components" option` });
            }
        }
    }

    if (unregistered.length) {
        throw new CoreValidationError(unregistered);
    }

    // Every page and object of the spec, each value resolved through core's inheritance chain.
    for (const [pageIndex, page] of spec.pages.entries()) {
        const slide = deck.addSlide();
        const { background, pageNumber } = page;

        if (background !== undefined) {
            slide.background = "color" in background ? { color: background.color.slice(1) } : { ...background.image };
        }

        if (pageNumber !== undefined) {
            const { frame, style = {}, align = CORE_DEFAULTS.align, valign = CORE_DEFAULTS.valign, inset = CORE_DEFAULTS.inset, format } = pageNumber;
            const [top, right, bottom, left] = typeof inset === "number" ? [inset, inset, inset, inset] : inset;

            // Every option given, so nothing is taken from the slide number another page set (PptxGenJS writes the last one
            // to the master). `margin` is read as [top, right, bottom, left] in points (slideNumberMargin).
            slide.slideNumber = {
                ...frame,
                fontFace: style.font ?? CORE_DEFAULTS.font,
                fontSize: style.size ?? CORE_DEFAULTS.size,
                color: (style.color ?? CORE_DEFAULTS.color).slice(1),
                bold: style.bold ?? CORE_DEFAULTS.bold,
                align,
                valign,
                margin: [top, right, bottom, left],
                ...(format === undefined ? {} : { [PAGE_NUMBER_FORMAT]: format }),
            };
        }

        for (const [objectIndex, object] of page.objects.entries()) {
            // The object's id, on the options it is drawn with (normalizeObjectStyle).
            const objectId = object.id === undefined ? {} : { [SPEC_ID]: object.id };

            if (object.kind === "text") {
                const { runs, options: textOptions } = textBox(object);

                slide.addText(runs, { ...textOptions, ...(object.allowOverlap ? { allowOverlap: true } : {}), ...objectId });
            } else if (object.kind === "image") {
                const { frame, source, sizing, transparency = 0, rounding = false, shadow, altText, link } = object;
                const shade = shadow === undefined ? undefined : { ...CORE_DEFAULTS.shadow, ...setFields(shadow) };

                // PptxGenJS's `w` and `h` are the picture's own size when it has a `sizing`, whose `w` and `h` are the box.
                slide.addImage({
                    ...source,
                    x: frame.x,
                    y: frame.y,
                    w: sizing ? sizing.w : frame.w,
                    h: sizing ? sizing.h : frame.h,
                    ...(sizing ? { sizing: { type: sizing.type, w: frame.w, h: frame.h, ...(sizing.type === "crop" ? { x: sizing.x, y: sizing.y } : {}) } } : {}),
                    rotate: frame.rotate ?? 0,
                    flipH: frame.flipH ?? false,
                    flipV: frame.flipV ?? false,
                    transparency,
                    rounding,
                    // Every field given, so no PptxGenJS default decides one; an angle of 0, which PptxGenJS reads as unset, is 360.
                    ...(shade ? { shadow: { type: shade.type, color: shade.color.slice(1), opacity: shade.opacity, blur: shade.blur, offset: shade.offset, angle: shade.angle || 360 } } : {}),
                    ...(altText === undefined ? {} : { altText }),
                    ...(link === undefined ? {} : { hyperlink: hyperlink(link) }),
                    ...(object.allowOverlap ? { allowOverlap: true } : {}),
                    ...objectId,
                });
            } else if (object.kind === "table") {
                const { frame, rows, columns, rowHeights, style: tableStyle = {}, paginate } = object;
                const inherited = setFields(tableStyle);
                let columnCount = 0;

                for (const cell of rowCells(rows[0])) {
                    columnCount += typeof cell === "string" ? 1 : (cell.colspan ?? 1);
                }

                // The schema leaves exactly one of `columns` and frame `w`, and at most one of `rowHeights` and frame `h`.
                const colW = columns ? [...columns] : Array<number>(columnCount).fill(inches(frame.w ?? 0, pageSize.width) / columnCount);
                const rowH = rowHeights ? [...rowHeights] : frame.h === undefined ? undefined : Array<number>(rows.length).fill(inches(frame.h, pageSize.height) / rows.length);
                const tableRows: PptxGenJS.TableRow[] = [];

                for (const row of rows) {
                    const cells: PptxGenJS.TableCell[] = [];
                    // A row's id goes on each of its cells' options, so the pages a paginated table splits it across keep it.
                    const rowId = "cells" in row && row.id !== undefined ? { [ROW_ID]: row.id } : {};

                    for (const cell of rowCells(row)) {
                        const { content, colspan, rowspan, id, ...cellStyle } = typeof cell === "string" ? { content: cell } : cell;
                        const { valign = CORE_DEFAULTS.valign, inset = CORE_DEFAULTS.inset, fill, border, ...textStyle } = { ...inherited, ...setFields(cellStyle) };
                        const base = { ...CORE_DEFAULTS, ...textStyle };
                        const insets = typeof inset === "number" ? [inset, inset, inset, inset] : [...inset];
                        const sides = border === undefined ? [] : "color" in border ? [border, border, border, border] : [border.top, border.right, border.bottom, border.left];
                        const borders: PptxGenJS.BorderProps[] = [];

                        for (let side = 0; side < 4; side++) {
                            const line: CellLine | undefined = sides[side];

                            borders.push(line ? { type: line.dash === "sysDash" ? "dash" : "solid", color: line.color.slice(1), pt: line.width } : { type: "none" });
                        }

                        cells.push({
                            // `as`: a cell's runs are addText() runs (normalize/table richText).
                            text: textRuns(content, base) as PptxGenJS.TableCell[],
                            options: {
                                fontFace: base.font,
                                fontSize: base.size,
                                color: base.color.slice(1),
                                valign,
                                // PptxGenJS reads a cell margin array as points when its top is 1 or more, else as inches.
                                margin: (insets[0]! >= 1 ? insets : insets.map(side => side / POINTS_PER_INCH)) as [number, number, number, number],
                                border: borders as [PptxGenJS.BorderProps, PptxGenJS.BorderProps, PptxGenJS.BorderProps, PptxGenJS.BorderProps],
                                ...(fill === undefined ? {} : { fill: { type: "solid", color: fill.slice(1), transparency: 0 } }),
                                // A span of 1 is left out: autoPage skips the line height of any cell with a `rowspan`.
                                ...(colspan === undefined || colspan === 1 ? {} : { colspan }),
                                ...(rowspan === undefined || rowspan === 1 ? {} : { rowspan }),
                                ...(id === undefined ? {} : { [SPEC_ID]: id }),
                                ...rowId,
                            },
                        });
                    }

                    tableRows.push(cells);
                }

                const headerRows = paginate?.headerRows ?? CORE_DEFAULTS.paginate.headerRows;

                // Neither `w` nor `h`: PptxGenJS reads them several ways (EMU, page share, pagination limit), `colW` and `rowH` one.
                try {
                    slide.addTable(tableRows, {
                        x: frame.x,
                        y: frame.y,
                        colW,
                        ...(rowH ? { rowH } : {}),
                        ...(object.allowOverlap ? { allowOverlap: true } : {}),
                        ...objectId,
                        ...(paginate
                            ? {
                                  autoPage: true,
                                  autoPageRepeatHeader: headerRows > 0,
                                  autoPageHeaderRows: Math.max(1, headerRows),
                                  autoPageSlideStartY: paginate.startY ?? CORE_DEFAULTS.paginate.startY,
                                  autoPageLineWeight: paginate.lineWeight ?? CORE_DEFAULTS.paginate.lineWeight,
                                  autoPageCharWeight: paginate.charWeight ?? CORE_DEFAULTS.paginate.charWeight,
                                  [KEEP_RUN_TEXT]: true,
                              }
                            : {}),
                    });
                } catch (error) {
                    // paginateTableRows throws this when the first row's insets and one line do not fit between the table's
                    // y and the page's bottom 0.5in; its advice is about PptxGenJS options, so the spec gets its own.
                    if (paginate && error instanceof Error && error.message.startsWith("addTable autoPage: the first row needs")) {
                        throw new CoreValidationError([
                            { path: `pages[${pageIndex}].objects[${objectIndex}].frame.y`, message: "the first row of a paginated table does not fit between its y and 0.5in above the page's bottom; move the table up or lower the first row's inset" },
                        ]);
                    }

                    throw error;
                }
            } else if (object.kind === "component") {
                const { frame } = object;

                slide.addComponent(object.component, {
                    x: inches(frame.x, pageSize.width),
                    y: inches(frame.y, pageSize.height),
                    w: inches(frame.w, pageSize.width),
                    h: inches(frame.h, pageSize.height),
                    ...(object.allowOverlap ? { allowOverlap: true } : {}),
                    ...objectId,
                });
            } else if (object.kind === "svg") {
                // addChartEx() checks the markup: an <svg> root, drawing elements only, no external references.
                try {
                    slide.addChartEx({ renderer: "svg", svg: object.svg }, { ...object.frame, altText: object.altText ?? "", ...(object.allowOverlap ? { allowOverlap: true } : {}), ...objectId });
                } catch (error) {
                    if (error instanceof TypeError) {
                        throw new CoreValidationError([{ path: `pages[${pageIndex}].objects[${objectIndex}].svg`, message: error.message }]);
                    }

                    throw error;
                }
            } else if (object.kind === "flow") {
                throw new Error("specDeck(): lay a document's flows out (laidOutSpec) before drawing it");
            } else {
                // `as`: the schema accepts only names of CORE_SVG_SHAPES, PptxGenJS's own ShapeType values.
                slide.addShape(object.geometry.preset as PptxGenJS.SHAPE_NAME, {
                    ...placed(object.frame, object.style),
                    ...(object.link === undefined ? {} : { hyperlink: hyperlink(object.link) }),
                    ...(object.allowOverlap ? { allowOverlap: true } : {}),
                    ...objectId,
                });
            }
        }
    }

    // Nothing is added to the deck after: its model is built once for the output, its warnings and its regions.
    deck.frozenModel();

    return deck;
}
