import { CSS_PX_PER_INCH, POINTS_PER_INCH } from "@pdflapas/model";

export type FourSideMargin = [number, number, number, number];

/** The pinned PptxGenJS release this package reproduces; `pres.version` returns it, as PptxGenJS returns its own. */
export const PPTXGENJS_VERSION = "4.0.1";
export const PPTX_DEFAULTS_VERSION = `pptxgenjs@${PPTXGENJS_VERSION}`;

const BAR_CHART_COLORS = Object.freeze(["C0504D", "4F81BD", "9BBB59", "8064A2", "4BACC6", "F79646", "628FC6", "C86360", "C0504D", "4F81BD", "9BBB59", "8064A2", "4BACC6", "F79646", "628FC6", "C86360"] as const);

const PIE_CHART_COLORS = Object.freeze(["5DA5DA", "FAA43A", "60BD68", "F17CB0", "B2912F", "B276B2", "DECF3F", "F15854", "A7A7A7", "5DA5DA", "FAA43A", "60BD68", "F17CB0", "B2912F", "B276B2", "DECF3F", "F15854", "A7A7A7"] as const);

/**
 * Defaults observed in PptxGenJS 4.0.1 and the OOXML it emits.
 *
 * Keep these values centralized: rendering code should not invent browser
 * defaults when PowerPoint/PptxGenJS has a defined behavior.
 */
