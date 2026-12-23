import type PptxGenJS from "pptxgenjs";
import type { CssColor, NormalizedChartSeries, NormalizedImage, NormalizedSlide, NormalizedSlideObject } from "@pdflapas/model";
import { pt, px } from "@pdflapas/model";
import { cssColorParts } from "./color";
import type { ChartExtensionInput, ChartExtensionOptions } from "./chart/types";
import { normalizeComponent } from "./components/normalize";
import type { ComponentInput, ComponentOptions } from "./components/types";
import { PPTX_DEFAULTS } from "./defaults";
import { normalizeChart, valueAxisDataRange } from "./normalize/chart";
import { normalizeImage } from "./normalize/image";
import { checkOptionTypes } from "./normalize/optionTypes";
import { slideMarginInches } from "./normalize/margin";
import { type LayoutOptions, normalizeObjectStyle } from "./normalize/object";
import { normalizeShape, normalizeShapeTextBox } from "./normalize/shape";
import { lineOutline, normalizeShapeLine, normalizeTextLine } from "./normalize/shape/line";
import { normalizeSlideNumber } from "./normalize/slideNumber";
import { PAGE_NUMBER_FORMAT } from "./normalize/specId";
import { innerShadowError, normalizeColor, normalizeLine } from "./normalize/style";
import { normalizeTable } from "./normalize/table";
import { autoPageTableOptions, paginateTableRows } from "./normalize/table/pagination";
import { type InkCarry, inkSlotText, type InkSlotText, takeInkSlot } from "./normalize/inkCarry";
import { collapseTextMargins, floorTextWrapWidth, normalizeText, type TextInput } from "./normalize/text";
import { stretchSlideText } from "./normalize/textStretch";
import type { PageSize } from "./pageLayouts";
import type { PptxSlide } from "./pptx";
import { chartSize, renderChartExtension, renderChartExtensionSvg } from "./render/chart";
import { renderComponent } from "./render/component";
import { objectIdScope } from "./render/slide";
import type { MasterPlaceholder, PlaceholderBody, PlaceholderMargin, SlideContext } from "./slideContext";
import { RENDERING_TARGETS } from "./target";
import { UnsupportedFeatureError } from "./UnsupportedFeatureError";

/** The warnings() line for a `placeholder` the slide's master does not have, which PptxGenJS ignores without a word. */
function unknownPlaceholderWarning(method: "addText" | "addImage", name: string, hasMaster: boolean): string {
    const where = hasMaster ? "the slide's master has no placeholder" : "the slide was added without a master, so it has no placeholder";

    return `${method}({ placeholder: ${JSON.stringify(name)} }): ${where} of that name, so the object is drawn from its own options, as PptxGenJS does. Name a placeholder of the master in addSlide({ masterName }), or remove \`placeholder\`.`;
}

export class PuppeteerSlide implements PptxSlide {
    /** `context` is created by the presentation that owns the slide; every field is required, so nothing falls back to a default here. */
    constructor(private readonly context: SlideContext) {
        this.pageSize = context.pageSize;
        this.background = {
            color: PPTX_DEFAULTS.slide.backgroundColor,
            type: "solid",
        };
        this.color = PPTX_DEFAULTS.slide.color;
        this.hidden = false;
        this.newAutoPagedSlides = [];
        this.bkgd = PPTX_DEFAULTS.slide.backgroundColor;
        // The defaults above are not the slide's own background: a master's shows until the caller sets one.
        this.ownBackground = false;
        // PptxGenJS's Slide constructor copies the layout's slide number props, without the setter that writes them to the master.
        this._slideNumber = context.master?.slideNumber ?? null;
        this.slideNumberProps = this._slideNumber;
    }
    pageSize: PageSize;
    private _background: PptxGenJS.BackgroundProps = { color: PPTX_DEFAULTS.slide.backgroundColor };
    private _bkgd: string = PPTX_DEFAULTS.slide.backgroundColor;
    private _color: string = PPTX_DEFAULTS.slide.color;
    private _hidden: boolean = PPTX_DEFAULTS.slide.hidden;
    private _slideNumber: PptxGenJS.SlideNumberProps | null = null;
    /** A copy of `_slideNumber`, drawn when the deck is: a later change to the caller's object must not reach it. */
    private slideNumberProps: PptxGenJS.SlideNumberProps | null = null;
    /** Whether the caller set a background color or picture, which replaces the master's as the slide's <p:bg> does. */
    private ownBackground = false;
    /** The background picture, checked when it is set; drawn under every object over the whole slide. */
    private backgroundImage: NormalizedImage | undefined;
    newAutoPagedSlides: PptxGenJS.PresSlide[];
    private objectCounts: Record<string, number> = {};
    /**
     * Text filling a master placeholder, by its index in `model.objects`: the font (a title's head font), shared
     * `_bodyProp` and margin it was drawn with, its own `margin`, and how to draw it with others, as PptxGenJS resolves
     * them when it writes the file.
     */
    private placeholderTexts: Array<{
        index: number;
        headFont: boolean;
        fontFace: string;
        placeholder: MasterPlaceholder;
        body: PlaceholderBody;
        ownMargin: PlaceholderMargin;
        margin: PlaceholderMargin;
        draw: (fontFace: string, body: PlaceholderBody, margin: PlaceholderMargin, byInk: boolean) => NormalizedSlideObject;
        ink: { byInk: boolean };
    }> = [];
    /**
     * The slide's text boxes in file order, by their index in `model.objects`: what each is to the ring of ink slots,
     * whether it was drawn stacked by ink, and how to draw it again when the deck's slots say otherwise (toModel, #747).
     */
    private inkTexts: Array<{ index: number; text: InkSlotText; byInk: boolean; draw: (byInk: boolean) => NormalizedSlideObject }> = [];
    /** The master placeholders an addText() or addImage() on this slide named; PptxGenJS writes the others empty. */
    private readonly filledPlaceholders = new Set<string>();
    /** Normalized, JSON-serializable record of this slide; toHtml() renders the slide from it alone. */
    readonly model: NormalizedSlide = {
        background: normalizeColor(PPTX_DEFAULTS.slide.backgroundColor),
        color: normalizeColor(PPTX_DEFAULTS.slide.color),
        hidden: PPTX_DEFAULTS.slide.hidden,
        objects: [],
    };

