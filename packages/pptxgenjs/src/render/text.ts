import type { NormalizedDecorationPiece, NormalizedShadow, NormalizedTextBox, NormalizedTextParagraph, NormalizedTextRun, Px } from "@pdflapas/model";
import { cssPx, px } from "@pdflapas/model";
import { PPTX_DEFAULTS } from "#src/defaults";
import { BREAK_MARKER, isSpaces, isWord, runPieces, SPACING_DIGITS } from "#src/normalize/advanceGrid";
import { isEastAsian } from "#src/normalize/fallback";
import { type InlineStyle, styleAttribute } from "./css";
import { type Attribute, element, escapeText, type Html, voidElement } from "./markup";
import { shadowInsetAttribute } from "./style";

/** U+200B: the text of an empty run, so an empty PowerPoint paragraph still owns a line box. */
const EMPTY_RUN_TEXT = "\u200B";
/** U+00A0 after the bullet marker: a no-break space, so the marker stays with its first word. */
const BULLET_GAP = "\u00A0";

/** A decoration value as the profile writes it: at most six decimals, so float noise stays out of the HTML. */
const decimal = (value: number): string => String(Number(value.toFixed(6)));

/** A decoration's pieces as `data-underline` and `data-strike` write them (docs/HTML_PROFILE.md). */
function piecesAttribute(pieces: readonly NormalizedDecorationPiece[]): string {
    const written: string[] = [];

    for (const piece of pieces) {
        if (piece.kind === "line") {
            written.push(`line(${[piece.top, piece.height, ...(piece.dashes ?? [])].map(decimal).join(" ")})`);
        } else if (piece.kind === "wave") {
            written.push(`wave(${decimal(piece.centre)} ${decimal(piece.amplitude)} ${decimal(piece.halfPeriod)} ${decimal(piece.stroke)}px)`);
        } else {
            written.push(`zigzag(${decimal(piece.top)} ${decimal(piece.height)} ${decimal(piece.thickness)}${piece.thicknessUnit === "band" ? "" : "px"})`);
        }
    }

    return written.join(" ");
}

/** A glow or shadow as a CSS text-shadow entry; "none" when it is not visible. */
function shadowCSS(shadow?: NormalizedShadow): { kind: "shadow"; css: string } | { kind: "none" } {
    if (!shadow?.visible) {
        return { kind: "none" };
    }

    return { kind: "shadow", css: `${cssPx(shadow.offsetX)} ${cssPx(shadow.offsetY)} ${cssPx(shadow.blur)} ${shadow.color}` };
}

/** The face, then the run's fallback faces; the Puppeteer print step appends Chromium's own fallback list (docs/HTML_PROFILE.md). */
export function fontFamilyCSS(fontFace: string, fallbackFaces: readonly string[] = []): string {
    const quoted: string[] = [];

    for (const face of [fontFace, ...fallbackFaces]) {
        // A control character, a line break above all, would end the CSS string and let the rest read as rules: hex-escape it.
        const escaped = face
            .replaceAll("\\", "\\\\")
            .replaceAll('"', '\\"')
            .replace(/[\0-\x1f\x7f]/g, char => `\\${char.charCodeAt(0).toString(16)} `);

        quoted.push(`"${escaped}"`);
    }

    return quoted.join(", ");
}

export function alignItemsCSS(verticalAlign: NormalizedTextBox["verticalAlign"]): string {
    return verticalAlign === "top" ? "flex-start" : verticalAlign === "bottom" ? "flex-end" : "center";
}

/** The shrink-to-fit rule a `data-text-fit="shrink"` box carries, so every renderer applies the same one. */
export function shrinkAttributes(): (readonly [name: string, value: string])[] {
    const { levels, tolerancePx } = PPTX_DEFAULTS.text.shrink;

    return [
        ["data-text-fit-scales", levels.map(level => `${level.font} ${level.spacing}`).join(", ")],
        ["data-text-fit-tolerance", String(tolerancePx)],
    ];
}