export const PPTX_DEFAULTS = Object.freeze({
    sourceVersion: PPTX_DEFAULTS_VERSION,
    units: Object.freeze({
        cssDpi: CSS_PX_PER_INCH,
        pointsPerInch: POINTS_PER_INCH,
        emuPerInch: 914400,
        emuPerPoint: 12700,
        // ST_Angle: DrawingML angles (`dir`, `rot`) are in 60000ths of a degree.
        angleUnitsPerDegree: 60000,
        // PptxGenJS 4.0.1 reads a length number below this as inches and any other as EMU: getSmartParseNumber keeps
        // 100 itself as EMU, inch2Emu reads 100 as inches and only a number above it as EMU.
        inchesBelow: 100,
        // `<a:spcPts val>`, which PptxGenJS writes as Math.round(points * 100) for paragraph and line spacing.
        spacingPointsPerPoint: 100,
    }),
    // The largest size each option takes, in points (checkedSize). PptxGenJS 4.0.1 writes any number unchecked; a
    // negative one is schema-invalid OOXML (ST_TextFontSize, ST_LineWidth and ST_PositiveCoordinate start at 0) and,
    // drawn, a negative stroke or font size (GHSA-fmx3-qwqc-h37c). ST_PositiveCoordinate puts no useful bound on
    // effects, so they take the range PptxGenJS documents (ShadowProps: blur 0-100, offset 0-200) and PowerPoint's
    // Format pane allows (glow size 0-150): an effect above it costs the WASM renderer seconds of CPU per object.
    limits: Object.freeze({
        // ST_TextFontSize: sz 100-400000, so 4000pt, also PowerPoint's largest font size.
        fontSizePt: 4000,
        // ST_TextPoint: spc -400000-400000, so charSpacing from -4000pt to 4000pt (it may be negative, condensed).
        charSpacingPt: 4000,
        // ST_LineWidth: w 0-20116800 EMU, 1584pt, also PowerPoint's largest line width.
        lineWidthPt: 1584,
        // Not an Office limit: a bound on the dash array of a dashed straight line with heads (normalizeLine). A
        // hairline (0.25pt) dotted diagonal of the largest slide (56in square) needs about 23,000 entries.
        lineShaftDashEntries: 200_000,
        glowSizePt: 150,
        shadowBlurPt: 100,
        shadowOffsetPt: 200,
        // IChartPropsChartLine.lineDataSymbolSize: range 2-72, PowerPoint's marker size range.
        chartMarkerSizePt: 72,
    }),
    presentation: Object.freeze({
        layout: "LAYOUT_16x9",
        layoutName: "DEFAULT",
        // `pres.layout` names; `presLayoutName` is the `presLayout.name` PptxGenJS gives each one.
        layouts: Object.freeze({
            LAYOUT_4x3: Object.freeze({ width: 10, height: 7.5, presLayoutName: "screen4x3" }),
            LAYOUT_16x9: Object.freeze({ width: 10, height: 5.625, presLayoutName: "screen16x9" }),
            LAYOUT_16x10: Object.freeze({ width: 10, height: 6.25, presLayoutName: "screen16x10" }),
            // 12192000 x 6858000 EMU: 13 1/3 in wide.
            LAYOUT_WIDE: Object.freeze({ width: 40 / 3, height: 7.5, presLayoutName: "custom" }),
        }),
        rtlMode: false,
        // No metadata defaults: PptxGenJS's title, author, subject, company and revision defaults are its branding,
        // so PdfLapas writes only the values the caller sets (owner decision, #102; PdfLapas.metadata).
    }),
    theme: Object.freeze({
        headFontFace: "Calibri Light",
        bodyFontFace: "Calibri",
        language: "en-US",
        colors: Object.freeze({
            dark1: "000000",
            light1: "FFFFFF",
            dark2: "44546A",
            light2: "E7E6E6",
            accent1: "4472C4",
            accent2: "ED7D31",
            accent3: "A5A5A5",
            accent4: "FFC000",
            accent5: "5B9BD5",
            accent6: "70AD47",
            hyperlink: "0563C1",
            followedHyperlink: "954F72",
        }),
    }),
    write: Object.freeze({
        compression: false,
        outputType: "blob",
        fileName: "Presentation.pptx",
        // PptxGenJS 4.0.1 writeFile() appends ".pptx" to a name that does not end in it (any case) and defaults
        // to fileName. PdfLapas replaces a trailing ".pptx" with ".pdf", appends ".pdf" to other names and
        // requires a name (resolveFileName in output.ts).
        pptxExtension: ".pptx",
        pdfExtension: ".pdf",
    }),
    fill: Object.freeze({ whenProvidedType: "solid" as const, transparency: 0 }),
    border: Object.freeze({ whenProvidedType: "solid" as const, color: "666666", widthPt: 1 }),
    shadow: Object.freeze({
        absentType: "none" as const,
        blurPt: 0,
        angle: 0,
        offsetPt: 0,
        rotateWithShape: false,
        // slideObjectToXml writes the shadow of text boxes, shapes and images with `blur || 8`,
        // `offset || 4`, `angle || 270`, `opacity || 0.75`: a falsy value (0 included) takes the
        // default. It always writes rotWithShape="0". (DEF_SHAPE_SHADOW is used by charts only.)
        objectWhenEnabled: Object.freeze({
            type: "outer" as const,
            blurPt: 8,
            offsetPt: 4,
            angle: 270,
            color: "000000",
            opacity: 0.75,
        }),
        textColorWhenEnabled: "000000",
        // An inner shadow's edge is a Gaussian of standard deviation blurRad / 3: PowerPoint's PDF export of a synthetic
        // deck (a 2.5in picture, blurRad 8pt, dist 6pt, dir 45) fits sigma 3.58px for the 10.67px blur, at 0.0035 rms.
        innerSigmaPerBlur: 1 / 3,
    }),
    text: Object.freeze({
        color: "000000",
        fontFace: "Calibri",
        fontSizePt: 18,
        /**
         * `<a:defRPr kern="1200">` in presentation.xml's defaultTextStyle and every master text style: text from 12pt
         * up is kerned. A run with `charSpacing` writes `kern="0"`, which turns its kerning off.
         */
        kernMinSizePt: 12,
        generalFontSizePt: 12,
        titleFontSizePt: 18,
        align: "left" as const,
        valign: "middle" as const,
        wrap: true,
        bold: false,
        italic: false,
        underline: "none" as const,
        strike: false,
        breakLine: false,
        softBreakBefore: false,
        transparency: 0,
        textDirection: "horz" as const,
        fit: "none" as const,
        // fit: "shrink" tries each level in turn while the text overflows the box's inner size by more than
        // `tolerancePx`: the font scale sets every run and bullet font size, the spacing scale every line height and
        // paragraph spacing (HTML profile, Text). Written on the box (data-text-fit-*) so every renderer applies the same
        // rule. LibreOffice's autofit levels (ImpEditEngine::ScaleContentToFitWindow, RENDERING_TARGETS.shrinksText),
        // the only target that shrinks.
        shrink: Object.freeze({
            levels: [
                { font: 1, spacing: 0.9 },
                { font: 0.925, spacing: 0.9 },
                { font: 0.85, spacing: 0.9 },
                { font: 0.85, spacing: 0.8 },
                { font: 0.775, spacing: 0.8 },
                { font: 0.7, spacing: 0.8 },
                { font: 0.625, spacing: 0.8 },
                { font: 0.55, spacing: 0.8 },
                { font: 0.475, spacing: 0.8 },
                { font: 0.4, spacing: 0.8 },
                { font: 0.325, spacing: 0.8 },
                { font: 0.25, spacing: 0.8 },
            ],
            tolerancePx: 0.5,
            // A shrunk line spaced closer than single (`lineSpacingMultiple` below 1) keeps its baseline at most this
            // share of its new height down, as sw does (editeng ImpEditEngine::CreateLines, f80Percent).
            closerBaselineShare: 0.8,
        } as const),
        flipH: false,
        flipV: false,
        rotate: 0,
        rtlMode: false,
        x: 0,
        y: 0,
        w: "75%" as const,
        // PptxGenJS 4.0.1 (and 3.12) writes cy="0" for a text box without `h`.
        h: 0,
        // PowerPoint's Normal text-box inset: top, right, bottom, left.
        marginIn: Object.freeze([0.05, 0.1, 0.05, 0.1] as const),
        // The left margin a paragraph at indent level N takes when PptxGenJS writes no marL on it: N times this, the
        // `marL` of `lvl{N+1}pPr` (N x 457200 EMU) in its master's otherStyle and presentation.xml's defaultTextStyle.
        levelMarginIn: 0.5,
        glowWhenEnabled: Object.freeze({ sizePt: 8, color: "FFFFFF", opacity: 0.75 }),
        // genXmlTextRunProperties writes a run's outline as <a:ln w={valToPts(outline.size || 0.75)}>.
        outlineSizePt: 0.75,
        // A `line` without a width on text that is not shape "line": PptxGenJS 4.0.1 writes <a:ln> without
        // `w`, whose ECMA-376 default 0 is the thinnest line the device draws (LibreOffice: one pixel).
        // 0.75pt is one CSS px, one pixel of the 96 dpi visual raster.
        // shortcut: a fixed 0.75pt, not a zero-width device line; switch when both renderers can stroke width 0.
        hairlineWidthPt: 0.75,
        // Font-independent line box of LibreOffice's PPTX import (editeng fixed cell height,
        // ImplCalculateFontIndependentLineSpacing): a single line is 1.2x the font size, the baseline
        // sits 1.0x the font size below its top, so 0.2x below it. Spacing multiples scale the 1.2;
        // the extra (or missing) height is above the baseline. Measured at 384 dpi for Arial, Carlito
        // and Liberation Serif at 10/18/40pt: first baseline within 0.25 px of 1.0em, pitch 1.2em,
        // 1.5x spacing puts it at 1.6em with a 1.8em pitch, exact spacing H at H - 0.2em.
        singleLineEm: 1.2,
        lineDescentEm: 0.2,
        // PptxGenJS 4.0.1 genXmlTextRunProperties writes superscript as baseline="30000" and subscript as
        // baseline="-40000": the baseline moves by that fraction of the run's font size.
        superscriptBaseline: 0.3,
        subscriptBaseline: -0.4,
        // A custom `baseline` is written ahead of both as baseline="Math.round(baseline * 50)", in thousandths of a
        // percent (OOXML_PERCENT) of the run's font size: `baseline: 600` moves it by 30%.
        customBaselineScale: 50,
        // defTabSz="914400" (1in) on every level of PptxGenJS's master text styles: default tab stops
        // after the last explicit one.
        defaultTabStopIn: 1,
    }),
    table: Object.freeze({
        x: 0.5,
        y: 0.5,
        fontSizePt: 12,
        // A cell run PptxGenJS 4.0.1 writes without `sz` (tableToSlides under jsdom: no computed font-size, read as 0)
        // takes the deck's default text size: `<a:defRPr sz="1800">` on lvl1pPr of presentation.xml
        // `p:defaultTextStyle` and of the master's `p:otherStyle`. The table style PptxGenJS names in tableStyles.xml
        // ({5C22544A-…}, Medium Style 2 - Accent 1) sets fonts and colors in `a:tcTxStyle`, no size.
        unsizedRunFontSizePt: 18,
        color: "000000",
        // PptxGenJS DEF_CELL_MARGIN_IN: top, right, bottom, left.
        marginIn: Object.freeze([0.05, 0.1, 0.05, 0.1] as const),
        border: Object.freeze({ type: "none" as const, color: "666666", widthPt: 1 }),
        valign: "top" as const,
        autoPage: false,
        autoPageCharWeight: 0,
        // PptxGenJS 4.0.1 getSlidesForTableRows: chars per line = width in pt / (fontSize / (2.3 + autoPageCharWeight));
        // its comments call 2.3 the "Character Constant" (FOCO), calibrated against PowerPoint line breaks.
        autoPageCharConstant: 2.3,
        autoPageLineWeight: 0,
        autoPageRepeatHeader: false,
        autoPageHeaderRows: 1,
        autoPageSlideStartY: 0.5,
        equalColumnWidths: true,
        equalRowHeightsWhenHeightProvided: true,
        verbose: false,
        tableToSlidesAutoPage: true,
        // addTableDefinition (step 4) converts a table x, y, w or h below 20 to EMU once more, after getSmartParseNumber
        // has already done it: `w: 0.00001` is 9 EMU, then 9 inches.
        emuReadAsInchesBelow: 20,
    }),
    shape: Object.freeze({
        x: 1,
        y: 1,
        w: 1,
        h: 1,
        align: "left" as const,
        fillWhenProvided: Object.freeze({ type: "solid" as const, transparency: 0 }),
        flipH: false,
        flipV: false,
        rotate: 0,
        rectRadius: 0,
        angleRange: Object.freeze([270, 0] as const),
        arcThicknessRatio: 0.5,
        line: Object.freeze({ type: "none" as const, color: "333333", widthPt: 1 }),
        // ECMA-376 prstDash patterns in line widths (dash, space, ...), as LibreOffice 26.2 imports
        // them (oox lineproperties.cxx lclConvertPresetDash): sysDash is 3:1 and sysDot 1:1.
        dashPatterns: Object.freeze({
            dash: [4, 3],
            dashDot: [4, 3, 1, 3],
            lgDash: [8, 3],
            lgDashDot: [8, 3, 1, 3],
            lgDashDotDot: [8, 3, 1, 3, 1, 3],
            sysDash: [3, 1],
            sysDot: [1, 1],
        } as Readonly<Record<string, readonly number[]>>),
        // PptxGenJS writes headEnd/tailEnd without w/len, so heads are "med": LibreOffice 26.2 makes them
        // 3 line widths wide and long (3.5 for `arrow`), sized from at least a 0.7 mm line.
        arrowHead: Object.freeze({ widthFactor: 3, openArrowWidthFactor: 3.5, minLineWidthMm: 0.7 }),
        // The `fill` shading of a multi-face preset's path (can, cube, bevel, ...; presetShapeDefinitions.xml): the
        // share of white (lighten*) or black (darken*) each RGB channel is blended with, floored. Office's values,
        // [MS-OI29500] 2.1.1327: 40%, and 50/255 for the "Less" modes. toHtml() writes each face's shaded fill, which
        // both renderers draw as it is (#43).
        faceShading: Object.freeze({ lighten: 0.4, lightenLess: 50 / 255, darken: 0.4, darkenLess: 50 / 255 }),
    }),
    image: Object.freeze({
        x: 0,
        y: 0,
        w: 1,
        h: 1,
        altText: "",
        flipH: false,
        flipV: false,
        rotate: 0,
        rounding: false,
        transparency: 0,
        sizing: "stretch" as const,
        fallbackExtension: "png",
    }),
    media: Object.freeze({
        x: 0,
        y: 0,
        w: 2,
        h: 2,
        type: "audio" as const,
        fallbackExtension: "mp3",
        cover: "PptxGenJS built-in play button",
    }),
    bullet: Object.freeze({
        enabled: false,
        type: "bullet" as const,
        indentPt: 27,
        character: "•",
        numberType: "arabicPeriod" as const,
        numberStartAt: 1,
    }),
    chart: Object.freeze({
        x: 1,
        y: 1,
        w: "50%" as const,
        h: "50%" as const,
        // PptxGenJS writes `<a:latin typeface="${titleFontFace || 'Arial'}">` for the title and axis titles, and
        // `|| 'Arial'` for axis labels and data labels (gen-charts.ts); only the legend has no default (below).
        fontFace: "Arial",
        fontSizePt: 12,
        titleFontSizePt: 18,
        border: Object.freeze({ color: "363636", widthPt: 1 }),
        // `layout` writes `<c:manualLayout>` (layoutTarget inner, edge mode) with `x || 0`, `y || 0`, `w || 1`,
        // `h || 1`; a value that is not a number in 0..1 is deleted with a warning, so it falls back here too.
        plotLayout: Object.freeze({ x: 0, y: 0, w: 1, h: 1 }),
        gridLine: Object.freeze({ color: "888888", style: "solid" as const, widthPt: 1, cap: "flat" as const }),
        scatterGridLine: Object.freeze({ color: "D9D9D9", widthPt: 1 }),
        barDirection: "col" as const,
        // `none`: a chart PptxGenJS writes no `<c:grouping>` for (line, radar, pie, scatter, and an area chart other than
        // stacked), which LibreOffice and PowerPoint draw standard.
        grouping: Object.freeze({ area: "standard" as const, bar: "clustered" as const, bar3D: "standard" as const, none: "standard" as const }),
        // A stacked or percent-stacked chart's `<c:gapWidth>` when barGapWidthPct is unset or 0.
        stackedGapWidthPct: 50,
        barGapWidthPct: 150,
        barGapDepthPct: 150,
        barOverlapPct: 0,
        bar3DShape: "box" as const,
        legendPosition: "r" as const,
        // PptxGenJS omits legend <c:txPr> unless a legend font option is set; Office then
        // uses the 10pt chart text default in the theme minor (body) font.
        legendFontSizePt: 10,
        // OOXML has no legend key size: Office and LibreOffice draw the square key of a bar, area or pie entry at
        // 0.6 of the legend font size (LibreOffice chart2 VLegend: `nSymbolHeight = fViewFontSize * 0.6`).
        legendKeyFontRatio: 0.6,
        // A left, right or top-right legend's entries in LibreOffice 26.2's PDF export of synthetic PptxGenJS 4.0.1 column
        // charts (10, 14 and 20pt legends, 1 to 5 entries, 1.6 to 5in tall; #536): one every 1.43 legend font sizes (18.5,
        // 27 and 38.5px), a top-right legend's first key centered 0.83 below the chart's top edge (11.5, 15.5, 21.5px).
        verticalLegend: Object.freeze({ firstKeyCenterEm: 0.83, pitchEm: 1.43 }),
        // PptxGenJS writes `<c:layout/>`: the application lays out the plot area. OOXML and PptxGenJS give no spacing;
        // LibreOffice (the visual reference) keeps 2% of the chart height between the chart edge, the legend and the
        // axis labels (chart2 lcl_getPageLayoutDistancePercentage), so the bands keep their text size as the chart grows.
        plotAreaGapRatio: 0.02,
        // The bands above and below the automatic plot area of a bar, line, area or scatter chart in LibreOffice 26.2,
        // fitted on its PDF exports of PptxGenJS 4.0.1 column, horizontal bar and line charts (96 dpi, 1.6 to 5in tall,
        // 10 to 36pt titles, 8 to 20pt labels and legends; within 1px, #528):
        // - above: the gap; a title adds a gap, 1.7 title font sizes and 4.25pt (the pie's title band less its inset);
        //   a top legend adds legendBandPt and a row of legendBandEm legend font sizes, its entries centered in it; a
        //   column or line chart then adds half a value label, centered on the top gridline (a horizontal bar chart's top
        //   is a category band, with none);
        // - below: the gap, a bottom legend's band as above (its row legendBottomPt above the chart's edge, whatever the
        //   chart height; 0.75pt scores best on the WASM chart decks, 1.5pt on the probes, both within 1px), then the
        //   bottom axis's outside ticks (LibreOffice's 1.5mm, 4.25pt), its 1mm (2.83pt) label spacing and a line of
        //   labelLineEm label font sizes, the labels centered in it.
        plotBand: Object.freeze({ titleBandPt: 4.25, legendBandEm: 1.58, legendBandPt: 6, legendBottomPt: 0.75, tickLengthPt: 4.25, labelSpacingPt: 2.83, labelLineEm: 1.14 }),
        // LibreOffice's automatic linear axis scale (chart2 ScaleAutomatism, MAXIMUM_AUTO_INCREMENT_COUNT 10; the border
        // ratio measured): at most 10 steps of 1, 2 or 5 x 10^k, and a bound one step further where the data comes within
        // 1/21 of the range of it. In LibreOffice 26.2's PDF export of synthetic PptxGenJS 4.0.1 scatter charts the x axis
        // runs 0..8 by 1 for 0..7.6, 0.1..1 by 0.1 for 0.2..0.9, 90..170 by 10 for 100..160, 0..60 by 10 for 0..48,
        // 0..16 by 2 for 0..15 and 0..3.5 by 0.5 for 0..3 (#519). A bar, line or area value axis takes the same scale
        // and expands toward 0: an automatic minimum above 0 drops to 0 when under wideRatio of the maximum, else moves
        // half the range toward 0, and a bound at 0 never moves (#547). Its column, horizontal bar, line and area charts
        // (4.4 x 4.1in, no axis options) draw: max 4 0..4.5 by 0.5; 7 0..8 by 1; 10 and 11 0..12 by 2; 12 0..14 by 2;
        // 16 0..18 by 2; 20 and 21 0..25 by 5; 48 0..60 by 10; 95 0..100 by 10; 100 0..120 by 20; 100..160 0..180 by
        // 20; 150..160 144..162 by 2; 0.9 0..1 by 0.1; 2.5 0..3 by 0.5; -3..8 -4..10 by 2; -12..7 -15..10 by 5; -7..-2
        // -8..0 by 1; -160..-150 -162..-144 by 2; stacked totals 12 0..14 by 2 and 16 0..18 by 2; percent-stacked
        // 0..100% by 10%. Beside one fixed bound the automatic bound and the step scale from the fixed bound, the steps
        // counted from it (#556): valAxisMinVal 5 on 10..48 5..55 by 5; 7 on 10..48 7..52 by 5 (7, 12, 17); 20 on
        // 3..48 20..50 by 5; 60 on 10..48 60..120 by 10 (a fixed minimum above the data doubles); -5 on -48..-10 -5..0
        // by 0.5; valAxisMaxVal 30 on 3..48 0..30 by 5; 45 on -20..48 -25..45 by 10; 50 on 44..48 41..50 by 1; -5 on
        // -48..-10 -55..-5 by 5; 0 on 3..48 -1..0 by 0.1 (tests/chartAxisScale.test.ts has all 32 cases). PowerPoint
        // draws the same scale on a value axis long enough for its labels (2.5in or taller at 10pt: -6..9 gives -8..10
        // by 2, 120..170 0..180 by 20).
        // shortcut: PowerPoint coarsens the step where the labels crowd the axis (short axes, horizontal bars, large
        // label fonts), drawing a stacked horizontal bar with totals up to 16 as 0..20 by 5, and its scale beside one
        // fixed bound or on narrow data is not measured; both targets take LibreOffice's scale until then (#527).
        automaticScale: Object.freeze({ maxIncrements: 10, borderRatio: 1 / 21, wideRatio: 5 / 6 }),
        displayBlanksAs: "span" as const,
        radarStyle: "standard" as const,
        chartAreaRoundedCorners: true,
        lineCap: "flat" as const,
        lineDash: "solid" as const,
        lineDataSymbol: "circle" as const,
        lineDataSymbolSize: 6,
        lineDataSymbolLineSizePt: 0.75,
        lineSizePt: 2,
        lineSmooth: false,
        firstSliceAngle: 0,
        doughnutHoleSizePct: 50,
        // PptxGenJS writes `<c:layout/>` on a pie or doughnut too, so the application sizes the ring. LibreOffice 26.2
        // draws it centered in the plot area the title and legend leave, as wide as that area's shorter side less an
        // inset of 13px (9.75pt) on each side, whatever the chart size (1 to 6in frames). Fitted on its PDF exports of
        // PptxGenJS pies (96 dpi, within 1.5px): a title band is 2% of the chart height (plotAreaGapRatio), 1.7 title
        // font sizes and 14pt; a top or bottom legend band 1.05 legend font sizes and two insets; a left or right one its
        // widest entry (key, its 5px gap and text) and two insets. PowerPoint's ring on examples/company-report.ts
        // slide 6 is within 4px of it. The left or right legend band is the same beside a bar, line or area plot area
        // (#517: LibreOffice's plot edge within 2 to 9px of it on synthetic stacked column and line charts).
        pieLayout: Object.freeze({ insetPt: 9.75, titleBandEm: 1.7, titleBandPt: 14, legendBandEm: 1.05 }),
        // A pie's inEnd and outEnd labels as LibreOffice 26.2 places them (chart2 PolarLabelPositionHelper, PieChart,
        // ChartView): each label's corner on the slice's bisector at the rim, offsetPt (150 hundredths of a mm) outside
        // for outEnd or inside for inEnd, the label beside that point on the side away from (outEnd) or toward (inEnd)
        // the center, centered on the bisector within 5 degrees of an axis. LibreOffice lays a labeled pie out twice:
        // first as a ring 1 / firstPassDivisor of the plot area, then grown by the room its labels left in the plot
        // area (VDiagram::adjustInnerSize), so outEnd labels shrink the pie. Label lines are lineEm font sizes apart
        // (Arial's ascent and descent). Measured on its PDF export of synthetic PptxGenJS 4.0.1 pies (4.4 x 4.1in,
        // 12pt values, 96 dpi): outEnd ring 332.5px wide centered at (213.2, 192.5), this model 331.4px at (213.4,
        // 192.5); inEnd labels within 1px of their anchors, the ring unchanged.
        // A bestFit label is centered on the bisector with its outer corner on the ring shrunk to bestFitRimRatio of its
        // radius, or outside as outEnd when a corner then leaves the slice (PieChart::performLabelBestFitInnerPlacement):
        // on the same pie with explicit bestFit, LibreOffice 26.2.6 centers the labels 167 to 170px from the center of a
        // 183.5px ring, and PowerPoint (with no dataLabelPosition) 162 to 168px from a 182px one, where this rule gives
        // 165 to 168px (#558).
        // shortcut: PowerPoint's inEnd and outEnd placement is not measured, so both targets take LibreOffice's (#559).
        pieLabel: Object.freeze({ offsetPt: 4.252, firstPassDivisor: 2.2, lineEm: 1.117, axisBandDeg: 5, bestFitRimRatio: 0.975 }),
        dataBorderWidthPt: 0.75,
        dataLabelFormatCode: "#,##0",
        scatterDataLabelFormatCode: "General",
        piePercentFormatCode: "0%",
        // A pie or doughnut writes `General` unless showPercent is set (then piePercentFormatCode).
        pieDataLabelFormatCode: "General",
        // PptxGenJS writes `<a:defRPr sz="${(dataLabelFontSize || 12) * 100}">` and `dataLabelColor || '000000'`.
        dataLabelFontSizePt: 12,
        dataLabelColor: "000000",
        // With no `<c:dLblPos>` (PptxGenJS writes one only for dataLabelPosition) LibreOffice places a clustered
        // bar's label outside its end, a stacked bar's in its center, a line point's to its right and a slice's inside it
        // (checked on LibreOffice renders of PptxGenJS output). A pie's is OOXML's bestFit, as PowerPoint draws it; LibreOffice
        // draws it at ctr's mid-radius (RenderingTargetProfile.pieUnsetLabelPosition, #558).
        // PptxGenJS deletes every dataLabelPosition on an area, radar or bar3D chart; LibreOffice 26.2.6 draws an area
        // label inside the area below its point, a radar label beside its point, a bar3D label above its bar and a scatter
        // or bubble label right of its point (its PDF export of synthetic PptxGenJS 4.0.1 charts, #477).
        dataLabelPosition: Object.freeze({
            clustered: "outEnd" as const,
            stacked: "ctr" as const,
            line: "r" as const,
            pie: "bestFit" as const,
            doughnut: "ctr" as const,
            area: "ctr" as const,
            radar: "r" as const,
            bar3D: "outEnd" as const,
            scatter: "r" as const,
        }),
        // PptxGenJS writes no `<c:separator>`; LibreOffice puts each shown field (category, value, percent) of a slice on
        // its own line. A series name and a value on another chart are joined by the target's dataLabelFieldSeparator;
        // a model without one (another producer's) takes PowerPoint's ", " ("Lorem, 5" in its PDF export, #568).
        dataLabelSeparator: "\n",
        dataLabelFieldSeparator: ", ",
        scatterDataLabelFormat: "custom" as const,
        showLabel: false,
        showLeaderLines: false,
        showLegend: false,
        showPercent: false,
        showSeriesName: false,
        showTitle: false,
        showValue: false,
        showDataTable: false,
        categoryAxisLineVisible: true,
        // PptxGenJS writes `<c:majorTickMark val="${catAxisMajorTickMark || 'out'}"/>` on the category axis of every
        // chart but scatter (gen-charts.ts makeCatAxis).
        categoryMajorTickMark: "outside" as const,
        valueAxisLineVisible: true,
        seriesAxisLineVisible: true,
        valueAxis: Object.freeze({
            hidden: false,
            title: "Value Axis",
            titleColor: "000000",
            // PptxGenJS writes the axis title <a:defRPr> without `sz` unless valAxisTitleFontSize is set; Office then draws
            // its 10pt axis-title default (LibreOffice oox imports the same 10pt).
            titleFontSizePt: 10,
            titleRotate: undefined as number | undefined,
            labelColor: "000000",
            labelFontSizePt: 12,
            labelBold: false,
            labelItalic: false,
            labelRotate: 0,
            // makeValAxis: `valAxisLabelPos || (barDir === 'col' ? 'nextTo' : 'low')`, and `nextTo` on a scatter chart.
            labelPosition: "nextTo" as const,
            barLabelPosition: "low" as const,
            labelFormatCode: "General",
            lineColor: "888888",
            lineWidthPt: 1,
            lineStyle: "solid" as const,
            lineVisible: true,
            majorTickMark: "outside" as const,
            minorTickMark: "none" as const,
        }),
        // PptxGenJS makeCatAxis: `catAxisTitle || 'Axis Title'`, the title written without `sz` unless
        // catAxisTitleFontSize is set (Office's 10pt axis-title default), `catAxisLabelFontSize || 12`,
        // `catAxisLabelColor || '000000'`, and no gridlines unless catGridLine is set (scatter aside).
        categoryAxis: Object.freeze({
            title: "Axis Title",
            titleColor: "000000",
            titleFontSizePt: 10,
            labelColor: "000000",
            labelFontSizePt: 12,
            labelBold: false,
            labelItalic: false,
            gridLineStyle: "none" as const,
            // LibreOffice lowers the plot area by two plot-area gaps and 1.71 title font sizes for a bottom axis title
            // (measured on PptxGenJS column charts 4.1in high: 39px for a 10pt title, 71px for 24pt).
            titleBandEm: 1.71,
            // makeCatAxis: `<c:delete val="${catAxisHidden ? 1 : 0}"/>`, `catAxisLabelPos || (barDir === 'col' ? 'low' :
            // 'nextTo')`, no `rot` unless catAxisLabelRotate, `<a:ln w="${catAxisLineSize || 1pt}">` in
            // `catAxisLineColor || DEF_CHART_GRIDLINE.color` with `catAxisLineStyle || 'solid'`, and
            // `catAxisMinorTickMark || 'none'`.
            hidden: false,
            columnLabelPosition: "low" as const,
            barLabelPosition: "nextTo" as const,
            labelRotate: 0,
            lineColor: "888888",
            lineWidthPt: 1,
            lineStyle: "solid" as const,
            minorTickMark: "none" as const,
        }),
        // makeSerAxis (bar3D): `serAxisTitle || 'Axis Title'`, `serAxisLabelFontSize || 12`, `serAxisLabelColor ||
        // '000000'`, `serAxisLabelFontFace || 'Arial'`; the title is written without `sz` (Office's 10pt default). Its line
        // is `<a:ln w="12700">` in `serAxisLineColor || DEF_CHART_GRIDLINE.color`, or `<a:noFill/>` for serAxisLineShow false.
        seriesAxis: Object.freeze({
            lineColor: "888888",
            lineWidthPt: 1,
            title: "Axis Title",
            titleColor: "000000",
            titleFontSizePt: 10,
            labelColor: "000000",
            labelFontSizePt: 12,
        }),
        // `<c:dTable>`: `dataTableFontSize || 12` in the theme's minor font (+mn-lt) and tx1 at 65% (595959), borders
        // 0.75pt (9525 EMU) in tx1 at 15% (D9D9D9). Each border and the keys default to shown. LibreOffice 26.2 sets each
        // row 1.79 font sizes apart (its PDF export of a 12pt table: 21.5pt between baselines).
        dataTable: Object.freeze({
            fontSizePt: 12,
            color: "595959",
            borderColor: "D9D9D9",
            borderWidthPt: 0.75,
            rowEm: 1.79,
            keyEm: 0.6,
        }),
        // dataBorder: PptxGenJS sets a missing or invalid `pt` to 0.75 and a color that is not hex or a scheme name to
        // F9F9F9; a missing color is written `val="undefined"`, taken as that fallback here.
        dataBorder: Object.freeze({ widthPt: 0.75, color: "F9F9F9" }),
        // `<c:dispUnits><c:builtInUnit>`: each unit's divisor, and the name Office prints for `<c:dispUnitsLbl/>`.
        // shortcut: the names are Office's display-unit menu entries, not read from a PowerPoint render; measure them
        // with the decks waiting for PowerPoint (#566).
        displayUnits: Object.freeze({
            hundreds: Object.freeze({ divisor: 1e2, label: "Hundreds" }),
            thousands: Object.freeze({ divisor: 1e3, label: "Thousands" }),
            tenThousands: Object.freeze({ divisor: 1e4, label: "10000" }),
            hundredThousands: Object.freeze({ divisor: 1e5, label: "100000" }),
            millions: Object.freeze({ divisor: 1e6, label: "Millions" }),
            tenMillions: Object.freeze({ divisor: 1e7, label: "10000000" }),
            hundredMillions: Object.freeze({ divisor: 1e8, label: "100000000" }),
            billions: Object.freeze({ divisor: 1e9, label: "Billions" }),
            trillions: Object.freeze({ divisor: 1e12, label: "Trillions" }),
        }),
        secondaryCategoryAxis: false,
        secondaryValueAxis: false,
        v3DPerspective: 30,
        v3DRightAngleAxes: false,
        v3DRotationX: 30,
        v3DRotationY: 30,
        // PptxGenJS writes no plot-area layout for bar3D either. LibreOffice centers the projected 3D box with 12.5%
        // of the chart width on each side (fixture bar3D chart, 576px wide: box from x=70.5 to 501.5).
        bar3DSideMarginRatio: 0.125,
        // A chart point's `<a:ln>` without a `w` (PptxGenJS's per-point bar3D outline), a hairline: LibreOffice 26.2.6
        // exports a 3D chart as a 176 ppi picture and draws it one pixel of it wide (1/176in, about 0.4pt); the WASM
        // crop of the chartPointColors deck is 0.1970 at 0.4pt against 0.2002 at Office's 0.75pt.
        pointLineWidthPt: 0.4,
        bar3DLighting: Object.freeze({
            topLighten: 0.18,
            sideDarken: 0.16,
            wallColor: "FFFFFF",
            floorColor: "FFFFFF",
        }),
        colors: Object.freeze({ bar: BAR_CHART_COLORS, pie: PIE_CHART_COLORS }),
    }),
    slide: Object.freeze({
        backgroundColor: "FFFFFF",
        color: "000000",
        hidden: false,
        marginIn: 0.5,
    }),
    // PptxGenJS 4.0.1's slide-number placeholder (slideObjectToXml, step 4): 800000 x 300000 EMU when `w` or `h` is
    // unset, left aligned, no anchor (top), and a run size of `fontSize || 12` once `fontFace`, `fontSize` or `color`
    // is set. With none of them set on the slide or the master, the size is the master's otherStyle 18pt.
    slideNumber: Object.freeze({
        wEmu: 800000,
        hEmu: 300000,
        align: "left" as const,
        valign: "top" as const,
        fontSizePt: 12,
        objectName: "Slide Number",
    }),
    // Text that fills a master placeholder (`addText(text, { placeholder })`): PptxGenJS 4.0.1 writes no anchor and,
    // for a string, no color, so the text inherits from slideMaster1.xml: top-anchored, theme tx1 (dk1, black), and the
    // master's txStyles by placeholder type: `title` the titleStyle (44pt, centered, +mj-lt, i.e. theme.headFontFace),
    // any other type the bodyStyle's first level (32pt, left, spcBef 20%; of what, RenderingTargetProfile
    // percentSpacingEm says). PptxGenJS writes `type` "pic" and "tbl" as an untyped placeholder, which takes the
    // bodyStyle too. LibreOffice 26.2 and PowerPoint's PDF export of synthetic decks (#495) both draw these values: title,
    // body, chart, media and untyped placeholders, with and without a size on the text, and a picture at the
    // placeholder's x and y at its own size.
    placeholder: Object.freeze({
        valign: "top" as const,
        color: "000000",
        title: Object.freeze({ fontSizePt: 44, align: "center" as const, spaceBeforeFontRatio: 0 }),
        body: Object.freeze({ fontSizePt: 32, align: "left" as const, spaceBeforeFontRatio: 0.2 }),
    }),
    // A background picture (`slide.background = { path | data }`) is stretched over the whole slide (PptxGenJS writes
    // `<a:stretch><a:fillRect/>` in `<p:bg>`); it is drawn as the slide's first object under this name.
    backgroundImage: Object.freeze({
        objectName: "Background",
    }),
});