    get background(): PptxGenJS.BackgroundProps {
        return this._background;
    }

    set background(value: PptxGenJS.BackgroundProps) {
        // PptxGenJS takes the picture of a deprecated object `bkgd` set before (`src` as `path`) and ignores
        // `background.src`. A picture stays once set: a later color-only background does not remove it.
        const bkgd: unknown = this._bkgd;
        const old = typeof bkgd === "object" && bkgd !== null ? (bkgd as { data?: string; path?: string; src?: string }) : {};
        const data = old.data || value?.data;
        const path = old.src || old.path || value?.path;

        if (data || path) {
            const image = normalizeImage({ ...(data ? { data } : {}), ...(path ? { path } : {}) }, this.pageSize);

            if (image.kind === "invalid") {
                throw image.error;
            }

            this.backgroundImage = image.image;
            this.ownBackground = true;
        }

        this._background = value;
        // PptxGenJS copies the deprecated `fill` to `color`.
        const color = value?.color ?? value?.fill;

        if (!color) {
            return;
        }

        this.model.background = normalizeColor({ ...value, color });
        this.ownBackground = true;
    }

    get bkgd(): string {
        return this._bkgd;
    }

    set bkgd(value: string) {
        this._bkgd = value;
        // An object (`{ path | data | src }`, deprecated) draws nothing until `background` is set, as in PptxGenJS.
        if (typeof value !== "string") {
            return;
        }

        this.model.background = normalizeColor(value);
        this.ownBackground = true;
    }

    get color(): string {
        return this._color;
    }

    set color(value: string) {
        this._color = value;
        this.model.color = normalizeColor(value);
    }

    get hidden(): boolean {
        return this._hidden;
    }

    set hidden(value: boolean) {
        // A hidden slide is left out of the PDF (toHtml() does not write it), as LibreOffice and PowerPoint export it.
        this._hidden = value;
        this.model.hidden = Boolean(value);
    }

    get slideNumber(): PptxGenJS.SlideNumberProps {
        // PptxGenJS returns null until a slide number is set; its declaration file leaves null out.
        return this._slideNumber as PptxGenJS.SlideNumberProps;
    }

    set slideNumber(value: PptxGenJS.SlideNumberProps) {
        this._slideNumber = value;
        // structuredClone() drops symbol keys, so a core page number's format is carried over by hand.
        const format = (value as Partial<Record<symbol, unknown>> | null)?.[PAGE_NUMBER_FORMAT];

        this.slideNumberProps = typeof format === "string" ? Object.assign(structuredClone(value), { [PAGE_NUMBER_FORMAT]: format }) : structuredClone(value);
        this.context.setMasterSlideNumber(this.slideNumberProps);
    }

