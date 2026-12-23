import { type CssColor, type DataUri, inches, LINK_URL_SCHEME, MAX_TABLE_SPANS, MODEL_VERSION, type NormalizedPresentation, pointsToPixels, pt, px } from "@pdflapas/model";
import { z } from "zod";
import { cloneComponentProps } from "#src/components/normalize";
import { PPTX_DEFAULTS } from "#src/defaults";
import { isSpaces, isWord, runPieces } from "#src/normalize/advanceGrid";
import { RESOLVED_IMAGE } from "#src/normalize/image";
import { SPEC_ID_PATTERN } from "#src/normalize/specId";
import { KEYCAP_MARK, KEYCAP_RUN } from "#src/normalize/text";

/**
 * The checks on model JSON another producer built (#282). Each value that reaches CSS, an attribute or an SVG
 * attribute is held to the forms the PptxGenJS normalizer writes, so a foreign model cannot add CSS declarations,
 * external references or links our own decks could not have.
 */

// The forms colorToCSS writes (color.ts): `#RRGGBB`, `rgba(r, g, b, a)` with a JavaScript number alpha, `transparent`.
const CSS_COLOR = /^(?:#[\da-f]{6}|rgba\(\d{1,3}, \d{1,3}, \d{1,3}, (?:\d+(?:\.\d+)?|\.\d+)(?:e-\d+)?\)|transparent)$/i;
// SVG path data, transform lists and dash arrays: commands, function names, numbers, separators; nothing that ends an attribute value or opens url().
const SVG_SYNTAX = /^[a-z\d().,\s+-]*$/i;
// Written into a quoted CSS string (fontFamilyCSS) and the chart SVG: a control character or `;{}` could end the declaration.
const FONT_FACE = /^[^\u0000-\u001f\u007f;{}]*$/;
// BCP 47 tags as the `lang` attribute takes them (`en-US`); empty leaves the language unknown.
const LANGUAGE = /^[a-z\d-]*$/i;
// normalizeHyperlink's two forms: an allowed URL, or a jump to a slide's `id`.
const SLIDE_LINK = /^#slide-\d+$/;
// A comment line (NormalizedObjectStyle.comments): data-pdf-comment joins the lines with line feeds.
const ONE_LINE = /^[^\r\n]+$/;

const MODEL_FIX = "build the model with getModel() or match NormalizedPresentation from @pdflapas/model (docs/HTML_PROFILE.md)";

const finite = z.number();
const nonNegative = z.number().nonnegative();
const pxValue = z.number().transform(px);
const nonNegativePx = nonNegative.transform(px);
const ptValue = z.number().transform(pt);
const nonNegativePt = nonNegative.transform(pt);
const integerFrom = (minimum: number) => z.number().int().min(minimum);
// A core spec id (#1064), written into `data-spec-id`.
const specId = z.string().regex(SPEC_ID_PATTERN, { error: 'must be a core spec id: a letter, then letters, digits, "_", ".", ":", "/" or "-"' }).optional();
// NormalizedChartTurnedLabelLength.
const turnedLabelLength = z.strictObject({ height: z.number().positive(), em: nonNegative, lineEm: nonNegative });
// NormalizedChartSideLegendRoom.
const sideLegendRoom = z.strictObject({ keyPt: nonNegativePt, lineKeyPt: nonNegativePt });
// `as`: CSS_COLOR matched one of the forms CssColor lists.
const cssColor = z
    .string()
    .regex(CSS_COLOR, { error: "is not a CssColor: write #RRGGBB, rgba(r, g, b, a) or transparent, as colorToCSS() does" })
    .transform(value => value as CssColor);
// `as`: RESOLVED_IMAGE matched the data:image/…;base64, form DataUri lists.
const dataUri = z
    .string()
    .regex(RESOLVED_IMAGE, { error: 'is not a data URI: write "data:image/<type>;base64,<data>", or use sourceKind "path" or "remote" for a path or URL' })
    .transform(value => value as DataUri);
const svgSyntax = z.string().regex(SVG_SYNTAX, { error: "holds characters SVG path data, transforms and dash arrays do not use: write numbers, commands and separators only" });
const fontFace = z.string().regex(FONT_FACE, { error: "holds a control character or one of ;{}: write the font's family name" });
const href = z.string().refine(value => LINK_URL_SCHEME.test(value) || SLIDE_LINK.test(value), { error: "is not a supported link: use an http:, https: or mailto: URL, or #slide-<number>" });

// A shadow's blur and a glow's size both reach the renderers as the run's or object's `blur`, in CSS px, but the API
// checks them in points (checkedSize): 100 pt for a shadow and 150 pt for a glow. Model JSON from another producer is
// held to the same limit, so a value the API could never write cannot cost a renderer seconds of work.
const effectBlur = (field: string, limitPt: number) => {
    const limitPx = pointsToPixels(pt(limitPt));

    return nonNegative
        .max(limitPx, {
            error: issue => `${field} is ${String(issue.input)} px, above the API limit of ${limitPt} pt (${limitPx} px): use at most ${limitPx} px`,
        })
        .transform(px);
};

// A run's letter-spacing in px: the API's charSpacing (ST_TextPoint, ±4000 pt) plus what the advance grid and kerning
// add to it, less than a glyph's advance and so than the largest font size. Past it is no deck the API writes, and with
// a dashed underline it cost the renderers a path per dash (#448).
const letterSpacingPx = pointsToPixels(pt(PPTX_DEFAULTS.limits.charSpacingPt + PPTX_DEFAULTS.limits.fontSizePt));
const letterSpacing = finite
    .min(-letterSpacingPx, { error: issue => `is ${String(issue.input)} px, past the API limit of -${letterSpacingPx} px: use at least -${letterSpacingPx} px` })
    .max(letterSpacingPx, { error: issue => `is ${String(issue.input)} px, past the API limit of ${letterSpacingPx} px: use at most ${letterSpacingPx} px` })
    .transform(px);

const shadow = z.strictObject({ visible: z.boolean(), color: cssColor, blur: effectBlur("shadow.blur", PPTX_DEFAULTS.limits.shadowBlurPt), offsetX: pxValue, offsetY: pxValue, inset: z.boolean() });
// The glow reuses NormalizedShadow and carries its size (the API's `glow.size`) in `blur`; its limit differs from a shadow's.
const glow = z.strictObject({ visible: z.boolean(), color: cssColor, blur: effectBlur("glow.blur", PPTX_DEFAULTS.limits.glowSizePt), offsetX: pxValue, offsetY: pxValue, inset: z.boolean() });
const fill = z.strictObject({ visible: z.boolean(), color: cssColor });
const arrow = z.enum(["none", "arrow", "diamond", "oval", "stealth", "triangle"]);
const link = z.strictObject({ href, tooltip: z.string().optional(), slide: integerFrom(1).optional() });

const objectStyle = z.strictObject({
    geometry: z.strictObject({ x: pxValue, y: pxValue, width: pxValue.optional(), height: pxValue.optional() }),
    transform: z.strictObject({ rotation: finite, flipH: z.boolean(), flipV: z.boolean(), opacity: z.number().min(0).max(1) }),
    fill: fill.optional(),
    line: z
        .strictObject({
            visible: z.boolean(),
            color: cssColor,
            width: nonNegativePx,
            style: z.enum(["solid", "dashed", "dotted"]),
            dashArray: svgSyntax.optional(),
            beginArrow: arrow.optional(),
            endArrow: arrow.optional(),
            beginHeadPath: svgSyntax.optional(),
            endHeadPath: svgSyntax.optional(),
        })
        .optional(),
    shadow: shadow.optional(),
    objectName: z.string(),
    comments: z.array(z.string().regex(ONE_LINE, { error: "holds a line break or is empty: write each comment as its own non-empty entry" })).optional(),
    allowOverlap: z.literal(true).optional(),
    id: specId,
});

// A decoration's pieces in band thicknesses and its band in em (docs/HTML_PROFILE.md, `data-underline`).
const decorationPieces = z.array(
    z.discriminatedUnion("kind", [
        z.strictObject({
            kind: z.literal("line"),
            top: finite,
            height: z.number().positive(),
            dashes: z
                .array(z.number().positive())
                .min(2)
                .refine(dashes => dashes.length % 2 === 0, { error: "must hold on and off lengths in pairs" })
                .optional(),
        }),
        z.strictObject({ kind: z.literal("wave"), centre: finite, amplitude: finite, halfPeriod: z.number().positive(), stroke: z.number().positive() }),
        z.strictObject({ kind: z.literal("zigzag"), top: finite, height: z.number().positive(), thickness: z.number().positive(), thicknessUnit: z.literal("band").optional() }),
    ]),
);
const decorationShape = z.strictObject({ band: z.strictObject({ position: finite, thickness: z.number().positive() }).optional(), pieces: decorationPieces });

const textRun = z
    .strictObject({
        text: z.string(),
        fontFace,
        fallbackFaces: z.array(fontFace).optional(),
        fontSize: nonNegativePx,
        drawnFontSize: nonNegativePx.optional(),
        color: cssColor,
        bold: z.boolean(),
        italic: z.boolean(),
        decoration: z.strictObject({
            underline: z.boolean(),
            underlineStyle: z.enum(["solid", "double", "dashed", "dotted", "wavy"]),
            underlineColor: cssColor.optional(),
            underlineShape: decorationShape.optional(),
            underlineLineBand: z.literal(true).optional(),
            underlineLineGrid: z.number().positive().finite().transform(px).optional(),
            underlineEastAsianPieces: decorationPieces.optional(),
            underlineEastAsianStart: z.literal(true).optional(),
            strike: z.boolean(),
            doubleStrike: z.boolean(),
            strikeShape: decorationShape.optional(),
            strikeTrim: z.literal(true).optional(),
            strikeGrid: z.number().positive().finite().transform(px).optional(),
        }),
        verticalAlign: z.enum(["baseline", "sub", "super"]),
        baselineOffset: pxValue,
        characterSpacing: letterSpacing,
        wordCharacterSpacing: z.array(z.union([letterSpacing, z.array(z.strictObject({ characters: z.number().int().positive(), spacing: letterSpacing })).min(1)])).optional(),
        spaceCharacterSpacing: z.array(letterSpacing).optional(),
        devicePieces: z.literal(true).optional(),
        kerning: z.literal(false).optional(),
        syntheticBold: nonNegative.optional(),
        syntheticItalic: finite.optional(),
        nonBreakingHyphen: z.enum(["hyphen-minus", "hyphen"]).optional(),
        keycap: z
            .strictObject({
                advance: nonNegative,
                ring: z.strictObject({ left: finite, descent: finite, size: nonNegative, stroke: nonNegative }),
                base: z.strictObject({ fontFace, fontWeight: z.number().int().min(1).max(1000), size: nonNegative, rise: finite }).optional(),
            })
            .optional(),
        columnCell: z.strictObject({ height: nonNegativePx, baseline: pxValue }).optional(),
        verticalShift: z.strictObject({ x: pxValue, y: pxValue, decorationX: pxValue.optional(), italicPivot: pxValue.optional() }).optional(),
        highlight: cssColor.optional(),
        highlightBand: z.strictObject({ position: finite, thickness: z.number().positive() }).optional(),
        outline: z.strictObject({ color: cssColor, width: nonNegativePx }).optional(),
        glow: glow.optional(),
        shadow: shadow.optional(),
        language: z.string().regex(LANGUAGE, { error: "is not a language tag: write a BCP 47 tag such as en-US" }),
        link: link.optional(),
        softBreakBefore: z.boolean(),
    })
    .refine(run => run.wordCharacterSpacing === undefined || run.wordCharacterSpacing.length === runPieces(run.text).filter(isWord).length, {
        error: "wordCharacterSpacing must hold one value per word of text (the stretches between spaces and tabs)",
        path: ["wordCharacterSpacing"],
    })
    .refine(
        run => {
            const words = runPieces(run.text).filter(isWord);

            for (const [index, spacing] of (run.wordCharacterSpacing ?? []).entries()) {
                if (typeof spacing === "number") {
                    continue;
                }

                let characters = 0;

                for (const piece of spacing) {
                    characters += piece.characters;
                }

                if (characters !== [...(words[index] ?? "")].length) {
                    return false;
                }
            }

            return true;
        },
        { error: "a word's pieces in wordCharacterSpacing must cover the word: their characters (code points) add up to its length", path: ["wordCharacterSpacing"] },
    )
    .refine(run => run.spaceCharacterSpacing === undefined || (run.wordCharacterSpacing !== undefined && run.spaceCharacterSpacing.length === runPieces(run.text).filter(isSpaces).length), {
        error: "spaceCharacterSpacing must hold one value per stretch of spaces in text (a tab ends one), and comes with wordCharacterSpacing",
        path: ["spaceCharacterSpacing"],
    })
    .refine(run => run.keycap === undefined || (run.keycap.base ? KEYCAP_RUN.test(run.text) : run.text === KEYCAP_MARK), {
        error: "a run with keycap must hold one keycap and nothing else: 0-9, # or *, then U+FE0F and U+20E3 (U+20E3 alone in a run of its own, which has no base)",
        path: ["keycap"],
    });

const textBox = z.strictObject({
    paragraphs: z.array(
        z
            .strictObject({
                runs: z.array(textRun),
                align: z.enum(["left", "center", "right", "justify"]),
                textJustify: z.literal("inter-word").optional(),
                alignLast: z.literal("justify").optional(),
                rtl: z.boolean(),
                lineBox: z.strictObject({
                    height: nonNegativePx,
                    baseline: pxValue,
                    markBaseline: pxValue.optional(),
                    breakBaseline: pxValue.optional(),
                    baselineGrid: z.number().positive().finite().transform(px).optional(),
                    markHeight: nonNegativePx.optional(),
                    cellRoom: pxValue.optional(),
                    columnShift: pxValue.optional(),
                    wrapShift: pxValue.optional(),
                    shrink: z.discriminatedUnion("kind", [z.strictObject({ kind: z.literal("fixed") }), z.strictObject({ kind: z.literal("bottom") }), z.strictObject({ kind: z.literal("top"), share: z.number().gt(0).lte(1) })]).optional(),
                }),
                spaceBefore: pxValue,
                spaceAfter: pxValue,
                tabStops: z.array(z.strictObject({ position: pxValue, alignment: z.enum(["left", "right", "center", "decimal"]) })),
                defaultTabStop: nonNegativePx,
                bullet: z
                    .strictObject({
                        kind: z.enum(["bullet", "number"]),
                        marker: z.string(),
                        indent: pxValue,
                        level: integerFrom(0),
                        start: z.number().int(),
                        numberType: z.string().optional(),
                        column: z.strictObject({ letterSpacing: pxValue, textStart: nonNegativePx }).optional(),
                    })
                    .optional(),
                marginLeft: nonNegativePx.optional(),
                lineStartFaces: z
                    .array(
                        z.strictObject({
                            start: integerFrom(0),
                            faces: z
                                .array(z.strictObject({ face: fontFace, length: integerFrom(1), shift: z.strictObject({ x: pxValue, y: pxValue }).optional(), extent: z.strictObject({ ascent: nonNegativePx, descent: nonNegativePx }).optional() }))
                                .min(1),
                        }),
                    )
                    .optional(),
                lineExtents: z
                    .strictObject({
                        stretches: z.array(z.strictObject({ length: integerFrom(1), ascent: nonNegativePx, descent: nonNegativePx })).min(1),
                        mark: z.strictObject({ ascent: nonNegativePx, descent: nonNegativePx }).optional(),
                        softBreak: z.strictObject({ ascent: nonNegativePx, descent: nonNegativePx }).optional(),
                        baselines: z.array(z.strictObject({ ascent: nonNegativePx, descent: nonNegativePx, baseline: pxValue })).min(1),
                    })
                    .optional(),
                id: specId,
            })
            // The renderers justify the last line of a justified paragraph only (#1135).
            .refine(paragraph => paragraph.alignLast === undefined || paragraph.align === "justify", { error: 'alignLast: "justify" needs align: "justify"', path: ["alignLast"] }),
    ),
    margin: z.tuple([pxValue, pxValue, pxValue, pxValue]),
    verticalAlign: z.enum(["top", "middle", "bottom"]),
    wrap: z.boolean(),
    fit: z.enum(["none", "shrink", "resize"]),
    direction: z.enum(["horizontal", "vertical", "vertical270", "eastAsianVertical", "mongolianVertical", "stacked", "stackedColumns", "stackedColumnsRightToLeft"]),
    rtl: z.boolean(),
    decorationShift: z.tuple([pxValue, pxValue]).optional(),
});

const shape = z.strictObject({
    name: z.string(),
    width: pxValue,
    height: pxValue,
    geometry: z.discriminatedUnion("kind", [
        z.strictObject({ kind: z.literal("rect"), radius: pxValue }),
        z.strictObject({ kind: z.literal("ellipse") }),
        z.strictObject({ kind: z.literal("line"), inverse: z.boolean() }),
        z.strictObject({
            kind: z.literal("path"),
            data: svgSyntax,
            transform: svgSyntax.optional(),
            faces: z.array(z.strictObject({ data: svgSyntax, fillModifier: z.enum(["darken", "darkenLess", "lighten", "lightenLess"]).optional() })).optional(),
            outlineData: svgSyntax.optional(),
        }),
    ]),
    textInsets: z.tuple([pxValue, pxValue, pxValue, pxValue]).optional(),
    link: link.optional(),
});

const border = z.strictObject({ visible: z.boolean(), color: cssColor, width: nonNegativePx, style: z.enum(["solid", "dashed"]), dashArray: svgSyntax.optional() });
const table = z.strictObject({
    width: pxValue,
    height: pxValue.optional(),
    columns: z.array(pxValue),
    rows: z.array(
        z.strictObject({
            height: pxValue.optional(),
            cells: z.array(
                z.strictObject({ text: textBox, colspan: integerFrom(1).max(MAX_TABLE_SPANS.colspan), rowspan: integerFrom(1).max(MAX_TABLE_SPANS.rowspan), fill: fill.optional(), borders: z.tuple([border, border, border, border]), id: specId }),
            ),
            id: specId,
        }),
    ),
    contentRowSlack: pxValue.optional(),
});

const imageCommon = {
    sizing: z.discriminatedUnion("type", [
        z.strictObject({ type: z.literal("stretch") }),
        z.strictObject({ type: z.enum(["contain", "cover"]), x: pxValue, y: pxValue, width: pxValue, height: pxValue }),
        z.strictObject({ type: z.literal("crop"), offsetX: pxValue, offsetY: pxValue, width: pxValue, height: pxValue }),
    ]),
    rounding: z.boolean(),
    opacity: z.number().min(0).max(1),
    altText: z.string(),
    link: link.optional(),
};
// A path or URL is only a key here: modelToHtml() resolves it, and resolvedImageDataUri() checks what comes back.
const image = z.discriminatedUnion("sourceKind", [z.strictObject({ source: dataUri, sourceKind: z.literal("data"), ...imageCommon }), z.strictObject({ source: z.string(), sourceKind: z.enum(["path", "remote"]), ...imageCommon })]);

const chartType = z.enum(["area", "bar", "bar3D", "bubble", "doughnut", "line", "mixed", "pie", "radar", "scatter"]);
const tickMark = z.enum(["none", "inside", "outside", "cross"]);
const valueAxis = z.strictObject({
    minimum: finite,
    maximum: finite,
    hidden: z.boolean(),
    showTitle: z.boolean(),
    title: z.string(),
    titleColor: cssColor,
    titleFontFace: fontFace,
    titleFontSize: nonNegativePt,
    titleRotate: finite.optional(),
    labelColor: cssColor,
    labelFontFace: fontFace,
    labelFontSize: nonNegativePt,
    labelBold: z.boolean(),
    labelItalic: z.boolean(),
    labelRotate: finite,
    labelPosition: z.enum(["none", "low", "high", "nextTo"]),
    labelFormatCode: z.string(),
    lineColor: cssColor,
    lineWidth: nonNegativePt,
    lineStyle: z.enum(["solid", "dash", "dot"]),
    lineVisible: z.boolean(),
    majorTickMark: tickMark,
    minorTickMark: tickMark,
    majorUnit: finite.optional(),
    reversed: z.boolean().optional(),
    automaticScale: z
        .strictObject({
            low: finite,
            high: finite,
            fixedMinimum: z.boolean(),
            fixedMaximum: z.boolean(),
            labelHeightsPerStep: z.number().positive().optional(),
            labelHeightsRounding: z.number().finite().optional(),
            stepRoom: z
                .strictObject({
                    label: z.enum(["height", "width"]),
                    perStep: z.number().positive(),
                    rounding: finite,
                    maxIncrements: z.number().int().min(2),
                    length: z.discriminatedUnion("kind", [z.strictObject({ kind: z.literal("laidOut"), edgePt: ptValue, namesPt: ptValue }), z.strictObject({ kind: z.literal("band"), pt: ptValue, em: finite })]).optional(),
                })
                .optional(),
            padding: z.strictObject({ ratio: z.number().min(0), maxSteps: z.number().int().min(1), dropsHalfRange: z.boolean(), bubbleRoom: z.number().min(0), count: z.enum(["bounds", "range"]) }).optional(),
        })
        .optional(),
    logScaleBase: finite.optional(),
    categoryAxisCrossing: z.discriminatedUnion("kind", [z.strictObject({ kind: z.literal("min") }), z.strictObject({ kind: z.literal("max") }), z.strictObject({ kind: z.literal("value"), value: finite })]).optional(),
    displayUnit: z.strictObject({ divisor: z.number().positive(), label: z.string().optional() }).optional(),
    gridLineColor: cssColor,
    gridLineWidth: nonNegativePt,
    gridLineStyle: z.enum(["solid", "dash", "dot", "none"]),
    gridLineCap: z.enum(["flat", "round", "square"]),
});
const dataLabels = z.strictObject({
    showValue: z.boolean(),
    showCategory: z.boolean(),
    showSeriesName: z.boolean().optional(),
    fieldSeparator: z.string().optional(),
    valueIsBubbleSize: z.boolean().optional(),
    showPercent: z.boolean(),
    position: z.enum(["b", "bestFit", "ctr", "inBase", "inEnd", "l", "outEnd", "r", "t"]),
    valueFormat: z.string(),
    percentFormat: z.string(),
    color: cssColor,
    fontFace,
    fontSize: nonNegativePt,
    bold: z.boolean(),
    italic: z.boolean(),
    seriesColorBackground: z.boolean().optional(),
});
const chart = z.strictObject({
    type: chartType,
    series: z.array(
        z.strictObject({
            type: chartType,
            name: z.string(),
            labels: z.array(z.string()),
            values: z.array(finite),
            sizes: z.array(finite).optional(),
            colorIndex: integerFrom(0),
            varyColors: z.boolean(),
            valueAxisIndex: z.union([z.literal(0), z.literal(1)]),
            onSecondaryCategoryAxis: z.boolean().optional(),
            stack: z.enum(["stacked", "percentStacked", "shareStacked"]).optional(),
            automaticPointFill: cssColor.optional(),
            pointLineColors: z.array(cssColor).optional(),
            dataLabels: dataLabels.optional(),
            pointFills: z.array(cssColor).optional(),
            style: z
                .strictObject({
                    colorOpacity: z.number().min(0).max(1),
                    dataBorder: z.strictObject({ color: cssColor, width: nonNegativePt }).optional(),
                    lineSmooth: z.boolean(),
                    lineSymbol: z.enum(["circle", "dash", "diamond", "dot", "none", "square", "triangle"]),
                    lineSymbolSize: nonNegativePt,
                    lineSymbolLineColor: cssColor.optional(),
                    lineSymbolLineSize: nonNegativePt,
                    lineSize: nonNegativePt,
                })
                .optional(),
            markerFill: cssColor.optional(),
        }),
    ),
    colors: z.array(cssColor),
    colorOpacity: z.number().min(0).max(1),
    showLegend: z.boolean(),
    legendPosition: z.enum(["b", "l", "r", "t", "tr"]),
    topRightLegend: z.discriminatedUnion("kind", [z.strictObject({ kind: z.literal("beside") }), z.strictObject({ kind: z.literal("above"), firstKeyCenterEm: nonNegative, pitchEm: nonNegative, bandBelowEm: nonNegative })]),
    showTitle: z.boolean(),
    title: z.string(),
    fontFace,
    fontSize: nonNegativePt,
    titleFontFace: fontFace,
    titleFontSize: nonNegativePt,
    titleBold: z.boolean(),
    titleColor: cssColor,
    titlePosition: z.strictObject({ x: finite, y: finite }).optional(),
    titleRotate: finite.optional(),
    legendFontFace: fontFace,
    legendFontSize: nonNegativePt,
    legendColor: cssColor,
    barDirection: z.enum(["bar", "col"]),
    grouping: z.enum(["clustered", "stacked", "percentStacked", "standard"]),
    barGapWidthPercent: finite,
    barOverlapPercent: z.number().min(-100).max(100).optional(),
    barGapDepthPercent: finite,
    bar3DShape: z.enum(["box", "cylinder", "cone", "coneToMax", "pyramid", "pyramidToMax"]),
    perspective3D: finite,
    rightAngleAxes3D: z.boolean(),
    rotationX3D: finite,
    rotationY3D: finite,
    gridLineColor: cssColor,
    gridLineWidth: nonNegativePt,
    axisLineVisible: z.boolean(),
    categoryMajorTickMark: tickMark,
    valueAxisMinimum: finite,
    valueAxisMaximum: finite,
    valueAxes: z.array(valueAxis),
    secondaryCategoryAxis: z
        .strictObject({
            showTitle: z.boolean(),
            title: z.string(),
            titleColor: cssColor,
            titleFontFace: fontFace,
            titleFontSize: nonNegativePt,
            titleRotate: finite.optional(),
            labelColor: cssColor,
            labelFontFace: fontFace,
            labelFontSize: nonNegativePt,
            labelBold: z.boolean(),
            labelItalic: z.boolean(),
            hidden: z.boolean(),
            labelPosition: z.enum(["none", "low", "high", "nextTo"]),
            reversed: z.boolean().optional(),
            placement: z.enum(["row", "overlay"]),
        })
        .optional(),
    categoryAxis: z.strictObject({
        showTitle: z.boolean(),
        title: z.string(),
        titleColor: cssColor,
        titleFontFace: fontFace,
        titleFontSize: nonNegativePt,
        titleRotate: finite.optional(),
        labelColor: cssColor,
        labelFontFace: fontFace,
        labelFontSize: nonNegativePt,
        labelBold: z.boolean(),
        labelItalic: z.boolean(),
        hidden: z.boolean(),
        labelPosition: z.enum(["none", "low", "high", "nextTo"]),
        labelRotate: finite,
        labelSkip: integerFrom(1).optional(),
        automaticLabels: z.strictObject({ plotBand: z.strictObject({ pt: ptValue, em: finite }), sideLegend: sideLegendRoom, turn45Em: z.number().positive(), turn90Em: z.number().positive(), turnedLength: turnedLabelLength }).optional(),
        labelFormatCode: z.string().optional(),
        dateSlots: z
            .strictObject({
                labels: z.array(z.string()),
                categorySlots: z.array(z.number().int()),
                categoryLabels: z.array(z.string()).optional(),
                minorTicks: z.array(finite).optional(),
                automaticLabels: z
                    .strictObject({
                        plotBand: z.strictObject({ pt: ptValue, em: finite }),
                        sideLegend: sideLegendRoom,
                        secondaryAxisPt: nonNegativePt,
                        along: z.enum(["width", "height", "floor"]),
                        labelHeightEm: z.number().positive(),
                        turn45Heights: z.number().positive(),
                        turnedLength: turnedLabelLength,
                        levelLines: integerFrom(1),
                        steps: z.array(z.strictObject({ upTo: finite, slots: z.array(z.number().int().nonnegative()), crowded: z.strictObject({ spacingPt: nonNegativePt, labelPt: nonNegativePt }).optional() })).min(1),
                    })
                    .optional(),
            })
            .optional(),
        xScale: z
            .strictObject({
                minimum: finite.optional(),
                maximum: finite.optional(),
                majorUnit: z.number().positive().optional(),
                minorUnit: z.number().positive().optional(),
                stepRoom: z.strictObject({ label: z.enum(["height", "width"]), perStep: z.number().positive(), rounding: finite, maxIncrements: z.number().int().min(2) }).optional(),
                padding: z.strictObject({ ratio: z.number().min(0), maxSteps: z.number().int().min(1), dropsHalfRange: z.boolean(), bubbleRoom: z.number().min(0), count: z.enum(["bounds", "range"]) }).optional(),
            })
            .optional(),
        reversed: z.boolean().optional(),
        lineColor: cssColor,
        lineWidth: nonNegativePt,
        lineStyle: z.enum(["solid", "dash", "dot"]),
        minorTickMark: tickMark,
        valueAxisCrossing: z.discriminatedUnion("kind", [z.strictObject({ kind: z.literal("max") }), z.strictObject({ kind: z.literal("category"), index: integerFrom(0) }), z.strictObject({ kind: z.literal("value"), value: finite })]).optional(),
        gridLineColor: cssColor,
        gridLineWidth: nonNegativePt,
        gridLineStyle: z.enum(["solid", "dash", "dot", "none"]),
        gridLineCap: z.enum(["flat", "round", "square"]),
    }),
    seriesAxis: z
        .strictObject({
            hidden: z.boolean(),
            reversed: z.boolean(),
            labelSkip: integerFrom(2).optional(),
            gridLineColor: cssColor,
            gridLineWidth: nonNegativePt,
            gridLineStyle: z.enum(["solid", "dash", "dot", "none"]),
            gridLineCap: z.enum(["flat", "round", "square"]),
            ticks: z.strictObject({ color: cssColor, width: nonNegativePt }).optional(),
            labelColor: cssColor,
            labelFontFace: fontFace,
            labelFontSize: nonNegativePt,
            labelBold: z.boolean(),
            labelItalic: z.boolean(),
            showTitle: z.boolean(),
            title: z.string(),
            titleColor: cssColor,
            titleFontFace: fontFace,
            titleFontSize: nonNegativePt,
            titleRotate: finite.optional(),
        })
        .optional(),
    dataTable: z
        .strictObject({
            valueFormatCode: z.string().optional(),
            dateColumns: z.enum(["slots", "categories"]).optional(),
            horizontalBorder: z.boolean(),
            verticalBorder: z.boolean(),
            outline: z.boolean(),
            keys: z.boolean(),
            fontFace,
            fontSize: nonNegativePt,
            color: cssColor,
            borderColor: cssColor,
            borderWidth: nonNegativePt,
        })
        .optional(),
    dataBorder: z.strictObject({ color: cssColor, width: nonNegativePt }).optional(),
    doughnutHoleSize: finite,
    firstSliceAngle: finite,
    radarStyle: z.enum(["standard", "marker", "filled"]),
    lineSmooth: z.boolean(),
    lineSymbol: z.enum(["circle", "dash", "diamond", "dot", "none", "square", "triangle"]),
    lineSymbolSize: nonNegativePt,
    lineSymbolLineColor: cssColor.optional(),
    firstSeriesInFront: z.boolean().optional(),
    legendListsPoints: z.boolean().optional(),
    namesSingleDepthSlot: z.boolean().optional(),
    bar3DClusteredSideBySide: z.boolean().optional(),
    bar3DBox: z.strictObject({ standardHeightRatio: nonNegative, singleSeriesHeightRatio: nonNegative, left: nonNegativePt, leftEm: nonNegative, right: nonNegativePt, vertical: nonNegativePt, verticalEm: nonNegative }).optional(),
    categoriesOnTicks: z.boolean().optional(),
    legendListsAreasFirst: z.boolean().optional(),
    linesAcrossHorizontalBars: z.boolean().optional(),
    outsidePieLabelWidth: z.strictObject({ room: nonNegative, plotWidth: nonNegative }).optional(),
    bestFitLabelsShrinkPie: z.boolean().optional(),
    lineSymbolLineSize: nonNegativePt,
    lineSize: nonNegativePt,
    dataLabels,
    plotArea: z.strictObject({ fill, borderVisible: z.boolean(), borderColor: cssColor, borderWidth: nonNegativePt }),
    plotLayout: z.strictObject({ x: nonNegative, y: nonNegative, w: nonNegative, h: nonNegative }).optional(),
    altText: z.string(),
});

// The same check addComponent() applies to props: JSON values only, no reserved keys.
const componentProps = z.unknown().transform((props, context) => {
    try {
        return cloneComponentProps(props);
    } catch (error) {
        context.addIssue({ code: "custom", message: error instanceof Error ? error.message : String(error) });

        return z.NEVER;
    }
});

const slideObject = z.discriminatedUnion(
    "kind",
    [
        z.strictObject({ kind: z.literal("text"), style: objectStyle, text: textBox, shape: shape.optional() }),
        z.strictObject({ kind: z.literal("shape"), style: objectStyle, shape }),
        z.strictObject({ kind: z.literal("image"), style: objectStyle, image }),
        z.strictObject({ kind: z.literal("table"), style: objectStyle, table }),
        z.strictObject({ kind: z.literal("chart"), style: objectStyle, chart }),
        // The SVG is checked where it is drawn (chartContainer: one <svg> root, drawing elements only, no external resources).
        z.strictObject({ kind: z.literal("chartExtension"), style: objectStyle, svg: z.string(), altText: z.string() }),
        z.strictObject({ kind: z.literal("component"), style: objectStyle, component: z.strictObject({ type: z.string().trim().min(1), version: integerFrom(1), props: componentProps }) }),
    ],
    { error: "is not a slide object: kind must be text, shape, image, table, chart, chartExtension or component" },
);

const UTC_DATE_ERROR = "must be a UTC date as Date.prototype.toISOString() writes it, such as 2026-11-19T12:34:56.000Z, in the years 0 to 9999";
// toISOString()'s form with a four-digit year, as normalizePdfMetadata() writes it; the round trip rejects 2026-02-30.
const UTC_DATE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const utcDate = z.string().refine(value => UTC_DATE.test(value) && new Date(value).toISOString() === value, { error: UTC_DATE_ERROR });

const PAGE_LENGTH_ERROR = "must be a finite number of inches above 0";
const pageLength = z.number({ error: PAGE_LENGTH_ERROR }).positive({ error: PAGE_LENGTH_ERROR }).transform(inches);

// The annotation makes tsc check that every parsed value is a NormalizedPresentation.
const presentation: z.ZodType<NormalizedPresentation> = z.strictObject({
    version: z.literal(MODEL_VERSION, { error: `must be ${MODEL_VERSION}, the model version this release reads; getModel() writes it` }),
    pageSize: z.strictObject({ width: pageLength, height: pageLength, name: z.string() }),
    metadata: z
        .strictObject({
            title: z.string().optional(),
            author: z.string().optional(),
            subject: z.string().optional(),
            company: z.string().optional(),
            revision: z.string().optional(),
            // The PuppeteerGen `pdfMetadata` option's fields, which getModel() carries (#788).
            keywords: z.string().optional(),
            creator: z.string().optional(),
            producer: z.string().optional(),
            creationDate: utcDate.optional(),
            modificationDate: utcDate.optional(),
        })
        .optional(),
    slides: z.array(z.strictObject({ background: cssColor, color: cssColor, hidden: z.boolean(), objects: z.array(slideObject) })),
});

/** What parseModel() found wrong, one entry per problem, each at its JSON path (`slides[0].background`). */
export class InvalidModelError extends Error {
    readonly issues: ReadonlyArray<{ readonly path: string; readonly message: string }>;

    constructor(issues: ReadonlyArray<{ readonly path: string; readonly message: string }>) {
        super(`model JSON is not a valid presentation model: ${MODEL_FIX}\n${issues.map(issue => `  ${issue.path}: ${issue.message}`).join("\n")}`);
        this.name = "InvalidModelError";
        this.issues = issues;
    }
}

/**
 * Checks model JSON from another producer (a stored or hand-built getModel() result) and returns it as the typed,
 * branded model modelToHtml() renders. Throws InvalidModelError naming every wrong value's path. A new object:
 * the input is not modified.
 */
export function parseModel(input: unknown): NormalizedPresentation {
    const result = presentation.safeParse(input);

    if (result.success) {
        return result.data;
    }

    const issues: { path: string; message: string }[] = [];

    for (const issue of result.error.issues) {
        // `["slides", 0, "background"]` as `slides[0].background`; the root is `model`.
        let path = "model";

        for (const key of issue.path) {
            path += typeof key === "number" ? `[${key}]` : `.${String(key)}`;
        }

        issues.push({ path, message: issue.message });
    }

    throw new InvalidModelError(issues);
}