/** HTML component extension defaults (not part of the PptxGenJS compatibility surface). */
export const COMPONENT_DEFAULTS = Object.freeze({ overflow: "hidden" });

/** A face's head.unitsPerEm and OS/2 usWinAscent and usWinDescent, in font units, and whether PowerPoint kerns it. */
export type FontWinMetrics = {
    readonly unitsPerEm: number;
    readonly winAscent: number;
    readonly winDescent: number;
    /**
     * Whether PowerPoint pair-kerns the face: from its `kern` table (version 0 with a horizontal format 0 subtable), and
     * from GPOS only in a CFF-flavoured face without one. `false`: PowerPoint does not kern it at any size, as with a
     * TrueType font whose pair kerning is GPOS alone or an Apple-format `kern` table (version 1.0). Omitted: kerned from `text.kernMinSizePt` only when the
     * face's glyph advances are read with `kern` pairs, unkerned when they are not read (#607).
     */
    readonly pairKerning?: boolean;
    /**
     * The underline band the PowerPoint target draws for the face, in place of its `post` table's, in font units:
     * `position` is the band's top above the baseline (negative below, as `post.underlinePosition`), `thickness` its
     * height (> 0). For a face whose `post` band PowerPoint does not draw (#391): measure it in PowerPoint's PDF export.
     * Omitted: the `post` band. `readFontWinMetrics` never sets it.
     */
    readonly underline?: FontBand;
    /**
     * The face's line ascent and descent in font units, both not negative: hhea ascender and minus descender, or OS/2
     * sTypoAscender and minus sTypoDescender when its fsSelection sets USE_TYPO_METRICS, or for a face with vertical
     * metrics its vhea ascender and descender. A browser and pdf-core advance an upright glyph by their sum, and put its
     * baseline `ascent` below the advance's start, which stacked text in columns is placed over
     * (RenderingTargetProfile.stackedText). Omitted: winAscent and winDescent, which `readFontWinMetrics` leaves it for.
     */
    readonly line?: { readonly ascent: number; readonly descent: number };
    /**
     * A face with vertical metrics: its hhea ascender and minus descender in font units, both not negative, where they
     * differ from winAscent and winDescent or from `line`. The PowerPoint target centres an upright run's decorations on
     * its line from them, and a turned run's glyphs in such a face (#942). Omitted: winAscent and winDescent.
     */
    readonly horizontalLine?: { readonly ascent: number; readonly descent: number };
};
/** Font metrics keyed by lower-case face name. */
export type FontMetricsTable = Readonly<Record<string, FontWinMetrics>>;
/** What a lookup found for a face: its `metrics`, or `unknown` when they are not known. */
export type FontMetricsResult = { readonly kind: "metrics"; readonly metrics: FontWinMetrics } | { readonly kind: "unknown" };
/**
 * What a font resolver returns for a face whose font file it found but could not read (truncated, WOFF): the face is
 * laid out as an `unknown` one, and the presentation's `warnings()` names the face, the file and the reason.
 */