    /**
     * The slide's model as getModel() returns it: the background picture first, stretched over `pageSize` (the
     * presentation's), then its master's objects, then the slide's, then its number, which PptxGenJS writes last.
     * `masterSlideNumber` is the `slideNumber` set last on any slide. `writtenMargins` holds, by placeholder, the margin
     * the slides before this one wrote onto its shared `_bodyProp`; this slide's fills add theirs. `inkCarry` holds the
     * ink slots the slides before this one took; this slide's shapes take theirs in the order PptxGenJS writes them.
     */
    toModel(pageSize: PageSize, masterSlideNumber: PptxGenJS.SlideNumberProps | null, writtenMargins: Map<MasterPlaceholder, PlaceholderMargin>, inkCarry: InkCarry): NormalizedSlide {
        const master = this.context.master;
        const headFontFace = this.context.headFontFace();

        // PptxGenJS 4.0.1 writes a title placeholder's font as the master's +mj-lt, resolved from theme1.xml when it
        // writes the file, so text added before pres.theme set its headFontFace is drawn again in the new one. Each
        // fill's <a:bodyPr> is written from the placeholder's shared `_bodyProp`, which a later fill may have changed.
        // slideObjectToXml writes a fill's `margin` onto it just before that <a:bodyPr>, slide by slide, so a fill
        // without one is written with the last margin an earlier fill wrote, over any inset (#628).
        for (const text of this.placeholderTexts) {
            const fontFace = text.headFont ? headFontFace : text.fontFace;

            if (text.ownMargin !== undefined) {
                writtenMargins.set(text.placeholder, text.ownMargin);
            }

            const margin = writtenMargins.get(text.placeholder);

            if (fontFace !== text.fontFace || text.placeholder.body !== text.body || margin !== text.margin) {
                this.model.objects[text.index] = text.draw(fontFace, text.placeholder.body, margin, text.ink.byInk);
                text.fontFace = fontFace;
                text.body = text.placeholder.body;
                text.margin = margin;
            }
        }

        // Measured against PowerPoint's PDF export of synthetic decks (#747): PowerPoint takes the ink slots in file
        // order, so a box added to an earlier slide after a later one takes its slot among its own slide's. Text boxes
        // take one unless they hold no character, and so do placeholders, empty ones too: PptxGenJS writes the master's
        // placeholders a slide leaves unfilled after its objects, then its number, which takes one. Whitespace-only
        // boxes and shapes with text take one; tables (their cells too), pictures, shapes without text, notes, a
        // layout's own text and a chart without a title (or axis titles, below) take none, and a chart with one takes
        // its title's. A hidden slide, which the export leaves out, takes none, and its keycap marks none. All 23
        // probes of a second export agree: 6 bar charts with a title (alone, its title holding a keycap, beside a
        // keycap, before it, after a box), 10 without (bar, line, pie, doughnut, area, scatter, radar, bar3D, two on a
        // slide) and 7 other shapes; a third export repeats the two probes (a titled chart after a keycap box, and
        // after a plain box) a first export had read one slot off.
        // A chart without a title takes a slot for each axis title it shows (1 for either, 2 for both), one with a
        // title only its title's, even with both axis titles; a keycap in a category or value axis title marks its
        // slot. A pie's percent labels take one each (2 and 3 points), after the title's in a titled pie (2 and 3 points
        // took 3 and 4), and so do a doughnut's (2 and 3; none without labels); legends (1 and 2 series, a pie's) take
        // none, and a secondary value axis's title takes one as the primary's does (1 for either, 2 for both) (#1006).
        // Line value labels take none (1, 2 and 3 points).
        // A group shape takes none itself, and each child with text its own in file order, nested groups too (2, 3 and
        // 3 boxes nested took 2, 3 and 3, two textless rectangles none), and a keycap child marks its own slot (#1006);
        // PptxGenJS writes no groups, so nothing here sees one.
        // shortcut: bar value labels follow no count found (1 to 4 points took 0, 1, 7 and 3 slots mod 8; 3 points took
        // 2 with both axes hidden and 0 with the value axis hidden, and 2 points 0 in another export), a titled chart
        // with an axis title took 1 in one export and 2 in another, and a keycap in a bar's data label, category name,
        // legend or a titled chart's axis title marks slots that change with the ring's place; all are left unmodelled
        // until a rule fits.
        const target = this.context.target;
        const carry = this.hidden ? { next: 0, marked: [] } : inkCarry;

        for (const ink of this.inkTexts) {
            const byInk = takeInkSlot(carry, ink.text, target);

            if (byInk !== ink.byInk) {
                ink.byInk = byInk;
                this.model.objects[ink.index] = ink.draw(byInk);
            }
        }

        for (const name of master?.placeholders.keys() ?? []) {
            if (!this.filledPlaceholders.has(name)) {
                takeInkSlot(carry, "plain", target);
            }
        }

        if (this.slideNumberProps) {
            takeInkSlot(carry, "plain", target);
        }

        // The slide's own background replaces its master's, picture and color alike, as its <p:bg> replaces the layout's.
        const background = master?.layer && !this.ownBackground ? master.layer.backgroundLayer(pageSize) : this.backgroundLayer(pageSize);
        const masterObjects = master?.layer ? master.layer.model.objects : [];
        // The slide's number placeholder inherits what its props leave out from its layout's, then from the master's.
        const inherited = { ...masterSlideNumber, ...master?.slideNumber };
        // Filled here, after every paginated table has added its pages, so `{pages}` counts them.
        const format = (this.slideNumberProps as Partial<Record<symbol, unknown>> | null)?.[PAGE_NUMBER_FORMAT];
        const page = String(this.context.slidePosition() + 1);
        const label = typeof format === "string" ? format.replaceAll("{page}", page).replaceAll("{pages}", String(this.context.slideCount())) : page;
        const slideNumber: NormalizedSlideObject[] = [];

        if (this.slideNumberProps) {
            const object = normalizeSlideNumber(this.slideNumberProps, inherited, label, this.pageSize, this.context.bodyFontFace(), this.context.target, this.context.fontMetrics);

            if (object.kind === "invalid") {
                throw object.error;
            }

            slideNumber.push(object);
        }

        // Text as the target draws it on this page (RENDERING_TARGETS.textStretchInches).
        const objects = stretchSlideText([...background.objects, ...masterObjects, ...this.model.objects, ...slideNumber], pageSize, this.context.target, this.context.fontMetrics.glyphPositions);

        return { ...this.model, background: background.color, objects };
    }

    /** The slide's background color and picture over `pageSize`; a master's is read by the slides added on it. */
    private backgroundLayer(pageSize: PageSize): { color: CssColor; objects: NormalizedSlideObject[] } {
        if (!this.backgroundImage) {
            return { color: this.model.background, objects: [] };
        }

        const style = normalizeObjectStyle({ x: 0, y: 0, w: pageSize.width, h: pageSize.height }, PPTX_DEFAULTS.image, pageSize, PPTX_DEFAULTS.backgroundImage.objectName);

        // PptxGenJS writes the picture alone, so its transparent parts show white (LibreOffice), not the color.
        return { color: normalizeColor(PPTX_DEFAULTS.slide.backgroundColor), objects: [{ kind: "image", style, image: this.backgroundImage }] };
    }

    private nextObjectName(kind: string, explicit?: string): string {
        const index = this.objectCounts[kind] ?? 0;

        this.objectCounts[kind] = index + 1;

        return explicit ?? `${kind} ${index}`;
    }

    /**
     * PptxGenJS 4.0.1 slideObjectToXml converts a `shadow` object to OOXML units in place each time it writes an object
     * (#633), so from the second object given the same one it writes `dir` and `alpha` out of range and LibreOffice
     * draws no shadow. PdfLapas draws each object's shadow as given, as copies would draw, and notes the difference.
     */
    private noteSharedShadow(shadow: PptxGenJS.ShadowProps | undefined, method: "addText" | "addShape" | "addImage"): void {
        if (!shadow || shadow.type === "none") {
            return;
        }

        if (this.context.shadowsSeen.has(shadow)) {
            this.context.warn(
                `${method}({ shadow }): the \`shadow\` object was given to an earlier object too. PptxGenJS 4.0.1 converts a shadow object to OOXML units in place each time it writes an object, so from the second object on it writes it out of range and draws no shadow. PdfLapas draws each object's shadow as given. Pass each object its own copy, e.g. \`shadow: { ...shadow }\`.`,
            );
        }

        this.context.shadowsSeen.add(shadow);
    }

    private addObject(object: NormalizedSlideObject): this {
        this.model.objects.push(object);

        return this;
    }

    private nextIdScope(): string {
        return objectIdScope(this.context.slideIndex, this.model.objects.length);
    }

    addComponent(input: ComponentInput, options: ComponentOptions): this {
        const normalized = normalizeComponent(input, options, this.pageSize, options?.objectName ?? "Component");
        const definition = this.context.components.get(normalized.input.type, normalized.input.version);

        // Application code: render it once here so its validation and render errors throw from addComponent
        // and leave the slide unchanged. The markup is dropped; toHtml() renders the model again.
        const rendered = renderComponent(normalized, definition, this.nextIdScope(), this.context.getDocument);

        if (rendered.kind === "invalid") {
            throw new Error(rendered.reason);
        }

        // The default name is only consumed after a successful render.
        const objectName = this.nextObjectName("Component", options.objectName);

        return this.addObject({ kind: "component", style: { ...normalized.style, objectName }, component: normalized.input });
    }