/**
 * Adds the text box's declarations to `css`, which the caller writes; returns the box's attributes and its content.
 * `mirrored`: the box is flipped one way only, so the content mirrors back, about its own centre (#627).
 */
export function renderText(css: InlineStyle, text: NormalizedTextBox, mirrored: boolean): { attributes: Attribute[]; content: Html } {
    const [top, right, bottom, left] = text.margin;
    // A bottom inset below 0 (stacked columns that run past the padding edge): no padding, a taller content instead.
    const overrun = px(Math.max(0, -bottom));

    css.set("padding", `${cssPx(top)} ${cssPx(right)} ${cssPx(px(bottom + overrun))} ${cssPx(left)}`);
    css.set("align-items", alignItemsCSS(text.verticalAlign));
    css.set("white-space", text.wrap ? "pre-wrap" : "pre");
    css.set("overflow-wrap", text.wrap ? "break-word" : "normal");
    css.set("direction", text.rtl ? "rtl" : "ltr");

    // Only a model that states fit "resize" grows its box: normalization gives PptxGenJS boxes no fit, as PowerPoint and
    // LibreOffice draw an <a:spAutoFit/> box at its stored size (#971).
    if (text.fit === "resize") {
        const minimumHeight = css.get("height");

        css.set("height", "auto");

        if (minimumHeight !== undefined) {
            css.set("min-height", minimumHeight);
        }

        css.set("overflow", "visible");
    } else if (!text.wrap) {
        // PptxGenJS emits `wrap="none"`, which allows a single line to paint
        // outside the text-box bounds while the slide itself remains clipped.
        css.set("overflow", "visible");
    }

    const contentCss: InlineStyle = new Map([["width", "100%"]]);
    // `eastAsianVertical` and `mongolianVertical` without East Asian text: every glyph lies sideways.
    const sideways = !text.paragraphs.some(paragraph => paragraph.runs.some(run => isEastAsian(run.text)));
    // How a keycap lies on its line: upright in a stacked column, or turned with the line's Latin glyphs, a quarter
    // counter-clockwise (-1, `vertical270`) or clockwise (1, the other vertical directions), or as on a horizontal line (0).
    const eastAsianLines = text.direction === "eastAsianVertical" || text.direction === "mongolianVertical";
    const inColumns = text.direction === "stackedColumns" || text.direction === "stackedColumnsRightToLeft";
    const keycapStacked = text.direction === "stacked" || inColumns;
    const keycapTurn = text.direction === "horizontal" || keycapStacked ? 0 : text.direction === "vertical270" ? -1 : 1;

    if (text.direction === "stacked") {
        // shortcut: upright characters in columns left to right; LibreOffice and pdf-core put one character per line
        // (#654), which Chromium does not lay out.
        contentCss.set("writing-mode", "vertical-lr");
        contentCss.set("text-orientation", "upright");
        contentCss.set("height", "100%");
    } else if (text.direction === "stackedColumns" || text.direction === "stackedColumnsRightToLeft") {
        // Upright characters in columns, the first at the left (or right), each paragraph's `text-align` along its columns
        // and the anchor across them from the first column's side (#654). Columns wider than the box overflow it on both
        // sides when centred and on the first column's side when anchored at the bottom, as in PowerPoint (#715), so
        // `unsafe`: a block container's `align-content` would otherwise start them at the first column's side.
        contentCss.set("writing-mode", text.direction === "stackedColumns" ? "vertical-lr" : "vertical-rl");
        contentCss.set("text-orientation", "upright");
        contentCss.set("height", overrun ? `calc(100% + ${cssPx(overrun)})` : "100%");
        contentCss.set("align-content", text.verticalAlign === "top" ? "start" : text.verticalAlign === "bottom" ? "unsafe end" : "unsafe center");
    } else if (text.direction === "eastAsianVertical" || text.direction === "mongolianVertical") {
        // Latin glyphs a quarter clockwise and East Asian ones upright, as PowerPoint draws `eaVert` and `mongolianVert`;
        // the first line at the right (`eaVert`) or at the left (`mongolianVert`), the anchor from its side (#654). Without
        // East Asian text the glyphs all lie sideways on the alphabetic baseline, as in a `vert` box. With it
        // (`text-orientation: mixed`) every glyph's em box is centred on the line, the Latin ones' too, as PowerPoint draws
        // them (18pt Arial: Latin baseline 0.35em off the line's middle, East Asian em boxes centred; #714). Lines wider
        // than the box overflow it from the anchor (`unsafe`), as in a `vert` box (#750).
        contentCss.set("writing-mode", text.direction === "eastAsianVertical" ? "vertical-rl" : "vertical-lr");

        if (sideways) {
            contentCss.set("text-orientation", "sideways");
        }

        contentCss.set("height", "100%");
        contentCss.set("align-content", text.verticalAlign === "top" ? "start" : text.verticalAlign === "bottom" ? "unsafe end" : "unsafe center");
    } else if (text.direction !== "horizontal") {
        // PowerPoint and LibreOffice turn the whole text area, so every glyph turns with it, East Asian ones too: `vert`
        // a quarter clockwise, its first line at the right; `vert270` a quarter counter-clockwise, read bottom to top,
        // its first line at the left. The anchor stands across the lines, from the first line's side (#654). Lines wider
        // than the box overflow it from the anchor, on both sides when centred and past the first line's side when
        // anchored at the bottom, as PowerPoint and LibreOffice draw them (#750); a block container's `align-content`
        // without `unsafe` would keep them at the first line's side.
        contentCss.set("writing-mode", text.direction === "vertical270" ? "sideways-lr" : "sideways-rl");
        contentCss.set("height", "100%");
        contentCss.set("align-content", text.verticalAlign === "top" ? "start" : text.verticalAlign === "bottom" ? "unsafe end" : "unsafe center");
    }

    if (mirrored) {
        contentCss.set("transform", "scaleX(-1)");
    }

    const paragraphs: Html[] = [];

    for (const paragraph of text.paragraphs) {
        const { lineBox, bullet } = paragraph;
        const content: Html[] = [];

        // The bullet marker, in the first run's font.
        if (bullet) {
            // Stacked in columns the marker reaches along the column, to where the first column's text starts, its
            // characters stepping their cells (`letter-spacing`); its no-break space overflows it and draws nothing.
            const markerCss: InlineStyle = new Map([["display", "inline-block"], bullet.column ? ["inline-size", cssPx(bullet.column.textStart)] : ["width", `${bullet.indent / (bullet.level + 1)}px`]]);
            const firstRun = paragraph.runs[0];

            if (firstRun) {
                markerCss.set("font-family", fontFamilyCSS(firstRun.fontFace, firstRun.fallbackFaces));
                markerCss.set("font-size", cssPx(firstRun.drawnFontSize ?? firstRun.fontSize));
                markerCss.set("color", firstRun.color);
            }

            // On one line: the box's break-word would otherwise wrap the marker inside its inline-size.
            if (bullet.column) {
                markerCss.set("letter-spacing", cssPx(bullet.column.letterSpacing));
                markerCss.set("white-space", "nowrap");
            }

            content.push(element("span", [["class", "text-bullet"], styleAttribute(markerCss)], escapeText(`${bullet.marker}${BULLET_GAP}`)));
        }

        for (const [index, run] of paragraph.runs.entries()) {
            // A soft break separates a run from what precedes it in the paragraph; the bullet marker does not count.
            if (run.softBreakBefore && index > 0) {
                content.push(voidElement("br", []));
            }

            // The run's attributes after its link, in the order the profile writes them.
            const runCss: InlineStyle = new Map([
                ["font-family", fontFamilyCSS(run.fontFace, run.fallbackFaces)],
                ["font-size", cssPx(run.drawnFontSize ?? run.fontSize)],
                ["color", run.color],
                ["font-weight", run.bold ? "bold" : "normal"],
                ["font-style", run.italic ? "italic" : "normal"],
            ]);
            const lines: string[] = [];

            if (run.decoration.underline) {
                lines.push("underline");
            }

            if (run.decoration.strike) {
                lines.push("line-through");
            }

            if (lines.length) {
                runCss.set("text-decoration-line", lines.join(" "));
            }

            runCss.set("text-decoration-style", run.decoration.underlineStyle);

            if (run.decoration.underlineColor) {
                runCss.set("text-decoration-color", run.decoration.underlineColor);
            }

            // The underline's band in em, or the face's post band where it is not known here: CSS's offset is the band's
            // top below the baseline.
            const underlineShape = run.decoration.underline ? run.decoration.underlineShape : undefined;
            const strikeShape = run.decoration.strike ? run.decoration.strikeShape : undefined;

            if (underlineShape) {
                const band = underlineShape.band;

                runCss.set("text-decoration-thickness", band ? `${decimal(band.thickness)}em` : "from-font");

                if (band) {
                    runCss.set("text-underline-offset", `${decimal(-band.position)}em`);
                } else {
                    runCss.set("text-underline-position", "from-font");
                }

                runCss.set("text-decoration-skip-ink", "none");
            }

            // CSS has one decoration style per box, so the underline style the double strike replaces is kept in data-underline-style.
            if (run.decoration.doubleStrike) {
                runCss.set("text-decoration-style", "double");
            }

            if (run.baselineOffset) {
                runCss.set("position", "relative");
                runCss.set("top", `${-run.baselineOffset}px`);
            } else if (run.verticalShift) {
                // Across and down a turned line: `left` and `top` are the page's, whatever the writing mode.
                runCss.set("position", "relative");
                runCss.set("left", cssPx(run.verticalShift.x));
                runCss.set("top", cssPx(run.verticalShift.y));
            }

            if (run.characterSpacing) {
                runCss.set("letter-spacing", cssPx(run.characterSpacing));
            }

            if (run.kerning === false) {
                runCss.set("font-kerning", "none");
            }

            if (run.highlight) {
                runCss.set("background-color", run.highlight);
            }

            if (run.outline) {
                runCss.set("-webkit-text-stroke", `${cssPx(run.outline.width)} ${run.outline.color}`);
            }

            const glow = shadowCSS(run.glow);
            const shadow = shadowCSS(run.shadow);
            const textShadows: string[] = [];
            const textShadowNames: string[] = [];

            if (glow.kind === "shadow") {
                textShadows.push(glow.css);
                textShadowNames.push("glow");
            }

            if (shadow.kind === "shadow") {
                textShadows.push(shadow.css);
                textShadowNames.push("shadow");
            }

            if (textShadows.length) {
                runCss.set("text-shadow", textShadows.join(", "));
            }

            // Stacked in columns, the run's cell across each column that holds it: Chromium sizes a line by its inline
            // boxes, centred across it as the glyphs are, the paragraph's line height the narrowest cell (#740).
            const columnCell = inColumns ? run.columnCell : undefined;

            if (columnCell) {
                runCss.set("line-height", cssPx(columnCell.height));
            }

            // The run's text, each word in a span of its own letter-spacing when the run has `wordCharacterSpacing`; the
            // spaces and tabs between stay in the run, with its letter-spacing, except a stretch of spaces whose
            // `spaceCharacterSpacing` differs from it, in a span of its own.
            const spacings = run.wordCharacterSpacing;
            let runContent: Html | Html[];

            if (run.keycap) {
                // A keycap: an inline <svg> in em of the run's font size, y 0 on the baseline, its ring and base in the
                // run's colour; its margins leave it no height across its line, so the line box stays the text's, and its
                // advance along it (docs/HTML_PROFILE.md).
                // Without a base it is a keycap's U+20E3 alone, its square down a column stacked by ink (#740).
                const { advance, ring, base } = run.keycap;
                const top = ring.size - ring.descent;
                const inset = ring.stroke / 2;
                const rect = element("rect", [
                    ["x", String(ring.left + inset)],
                    ["y", String(inset - top)],
                    ["width", String(ring.size - ring.stroke)],
                    ["height", String(ring.size - ring.stroke)],
                    ["fill", "none"],
                    ["stroke", "currentColor"],
                    ["stroke-width", String(ring.stroke)],
                ]);
                const baseText = base
                    ? [
                          element(
                              "text",
                              [
                                  ["x", String(ring.left + ring.size / 2)],
                                  ["y", String(-base.rise)],
                                  ["font-family", fontFamilyCSS(base.fontFace)],
                                  ["font-weight", String(base.fontWeight)],
                                  ["font-size", String(base.size)],
                                  ["text-anchor", "middle"],
                                  ["fill", "currentColor"],
                              ],
                              escapeText([...run.text][0] ?? ""),
                          ),
                      ]
                    : [];
                const svgCss: InlineStyle = new Map([
                    ["width", `${advance}em`],
                    ["height", `${ring.size}em`],
                ]);

                if (keycapTurn) {
                    // On a turned line the <svg> stands upright in it: turned with the glyphs, its `advance` down the line
                    // and no width across it. On an alphabetic baseline (sideways glyphs) the baseline is the margin box's
                    // under side (left when turned clockwise), so the ring's middle lies as far over the baseline as on a
                    // horizontal line. With East Asian text Chromium centres each glyph's em box on the line, so the
                    // <svg> is centred too: its ring's middle, 0.351em over the baseline, is where an Arial line's middle
                    // lies (0.35em, #714).
                    // A vertical writing mode would lay its <text> out down the line, so the <svg> is horizontal inside.
                    // shortcut: with East Asian text the keycap turns with the Latin glyphs; PowerPoint may stand it
                    // upright as an emoji, unmeasured; measure an `eaVert` box with East Asian text and a keycap.
                    const along = (advance - ring.size) / 2;
                    const under = eastAsianLines && !sideways ? -advance / 2 : ring.size / 2 - ring.descent - advance / 2;
                    const over = -advance - under;

                    svgCss.set("margin", keycapTurn === 1 ? `${along}em ${over}em ${along}em ${under}em` : `${along}em ${under}em ${along}em ${over}em`);
                    svgCss.set("writing-mode", "horizontal-tb");
                    svgCss.set("transform", `rotate(${keycapTurn * 90}deg)`);
                } else if (keycapStacked) {
                    // Upright in its column: the ring's size down the column and the run's letter-spacing after it, as a
                    // character's cell, centred across the column without widening it; the <svg> is horizontal inside and
                    // its <text> takes no letter-spacing.
                    // Stacked by ink, its run's baseline shift puts the ring where its glyph's box is, and its U+20E3 is a
                    // keycap of its own, a square without a base (#740).
                    // It breaks a column as a letter of its word ("1️⃣Lor" then "em" in a 1.6in box); the Puppeteer print
                    // step takes the <svg> out of the flow, since Chromium starts a column around an atomic inline (#744).
                    svgCss.set("margin", `0 ${-advance / 2}em ${cssPx(run.characterSpacing)} ${-advance / 2}em`);
                    svgCss.set("writing-mode", "horizontal-tb");
                    svgCss.set("letter-spacing", "0");
                } else {
                    svgCss.set("margin", `${-top}em 0 ${-ring.descent}em`);
                }

                runContent = element("svg", [["class", "keycap"], ["viewBox", `0 ${-top} ${advance} ${ring.size}`], styleAttribute(svgCss)], [rect, ...baseText]);
            } else if (!spacings) {
                runContent = escapeText(run.text || EMPTY_RUN_TEXT);
            } else {
                const span = (spacing: Px, piece: string) => element("span", [styleAttribute(new Map([["letter-spacing", cssPx(spacing)]]))], escapeText(piece));
                const pieces: Html[] = [];
                let word = 0;
                let spaces = 0;

                for (const piece of runPieces(run.text)) {
                    if (isSpaces(piece) && run.spaceCharacterSpacing) {
                        const spacing = run.spaceCharacterSpacing[spaces++];

                        if (spacing === undefined) {
                            throw new Error(`A text run has ${run.spaceCharacterSpacing.length} spaceCharacterSpacing values but more stretches of spaces: "${run.text}"; give one value per stretch`);
                        }

                        pieces.push(spacing === run.characterSpacing ? escapeText(piece) : span(spacing, piece));
                        continue;
                    }

                    if (!isWord(piece)) {
                        pieces.push(escapeText(piece));
                        continue;
                    }

                    const spacing = spacings[word++];

                    if (spacing === undefined) {
                        throw new Error(`A text run has ${spacings.length} wordCharacterSpacing values but more words: "${run.text}"; give one value per word`);
                    }

                    if (typeof spacing === "number") {
                        pieces.push(span(spacing, piece));
                        continue;
                    }

                    // A word split at its kern pairs and full-width characters: a span per piece, side by side, so no
                    // break opportunity is added. The pieces count no break marker (normalization adds them after the
                    // grid): a marker stays with the character before it.
                    // With `devicePieces` the word is one span instead, its pieces in `data-pieces` as `<code points>:<letter-spacing>`
                    // (a marker counted with its piece), its style the mean letter-spacing, which a reader of the attribute ignores.
                    const characters = [...piece];
                    const devicePieces: string[] = [];
                    let at = 0;
                    let counted = 0;
                    let spread = 0;

                    for (const wordPiece of spacing) {
                        let end = at;
                        let count = 0;

                        while (end < characters.length && (count < wordPiece.characters || BREAK_MARKER.test(characters[end] ?? ""))) {
                            if (!BREAK_MARKER.test(characters[end] ?? "")) {
                                count += 1;
                            }

                            end += 1;
                        }

                        if (run.devicePieces) {
                            devicePieces.push(`${end - at}:${wordPiece.spacing}`);
                            spread += (end - at) * wordPiece.spacing;
                        } else {
                            pieces.push(span(wordPiece.spacing, characters.slice(at, end).join("")));
                        }

                        at = end;
                        counted += wordPiece.characters;
                    }

                    if (at !== characters.length) {
                        throw new Error(`A text run's word "${piece}" has pieces of ${counted} characters in wordCharacterSpacing; give pieces that cover its ${characters.filter(character => !BREAK_MARKER.test(character)).length}`);
                    }

                    if (run.devicePieces) {
                        const mean = px(Math.round((spread / characters.length) * SPACING_DIGITS) / SPACING_DIGITS);

                        pieces.push(element("span", [styleAttribute(new Map([["letter-spacing", cssPx(mean)]])), ["data-pieces", devicePieces.join(" ")]], escapeText(piece)));
                    }
                }

                runContent = pieces;
            }

            const link = run.link;

            content.push(
                element(
                    link ? "a" : "span",
                    [
                        ["class", "text-run"],
                        ["href", link?.href],
                        ["title", link?.tooltip || undefined],
                        ["data-slide", link?.slide ? String(link.slide) : undefined],
                        ["data-double-strike", run.decoration.doubleStrike ? "" : undefined],
                        ["data-underline-style", run.decoration.doubleStrike ? run.decoration.underlineStyle : undefined],
                        ["data-underline", underlineShape ? piecesAttribute(underlineShape.pieces) : undefined],
                        ["data-underline-line-band", underlineShape && run.decoration.underlineLineBand ? (run.decoration.underlineLineGrid === undefined ? "" : cssPx(run.decoration.underlineLineGrid)) : undefined],
                        ["data-underline-east-asian", underlineShape && run.decoration.underlineEastAsianPieces ? piecesAttribute(run.decoration.underlineEastAsianPieces) : undefined],
                        ["data-underline-east-asian-start", underlineShape && run.decoration.underlineEastAsianStart ? "" : undefined],
                        ["data-strike", strikeShape ? piecesAttribute(strikeShape.pieces) : undefined],
                        ["data-strike-band", strikeShape?.band ? `${decimal(-strikeShape.band.position)}em ${decimal(strikeShape.band.thickness)}em` : undefined],
                        ["data-strike-trim", strikeShape && run.decoration.strikeTrim ? "" : undefined],
                        ["data-strike-grid", strikeShape && run.decoration.strikeGrid !== undefined ? cssPx(run.decoration.strikeGrid) : undefined],
                        ["data-highlight-band", run.highlight && run.highlightBand ? `${decimal(-run.highlightBand.position)}em ${decimal(run.highlightBand.thickness)}em` : undefined],
                        ["data-decoration-left", run.verticalShift?.decorationX === undefined ? undefined : cssPx(run.verticalShift.decorationX)],
                        ["data-vertical-align", run.verticalAlign !== "baseline" ? run.verticalAlign : undefined],
                        ["data-synthetic-bold", run.syntheticBold === undefined ? undefined : String(run.syntheticBold)],
                        ["data-synthetic-italic", run.syntheticItalic === undefined ? undefined : String(run.syntheticItalic)],
                        ["data-italic-pivot", run.syntheticItalic !== undefined && run.verticalShift ? "edge" : undefined],
                        ["data-italic-pivot-offset", run.syntheticItalic !== undefined && run.verticalShift?.italicPivot !== undefined ? cssPx(run.verticalShift.italicPivot) : undefined],
                        ["data-non-breaking-hyphen", run.nonBreakingHyphen],
                        // Names the text-shadow entries in order, so one entry still says whether it is the glow or the shadow.
                        ["data-text-shadow", textShadowNames.length ? textShadowNames.join(" ") : undefined],
                        styleAttribute(runCss),
                        shadowInsetAttribute(run.shadow),
                        ["lang", run.language],
                        // data-empty tells an empty run from a real U+200B.
                        ["data-empty", run.text ? undefined : ""],
                        ["data-soft-break-before", run.softBreakBefore ? "" : undefined],
                        ["data-line-baseline", columnCell ? String(columnCell.baseline) : undefined],
                    ],
                    runContent,
                ),
            );
        }

        const paragraphCss: InlineStyle = new Map([
            ["text-align", paragraph.align],
            ...(paragraph.textJustify ? ([["text-justify", paragraph.textJustify]] as const) : []),
            ...(paragraph.alignLast ? ([["text-align-last", paragraph.alignLast]] as const) : []),
            ["direction", paragraph.rtl ? "rtl" : "ltr"],
            // Stacked in columns the spaces lie across them, before the first column and after the last in the order
            // the columns run.
            [inColumns ? "margin-block-start" : "margin-top", cssPx(paragraph.spaceBefore)],
            [inColumns ? "margin-block-end" : "margin-bottom", cssPx(paragraph.spaceAfter)],
        ]);

        // The characters moved across their columns, which stay where they are (`lineBox.columnShift`).
        if (lineBox.columnShift !== undefined) {
            paragraphCss.set("position", "relative");
            paragraphCss.set("left", cssPx(lineBox.columnShift));
        }

        // The line box. The stylesheet's strut and the print step's baseline shift draw it (docs/HTML_PROFILE.md).
        paragraphCss.set("line-height", cssPx(lineBox.height));
        // Default stops only: CSS has no explicit tab stops.
        // shortcut: Chromium has only `tab-size`, so the Puppeteer renderer ignores data-tab-stops (the WASM one draws
        // them); lay the stops out in the print step once a reference renderer shows them (LibreOffice drops the list).
        paragraphCss.set("tab-size", cssPx(paragraph.defaultTabStop));

        if (bullet) {
            // PptxGenJS writes marL = indent and indent = -levelIndent: wrapped lines hang under the first line's text.
            // Stacked in columns the indent runs along the column (#715).
            paragraphCss.set(bullet.column ? "padding-inline-start" : "padding-left", cssPx(bullet.indent));
            paragraphCss.set("text-indent", `${-bullet.indent / (bullet.level + 1)}px`);
        } else if (paragraph.marginLeft) {
            paragraphCss.set("padding-left", cssPx(paragraph.marginLeft));
        }

        // Each line start's faces: its code point, then each face's length, the face and its shift (docs/HTML_PROFILE.md).
        const lineStarts: string[] = [];
        // And each pair's extent, where they have one.
        const startExtents: string[] = [];

        for (const { start, faces } of paragraph.lineStartFaces ?? []) {
            let entry = String(start);

            for (const { face, length, shift, extent } of faces) {
                entry += ` ${length} ${fontFamilyCSS(face)}${shift ? ` ${cssPx(shift.x)} ${cssPx(shift.y)}` : ""}`;
                if (extent) {
                    startExtents.push(`${extent.ascent} ${extent.descent}`);
                }
            }

            lineStarts.push(entry);
        }

        // Each line's baseline from what it holds: the stretches' lengths and extents, the mark's and a soft break's
        // extents, and the baseline for each largest ascent and descent (docs/HTML_PROFILE.md).
        const { lineExtents } = paragraph;
        const extentPairs: string[] = [];
        const baselinePairs: string[] = [];

        for (const { length, ascent, descent } of lineExtents?.stretches ?? []) {
            extentPairs.push(`${length} ${ascent} ${descent}`);
        }

        for (const { ascent, descent, baseline } of lineExtents?.baselines ?? []) {
            baselinePairs.push(`${ascent} ${descent} ${baseline}`);
        }

        paragraphs.push(
            element(
                "div",
                [
                    ["class", "text-paragraph"],
                    ["data-line-baseline", String(lineBox.baseline)],
                    ["data-mark-baseline", lineBox.markBaseline === undefined ? undefined : String(lineBox.markBaseline)],
                    ["data-break-baseline", lineBox.breakBaseline === undefined ? undefined : String(lineBox.breakBaseline)],
                    ["data-baseline-grid", lineBox.baselineGrid === undefined ? undefined : cssPx(lineBox.baselineGrid)],
                    ["data-mark-line-height", lineBox.markHeight === undefined ? undefined : String(lineBox.markHeight)],
                    ["data-cell-room", lineBox.cellRoom === undefined ? undefined : String(lineBox.cellRoom)],
                    ["data-wrap-shift", lineBox.wrapShift === undefined ? undefined : String(lineBox.wrapShift)],
                    // Only a shrink box moves its lines by it.
                    ["data-text-fit-line", text.fit !== "shrink" || !lineBox.shrink ? undefined : lineBox.shrink.kind === "top" ? `top ${lineBox.shrink.share}` : lineBox.shrink.kind],
                    ["data-tab-stops", paragraph.tabStops.length ? paragraph.tabStops.map(stop => `${stop.position}:${stop.alignment}`).join(",") : undefined],
                    ["data-bullet-level", bullet ? String(bullet.level) : undefined],
                    ["data-bullet-type", bullet?.kind],
                    // The marker text and widths only show the result; these keep the model values.
                    ["data-bullet-indent", bullet ? String(bullet.indent) : undefined],
                    ["data-bullet-start", bullet ? String(bullet.start) : undefined],
                    ["data-bullet-number-type", bullet?.numberType || undefined],
                    ["data-line-start-faces", lineStarts.length ? lineStarts.join(", ") : undefined],
                    ["data-line-start-extents", startExtents.length ? startExtents.join(", ") : undefined],
                    ["data-line-extents", extentPairs.length ? extentPairs.join(", ") : undefined],
                    ["data-mark-extent", lineExtents?.mark ? `${lineExtents.mark.ascent} ${lineExtents.mark.descent}` : undefined],
                    ["data-break-extent", lineExtents?.softBreak ? `${lineExtents.softBreak.ascent} ${lineExtents.softBreak.descent}` : undefined],
                    ["data-line-baselines", baselinePairs.length ? baselinePairs.join(", ") : undefined],
                    ["data-spec-id", paragraph.id],
                    styleAttribute(paragraphCss),
                ],
                content,
            ),
        );
    }

    return {
        attributes: [
            ["data-text-fit", text.fit],
            ...(text.fit === "shrink" ? shrinkAttributes() : []),
            ["data-text-direction", text.direction],
            ["data-decoration-shift", text.decorationShift ? `${cssPx(text.decorationShift[0])} ${cssPx(text.decorationShift[1])}` : undefined],
        ],
        content: element("div", [["class", "text-content"], styleAttribute(contentCss)], paragraphs),
    };
}