export type UnreadableFont = { readonly kind: "unreadable"; readonly face: string; readonly path: string; readonly reason: string };
/** A face's metrics by face name. */
export type FontMetricsLookup = {
    (fontFace: string): FontMetricsResult;
    /** The advances of a face in a weight and style, for `advanceGridPt`; missing, or `unknown` for a face, lays it out with the natural advances. */
    readonly glyphAdvances?: GlyphAdvanceLookup;
    /**
     * `"device"`: glyphs inside a word go at the target's device widths where it has the rule (`inWordDeviceAdvances`,
     * PdfLapasOptions.glyphPositions); missing: on the layout's advances.
     */
    readonly glyphPositions?: "device";
};
/**
 * A font's head.unitsPerEm and each character's hmtx advance width in those units, keyed by Unicode code point, and its
 * `kern` table's pair kerning in those units, keyed by the left then the right character's code point.
 */
export type GlyphAdvances = {
    readonly unitsPerEm: number;
    readonly advances: ReadonlyMap<number, number>;
    readonly kerning?: ReadonlyMap<number, ReadonlyMap<number, number>>;
    /** The face's `post` underline band: its top above the baseline (negative below) and its height, in font units. */
    readonly underline?: FontBand;
    /** Its OS/2 strikeout band (yStrikeoutPosition, yStrikeoutSize), in font units. */
    readonly strikeout?: FontBand;
    /**
     * Each character's glyph ink, its glyf yMin and yMax in font units, keyed by code point; a mapped character left out
     * draws no ink (a space). Omitted for a font without glyf outlines (CFF).
     */
    readonly ink?: ReadonlyMap<number, readonly [number, number]>;
    /**
     * Its vhea ascender and descender in font units, which a renderer lays an upright glyph of this weight out with
     * (FontWinMetrics.line); omitted without vertical metrics. Bold Malgun Gothic's are 1024 each, its regular's 1088.
     */
    readonly vertical?: { readonly ascent: number; readonly descent: number };
    /**
     * The hdmx table's device widths in whole pixels, by ppem then code point, only those that differ from the advance
     * scaled to the ppem and rounded, which stands for every width left out (`inWordDeviceAdvances`).
     */
    readonly deviceWidths?: ReadonlyMap<number, ReadonlyMap<number, number>>;
};
/** A decoration band in font units: its top above the baseline (negative below) and its height (> 0). */
export type FontBand = { readonly position: number; readonly thickness: number };
/** What a lookup found for a face in a weight and style: its `advances`, or `unknown` when they are not known. */
export type GlyphAdvancesResult = { readonly kind: "advances"; readonly advances: GlyphAdvances } | { readonly kind: "unknown" };
/**
 * What a lookup found for a face in a weight and style for `embedFonts`: the bytes of the font file it is drawn with and
 * the face's `index` in it (0 for a single font), or `unknown` when the face is not installed.
 */