    // PptxGenJS declares `data: any[]`; `unknown[]` accepts every argument that does and is narrowed below.
    addChart(type: PptxGenJS.CHART_NAME | PptxGenJS.IChartMulti[], data: unknown[], options?: (PptxGenJS.IChartOpts & LayoutOptions) | undefined): PptxGenJS.Slide {
        // PptxGenJS treats the second argument as the shared options object for
        // IChartMulti[] calls; each mixed entry already carries its own data.
        // `as`: PptxGenJS types `data` as an array, which this call shape breaks; it is the options object here.
        const chartOptions: PptxGenJS.IChartOpts & LayoutOptions = Array.isArray(type) && !Array.isArray(data) ? (data as unknown as PptxGenJS.IChartOpts) : (options ?? {});

        checkOptionTypes(chartOptions, "addChart");
        for (const entry of Array.isArray(type) ? type : [{ data, options: undefined }]) {
            checkOptionTypes(entry.options, "addChart");
            for (const series of Array.isArray(entry.data) ? entry.data : []) {
                checkOptionTypes(series, "addChart", true);
            }
        }

        const style = normalizeObjectStyle(
            {
                x: chartOptions.x,
                y: chartOptions.y,
                w: chartOptions.w,
                h: chartOptions.h,
                objectName: chartOptions.objectName,
                allowOverlap: chartOptions.allowOverlap,
            },
            PPTX_DEFAULTS.chart,
            this.pageSize,
            this.nextObjectName("Chart", chartOptions.objectName),
        );
        const target = RENDERING_TARGETS[this.context.target];
        // PptxGenJS writes `<c:holeSize>`, but not every target reads it (readsDoughnutHoleSize).
        const holeSize = target.readsDoughnutHoleSize ? chartOptions.holeSize : undefined;
        const { categoriesOnTicks, warnings, ...normalized } = normalizeChart(
            type,
            Array.isArray(data) ? (data as PptxGenJS.OptsChartData[]) : [],
            { ...chartOptions, holeSize, legendFontFace: chartOptions.legendFontFace ?? this.context.bodyFontFace() },
            this.context.target,
        );

        for (const warning of warnings) {
            this.context.warn(warning);
        }

        // PptxGenJS 4.0.1 keeps the options object of every addChart() and writes its defaults onto it in place (chart
        // type, grouping, colors, label format, a marker outline width multiplied by 12700 each call), then writes every
        // chart from it as it is when the file is written. So all charts on one object take the last call's state, in
        // LibreOffice too. Each chart here is drawn from its options at its own call, an intentional difference that
        // warns instead (docs/MIGRATION.md).
        if (this.context.chartOptionsSeen.has(chartOptions)) {
            this.context.warn(
                `addChart(): the options object was given to an earlier addChart() too. PptxGenJS 4.0.1 reads chart options only when it writes the file, after writing its defaults onto them in place, so every chart sharing that object takes its final state (the last chart's type, grouping, colors and labels, and marker outlines past the largest line width). PdfLapas draws each chart from its options at its own call. Pass each chart its own copy, e.g. \`{ ...options }\`.`,
            );
        }

        this.context.chartOptionsSeen.add(chartOptions);
        const series: NormalizedChartSeries[] = [];

        // A point whose <c:dPt> has no fill keeps its series fill where the target draws it so (chartPointKeepsSeriesFill);
        // a combo chart type's own marker outline goes where the chart's does (drawsChartMarkerOutline).
        for (const { automaticPointFill, ...entry } of normalized.series) {
            const item = entry.style && !target.drawsChartMarkerOutline ? { ...entry, style: { ...entry.style, lineSymbolLineSize: pt(0) } } : entry;

            series.push(target.chartPointKeepsSeriesFill || !automaticPointFill ? item : { ...item, automaticPointFill });
        }

        // PptxGenJS always writes a marker outline, but not every target draws it (drawsChartMarkerOutline); an
        // unstacked area chart's series overlap, and the target decides which is in front (firstAreaSeriesInFront).
        const chart = {
            ...normalized,
            series,
            topRightLegend: target.topRightLegend,
            ...(target.drawsChartMarkerOutline ? {} : { lineSymbolLineSize: pt(0) }),
            // A combo chart's unstacked area group overlaps the same way (#538).
            ...(target.firstAreaSeriesInFront && ((normalized.type === "area" && normalized.grouping === "standard") || (normalized.type === "mixed" && normalized.series.some(item => item.type === "area" && !item.stack)))
                ? { firstSeriesInFront: true }
                : {}),
            // A bar or bar3D chart's only series gets a <c:dPt> per point, filled (varyColors) or not (automaticPointFill),
            // and the target may list its points in the legend (chartLegendListsPoints); a combo chart keeps its series
            // entries (#552).
            ...(target.chartLegendListsPoints && (normalized.type === "bar" || normalized.type === "bar3D") && normalized.series.length === 1 && (normalized.series[0]?.automaticPointFill || normalized.series[0]?.varyColors)
                ? { legendListsPoints: true }
                : {}),
            // An automatic value axis's step needs the target's room along the drawn axis: on a bar3D chart its label
            // heights (bar3DLabelHeightsPerStep), on a 2D chart its rule for the axis's direction (valueAxisStepRoom);
            // the target may name a single series at the depth axis (bar3DNamesSingleSeries). A target may pad the scale
            // (automaticScale): a bar3D axis by bar3DRatio over its own data, 0 not included; a scatter or bubble axis
            // keeps a minimum far from 0, and a bubble chart's data widens for the bubbles.
            valueAxes: normalized.valueAxes.map((axis, axisIndex) => {
                if (!axis.automaticScale) {
                    return axis;
                }

                const rule = target.automaticScale;
                const xy = normalized.type === "scatter" || normalized.type === "bubble";
                const horizontal = (normalized.type === "bar" || normalized.type === "mixed") && normalized.barDirection === "bar";
                // The secondary value axis of lines across a horizontal combo's bars runs up the plot (#703).
                const upTheBars = horizontal && target.horizontalComboLinesAcross && normalized.secondaryCategoryAxis !== undefined && axisIndex === 1;
                const padding =
                    rule.kind === "padded"
                        ? {
                              ratio: normalized.type === "bar3D" ? rule.bar3DRatio : rule.ratio,
                              maxSteps: rule.maxSteps,
                              dropsHalfRange: !xy,
                              bubbleRoom: normalized.type === "bubble" ? rule.bubbleRoom : 0,
                              count: horizontal && !upTheBars ? rule.count.horizontal : xy ? rule.count.scatterValue : rule.count.vertical,
                          }
                        : undefined;

                if (normalized.type === "bar3D") {
                    const [low, high] = padding ? valueAxisDataRange(normalized.type, normalized.series) : [axis.automaticScale.low, axis.automaticScale.high];

                    return {
                        ...axis,
                        automaticScale: {
                            ...axis.automaticScale,
                            low,
                            high,
                            labelHeightsPerStep: target.bar3DLabelHeightsPerStep,
                            ...(target.bar3DStepRounding !== 0 ? { labelHeightsRounding: target.bar3DStepRounding } : {}),
                            ...(padding ? { padding } : {}),
                        },
                    };
                }

                const room = target.valueAxisStepRoom;
                const direction = horizontal && !upTheBars ? room.horizontal : room.vertical;

                return { ...axis, automaticScale: { ...axis.automaticScale, stepRoom: { ...direction, maxIncrements: room.maxIncrements }, ...(padding ? { padding } : {}) } };
            }),
            // A scatter or bubble chart's automatic x axis may scale as a horizontal value axis (scatterXAxisScale,
            // #616), and a bubble chart's y axis may cross it off the catAxisCrossesAt value (bubbleCategoryCrossingShift).
            ...((normalized.type === "scatter" || normalized.type === "bubble") && (target.scatterXAxisScale.kind === "valueAxis" || target.bubbleCategoryCrossingShift !== 0)
                ? {
                      categoryAxis: {
                          ...normalized.categoryAxis,
                          ...(target.scatterXAxisScale.kind === "valueAxis" && normalized.categoryAxis.xScale?.majorUnit === undefined
                              ? {
                                    xScale: {
                                        ...normalized.categoryAxis.xScale,
                                        // The plot's width before its labels: the scatter axes match PowerPoint with it (#616).
                                        stepRoom: { ...target.scatterXAxisScale.room, maxIncrements: target.valueAxisStepRoom.maxIncrements },
                                        ...(target.automaticScale.kind === "padded"
                                            ? {
                                                  padding: {
                                                      ratio: target.automaticScale.ratio,
                                                      maxSteps: target.automaticScale.maxSteps,
                                                      dropsHalfRange: false,
                                                      bubbleRoom: normalized.type === "bubble" ? target.automaticScale.bubbleRoom : 0,
                                                      count: target.scatterXAxisScale.count,
                                                  },
                                              }
                                            : {}),
                                    },
                                }
                              : {}),
                          ...(normalized.type === "bubble" && normalized.categoryAxis.valueAxisCrossing?.kind === "value"
                              ? { valueAxisCrossing: { kind: "value" as const, value: normalized.categoryAxis.valueAxisCrossing.value + target.bubbleCategoryCrossingShift } }
                              : {}),
                      },
                  }
                : {}),
            ...(target.bar3DNamesSingleSeries && normalized.type === "bar3D" ? { namesSingleDepthSlot: true } : {}),
            ...(target.bar3DClusteredSideBySide && normalized.type === "bar3D" && normalized.grouping === "clustered" ? { bar3DClusteredSideBySide: true } : {}),
            ...(target.bar3DBox.kind === "plotShape" && normalized.type === "bar3D"
                ? {
                      bar3DBox: {
                          standardHeightRatio: target.bar3DBox.standardHeightRatio,
                          singleSeriesHeightRatio: target.bar3DBox.singleSeriesHeightRatio,
                          left: target.bar3DBox.left,
                          leftEm: target.bar3DBox.leftEm,
                          right: target.bar3DBox.right,
                          vertical: target.bar3DBox.vertical,
                          verticalEm: target.bar3DBox.verticalEm,
                      },
                  }
                : {}),
            // A bubble's value label prints its y value or, on some targets, its size (bubbleValueLabelShowsSize).
            ...(target.bubbleValueLabelShowsSize && normalized.type === "bubble" ? { dataLabels: { ...normalized.dataLabels, valueIsBubbleSize: true } } : {}),
            // A combo chart's legend may list its areas first (comboLegendListsAreasFirst), and a target may keep a combo's
            // categories between the ticks when its first type is bar (barComboKeepsCategoriesBetweenTicks).
            ...(target.comboLegendListsAreasFirst && normalized.type === "mixed" && normalized.series.some(item => item.type === "area") ? { legendListsAreasFirst: true } : {}),
            // A horizontal combo chart's lines run across the categories or along the bars (horizontalComboLinesAcross).
            ...(target.horizontalComboLinesAcross && normalized.type === "mixed" && normalized.barDirection === "bar" ? { linesAcrossHorizontalBars: true } : {}),
            ...(categoriesOnTicks && !(target.barComboKeepsCategoriesBetweenTicks && normalized.series[0]?.type === "bar") ? { categoriesOnTicks } : {}),
            // A pie's outEnd labels wrap where the target wraps them (outsidePieLabelWidth).
            ...(target.outsidePieLabelWidth && normalized.type === "pie" ? { outsidePieLabelWidth: target.outsidePieLabelWidth } : {}),
            // A bestFit label that misses the first, small ring may shrink the ring (bestFitLabelsShrinkPie, #572).
            ...(target.bestFitLabelsShrinkPie && normalized.type === "pie" ? { bestFitLabelsShrinkPie: true } : {}),
        };

        const size = chartSize(style);

        if (size.kind === "invalid") {
            throw size.error;
        }

        const object: NormalizedSlideObject = { kind: "chart", style, chart };

        // A chart showing its title takes one ink slot, its title's, and a title holding U+FE0F or U+20E3 marks it; its
        // axis titles then take none. Without a title, each axis title it shows takes one, which its keycap marks. A pie's
        // or doughnut's data labels take one each, after the title's (#747, #1006, toModel).
        const index = this.model.objects.length;

        if (chart.showTitle) {
            this.inkTexts.push({ index, text: inkSlotText(chart.title), byInk: false, draw: () => object });
        }

        if (chart.type === "pie" || chart.type === "doughnut") {
            if (chart.dataLabels.showValue || chart.dataLabels.showPercent || chart.dataLabels.showCategory || chart.dataLabels.showSeriesName) {
                for (let point = 0; point < (chart.series[0]?.values.length ?? 0); point++) {
                    this.inkTexts.push({ index, text: "plain", byInk: false, draw: () => object });
                }
            }
        } else if (!chart.showTitle) {
            for (const axis of [chart.categoryAxis, ...chart.valueAxes]) {
                if (axis.showTitle) {
                    this.inkTexts.push({ index, text: inkSlotText(axis.title), byInk: false, draw: () => object });
                }
            }
        }

        return this.addObject(object);
    }

    addChartEx(input: ChartExtensionInput, options: ChartExtensionOptions): PuppeteerSlide {
        const style = normalizeObjectStyle(options, PPTX_DEFAULTS.chart, this.pageSize, this.nextObjectName("Chart", options.objectName));
        const svg = renderChartExtensionSvg(input, style);

        if (svg.kind === "invalid") {
            throw svg.error;
        }

        const altText = options.altText ?? "";

        // Parses the caller's SVG so a non-SVG root or an external reference throws here; the markup is dropped.
        const rendered = renderChartExtension(svg.svg, style, altText, this.nextIdScope());

        if (rendered.kind === "invalid") {
            throw new TypeError(rendered.reason);
        }

        return this.addObject({ kind: "chartExtension", style, svg: svg.svg, altText });
    }

    addImage(input: PptxGenJS.ImageProps & LayoutOptions): PptxGenJS.Slide {
        checkOptionTypes(input, "addImage");

        const placeholder = input.placeholder ? this.context.master?.placeholders.get(input.placeholder) : undefined;

        if (input.placeholder) {
            this.filledPlaceholders.add(input.placeholder);
        }

        if (input.placeholder && !placeholder) {
            this.context.warn(unknownPlaceholderWarning("addImage", input.placeholder, this.context.master !== null));
        }

        // slideObjectToXml places a picture that fills a placeholder at the placeholder's x and y and keeps its own size;
        // the placeholder's w and h are the `sizing` box when `sizing` names none.
        const area = placeholder?.options;
        const options: PptxGenJS.ImageProps & LayoutOptions = area
            ? {
                  ...input,
                  x: area.x ?? input.x,
                  y: area.y ?? input.y,
                  ...(input.sizing ? { sizing: { ...input.sizing, w: input.sizing.w || (area.w ?? input.sizing.w), h: input.sizing.h || (area.h ?? input.sizing.h) } } : {}),
              }
            : input;
        const image = normalizeImage(options, this.pageSize);

        if (image.kind === "invalid") {
            throw image.error;
        }

        const { transparency: _imageTransparency, ...opaqueOptions } = options;
        const geometryOptions = options.sizing ? { ...opaqueOptions, w: options.sizing.w, h: options.sizing.h } : opaqueOptions;

        this.noteSharedShadow(input.shadow, "addImage");
        // PptxGenJS writes a picture's inner shadow well-formed, but not every target draws it (drawsPictureInnerShadow).
        const shadow = options.shadow?.type === "inner" && !RENDERING_TARGETS[this.context.target].drawsPictureInnerShadow ? undefined : options.shadow;
        const style = normalizeObjectStyle(
            { ...geometryOptions, shadow },
            PPTX_DEFAULTS.image,
            this.pageSize,
            this.nextObjectName("Image", options.objectName),
            {
                shadow: true,
            },
            this.context.target,
        );

        return this.addObject({ kind: "image", style, image: image.image });
    }