export type FontFileResult = { readonly kind: "font"; readonly bytes: Uint8Array; readonly index: number } | { readonly kind: "unknown" };
/** A face's advances in a weight and style. */
export type GlyphAdvanceLookup = (fontFace: string, bold: boolean, italic: boolean) => GlyphAdvancesResult;

/**
 * OS/2 usWinAscent and usWinDescent of common Office fonts, in units of `unitsPerEm`, keyed by lower-case face name:
 * how a single-spaced line splits between ascent and descent with the PowerPoint target (`fontLineBaseline`). Bold and
 * italic faces carry the same values. Arial, Times New Roman, Courier New and Calibri: read from the metric-compatible
 * Liberation Sans, Serif and Mono 2.1 and Carlito 1.1, and the same in the fonts PowerPoint embeds in its PDF export.
 * Cambria: Caladea's 1050/250 per 1000 differs, so these are the values of the Cambria in PowerPoint's PDF export.
 * Checked against that export of synthetic decks: the first line of an 18pt paragraph broken by `softBreakBefore` (a
 * line break PowerPoint sets in the theme font, Calibri) has its baseline 16.92pt below the top in Times New Roman (16.96
 * predicted), 16.15 in Courier New (16.12) and 17.09 in Cambria (16.99). A face not listed keeps the font-independent
 * baseline, 1em below the line top (`text.singleLineEm` - `text.lineDescentEm`). The caller's `fontMetrics` option and
 * the face's installed font (`resolveFontMetrics`, on Node by default) come before these.
 * `pairKerning`: Arial and Calibri carry a version 0 `kern` table, which PowerPoint kerns from 12pt (measured against its
 * PDF export of synthetic decks: our kerned lines match its line widths within 0.4% at 11, 12 and 18pt); Liberation Sans
 * has one too. Times New Roman (regular and bold) and Cambria carry one as well, and Courier New none (read from the
 * Microsoft fonts), so a face whose font is not read is kerned as PowerPoint kerns it.
 */
export const FONT_WIN_METRICS: FontMetricsTable = Object.freeze({
    arial: Object.freeze({ unitsPerEm: 2048, winAscent: 1854, winDescent: 434, pairKerning: true }),
    "times new roman": Object.freeze({ unitsPerEm: 2048, winAscent: 1825, winDescent: 443, pairKerning: true }),
    "courier new": Object.freeze({ unitsPerEm: 2048, winAscent: 1705, winDescent: 615, pairKerning: false }),
    calibri: Object.freeze({ unitsPerEm: 2048, winAscent: 1950, winDescent: 550, pairKerning: true, line: Object.freeze({ ascent: 1536, descent: 512 }) }),
    cambria: Object.freeze({ unitsPerEm: 2048, winAscent: 1946, winDescent: 455, pairKerning: true }),
});