    addMedia(_options: PptxGenJS.MediaProps): PptxGenJS.Slide {
        throw new UnsupportedFeatureError("addMedia", "A PDF cannot play audio or video; add a poster frame with addImage() and link the media through its `hyperlink` option.");
    }

    addNotes(_notes: string): PptxGenJS.Slide {
        // PptxGenJS writes notes to the notes page only; the slide, and so a PDF of it, never shows them.
        return this;
    }

    addShape(shapeName: PptxGenJS.SHAPE_NAME | "custGeom", options?: (PptxGenJS.ShapeProps & LayoutOptions) | undefined): PptxGenJS.Slide {
        const shapeOptions = options ?? {};

        checkOptionTypes(shapeOptions, "addShape");
        this.noteSharedShadow(shapeOptions.shadow, "addShape");
        const style = normalizeObjectStyle(shapeOptions, PPTX_DEFAULTS.shape, this.pageSize, this.nextObjectName("Shape", shapeOptions.objectName ?? shapeOptions.shapeName), { fill: true, shadow: true }, this.context.target);

        style.line = normalizeShapeLine(shapeOptions, line => normalizeLine(line, lineOutline(shapeName, style.geometry.width ?? 0, style.geometry.height ?? 0)));
        const shape = normalizeShape(shapeName, shapeOptions, style.geometry.width ?? 0, style.geometry.height ?? 0, this.pageSize);

        if (shape.kind === "invalid") {
            throw shape.error;
        }

        return this.addObject({ kind: "shape", style, shape: shape.shape });
    }

    addTable(tableRows: PptxGenJS.TableRow[], options?: (PptxGenJS.TableProps & LayoutOptions) | undefined): PptxGenJS.Slide {
        const tableOptions = options ?? {};

        checkOptionTypes(tableOptions, "addTable");
        for (const row of Array.isArray(tableRows) ? tableRows : []) {
            for (const cell of Array.isArray(row) ? row : []) {
                if (typeof cell === "object" && cell !== null) {
                    checkOptionTypes(cell.options, "addTable");
                    for (const run of Array.isArray(cell.text) ? cell.text : []) {
                        checkOptionTypes(run?.options, "addTable");
                    }
                }
            }
        }

        this.newAutoPagedSlides = [];
        if (tableOptions.autoPage) {
            // addTableDefinition and getSlidesForTableRows take a master's margin over the table's `slideMargin`.
            const master = this.context.master;
            const layoutOptions: PptxGenJS.TableProps & { slideMargin?: PptxGenJS.Margin } = master ? { ...tableOptions, slideMargin: master.margin } : tableOptions;
            const pageOptions = autoPageTableOptions(tableRows, layoutOptions, this.pageSize);
            const pages = paginateTableRows(tableRows, pageOptions, this.pageSize, master ? slideMarginInches(master.margin)[0] : PPTX_DEFAULTS.slide.marginIn);

            if (pages.kind === "invalid") {
                throw pages.error;
            }

            const continuationSlides: PuppeteerSlide[] = [];

            for (const [index, page] of pages.pages.entries()) {
                const target = index === 0 ? this : this.context.continuationSlide(index);

                if (index > 0) {
                    continuationSlides.push(target);
                }

                target.addTable(page.rows, {
                    ...pageOptions,
                    // PptxGenJS 4.0.1 addTableDefinition (step 6 C) adds each page with the caller's options, so its
                    // rows keep the caller's rowH or h and otherwise size to their content.
                    y: page.y,
                    autoPage: false,
                });
            }

            this.newAutoPagedSlides = continuationSlides;

            return this;
        }

        const table = normalizeTable(tableRows, { ...tableOptions, fontFace: tableOptions.fontFace ?? this.context.bodyFontFace() }, this.pageSize, this.context.target, this.context.fontMetrics, {
            table: tableOptions,
            shared: this.context.sharedRunOptions,
        });

        if (table.kind === "invalid") {
            throw table.error;
        }

        const style = normalizeObjectStyle(tableOptions, { x: PPTX_DEFAULTS.table.x, y: PPTX_DEFAULTS.table.y }, this.pageSize, this.nextObjectName("Table", tableOptions.objectName));
        // A table is as wide and tall as its grid, whatever its frame (`w`, `h`) says; set in pixels, as an inch value of
        // 100 or more would read as EMU.
        // shortcut: addTableDefinition (step 4) reads an `x` or `y` below 20 EMU (under 0.00003in) as inches again, which
        // this does not; reproduce it with the table's `w` (addTableSize) if a deck relies on it.
        const tableStyle = { ...style, geometry: { ...style.geometry, width: table.table.width, height: table.table.height } };

        return this.addObject({ kind: "table", style: tableStyle, table: table.table });
    }

    addText(input: TextInput, options?: (PptxGenJS.TextPropsOptions & LayoutOptions) | undefined): PptxGenJS.Slide {
        checkOptionTypes(options, "addText");
        for (const run of Array.isArray(input) ? input : []) {
            checkOptionTypes(run?.options, "addText");
        }

        // A placeholder fill is drawn again when the deck is (toModel), so it keeps a copy: a later change to the caller's
        // runs must not reach it. One clone of both keeps runs that share an options object sharing it (normalizeText).
        const [text, ownOptions] = options?.placeholder ? structuredClone([input, options] as const) : [input, options];
        let textOptions = ownOptions ?? {};
        let placeholderSpaceBefore = {};
        let headFont = false;
        let filled: MasterPlaceholder | undefined;

        // PptxGenJS 4.0.1 addTextDefinition (A.3): text that names one of its master's placeholders takes the
        // placeholder's options over its own, and slideObjectToXml writes it with no anchor and, for a string, no
        // color. What neither sets comes from the master's titleStyle or bodyStyle (PPTX_DEFAULTS.placeholder).
        if (textOptions.placeholder) {
            this.filledPlaceholders.add(textOptions.placeholder);
            const placeholder = this.context.master?.placeholders.get(textOptions.placeholder);

            if (!placeholder) {
                this.context.warn(unknownPlaceholderWarning("addText", textOptions.placeholder, this.context.master !== null));
            }

            filled = placeholder;
            const merged = { ...textOptions, ...placeholder?.options };

            // addTextDefinition (cleanOpts D, E, 2) on the placeholder's shared `_bodyProp`: anchor, vert, wrap and
            // autoFit are always written, the inset only when given (slideObjectToXml then writes each fill's `margin`,
            // toModel).
            if (placeholder) {
                const inset = typeof merged.inset === "number" && !Number.isNaN(merged.inset) ? merged.inset : placeholder.body.inset;

                placeholder.body = { valign: merged.valign, vert: merged.vert, wrap: merged.wrap, autoFit: merged.autoFit, ...(inset === undefined ? {} : { inset }) };
            }

            // The titleStyle's +mj-lt; not a box option, as PptxGenJS writes no typeface onto the runs (RunWriting).
            headFont = placeholder?.title === true && !merged.fontFace;
            const typeStyle = placeholder?.title ? PPTX_DEFAULTS.placeholder.title : PPTX_DEFAULTS.placeholder.body;
            const fontSize = merged.fontSize ?? typeStyle.fontSizePt;

            // Each paragraph takes the style's space before from the size of its own runs (normalizeText).
            placeholderSpaceBefore = placeholder ? { placeholderSpaceBeforeRatio: typeStyle.spaceBeforeFontRatio } : {};

            textOptions = {
                ...merged,
                valign: merged.valign ?? PPTX_DEFAULTS.placeholder.valign,
                ...(typeof text === "string" && !merged.color ? { color: PPTX_DEFAULTS.placeholder.color } : {}),
                ...(placeholder
                    ? {
                          fontSize,
                          align: merged.align ?? typeStyle.align,
                      }
                    : {}),
            };
        }

        if (textOptions.shadow?.type === "inner") {
            throw innerShadowError(textOptions.shape ? `shape "${textOptions.shape}"` : "a text box");
        }

        this.noteSharedShadow(options?.shadow, "addText");

        // Text transparency is a run color property, not object opacity.
        const { transparency: _textTransparency, ...boxOptions } = textOptions;
        const textStyle = normalizeObjectStyle(
            boxOptions,
            PPTX_DEFAULTS.text,
            this.pageSize,
            this.nextObjectName("Text", textOptions.objectName),
            {
                fill: true,
                shadow: true,
            },
            this.context.target,
        );

        textStyle.line = normalizeTextLine(textOptions, lineOutline(textOptions.shape ?? "", textStyle.geometry.width ?? 0, textStyle.geometry.height ?? 0));
        // PptxGenJS 4.0.1 addTextDefinition (cleanOpts) gives the box, and each of its runs without one, the box's color,
        // else the slide's, else black, and writes the box's options onto the runs as it writes the slide (RunWriting).
        // shortcut: PptxGenJS writes slide by slide, and PdfLapas reads what an earlier box wrote onto a run's options in
        // the order of the addText() and addTable() calls; they differ only when a deck adds to a slide after a later
        // one with options both share. Normalize at write time if a deck needs that order.
        const box = { ...textOptions, color: textOptions.color || this.color || PPTX_DEFAULTS.text.color };
        const color = this.color;
        // The box's shadow is cast by everything it draws, under it, so its glyphs' share lies under the fill, where
        // Chromium would paint the runs' text-shadow over it (#626). Under a fill the runs carry none: the object's
        // shadow stays the box's, which WASM and PDFKit draw under the object, and Puppeteer's print step casts the
        // glyphs' share of it under the fill, where an opaque one hides it and a translucent one shows it (#639, #724).
        const fill = textStyle.fill?.visible === true ? cssColorParts(textStyle.fill.color) : ({ form: "transparent" } as const);
        const glyphShadow: { shadow?: PptxGenJS.ShadowProps } = fill.form === "transparent" ? {} : { shadow: undefined };

        // Drawn by its own text's ink here; toModel draws it again when an earlier box's mark reaches its slot. A
        // placeholder takes a slot, empty or not.
        const ownInk = inkSlotText(text);
        const inkText = textOptions.placeholder && ownInk === "none" ? "plain" : ownInk;
        const ownByInk = takeInkSlot({ next: 0, marked: [] }, inkText, this.context.target);

        // Drawn in `fontFace` where the text sets none; a title placeholder's is drawn again when the head font changes
        // (toModel).
        // shortcut: drawing again reads the run options later boxes wrote meanwhile (RunWriting), as the order note above
        // says; normalize at write time if a deck needs both.
        const draw = (fontFace: string, body: PlaceholderBody, margin: PlaceholderMargin, byInk: boolean): NormalizedSlideObject => {
            const bodyOptions = filled ? { valign: body.valign ?? PPTX_DEFAULTS.placeholder.valign, vert: body.vert, wrap: body.wrap, autoFit: body.autoFit, inset: body.inset, margin } : {};
            const normalizedText = normalizeText(
                text,
                { color, ...textOptions, ...bodyOptions, ...glyphShadow, fontFace: textOptions.fontFace ?? fontFace },
                this.context.target,
                this.context.fontMetrics,
                this.context.bodyFontFace(),
                this.context.bodyFontFace(),
                {
                    box,
                    shared: this.context.sharedRunOptions,
                    byInk,
                    ...placeholderSpaceBefore,
                    // A shape's text rectangle is not the box (normalizeShapeTextBox), so its lines align as before.
                    ...(!textOptions.shape && textStyle.geometry.width !== undefined ? { area: { width: textStyle.geometry.width } } : {}),
                },
            );

            if (normalizedText.kind === "invalid") {
                throw normalizedText.error;
            }

            const height = textStyle.geometry.height ?? 0;
            const width = textStyle.geometry.width ?? 0;

            if (!textOptions.shape) {
                return { kind: "text", style: textStyle, text: collapseTextMargins(floorTextWrapWidth(normalizedText.text, width, this.context.target), height) };
            }

            // `as`: PptxGenJS writes a text box's shape from its own options object, so normalizeShape reads them as ShapeProps.
            const shapeOptions = textOptions as unknown as PptxGenJS.ShapeProps;
            const shape = normalizeShape(textOptions.shape, shapeOptions, width, height, this.pageSize);

            if (shape.kind === "invalid") {
                throw shape.error;
            }

            return { kind: "text", style: textStyle, text: collapseTextMargins(floorTextWrapWidth(normalizeShapeTextBox(normalizedText.text, shape.shape), width, this.context.target), height), shape: shape.shape };
        };
        const fontFace = headFont ? this.context.headFontFace() : this.context.bodyFontFace();
        const body = filled ? filled.body : {};
        // slideObjectToXml writes `margin` onto `_bodyProp` when it is an array or a number (0 and NaN too).
        const ownMargin = Array.isArray(textOptions.margin) || typeof textOptions.margin === "number" ? textOptions.margin : undefined;

        const index = this.model.objects.length;
        const object = draw(fontFace, body, ownMargin, ownByInk);
        const ink = { index, text: inkText, byInk: ownByInk, draw: (_byInk: boolean) => object };

        if (filled) {
            const placeholderText = { index, headFont, fontFace, placeholder: filled, body, ownMargin, margin: ownMargin, draw, ink };

            // A fill draws from its own copy of the text, with the font, `_bodyProp` and margin toModel settled on.
            ink.draw = byInk => draw(placeholderText.fontFace, placeholderText.body, placeholderText.margin, byInk);
            this.placeholderTexts.push(placeholderText);
        } else if (!ownByInk && takeInkSlot({ next: 0, marked: [true] }, inkText, this.context.target) && object.kind === "text" && object.text.direction.startsWith("stackedColumns")) {
            // A stacked box a mark may reach is drawn carried now too: toModel must not read the caller's text later.
            const carried = draw(fontFace, body, ownMargin, true);

            ink.draw = byInk => (byInk ? carried : object);
        }

        this.inkTexts.push(ink);

        return this.addObject(object);
    }
}
