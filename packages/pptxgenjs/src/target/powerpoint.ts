import { pt } from "@pdflapas/model";
import { PPTX_DEFAULTS } from "#src/defaults";
import type { DecorationRules, RenderingTargetProfile, UnderlineShape } from "./index";

// PowerPoint's grid for each glyph's advance width and for a line's room, 1/576 in, 0.125pt (`advanceGridPt`,
// `wrapWidthGridPt`).
const ADVANCE_GRID_PER_INCH = 576;
// PowerPoint's grid for each line's baseline and each run's drawn glyph size: 1/600 in, 0.12pt (`baselineGridPerInch`,
// `glyphSizeGridPerInch`); its text is drawn one step of it wider and taller than the slide (`textStretchInches`).
const PAGE_GRID_PER_INCH = 600;
// PowerPoint's grid for each kern pair, 1/14400 in, 0.005pt (`kernGridPt`).
const KERN_GRID_PER_INCH = 14400;
// Its PDF page (`pageGrid`, #849): the slide's EMU size to the nearest 1/576 in, then that to the nearest 1/600 in, half
// up. Measured against its PDF export of synthetic decks: the MediaBox of 4572000 x 2571750 EMU (5 x 2.8125 in) is 360 x
// 202.56pt, not 202.5 (1620 steps of 1/576 in are 1687.5 of 1/600 in, up to 1688); of 7562088 EMU (8.27 in) 595.56pt,
// not 595.44 (4763.52 steps, 4764, 4962.5, 4963); of 10689336 EMU (11.69 in) 841.68pt (6733.44 steps, 6733, 7013.54,
// 7014; to the step above it would be 7015). 10 x 5.625, 10 x 7.5, 7.5 x 10, 13.333 x 7.5 and 20 x 11.25 in are whole
// steps of both. shortcut: no size measured tells half up from up (a 1/600 in step's fraction below a half); decks
// 8.335 x 6.0104 and 8.3524 x 6.015625 in do, convert them when a deck shows a 0.12pt page difference.
const PAGE_GRID = Object.freeze({ layoutPerInch: ADVANCE_GRID_PER_INCH, devicePerInch: PAGE_GRID_PER_INCH });
// How it pulls glyphs inside a word toward the layout's positions, in 600 dpi px (`inWordDeviceAdvances`, #699): fitted
// against its PDF export of synthetic decks (see POWERPOINT), not explained. From the third word on, each word of a
// line starts 0.2 px further left per stretch of spaces before it in the line after the first, whatever the size
// (`gapLeadPx`, #857, #859): fitted against its PDF export of synthetic decks (Arial, Calibri and Times New Roman 8 to
// 24pt, lines of 2 to 6 words, left-aligned, right-aligned and centred, wrapped and split into runs), where 0.2 px puts
// 86% of word starts within 0.5 px of PowerPoint's, 0.0035 em 75% and none 68%; not explained.
const IN_WORD_DEVICE_ADVANCES = Object.freeze({ dotsPerInch: PAGE_GRID_PER_INCH, catchUpPx: 5.5, catchUpLimitPx: 4.5, holdBackPx: 4.5, leadLimitPx: 3.5, tiePx: 1024, gapLeadPx: 0.2 });
// How it pulls MS Gothic's full-width glyphs a fallback draws toward the layout's positions (`fallbackDeviceAdvances`):
// within about 1 px. Fitted against its PDF export of synthetic decks (Arial runs of 16 of あ or 是 at 8 to 28pt), not
// explained; see POWERPOINT.
const MS_GOTHIC_DEVICE_ADVANCES = Object.freeze({ ...IN_WORD_DEVICE_ADVANCES, catchUpPx: 0.5, catchUpLimitPx: 0.5, holdBackPx: 1.5, leadLimitPx: 1.5 });
/** Its font fallback chain (`fallbackFaces`), first to last. */
const FALLBACK_FACES = Object.freeze(["Arial", "Cambria Math", "Segoe UI Symbol"]);
/** The East Asian faces it links to Arial, Calibri, the other sans-serif faces measured and MS Gothic and Yu Gothic (`eastAsianFallback`). */
const LINKED_EAST_ASIAN_FACES = Object.freeze(["MS Gothic", "Yu Gothic", "Malgun Gothic", "Microsoft JhengHei", "Microsoft YaHei"]);
/** The East Asian faces it links to Courier New and Consolas: kana from Yu Gothic, not MS Gothic (`eastAsianFallback`). */
const MONOSPACE_EAST_ASIAN_FACES = Object.freeze(["Yu Gothic", "Microsoft JhengHei", "Microsoft YaHei", "Malgun Gothic"]);
/** Its East Asian faces by run face, and for any other face, as measured in Times New Roman (`eastAsianFallback`). */
const EAST_ASIAN_FALLBACK = Object.freeze({
    byFace: Object.freeze({
        arial: LINKED_EAST_ASIAN_FACES,
        calibri: LINKED_EAST_ASIAN_FACES,
        aptos: LINKED_EAST_ASIAN_FACES,
        "segoe ui": LINKED_EAST_ASIAN_FACES,
        verdana: LINKED_EAST_ASIAN_FACES,
        tahoma: LINKED_EAST_ASIAN_FACES,
        "courier new": MONOSPACE_EAST_ASIAN_FACES,
        consolas: MONOSPACE_EAST_ASIAN_FACES,
        "ms gothic": LINKED_EAST_ASIAN_FACES,
        "yu gothic": LINKED_EAST_ASIAN_FACES,
    }),
    otherFaces: Object.freeze(["Yu Gothic", "PMingLiU", "SimSun", "Malgun Gothic", "Microsoft YaHei"]),
});
/** The stacked cell of a face that misses `fontHeightScale`, in em (`stackedText.faceCellEm`, #756). */
const STACKED_FACE_CELL_EM = Object.freeze({ "yu gothic": 1.758 });
/** The face it draws an emoji in (`emojiFace`). */
const EMOJI_FACE = "Segoe UI Emoji";
/** The face it draws a Miscellaneous Symbols character in when the run's face lacks it (`miscSymbolFace`). */
const MISC_SYMBOL_FACE = "Segoe UI Symbol";
// How far down an automatic category label it turns may reach (`turnedLength`, #702), measured against its PDF export of
// synthetic decks (Arial): a label turned θ reaches its length x sin θ plus a line (1.117 sizes) x cos θ down, at most half
// the chart's height less one label size. A longer label keeps the words that fit, else the first word's letters, and an
// ellipsis; the plot grows into the room. At 90° on 2.1in at 10pt "01 February…" (63.9pt) and "01 June 2024" (60.6pt)
// stay, "Lorem ipsum 1" (66.1pt) becomes "Lorem…" and "01 March 2024" (66.7pt) "01 March…"; on 1.3in "Lorem…" becomes
// "Lore…" and "03 January 2024" "03…". At 7pt "Lorem ipsum dolor 1" is "Lorem…" on 1.3in, "Lorem ipsum…" on 1.7in and
// whole on 2.1in. At 45° on 10pt "Lorem ipsum dolor 1" is "Lorem…" on 1.3 and 1.7in and "Lorem ipsum…" on 2.1in, "01
// January 2024" "01…", "01 January…" and whole; at 14pt "Lorem ipsum dolor 1" "Lo…", "Lore…", "Lorem…" (1.3 to 2.1in),
// "Lorem ipsum…" (2.8in) and whole (3.5in). The 61 labels of #701 turned 90° keep to it too; 0.43 of the height alone
// missed 1.3in at 10pt and every 45° label.
const TURNED_LABEL_LENGTH = Object.freeze({ height: 0.5, em: 1, lineEm: 1.117 });
// The room a right or left legend takes from the plot the automatic category labels fit to (`sideLegend`, #702): its
// PDF export of synthetic line and column charts with a 10pt legend of one name, "Lorem" (28.3pt), narrows that plot by
// 64.3pt beside a line's key and 50.4pt beside a column's, at 3.1 and 5in, left or right: the name and 36pt or 22.1pt.
// shortcut: one name at 10pt measured; measure wider names and other sizes when a deck needs them.
const SIDE_LEGEND_ROOM = Object.freeze({ keyPt: pt(22.1), lineKeyPt: pt(36) });
/** Segoe UI Emoji's units per em, in which its keycap glyph is measured (`keycap`). */
const EMOJI_UNITS_PER_EM = 2048;
/**
 * The keycap it draws (`keycap`): Segoe UI Emoji's outline glyph, a ring component and the base in Segoe UI Semibold.
 * The ring's outer square spans 256 to 2556 units across a 2812-unit advance and -431 to 1869 up, 144 thick; the base
 * is Segoe UI Semibold scaled 0.702 (its # and * fit within 0.5 unit at 0.7016 to 0.7026), centred, its baseline 230 up,
 * except "*", whose baseline is 14 up: the emoji font centres the asterisk Semibold sets high. Read from all twelve
 * keycaps (0-9, #, *) of a 28pt synthetic deck, every other base within 1 unit of that rule.
 */
const KEYCAP = Object.freeze({
    advance: 2812 / EMOJI_UNITS_PER_EM,
    ring: Object.freeze({ left: 256 / EMOJI_UNITS_PER_EM, descent: 431 / EMOJI_UNITS_PER_EM, size: 2300 / EMOJI_UNITS_PER_EM, stroke: 144 / EMOJI_UNITS_PER_EM }),
    base: Object.freeze({ fontFace: "Segoe UI", fontWeight: 600, size: 0.702, rise: 230 / EMOJI_UNITS_PER_EM }),
    riseByBase: Object.freeze({ "*": 14 / EMOJI_UNITS_PER_EM }),
});
/**
 * How it stacks a box by glyph ink (`stackedText.ink`, #740), in 2048ths of an em: Arial and Calibri leave 369 below a
 * glyph's ink, bold Arial 435, Times New Roman 315 and bold 400, Segoe UI Emoji and Segoe UI Symbol (winAscent 2210,
 * winDescent 514) 305, and its U+20E3 is Segoe UI Symbol's square, 1434 wide and tall, 124 thick. Measured against its
 * PDF export of synthetic decks (Arial, Calibri and Times New Roman, 10 to 40pt, 1in wide 4.4in tall boxes with
 * "1️⃣Lorem ipsum" and the like, the glyph outlines read from the fonts it embeds): between two characters, from one's
 * ink foot to the next one's ink top, 748 (737 to 765) in Arial, 815 (811 to 817 at 18, 28 and 40pt) in bold Arial, 757
 * in italic Arial, 784 in Calibri and bold Calibri, 692 (678 to 703) in Times New Roman and 776 (757 to 798) in bold,
 * the room above (380 in Arial, 415 in Calibri, 377 in Times New Roman: 0.166 of the win heights) and below; Arial to
 * the emoji 821, Calibri to it 825, the emoji to its square 756, the square to Arial 691 and to Calibri 721 (452 + 305,
 * 452 + 369 and so on, within 15 units); a space adds its face's room above and below; `charSpacing` adds after each
 * step, the emoji's and its square's too (10.08pt further at 18pt with `charSpacing: 5`); a column holds a glyph while
 * its ink foot plus the room below is inside the box: of five columns ending 119.5 to 125.5pt down, the two shorter wrap
 * "ABCDEFGH1️⃣" before its E, whose foot is modelled at 123.3pt, and the three from 123pt keep it; of eight ending 129.5
 * to 151pt down with "ABCD1️⃣", the one ending above the emoji's modelled foot (130.8pt) wraps the emoji, the ones up to
 * 149pt (the square's 150.1pt) its square alone, and 151pt keeps both. An emoji whose base its face maps (☺️ in Arial)
 * is that face's glyph, stepped as one (749 in Arial).
 * The ink carries on (`carrySlots`): it keeps 8 slots, which the deck's shapes with text take in turn, slide after slide;
 * a box whose text holds U+FE0F or U+20E3 marks its slot, and every box that takes a marked slot later stacks by ink. In
 * synthetic decks of 2 to 18 text boxes a slide, horizontal boxes and labels among them, every vertical box a multiple of 8
 * boxes after a marked one stacked by ink, across slides, and every other one in cells; a shape without text took no
 * slot.
 * An emoji with U+FE0F that the face lacks is Segoe UI Emoji's colour image, stepped by its emoji rooms (452 above, 305
 * below) and the image's ink (`emojiInk`, #745): in the same export (Arial at 10, 18 and 28pt, Calibri at 18pt,
 * "A❤️B" and the like) the step from A's ink foot to B's ink top less A's room below and B's room above is 757 plus
 * 2306 for ☺️ (Calibri), 2070 for ❤️ (2066 at 10pt, 2074 at 28pt), 2312 for ☀️ and 1698 for ✔️, the image's painted
 * ink. A second export gives ✈️ 2312, and puts ☀️ at 28pt, ✔️ at 10pt, ❤️ in bold Arial (2082) and ❤ without U+FE0F
 * (Segoe UI Symbol's glyph ink) within 0.44pt of the model, ★ in Calibri at 28pt and Arial at 10pt within 0.63pt.
 * Neither Segoe UI Emoji's glyf nor its COLR clip boxes give them (2162 and 2050 for ☺️), and 1.143 times the ink
 * Chromium paints from the local face fits three but misses ❤️ by 0.7 to 1.05pt: PowerPoint's face is another version.
 * Another character the face lacks steps the glyph of the face it is drawn from, with that face's room below: ★ in an
 * 18pt Arial box carried by ink, Segoe UI Symbol's (452 above, its 1434 glyf ink, 305 below), 2197 between o's ink
 * foot and r's room above in the same export, its baseline 0.01pt off the modelled one.
 * An East Asian character the face lacks steps likewise, its room above its face's cell less its win height (0.166 of
 * it, Yu Gothic's 1.758em cell less 1.287em) and its room below measured per face: in a third export (Arial at 10, 18
 * and 28pt, bold and Calibri at 18pt, "A这B", "A是B", "AあB", "A한B", "A够B", "这这是是" and "A这是한B" in boxes carried by
 * ink, the glyph ink read from the fonts PowerPoint embeds) the room above is 445 to 465 for Microsoft JhengHei and
 * Malgun Gothic (452 modelled), 334 to 354 for MS Gothic (340) and 955 to 973 for Yu Gothic (964), and below 288 to
 * 301 for Microsoft JhengHei (307 bold), 282 to 307 for MS Gothic (307 bold), 522 to 535 for Malgun Gothic (520 bold)
 * and 308 to 327 for Yu Gothic, at 18 and 28pt; 10pt steps are 1/600 in, 25 units, apart.
 * Which shapes take a slot, and in which order, is in `normalize/inkCarry.ts` and `PuppeteerSlide.toModel`.
 * shortcut: an emoji not in `emojiInk`, or a character drawn from another face without a measured room below, keeps
 * the box's cells; measure them when a deck needs them.
 */
const STACKED_INK = Object.freeze({
    textBelow: 369 / EMOJI_UNITS_PER_EM,
    faceBelow: Object.freeze({
        arial: Object.freeze({ regular: 369 / EMOJI_UNITS_PER_EM, bold: 435 / EMOJI_UNITS_PER_EM }),
        "times new roman": Object.freeze({ regular: 315 / EMOJI_UNITS_PER_EM, bold: 400 / EMOJI_UNITS_PER_EM }),
        // Bold takes the regular room: bold ★ at 14, 24 and 36pt steps to the next glyph within 0.13pt (#754).
        "segoe ui symbol": Object.freeze({ regular: 305 / EMOJI_UNITS_PER_EM, bold: 305 / EMOJI_UNITS_PER_EM }),
        "microsoft jhenghei": Object.freeze({ regular: 296 / EMOJI_UNITS_PER_EM, bold: 307 / EMOJI_UNITS_PER_EM }),
        "ms gothic": Object.freeze({ regular: 295 / EMOJI_UNITS_PER_EM, bold: 307 / EMOJI_UNITS_PER_EM }),
        "malgun gothic": Object.freeze({ regular: 532 / EMOJI_UNITS_PER_EM, bold: 520 / EMOJI_UNITS_PER_EM }),
        // Bold takes the regular room: bold Yu Gothic after Times New Roman at 14, 24 and 36pt within 0.2pt (#754).
        "yu gothic": Object.freeze({ regular: 318 / EMOJI_UNITS_PER_EM, bold: 318 / EMOJI_UNITS_PER_EM }),
    }),
    emoji: Object.freeze({ winAscent: 2210 / EMOJI_UNITS_PER_EM, winDescent: 514 / EMOJI_UNITS_PER_EM }),
    emojiBelow: 305 / EMOJI_UNITS_PER_EM,
    // ☺️ ❤️ ☀️ ✔️ ✈️, each with its U+FE0F.
    emojiInk: Object.freeze({ "\u263A\uFE0F": 2306 / EMOJI_UNITS_PER_EM, "\u2764\uFE0F": 2070 / EMOJI_UNITS_PER_EM, "\u2600\uFE0F": 2312 / EMOJI_UNITS_PER_EM, "\u2714\uFE0F": 1698 / EMOJI_UNITS_PER_EM, "\u2708\uFE0F": 2312 / EMOJI_UNITS_PER_EM }),
    mark: Object.freeze({ size: 1434 / EMOJI_UNITS_PER_EM, stroke: 124 / EMOJI_UNITS_PER_EM }),
    carrySlots: 8,
});
/** The marks measured hanging past a line's end, by language (`hangingMarks`). */
const HANGING_MARKS = Object.freeze({ zh: "）》」”，、。：？！；』】〕),.;:!?]}", ja: "，。" });

/** Its zigzag's line, one step of its 1/600 in device grid tall, in px. */
const WAVE_LINE_PX = PPTX_DEFAULTS.units.cssDpi / PAGE_GRID_PER_INCH;
const line = (dashes?: readonly number[]): UnderlineShape => ({ pieces: [{ kind: "line", top: 0, height: 1, ...(dashes ? { dashes } : {}) }] });
/** A heavy type's line: 1.5T from P - T, as `heavy`, with the light type's dash pattern. */
const heavyLine = (dashes?: readonly number[]): UnderlineShape => ({ pieces: [{ kind: "line", top: -1, height: 1.5, ...(dashes ? { dashes } : {}) }] });
// Dash patterns, in thicknesses: dots and their gaps one long, dashes 3 and long dashes 7, the gaps after them 2 and 4.
const DOTS = [1, 1];
const DASHES = [3, 2];
const LONG_DASHES = [7, 4];
const DOT_DASHES = [3, 2, 1, 2];
const DOT_DOT_DASHES = [3, 2, 1, 2, 1, 2];

/**
 * PowerPoint's underlines and strikes. It draws an underline from the face's `post` table, unbroken under descenders,
 * where Chromium's default is about 0.1em thick at its own offset with gaps for descenders: measured against its PDF
 * export of a synthetic deck (Arial, Calibri and Times New Roman at 8, 10, 12, 18 and 24pt, regular and bold), the
 * band's top is underlinePosition below the baseline and its height underlineThickness, the bold face's when bold,
 * each within one 1/600 in step: 12pt Arial 0.84pt thick (post 0.879), bold 1.2 (1.26), Calibri 0.84 (0.785), Times
 * New Roman 0.6 (0.586), tops 1.27pt below the baseline (1.271, 1.359, 1.307); Chromium drew 1.125pt for each at
 * 0.66pt. The underline colour is used when set. On some faces PowerPoint draws another band, by a rule not yet known
 * (#391): a `fontMetrics` entry's `underline` gives that band in place of the `post` one.
 * Around that band (top P, thickness T), in the same export: double is two T/2 lines from P - T to P + T (12pt Arial
 * 0.48pt lines 0.72pt apart from 0.43pt below the baseline, T 0.84), heavy one 1.5T band from P - T (12pt Arial 1.32pt
 * from 0.48pt, 24pt 2.76pt from 0.70pt), wavy a 1/600 in zigzag of 45-degree slopes filling 2T from P - T/2. A line's
 * underlined runs share one band, their P and T averaged by width: a 12pt then a 24pt Arial run gets 1.44pt from
 * 2.06pt below the baseline, where 12pt alone is 0.84 from 1.27 and 24pt alone 1.80 from 2.42.
 * The other types and the strike, measured in its PDF export of the parity fixture's text-option slides (Arial, 20pt
 * underlines, 24 and 32pt strikes, 48pt `dbl` with `sngStrike`; PR #571), where it fills each piece and rounds every
 * length to its 1/600 in grid (20pt Arial: T 1.44pt, post 1.47): every dash pattern is in T, the same for the light
 * line and the heavy one (1.5T from P - T, as `heavy`): dotted 1.44pt dots 1.44pt apart (DOTS), dash 4.32pt dashes
 * 2.88pt apart (3T, 2T), dashLong 10.08 and 5.76 (7T, 4T), dotDash 4.32, 2.88, 1.44, 2.88 and dotDotDash 4.32,
 * 2.88, 1.44, 2.88, 1.44, 2.88; under a 20pt and a 32pt run on one line the dash is 4.68pt and the gap 3.12pt, 3T and
 * 2T of the line's 1.56pt band. `wavyHeavy` is `wavy`'s zigzag drawn with a 0.72pt
 * line (six grid steps; 2.16pt half-waves filling the same 2.88pt), `wavyDbl` two 1/600 in zigzags each filling T,
 * from P - T and from P (1.32pt half-waves). `words` is one unbroken line under the words and the spaces, as `sng`.
 * The 48pt `dbl` keeps the rule above: 1.80pt lines from 1.49 and 6.65pt below the baseline, the rule's 1.76 from 1.57
 * and 6.85 (T 3.52, P 5.09). The strike is the face's OS/2 band (32pt Arial 1.56pt from 8.30pt above the baseline,
 * yStrikeoutSize 1.597 from yStrikeoutPosition 8.298; 48pt 2.40 from 12.55, 2.392 from 12.43), and a double strike
 * two lines of its thickness S, one right above the band and one right below it, the band itself left empty (24pt
 * Arial 1.20pt lines from 7.49 and 5.09pt above the baseline, S 1.196 from 6.217; 32pt 1.56 from 9.86 and 6.74, S
 * 1.597 from 8.298).
 * Measured again in its PDF export of a synthetic deck (#569: every type in Arial and Times New Roman at 12, 24 and
 * 48pt, regular and bold; a strike and a double strike in Arial, Times New Roman, Calibri and Courier New at 10, 18, 36
 * and 60pt, regular and bold), every rule above holds at each size, face and weight, within one grid step: the dash
 * patterns are 3T/2T, 7T/4T, T/T and their mixes of the line's own T (12pt Arial 2.52/1.68 at T 0.84, bold 3.6/2.4 at
 * T 1.2, 48pt 10.44/6.96 at T 3.48, Times 12pt at T 0.6), each heavy type 1.5T from P - T (12pt Arial 1.2 to 1.32,
 * 48pt 5.16 to 5.28 at T 3.48), `wavy` a one-step line filling 2T, `wavyDbl` two one-step lines each filling T, and the
 * strike the OS/2 band (60pt Arial 3.00pt from 15.58pt above the baseline, OS/2 2.99 from 15.53; Calibri Bold 60pt 5.40
 * from 15.10, 5.45 from 15.00), the bold face's when bold. `wavyHeavy`'s line is T/2, not six grid steps: 0.48pt at 12pt Arial (T 0.84), 0.96 at 24pt (T 1.8), 1.80 at 48pt (T 3.48), 2.52 at 48pt bold
 * (T 5.04), 0.36 at 12pt Times New Roman (T 0.6) and 2.28 at 48pt Times bold (T 4.56), each T/2 rounded to the grid;
 * 20pt Arial's 0.72 is T/2 of its 1.44.
 * Measured again in its PDF export of a synthetic deck of every type under runs on one line (#397: 24pt then 12pt
 * Arial, two runs alike, a colour change; Calibri and Segoe UI at 12, 24 and 48pt): the underlines of touching runs
 * in one colour are one piece, their dash pattern or zigzag running on across the runs and the size change (`dash`
 * under 24pt then 12pt Arial: one pattern of 4.32pt dashes 2.88pt apart, 3T and 2T of the line's 1.44pt band), and a
 * colour change cuts the piece at the run's start and starts a new one there in the new colour; `wavyHeavy`'s line is
 * T/2 of the line's band (0.72pt on that line, where its runs alone take 0.96 and 0.48). Calibri and Segoe UI keep
 * every rule above within one grid step (12pt Calibri T 0.84, post 0.79; 12pt Segoe UI T 0.72, post 0.70).
 * Those steps are its rounding (`gridPerInch`, #794): it draws every band T rounded to the nearest 1/600 in at the
 * run's size and every straight piece's height rounded up to it. Measured against its PDF export of a synthetic deck
 * (stacked `wordArtVert` boxes, Arial 10 to 60pt, single and double underlines), all 20 boxes fit: single T 0.72 at
 * 10pt (post 0.732), 1.08 at 14pt (1.025), 1.80 at 24pt (1.758), 2.40 at 32pt (2.344), 4.44 at 60pt (4.395); a double's
 * pieces T/2 rounded up with the gap the rest of 2T (14pt 0.60 + 0.96 + 0.60, 24pt 0.96 + 1.68 + 0.96, 44pt 1.68 +
 * 3.12 + 1.68, 60pt 2.28 + 4.32 + 2.28), against T/2 + T + T/2 unrounded (24pt 0.88 + 1.76 + 0.88). Horizontal text
 * rounds the same: every horizontal thickness above is post's rounded to the nearest step (12pt Arial 0.84 from 0.879,
 * bold 1.20 from 1.260, Calibri 0.84 from 0.785, Times New Roman 0.60 from 0.586, Segoe UI 0.72 from 0.697, 20pt Arial
 * 1.44 from 1.465, 48pt 3.48 from 3.516), a horizontal 24pt Arial double is 0.96 + 1.68 + 0.96 as the stacked one, the
 * 48pt double's 1.80pt lines are T/2 of 3.48 rounded up, `heavy`'s 1.5T is rounded up (12pt Arial 1.32 from 1.26, 24pt
 * 2.76 from 2.70, 48pt 5.28 from 5.22), and each strike is its OS/2 band's thickness rounded (24pt Arial 1.20 from
 * 1.196, 32pt 1.56 from 1.597, 48pt 2.40 from 2.392, 60pt 3.00 from 2.99, Calibri Bold 60pt 5.40 from 5.45, 24pt MS
 * Gothic 1.20 from 1.22).
 * It places each underline band on that grid too, from the text block's top: measured against its PDF export of a
 * synthetic deck (24pt Arial, boxes 0.0137 in off the grid), every band edge lies a whole number of steps from the
 * block's top through 5.3pt and 7.2pt insets, top, middle and bottom anchoring, wrapped lines 31pt apart and a second
 * paragraph; stacked, its anchored column block moves the band 217.583 steps across with it, not onto the box's grid.
 * There the baseline and the band's offset below it are each rounded to whole steps (#942): measured against its PDF
 * export of synthetic decks (598 boxes, Arial, Calibri and Times New Roman at 10 to 60pt, top, middle and bottom
 * anchors, 0, 3.6 and 5.3pt insets, boxes 0, 0.0056 and 0.0111 in off the grid, two lines each), every one of 390
 * underline tops is the baseline's whole steps from the block's top plus post's offset rounded (11pt Arial 9.71 steps
 * to 10, 44pt Calibri 41.54 to 42), where flooring fits 144. A strike's band lies on the same grid: its centre, at the
 * size the glyphs are drawn at (`glyphSizeGridPerInch`), rounded with the band's rounded thickness about it, every one
 * of 234 single strikes, a double's lines that thickness above and below it. The renderers place both from the text
 * block's top (`data-underline-line-band`, `data-strike-grid`): all 8,721 bars in those boxes within 0.1 step of
 * PowerPoint's past the stretch, against 2,839 floored.
 * The bars stay where the unstretched text puts them, the text stretch's move (`textStretchInches`) up and left of
 * the glyphs, which the renderers take off (`decorationShift`, #942): on those decks the top and bottom edges of all
 * 8,721 bars within 0.009pt of PowerPoint's (0.05pt below them on average without it, 4,686 of 17,442 edges within
 * 0.03pt), and on synthetic decks of left, centred, right and justified Arial at three anchors on 16:9 and 4:3 slides
 * and in table cells, all 1,440 edges within 0.009pt down and the bars' ends across the move nearer PowerPoint's.
 * A stacked column's band lies where PowerPoint puts it from the column's glyphs (within
 * 0.05pt at 12, 24 and 48pt); the column's own place is 0.1 to 0.28pt left of PowerPoint's at 14 to 60pt.
 * A run mixing faces is struck in each face's own OS/2 band, the underline staying the run's face's (#798). Measured
 * against its PDF export of a synthetic deck (Arial and Calibri at 12, 20, 32 and 48pt over Chinese drawn in Microsoft
 * JhengHei and Japanese in MS Gothic, single and double strikes): at 32pt the Arial part 1.56pt from 8.30pt above the
 * baseline (OS/2 1.597 from 8.298), the Microsoft JhengHei part 1.56 from 8.06 (1.597 from 8.016), the MS Gothic part
 * 1.68 from 8.30 (1.628 from 8.267); at 48pt from 12.51, 12.03 and 12.42 (12.43, 12.01, 12.38); a double strike the
 * same two lines around each part's band; parts whose rounded bands agree are one stroke (12pt Arial and MS Gothic,
 * both 0.60 from 3.12). A 12pt Arial underline over Chinese is 0.84pt, Arial's, not Microsoft JhengHei's 0.72.
 * A line's shared band is rounded again once averaged (`data-underline-line-band="<grid>px"`, #794). Measured against
 * its PDF export of a synthetic deck (Arial runs of two sizes on one line, single and double underlines): 12 then 24pt
 * 1.32pt, 14 then 20pt 1.20, 10 then 30pt 1.68 (the runs' rounded bands average 1.36, 1.24 and 1.63), and a double's
 * pieces T/2 of that band rounded up (0.72 + 1.20 + 0.72, 0.60 + 1.20 + 0.60, 0.84 + 1.68 + 0.84).
 * The pieces are therefore rounded by the renderers at the line's band (`data-underline-line-band`), not per run, where
 * a run's own band would give 12 then 24pt 0.75 and 0.70, not 0.72.
 * A double underline under East Asian text is 1.5T, not 2T, from the single band's top: a piece, a gap and a piece,
 * the second piece starting T down, each piece T/2 rounded down and the gap the rest of T (`eastAsianDoubleUnderline`).
 * Measured against its PDF export of a synthetic deck (Arial over Chinese at 12 to 60pt, horizontal and eaVert):
 * 12pt 0.36 + 0.48 + 0.36 at T 0.84, 14pt 0.48 + 0.60 + 0.48 at T 1.08, 18pt 0.60 + 0.72 + 0.60 at 1.32, 24pt
 * 0.84 + 0.96 + 0.84 at 1.80, 32pt 1.20 + 1.20 + 1.20 at 2.40, 44pt 1.56 + 1.68 + 1.56 at 3.24 and 60pt 2.16 + 2.28 +
 * 2.16 at 4.44, its top the single band's (Arial's T, not Microsoft JhengHei's). A line starting with Latin keeps the
 * 2T double (14, 24 and 44pt "Lorem" then Chinese or Japanese then "ipsum": 0.60 + 0.96 + 0.60, 0.96 + 1.68 + 0.96,
 * 1.68 + 3.12 + 1.68); an eaVert line starting with Chinese, then Latin, takes the East Asian one (14pt 0.48 + 0.60 +
 * 0.48).
 * The line's first character picks it, for every double underline of the line (`underlineEastAsianPieces`, drawn by
 * the renderers per laid-out line). Measured against its PDF export of a synthetic deck (Arial over Japanese drawn in
 * MS Gothic, 24 and 44pt, horizontal and eaVert): "Lorem " then a Japanese run is one 2T double across both runs (24pt
 * 0.96 + 1.68 + 0.96), a Japanese run then "Lorem ipsum" one East Asian double across both (0.84 + 0.96 + 0.84; 44pt
 * 1.56 + 1.68 + 1.56), and one run wrapping from Latin into Japanese, or from Japanese into Latin, changes shape at
 * the first line that starts with the other: 2T on the Latin-led lines, 1.5T on the Japanese-led ones.
 * shortcut: the first run carrying the line's band, not its first character, picks it: a line whose first run is not
 * underlined, or one run mixing Latin and East Asian characters in one face, was not measured.
 * A strike stops at the last glyph of a line the text wraps after, leaving out the spaces there (`strikeTrim`, #948):
 * measured against its PDF export of synthetic decks, a struck 24pt Arial run wrapping at a space draws no bar over it,
 * where one across the space was 3.4pt too long. shortcut: only the strike was measured there; the underline keeps
 * going across the space until a deck shows PowerPoint leaves it out too.
 * A run naming an East Asian face takes another band than that face's `post` one (`eastAsianFaceUnderline`, #985), whatever the
 * run's text, language or the theme font. Measured against its PDF export of synthetic decks (17 faces named alone, 10
 * to 60pt, Calibri and Arial themes, four run languages): the Japanese and Korean faces measured all get a band 0.1em
 * below the baseline 0.05em thick (60pt MS Gothic 3.00pt from 5.95pt, `post` 4.45 from 3.98; Malgun Gothic 3.00 from
 * 5.93, `post` 3.49 from 11.72; MS Mincho, Meiryo, Gulim and Batang alike); the Traditional Chinese ones keep their
 * `post` thickness with its foot at their single line's descent, 1.2em x winDescent / (winAscent + winDescent)
 * (Microsoft JhengHei 3.48pt from 10.27pt, its foot 13.75pt down against 13.77; Microsoft JhengHei UI 10.85, PMingLiU 12.46);
 * the Simplified Chinese ones (SimSun, Microsoft YaHei, DengXian) follow `post`. A line mixing them averages the
 * bands by width as above (60pt Arial "Lorem " then MS Gothic: 3.72pt from 6.19pt). A run naming any of them is East
 * Asian text for the double underline whatever its characters: "Lorem" in MS Gothic, Microsoft JhengHei or SimSun is
 * 1.5T from the band's top (60pt MS Gothic 1.44 + 1.56 + 1.44 from 5.95pt), not 2T.
 * Text an underlined run's face lacks, drawn from a fallback face, keeps the run's band but no lower than that
 * fallback face's single-line descent (`fallbackUnderlineDescentEm`, #942): measured in the same export (Arial,
 * Calibri, Times New Roman, Courier New, Georgia, Segoe UI and Verdana runs of kana, Han, Hangul and Bopomofo at 12 to
 * 60pt), Arial and Calibri bands over MS Gothic move up 0.011 and 0.012em to its 0.169em, Courier New's over Microsoft
 * JhengHei and Malgun Gothic 0.046 and 0.057em to 0.229 and 0.218em, and the bands that end above it stay (Segoe UI and
 * Verdana over MS Gothic, every face over Yu Gothic, within 0.003em). In an `eaVert` box the clamp does not hold
 * (12 to 48pt Arial kana keep the run's band), and a line-descent face's foot is at its single line's under edge, that
 * line 1.2em wide and centred across the column (#942): measured against its PDF export of synthetic decks (16 East
 * Asian faces at 12, 24 and 48pt, alone and after Arial, Calibri or Times New Roman Latin), Microsoft JhengHei,
 * Microsoft JhengHei UI and PMingLiU feet all lie 0.600 to 0.609em left of the line's middle (24pt Microsoft
 * JhengHei 1.44pt thick, its foot 14.45pt left, 14.40 modelled, where its `post` one ends 13.34pt left).
 * A vertical line mixing faces takes the band of the run whose win baseline lies furthest toward the under side, not the
 * width average: 24pt Arial "Lorem " then MS Gothic, Malgun Gothic, Microsoft JhengHei, SimSun or Microsoft YaHei
 * takes the East Asian face's band (MS Gothic 1.20pt, Arial's own 1.80), then Yu Gothic or PMingLiU, whose baselines
 * lie nearer the middle, Arial's. Baselines within half a 1/600 in step count as one and average (24pt Calibri then
 * Yu Gothic, 0.01pt apart: 1.32pt, between their 1.56 and 1.20).
 * shortcut: bold and italic East Asian faces, and East Asian faces not named here, were not measured; they keep `post`.
 */
/** The band of the Japanese and Korean faces measured (`eastAsianFaceUnderline`). */
const EAST_ASIAN_UNDERLINE = Object.freeze({ kind: "band" as const, band: Object.freeze({ position: -0.1, thickness: 0.05 }) });
/** The Traditional Chinese faces' band: `post` thick, its foot at the single line's descent (`eastAsianFaceUnderline`). */
const LINE_DESCENT_UNDERLINE = Object.freeze({ kind: "lineDescent" as const });
/** The Simplified Chinese faces' band: their own `post` one (`eastAsianFaceUnderline`). */
const POST_UNDERLINE = Object.freeze({ kind: "post" as const });
const POWERPOINT_DECORATION: DecorationRules = Object.freeze<DecorationRules>({
    bands: Object.freeze({ kind: "font" as const }),
    underlines: Object.freeze({
        sng: line(),
        dbl: {
            pieces: [
                { kind: "line", top: -1, height: 0.5 },
                { kind: "line", top: 0.5, height: 0.5 },
            ],
        },
        heavy: heavyLine(),
        dotted: line(DOTS),
        dottedHeavy: heavyLine(DOTS),
        dash: line(DASHES),
        dashHeavy: heavyLine(DASHES),
        dashLong: line(LONG_DASHES),
        dashLongHeavy: heavyLine(LONG_DASHES),
        dotDash: line(DOT_DASHES),
        dotDashHeavy: heavyLine(DOT_DASHES),
        dotDotDash: line(DOT_DOT_DASHES),
        dotDotDashHeavy: heavyLine(DOT_DOT_DASHES),
        wavy: { pieces: [{ kind: "zigzag", top: -0.5, height: 2, thickness: WAVE_LINE_PX }] },
        // Its line is T/2 of the band it is drawn around, the line's shared one.
        wavyHeavy: { pieces: [{ kind: "zigzag", top: -0.5, height: 2, thickness: 0.5, thicknessUnit: "band" }] },
        wavyDbl: {
            pieces: [
                { kind: "zigzag", top: -1, height: 1, thickness: WAVE_LINE_PX },
                { kind: "zigzag", top: 0, height: 1, thickness: WAVE_LINE_PX },
            ],
        },
        words: line(),
    }),
    doubleStrike: Object.freeze([
        { kind: "line", top: -1, height: 1 },
        { kind: "line", top: 1, height: 1 },
    ]),
    gridPerInch: PAGE_GRID_PER_INCH,
    eastAsianDoubleUnderline: {
        pieces: [
            { kind: "line", top: 0, height: 0.5 },
            { kind: "line", top: 1, height: 0.5 },
        ],
    },
    strikeTrim: true,
    eastAsianFaceUnderline: Object.freeze({
        "ms gothic": EAST_ASIAN_UNDERLINE,
        "ms pgothic": EAST_ASIAN_UNDERLINE,
        "ms mincho": EAST_ASIAN_UNDERLINE,
        meiryo: EAST_ASIAN_UNDERLINE,
        "yu gothic": EAST_ASIAN_UNDERLINE,
        "yu mincho": EAST_ASIAN_UNDERLINE,
        "malgun gothic": EAST_ASIAN_UNDERLINE,
        gulim: EAST_ASIAN_UNDERLINE,
        batang: EAST_ASIAN_UNDERLINE,
        "microsoft jhenghei": LINE_DESCENT_UNDERLINE,
        "microsoft jhenghei ui": LINE_DESCENT_UNDERLINE,
        pmingliu: LINE_DESCENT_UNDERLINE,
        mingliu: LINE_DESCENT_UNDERLINE,
        simsun: POST_UNDERLINE,
        "microsoft yahei": POST_UNDERLINE,
        dengxian: POST_UNDERLINE,
    }),
    fallbackUnderlineDescentEm: PPTX_DEFAULTS.text.singleLineEm,
});

/**
 * Its highlight is a band, not the face's line box (`highlightBand`, #819), measured against its PDF export of synthetic
 * decks (Arial, Calibri and Times New Roman runs, Chinese drawn in Microsoft JhengHei and Japanese in MS Gothic,
 * horizontal and `eaVert`, 12 to 60pt, bold, underlined, raised and lowered, at 1.5 and exactly 48pt line spacing,
 * wrapped). On a horizontal line the band reaches 0.265em below the baseline and 0.957em above it, whatever the face
 * (12pt: 3.24pt and 11.52pt, 14.76pt tall; 60pt: 15.79pt and 57.41pt, 73.2pt tall, in each of the three Latin faces and
 * MS Gothic), but over East Asian text drawn in a face whose win ascent is higher, 0.025em above that (Microsoft
 * JhengHei's 1.076em: 1.1em above, 24pt: 32.76pt tall). A line takes one band, the one reaching furthest among its runs'
 * (a 12pt run beside a 32pt one: the 32pt band, 39.12pt tall; Latin beside Chinese: the Chinese band), about the
 * line's baseline, so a superscript or subscript run's band is its line's. The band rises past the line's top into the
 * line above; line spacing does not move it. On an `eaVert` line the band is 1.4em wide, from 0.263em on the under
 * side of the win baseline of the face that draws the run to 1.137em on its over side (24pt Arial: 6.31pt and 27.29pt;
 * Calibri 0.12pt further right, Microsoft JhengHei 1.56pt further left and MS Gothic 0.36pt, as their baselines lie),
 * from where the run's glyphs start along the line before their move down it: an upright run's band starts at the
 * column's top, 4.65pt above where its glyphs' em boxes are moved at 24pt (#820). Every band is drawn before the box's
 * glyphs, under them.
 * shortcut: the band's edges land on the page's 1/600in grid in PowerPoint (within 0.1pt of these). A line whose last
 * run is smaller than an earlier one gets a thinner band than its largest run's in PowerPoint (a 32pt run then a 12pt
 * one: 35.88pt, not 39.12pt; 24pt then 16pt: 26.88pt, not 29.28pt), by a rule these do not settle; such a line keeps the
 * largest. `vertical`, `vertical270` and stacked lines keep the line box. Measure each when a deck needs it.
 */
const HIGHLIGHT_BAND = Object.freeze({
    horizontal: { position: 0.957, thickness: 1.222 },
    eastAsianOverAscent: 0.025,
    eastAsianVertical: { position: 1.137, thickness: 1.4 },
});

/**
 * PowerPoint kerns a run only from its `kern` size: from 12pt, and never with `charSpacing` (PptxGenJS writes `kern="0"`
 * with `spc`; with a `kern` of 12pt PowerPoint kerns a spaced run too, #861), and only from the face's
 * version 0 `kern` table, never from GPOS (FontWinMetrics `pairKerning`, GlyphAdvances `kerning`): a font whose only
 * pair kerning is an Apple-format `kern` table plus GPOS comes out of its PDF export unkerned at 12 and 18pt, lines
 * 6-7% wider on kerning-heavy text, and so does a font with no `kern` table, measured against PowerPoint's PDF export
 * of decks in GPOS-only faces: at 12pt and above, 0 of 8,861 GPOS pairs applied. Such a run is written with
 * `font-kerning: none`, as one under 12pt is, so neither renderer kerns it from GPOS. A CFF-flavoured face (OpenType
 * with PostScript outlines) without a `kern` table is the exception: as the OpenType spec has a CFF font kern from
 * GPOS alone, it is kerned from its GPOS `kern` feature from 12pt, each pair adjustment as a `kern` table pair would
 * be, which PowerPoint's PDF export of such a face is consistent with. A face with both tables follows
 * its `kern` table too: measured against PowerPoint's PDF export at 24pt, each pair whose GPOS value differs from the
 * `kern` table's on its own word, the `kern` table puts every word start of Calibri Light, Constantia, Cambria, Tahoma
 * and Franklin Gothic Medium within 0.09pt, and GPOS-only pairs (Calibri Light's " -", Cambria's "f)") are not applied
 * (#399). A TrueType face without a `kern` table is kerned from GPOS only in Segoe UI Variable (#861): measured
 * against its PDF export of synthetic decks, Segoe UI Variable Display, Text and Small are kerned from their `kern`
 * size (unkerned at 8 to 11.5pt, kerned from 12pt by default; kerned at 8pt with a `kern` of 8pt, unkerned at 14pt
 * with 16pt), Text and Small by their default instance's GPOS pairs (12pt "AVAVAVAV To Ty Wa ...": word starts -5.37
 * to -12.34pt from unkerned against -5.39 to -12.36pt from HarfBuzz) and Display by about 8% less; static TrueType GPOS-only faces (Nirmala UI, Gabriola, Javanese
 * Text, Yu Gothic UI), the variable Sitka Text, Verdana Italic and Tahoma Bold are not kerned at any size, nor are
 * Georgia's GPOS pairs (U+FB00 before ")", "]" and "}"). The lookup's shape is not the rule: synthetic TrueType faces
 * embedded in the deck, with the same pairs as a `kern` table (kerned from 12pt, each pair as given) or as a GPOS `kern`
 * feature of format 1 pairs (as Segoe UI Variable's), format 2, both in one lookup, format 1 in an extension lookup or
 * under `latn` only, are kerned only from the `kern` table, and so is Segoe UI Variable's own static default instance
 * embedded with its format 1 pairs. Being variable is not the rule either: Sitka Text's own format 1 pairs ("P.", "Av",
 * "F,", -240, -60 and -170 of 2048) are unkerned at 8 to 24pt. What sets Segoe UI Variable apart is pair values that
 * vary (ValueFormat XAdvDevice; Sitka's and Bahnschrift's do not) and a `kern` lookup of format 1 subtables only
 * (theirs mix formats 1 and 2), and PowerPoint substitutes embedded variable faces, so no synthetic deck separates the
 * two: a variable TrueType face without a `kern` table is kerned from GPOS, from 12pt with its default instance's
 * pairs, when both hold (gposKernLookups), the faces every reading of the measurements kerns. With version 2.03's
 * pairs, 12 to 24pt word starts are within 0.22pt of the export's but after "F,", a pair the export machine's version
 * 2.25 has and 2.03 does not. Office's cloud faces (Aptos, Aptos Display, Aptos Narrow, Grandview, Tenorite, Seaford,
 * Skeena, Bierstadt, Gill Sans MT, Franklin Gothic Book) are kerned from 12pt; Aptos's three by their `kern` table
 * (24pt line ends -21.96 and -19.25pt against -21.97 and -19.28pt).
 * A named instance's face ("Segoe UI Variable Display") is the variable font at the instance's location
 * (readVariableInstances): the export's unkerned advances are 2.03's HVAR advances there for Display (opsz 36) and
 * Text, and its Text and Small pairs the default instance's, which every instance is kerned with. 2.25's Display pairs
 * are its own (AT -89, Vo -81 of 2048 against 2.03's -147 and -130; 24pt line ends 2.2pt apart), and so are its Small
 * advances (2.03's at opsz 5, not the instance's 8; 13.7pt narrower at 24pt): neither follows from 2.03's tables.
 * shortcut: a variable face with only one of the two traits stays unkerned; revisit when an installed face with one
 * trait is measured. The renderers (Chromium's HarfBuzz and pdf-core's harfrust read the `kern` table only without a GPOS `kern`
 * feature) so draw every run on the advance grid unkerned and its letter-spacing carries the `kern` pairs
 * (`advanceGridWordSpacing`). It
 * adds a paragraph's space after and the next one's space before: measured against its own PDF export of 18pt Arial,
 * `paraSpaceBefore: 6, paraSpaceAfter: 18` gives a 45.6pt pitch (21.6 + 6 + 18), not 39.6. It leaves out the
 * first paragraph's space before: with `paraSpaceBefore: 12` the first baseline is 17.05pt below the top inset,
 * as without it. With explicit line spacing it puts each baseline at 0.75 of the line height H, whatever the font
 * and size: a least-squares fit of its PDF export (Arial and Calibri, 12 and 18pt, x0.8 to x2.0 and exact 12 to
 * 30pt) gives 0.7524 H, every baseline within 0.1pt. A line spaced closer than the single line keeps its fonts'
 * single-spaced descent below the baseline instead, where that puts the baseline lower (#870): the baseline is
 * H - D, D the single line's height less its baseline (below), but at least 0.75 H, or the fonts' winAscent share of H
 * where that share is smaller (Courier New, 0.735). Measured against its PDF export of synthetic decks (Arial, Times
 * New Roman and Courier New at 12, 20 and 40pt, exact 11 to 52pt and x0.9 to x1.1, three-line paragraphs), it puts 51
 * of 52 first baselines below the single line within 0.07pt (the miss one 0.12pt step), where 0.75 H was up to 2.7pt
 * high; each line holding the paragraph mark (in the theme font, Calibri) takes the mark's descent too, within 0.16pt.
 * From the single line up, Courier New sits 0.12 to 0.36pt above 0.75 H, which is kept. The text then ends at the last baseline plus the
 * single-spaced descent of its runs and paragraph mark, closer or wider than single, not at the bottom of the last
 * line, which sizes a table row to its text and places middle- and bottom-anchored text (normalize/text.ts
 * lineEndOffset, #949): measured against its PDF export of synthetic decks (Arial 14 and 32pt, Calibri 14 and 24pt,
 * Times New Roman 24pt, x0.8 to x2 and exact 0.9 to 1.8 sizes, 1 to 3 lines anchored top, middle and bottom, with and
 * without insets), text boxes end 0.245-0.256em below the last baseline in Arial, 0.252-0.265em in Calibri and
 * 0.251-0.259em in Times New Roman, the mark's Calibri descent with the runs' ascent (0.256, 0.264 and 0.258em), where
 * the fonts' own descent ended Arial 0.03em short; a line spacing exactly as tall as the single line is single spacing. With single spacing the line is 1.2x its largest size and each
 * run reaches 1.2x its size split by its font's winAscent : winDescent (FONT_WIN_METRICS) above and below the
 * baseline; the baseline is the largest ascent, scaled down with the largest descent when the two overflow the line.
 * Measured: Arial 0.972-0.975em (predicted 0.9724), Calibri 0.936-0.939em (0.936), an Arial and a Calibri run of
 * 18pt on one line 17.04pt (16.99; the largest ascent alone gives 17.50). An East Asian run its face lacks counts in
 * the face that draws it, as a run naming that face does (#942): measured against its PDF export of synthetic decks
 * (kana, Han and Hangul, alone and after Latin, in Arial, Calibri and Times New Roman at 10 to 60pt), 591 of 605 lines
 * put their baseline within 0.12pt of PowerPoint's, the worst 0.13pt, where the run's own face put 387 there and the
 * worst 1.26pt off (60pt Arial kana in MS Gothic 0.73pt high, 60pt Times New Roman kana in Yu Gothic 1.26pt low).
 * Its underline keeps the run's band, no lower than the drawing face's descent (POWERPOINT_DECORATION,
 * `fallbackUnderlineDescentEm`). The paragraph mark counts on the
 * paragraph's last line and a soft break on the line it ends, both in the theme font at the size of the last run and
 * of the run before the break, whatever size PptxGenJS writes on `<a:endParaRPr>` (a paragraph without a run is one
 * line at that size instead, normalize/text.ts paragraphFromPieces): 18pt Arial with Calibri, the
 * default theme font, sits 17.05pt below the top on its last line (16.99) and 17.5 on a wrapped line, and a 32pt
 * Arial paragraph whose `<a:endParaRPr>` says 12pt has its last line 0.8pt above a wrapped line's place (0.91 for a
 * 32pt mark, 0 for a 12pt one). In a table cell PowerPoint reads the typeface PptxGenJS writes on `<a:endParaRPr>`,
 * the cell's fontFace: 18pt Arial cells keep their place (0.08pt above PowerPoint's, 0.55 with a Calibri mark),
 * while a soft break, written without one, stays in the theme font. An empty numbered paragraph keeps the current number and
 * does not advance it: three items each after a run-less paragraph are I., II., III.; "Item one\n" then
 * "Item two" are "1.", "2." (the empty line) and "2.".
 * Each line feed PptxGenJS keeps inside `<a:t>` starts a paragraph, and every paragraph of the `<a:p>` reads its
 * first `<a:pPr>`, the first run's, ignoring the `<a:pPr>` PptxGenJS repeats before each later run
 * (`lineFeedParagraph`): measured against its PDF export of synthetic decks, 12pt Arial lines whose first run has
 * `paraSpaceAfter: 12` are 26.4pt apart at every line feed, and the same space, `paraSpaceBefore` or `lineSpacing: 30`
 * on a later run leaves them 14.4pt apart; the bullet and the space after repeat on each such paragraph, empty ones
 * too. A line feed ends its line in the run's font, so only the `<a:p>`'s last line holds the paragraph mark.
 * It rounds each `<a:spcPts>` half-up to whole points (`spacingWholePoints`): measured against its PDF export of
 * synthetic decks (12pt Arial), `paraSpaceAfter` 0.25 and 0.49 add 0pt, 0.5 and 1.25 1pt, 1.5 and 2.4 2pt, 2.5 and
 * 2.6 3pt, 5.5 6pt, `paraSpaceBefore` the same; a space after of 0.5 then a space before of 0.5 add 2pt (1 + 1), and
 * `lineSpacing: 12.5` gives a 13pt pitch. `lineSpacingMultiple` (`<a:spcPct>`) is not rounded.
 * It takes a percentage space before (`percentSpacingEm`), the master bodyStyle's 20% that text filling a placeholder
 * inherits, of the single line, 1.2x the paragraph's largest run, and does not round it (#495): measured against its PDF
 * export of synthetic decks (Arial body placeholders, no paraSpaceBefore), paragraphs of 12, 18, 24, 32 and 40pt are
 * 17.28, 25.92, 34.56, 46.08 and 57.6pt apart (1.2x plus 20% of 1.2x), where LibreOffice's 20% of the size and
 * rounding gave 0.88 to 1.6pt less; the space stays 2.88pt at 12pt with `lineSpacingMultiple: 2` (31.68pt pitch),
 * `lineSpacing: 30` (32.88pt) and `paraSpaceAfter: 6` (23.28pt, added), so it is of the single line, not the spaced one.
 * It draws a superscript or subscript run at 2/3 of its size (`escapementSizeRatio`): measured against its PDF
 * export of synthetic decks, 24pt is drawn at 15.96pt and 12pt at 8.04pt, a 24pt superscript's baseline 7.2pt (0.3
 * of 24) above the line's. The run counts in its line at that size: a 24pt superscript inside a 12pt Arial line puts
 * the line's baseline 4.3pt below a plain line's (2/3 gives 4.24, 0.58 gave 2.21). The paragraph mark keeps the
 * full size (`fullSizeMark`): a paragraph whose only run is a 24pt superscript is 28.8pt tall (12pt lines around it
 * 43.2pt apart), and the empty paragraph left after a 12pt superscript run ending in a line feed is 14.4pt tall.
 * It does not grow a line for a raised or lowered run (`escapementGrowsLine`, #298): measured against its PDF export
 * (Arial, middle-anchored 2.2in boxes, 20pt and 40pt "Hxg" then a shifted "Hxg"), the base line is at the same place,
 * 107.66pt and 301.90pt, for `baseline` 600, -600, 200 and -1000 (10pt and 20pt down), superscript and
 * subscript.
 * It lays text out with each glyph's advance width rounded to 1/576 in, 0.125pt (`advanceGridPt`), spaces included,
 * at the run's font size, then places word starts on a 1/600 in grid: measured against its PDF export of synthetic
 * decks (Arial and Calibri, 8, 9, 10 and 12pt, regular and bold, lines about 700pt long), word starts fit the rounded
 * advances with a residual sd of 0.07-0.25pt against 0.2-1.2pt for the natural ones (a 1/600, 1/1200, 1/1440, 1/96 or
 * 1/72 in grid, floor or ceiling, and hinted advances at 72-1200 dpi fit worse). Arial 8pt's space, 2.222pt, takes
 * 2.25pt. From 12pt (`readsKern`) it adds each pair's `kern` table value to the rounded advances, pairs with a space
 * included: measured against its PDF export of a synthetic deck (one line "AVAVA To Ty Wa Yo LT P. Te
 * Vo AV Fa", Arial and Calibri at 12, 14, 18, 24 and 36pt, margin 0), its word starts are that sum within 0.06-0.12pt
 * at each size (the 1/600 in word-start grid), against 0.11-0.58pt with each pair rounded to 1/576 in too. It rounds
 * each pair to 1/14400 in, 0.005pt (`kernGridPt`), to the nearest step and half away from zero: measured against its
 * PDF export of synthetic decks, it predicts the break of 48 of 48 kerned Arial lines (12 to 24pt, a later line
 * ending within 0.012pt of its box), where no other grid from 1/1000 to 1/60000 in, rounded, truncated or floored,
 * gets all 48, then of 64 of 64 Arial and Calibri lines (12 to 20pt) in a deck made to tell the rules apart
 * (tests/kernBreakCases.ts, #395), where unrounded pairs predict 33 and pairs rounded half up 47. Arial kerns the space ("A " -113, " T" and " Y"
 * -37 units of 2048) where Calibri does not, and Chromium and the WASM renderer drop a pair across a word span's
 * edge, so Arial's words drifted right by those pairs (+2.4pt over the line at 12pt, +7.2pt at 36pt, Calibri within
 * 0.13pt); the piece of each pair's left character takes it now (`advanceGridWordSpacing`), and both renderers put
 * Arial's word starts within 0.13pt of PowerPoint's at every size. Inside a word each pair is on its left glyph too:
 * measured against its PDF export of a synthetic deck ("AVAVAV WAVY LATTE Tyyo P.A.V." at 48pt in Arial, Times New
 * Roman, Calibri and Segoe UI, margin 0), every glyph sits at the rounded advances plus the pairs before it within
 * 0.36pt. With a word's pairs spread over its characters, glyphs inside it were up to 4.3pt (Arial), 4.6pt (Times New
 * Roman), 3.9pt (Calibri) and 5.5pt (Segoe UI) off; each pair's left glyph is now a piece of its own
 * (`advanceGridWordSpacing`), and Chromium, the WASM renderer and PDFKit put every glyph within 0.36pt (#577). A pair belongs to its left glyph's advance when a
 * line breaks: measured against its PDF export of a synthetic deck ("Lorem ipsum AVAVA xo" and "... AVAVA To" in
 * Arial at 12 and 18pt, boxes from 0.7pt under the line's width to 0.05pt over it plus "A " and " T"), "A " at the
 * line's end counts in its width, and " T" leaves with the trailing space: the target breaks those 12 boxes as
 * PowerPoint does (tests/kernWrapCases.ts), and 34 lines of justified all-caps Arial and 28 of Calibri at 12pt all.
 * It floors a text box's width inside its left and right insets to 1/576 in (`wrapWidthGridPt`) before it tests a line
 * against it: measured against its PDF export of a synthetic deck (tests/boxFloorCases.ts: Arial at 12, 14, 18 and
 * 24pt, 47 boxes from 0.1pt under the line to 0.14pt over it, kerned and kern-free lines, insets 0, 1.3 and 7.2pt),
 * that floor predicts every break, where no floor misses 16 boxes, a 0.056pt tolerance 24, the box width floored to
 * 1/576 in 9 (its insets off the grid) and either width floored to 1/600 in 18 or more. A kern-free line is on the
 * grid already, so only a kerned one, or insets off the grid such as the default 0.1 in, wraps sooner. The target
 * moves the floor's remainder to the right inset (`floorTextWrapWidth`). The same floor holds for centered,
 * right-aligned and justified lines, a shape's text rectangle and a table cell (the width of its columns inside its
 * margins, not the columns' width floored): measured against its PDF export of a synthetic deck (80 boxes, Arial at 12
 * and 14pt, in those contexts plus right-to-left), right-aligned and justified lines end at the floored width, and a
 * left-aligned right-to-left line starts at the left inset whatever the remainder, so the remainder goes right there
 * too. shortcut: a right-aligned right-to-left line was not measured; measure it when a deck needs it.
 * Inside a word it draws glyphs at 600 dpi device widths pulled toward the layout's positions (`inWordDeviceAdvances`,
 * #699), which never moves a word start or a line break: measured against its PDF export of synthetic decks (one glyph
 * repeated, x n m M 2 i in Arial regular and bold at 6 to 30pt in 0.5pt steps, 588 boxes; mixed Arial words, 300
 * boxes; and a held-out deck of words, digits and punctuation in Times New Roman, Georgia, Tahoma, Calibri, Verdana and
 * Arial italic at 7 to 22pt, left and right aligned, 250 boxes), each glyph steps the face's hdmx width at ppem = the
 * drawn size x 600/72 (Arial 12pt: x 49, n 56, m 84 px), else its advance scaled to the ppem and rounded, plus each
 * kern pair from 12pt in whole px; a px is added when the next glyph's end would fall 5.5px or more behind the
 * layout's, then while the glyph starts more than 4.5px behind, and taken when the next end would run 4.5px or more
 * ahead, then while the glyph starts more than 3.5px ahead; a position exactly on a threshold counts below it before
 * 1024px from the run's start and above it after. The sums of PowerPoint's TJ groups (it writes a TJ number only at
 * some glyphs) come out exact in every box of the first two decks and 248 of 250 of the held-out one; the misses are
 * Verdana 10.5pt, whose line carries a small character spacing, which the rule leaves on the layout's advances. The
 * thresholds and the 1024px tie point are fitted, not explained. Alignment does not change the advances.
 * shortcut: where the face has no hdmx width at a ppem, PowerPoint takes the hinted advance below the glyph's LTSH
 * threshold; the target takes the rounded advance there (no TrueType interpreter), and it counts the run's start from
 * the paragraph's or tab's, not the line's; bold in faces other than Arial, CFF fonts, kerning under 12pt and centred
 * and justified text were not measured. Measure them when a deck shows a difference.
 * Wrapping tests the line without its trailing space against the box, with
 * no tolerance: rounded advances exactly as wide as the box fit, 0.125pt wider wrap. Each word therefore takes its own
 * letter-spacing (`advanceGridWordSpacing`), so its end, not only the run's, is PowerPoint's.
 * It draws text as if the slide were 1/600 in wider, from its left edge (`textStretchInches`): every line moves right by
 * x / slide width x 0.12pt, while fills, borders and shapes stay. Measured against its PDF export of synthetic decks
 * (left-aligned Arial boxes at 21 to 255 distinct x per slide size, slides 5 x 2.8125, 7.5 x 10, 8.27 x 11.69, 10 x
 * 5.625, 10 x 7.5, 11.69 x 8.27, 13.333 x 7.5 and 20 x 11.25 in), each line start is x (1 + s / W) on a 1/3000 in grid,
 * s fitted per size between 0.88 and 1.07 px at 600 dpi, independent of the slide's height; table cell fills sit
 * exactly on their columns while the cells' text starts move the same way (63 tables of Arial, Times New Roman and
 * Calibri at 7 to 12pt: 0 of 1,599 left-aligned starts were within 0.5 px of PowerPoint's at 0.6 to 1.0 px off, all
 * within 0.5 px with the stretch, 0.07 px off on average). s = 1 px leaves at most 0.12 px at the slide's right edge.
 * shortcut: only a box or cell whose paragraphs are all left-aligned or justified and left to right moves; right-aligned,
 * centred and RTL lines join the rule with #837's device-width alignment, and a rotated or flipped box, vertical text
 * and chart text stay. It stretches y the same way, from the slide's top edge and by the slide's height, whatever the
 * width or the alignment: on the same decks (boxes at 7 to 35 distinct y per size, left-aligned, right-aligned and
 * centred), each baseline is y (1 + s / H) on the 1/3000 in grid, s fitted per size between 0.92 and 1.14 px; 10 x 7.5
 * and 13.333 x 7.5 in fit the same s. s = 1 px puts every baseline within 0.16 px. Every unrotated box and table cell
 * with horizontal text moves down by that share of its text area's anchor edge (top, middle or bottom), whatever its
 * alignment. Stacked columns (`wordArtVert`) move down and right by the shares of their text area's top left corner
 * (#942): in its PDF export of synthetic decks (one glyph repeated down columns of Arial, Calibri, Times New Roman and
 * MS Gothic at 10 to 60pt, boxes across a 13.333 x 7.5 in slide), the column offsets grow 1/8000 per pt of x and
 * 1/4500 per pt of y; with the move the 728 glyph starts sit 0.09pt right of ours on average (0.14 without), 459
 * within 0.12pt (298 without).
 * shortcut: the rest is a constant of each glyph, not a grid: in a synthetic deck moving the same columns by 12 phases
 * across one 1/600 in step, each glyph's offset from ours holds within 0.028pt, 0.08pt right on average (974 of 1,512
 * within 0.12pt); no advance (hmtx, 576 or 600 dpi hinted, ink or half the ink) puts more than 78 of 126 glyphs within
 * 0.03pt of a constant of their face and size; model it when a rule fits.
 * It puts each baseline on a 1/600 in grid, 0.12pt (`baselineGridPerInch`): measured against its PDF export of
 * synthetic decks (one line "Hxg" in Arial at 6, 7, 8, 9, 9.5, 10, 12, 14, 16 and 18pt, in text boxes and one-cell
 * tables, margin 0 and default margins, top anchored), the first baseline below the top inset is the single-spaced
 * line box's above rounded to the nearest 0.12pt, all 40 within 0.012pt: 12pt in a box 11.325 -> 11.28, 18pt
 * 16.988 -> 17.04, in a cell 11.669 -> 11.64 and 17.503 -> 17.52. The grid is the page's (on real decks baselines
 * and word starts land on whole 600 dpi px of the page); those boxes sat at 0.2, 1.0, 1.8 and 2.8 in, on the grid,
 * so rounding the page y and rounding the offset below the line top agree there.
 * shortcut: the baseline is rounded below the text block's top (a vertical box's below its line's), on the page's
 * grid only while that top is: box y and insets in 1/600 in (any whole 0.01 in); round the page y when a renderer
 * lays text out from the model's page positions.
 * It rounds every later baseline the same way, each at its exact distance below the box's top, so the pitch averages
 * the exact one and never drifts (#826): measured against its PDF export of synthetic decks (240 boxes: exact 11 to
 * 35pt and x0.8 to x2 spacing at 10, 12 and 18pt, paragraph gaps of 1 to 13pt, Calibri and Times New Roman, boxes 0,
 * 1/3, 1/2 and 2/3 of a step off the grid), each baseline k is round(A + k P) steps, P the exact pitch: exact 31pt
 * is 258, 258, 259, 258 steps apart (258.33), and a baseline on a half step takes the lower one (16.56px, 103.5
 * steps, at 104).
 * A horizontal paragraph keeps its exact baselines and carries the grid (`lineBox.baselineGrid`), and each renderer
 * rounds each line's own baseline from the block's top: 1,334 of 1,600 baselines of those decks within 0.03pt in WASM
 * and PDFKit (967 rounding the first only, worst 0.062pt from 0.162pt), 876 in Chromium (722), which paints
 * baselines on whole device px (1/8 px).
 * It draws each run's glyphs at its size rounded to the nearest 1/600 in, 0.12pt (`glyphSizeGridPerInch`), and lays
 * the text out at the size itself: measured against its PDF export of a synthetic deck (one line of Arial at 6, 7,
 * 8, 9, 9.5, 10, 11, 12, 14 and 16pt, and tables of 9.5 and 10pt cells), 179 of its 186 text objects are drawn at the
 * nearest 0.12pt (7 -> 6.96, 8 -> 8.04, 9.5 -> 9.48, 10 -> 9.96, 11 -> 11.04, 14 -> 14.04, 16 -> 15.96; 9 and 12
 * as they are), while its word starts are the target's layout at the unrounded size, within 0.21pt along 300pt
 * lines. Glyphs 0.2-0.5% smaller move where text extraction splits words and table cells into lines, so drawn at the
 * run's size the PDF's text grouped differently from PowerPoint's. The advance grid's letter-spacing takes the
 * advances at the rounded size (`advanceGridWordSpacing`), so every word still starts and ends where the unrounded
 * layout puts it. The size is drawn on the nearest whole LayoutUnit (9.96pt at 13.28125px, 9.9609pt): FreeType truncates
 * Chromium's size to 1/64 device px, which at 13.28px took 0.002px off each advance the letter-spacing counts on.
 * shortcut: the other 7 objects (the 6pt line, the wrapped second lines of one table row) are drawn 0.024pt larger
 * than the nearest step, a shrunk box's sizes (`fit: "shrink"`) are drawn unrounded, and so is a paragraph that breaks
 * without spaces (Han text, `breaksWithoutSpaces`), whose break markers would take a share of the letter-spacing;
 * model them when a deck shows the difference.
 * It breaks a character a fallback face draws 1em wide on the advance grid but draws it apart from that width. Measured against its PDF export of synthetic decks (Arial with Chinese, #754): in twelve boxes at 8 to 28pt
 * whose widths separate the two models, every break is the grid's (tests/fullWidthFitCases.ts: 1em at 8 and 10pt fits
 * exactly), none the drawn size's. It places the glyphs in 1/600 in steps near the drawn size, pulled back towards the
 * grid by its run fitting, so a line's span lies between the two sums: Microsoft JhengHei's 这 spans 192.36pt over 24
 * steps at 8pt (grid 192, drawn 192.96), 179.39pt over 18 at 10pt (180, 179.28) and 180.24pt over 9 at 20pt (180,
 * 180.36). A face picked again at a line start before another face takes one more 1/600 in per glyph (MS Gothic's 是
 * and kana 20.16pt at 20pt, 16.08pt at 16pt, 10.08pt at 10pt) where the drawn size is off the 1/600 in grid, and none
 * at 12 or 24pt, on a line all in that face, or in Yu Gothic or Malgun Gothic: MS Gothic's glyphs on the in-word rule
 * step their device width rounded up to an even px (`evenFallbackDeviceWidths`), 76 px at 9pt (ppem 75), 84 at 10pt
 * (83), 118 at 14pt (117), 134 at 16pt (133), 168 at 20pt (167), the even ppems as they are; not explained. Neither sum places every glyph within
 * 0.2pt. Measured again (Arial with 这, 한, あ and 是, 8 to 28pt, the first line of 16 in a row): Microsoft JhengHei's and
 * Malgun Gothic's glyphs follow the in-word rule (`inWordDeviceAdvances`) with each glyph ppem px wide, all 180 steps
 * within 0.5 px (600 dpi), the layout 67, and so they are drawn in a box that does not wrap (normalize/text.ts); MS
 * Gothic's keep within about 1 px of the layout at a line start, 149 of 180 on a tighter rule
 * (`fallbackDeviceAdvances`), 130 on the layout, 73 on the in-word rule.
 * Each wrapped line counts its device positions from its own start and ends on the layout, so they move no break
 * (normalize/advanceGrid.ts). Measured on synthetic decks of lines of 5 that start in one face and go on in another
 * (12 sizes, 8 to 24pt): 1,206 of 1,312 glyphs within 0.5 px of PowerPoint's (838 keeping the layout on wrapped lines,
 * 1,010 without even widths), every break PowerPoint's. Only paragraphs all of Han and kana take them so: with
 * punctuation or other text the lines start where line-break rules put them, which the layout knows and the device sums
 * do not, so those keep the layout (normalize/text.ts).
 * shortcut: after Latin text MS Gothic's glyphs still drift up to 1 px either way inside the line (541 of 1,086 glyphs
 * of such lines within 0.5 px, 514 before even widths, each line's last now within 0.5 px); model it when a deck shows
 * what sets that px.
 * It has no line break before an opening bracket that follows a closing one or "%" (`joinsOpeningBracket`, a
 * U+2060 WORD JOINER in the run text), where UAX #14 (Chromium, LibreOffice) has one: measured against its PDF
 * export of a synthetic deck (Arial 10pt, "lorem " then the token in text boxes 0.75-1.15 in wide, margin 0),
 * "word)(word" and "100%(word" go whole to the next line ("lorem | word)(word") where Chromium gave
 * "lorem word) | (word", and a token wider than the line (a 10-letter word, ")(" and a 4-letter word) breaks
 * where the line fills, as the joiner still lets overflow-wrap do. "word)word", "word(word", "word/word",
 * "word,word", "word;word", "word%word", "word+word" and "word&word" never break and "word-word" breaks after the
 * hyphen in both. Only "(" after ")" and "%" was measured; "[" and "{", and "]" and "}" before them, are the same
 * UAX #14 classes (OP, CP/CL).
 * It breaks Han text by the run's `lang`, not by its characters, with the `eaLnBrk="1" latinLnBrk="0"
 * hangingPunct="1"` PptxGenJS writes in `<p:defaultTextStyle>`. Measured against its PDF export of two synthetic
 * decks (tests/eastAsianBreakCases.ts: SimSun 10pt, margin 0, each string in boxes that end the line just before,
 * between and after the two characters of one boundary): 30 strings in zh-CN and in zh-TW, then six strings with no
 * `lang` (PptxGenJS writes en-US), en-US, ja-JP, ko-KR and zh-CN, and the marks, dashes and quotes below in zh-CN.
 * zh-CN and zh-TW break alike, no `lang` and en-US alike, and ja-JP as zh but for which marks hang.
 * In zh and ja, a closing mark that would start the next line stays on its line, past the right edge, unless another
 * one or a dash follows it (`hangingMarks`), drawn at its place outside the box ("这是示例文字内容，" in an 8em box,
 * "他刚才又说「这是示例」" ending "示例」" in a 5em one), where Chromium pulls the character before down with it. In
 * zh: ）》」”，、。：？！；』】〕 and ASCII ),.;:!?]}, before Han, a Latin letter, a digit, "（", a soft break, a run
 * in another size or the paragraph's end; "（第一）。" with "）" one past the edge breaks before "一", and "（甲）——"
 * with "）" one past the edge breaks before "（". In ja: ，。 (a ja "）" one past the edge breaks before "（"). It
 * breaks before "“" and "‘" after Han ("他刚才又说" | "“这是示例”"), between Han and an ASCII quote on either side, also
 * next to Latin text ("我们使用" | "\"Alpha\"" and "大家都说\"" | "样本\"不错"), and between two dashes but never
 * before them ("示例结果如" | "下——全部完" in a 6em box, "示例结果如下—" | "—全部完成"), where UAX #14 (LB19,
 * LB17) has the reverse (`breaksAroundHanPunctuation`: U+200B ZERO WIDTH SPACE and U+2060 WORD JOINER in the run).
 * In en-US, with no `lang` and in ko-KR nothing hangs, and it breaks on either side of full-width punctuation next to
 * Han or more of it: "我们今天讨论示例" | "，然后继续", "参考附件材料（" | "甲）", "老师刚刚讲到“" | "样本问题”",
 * "示例结果如下" | "——全部完成"; between Han and an ASCII quote as in zh. A Han run in Arial with no `lang` breaks so
 * too. It also breaks on either side of CJK punctuation whatever is next to it but white space: digits, Latin letters,
 * ASCII punctuation. Measured against its PDF export of a synthetic deck (tests/eastAsianMixedBreakCases.ts: Arial
 * and Times New Roman, 8 and 10pt, left and justified, Han in a fallback face, each string in boxes that end the line
 * just before, between and after the two characters of one boundary): an opening bracket ends a line before digits
 * or a Latin word ("我们参考了（" | "1999年版）", "参见Alpha「" | "Beta」", "我们参考了（" | "(1)项）"), and a closing mark or
 * stop starts one after them ("我们完成了1999" | "，然后继续", "我们参考了「Alpha" | "」内容", "我们参考了(1)" | "，然后").
 * The quotes “ ” ‘ ’, narrow in a Latin face, do not break from Latin text or digits ("我们参考了" | "“Alpha”内容").
 * In zh-CN and zh-TW none of those breaks (an opening bracket keeps its digits: "我们参考了" | "（1999年版）"), but it
 * breaks before "‘" after Han as before "“" ("我们参考了" | "‘1999’内容"). Otherwise the boxes break as Chromium does: "……" is not left at a line's start, a word of ASCII letters,
 * digits and brackets ("Excel", "123(4)", "100%") is kept whole and breaks from Han on either side, there is no extra
 * space between Han and Latin text, and Latin punctuation in en-US Latin text does not hang.
 * shortcut: ko-KR also breaks inside digits ("今年总共有1" | "28个"), which the target does not; ja is measured for
 * ，。 and "）" only, and the dash in zh only; "、", the ja dash and other marks keep these rules until a deck measures
 * them.
 * It justifies a line by widening its spaces only (`justifiesAtSpaces`): every other character keeps its advance, and a
 * line without a space stays at its start. Measured against its PDF export of a synthetic deck (10pt, no `lang`,
 * 3.33in boxes, justified and left; tests/eastAsianJustify.test.ts): a Han line with no space, with or without
 * full-width punctuation, ends where the left-aligned one does (229.85 against 229.41pt, the 0.12pt size grid's drift),
 * one space on a Han line takes the whole 9.76pt of slack, and on lines of Han, Latin words and spaces, in SimSun,
 * Arial or both, the Han and Latin steps are the left-aligned ones and the spaces share the rest.
 * The spaces a justified paragraph starts with keep their advance, with or without a bullet: in its PDF export of a
 * synthetic deck (Arial 8, 10 and 14pt, 3in and 4in boxes, one or two leading spaces), the first word starts 2.33, 2.81
 * and 4.01pt per space after the text start, about the spaces' own advance, while the line's other spaces widen by
 * several pt.
 * It draws a character the run's face lacks in the first face of one chain that has it, whatever the run's face
 * (`fallbackFaces`): Arial, Cambria Math, Segoe UI Symbol, Yu Gothic, then PMingLiU and SimSun. Measured against its
 * PDF export of a synthetic deck (Arial, Calibri and Times New Roman at 14pt, one character class per line) and each
 * font's cmap, the chain predicts every character: in Arial, U+2010, U+2083, U+21D2, U+2460 and U+2461 are drawn in
 * Cambria Math, U+2713, U+2717, U+2605, U+2606 and U+24B6 in Segoe UI Symbol and U+2189 in Yu Gothic; in Calibri,
 * U+25A0 in Arial (ahead of Cambria Math, which has it too), U+21D2 in Cambria Math and U+2189 in Yu Gothic. Han
 * characters in a Latin run are drawn from East Asian faces that depend on the run's face (`eastAsianFallback`). The
 * run's face is left out of the chain where it is in it. Measured against its PDF export of a synthetic deck (Arial,
 * Arial bold, Calibri and Times New Roman at 14pt, with and without ja-JP, zh-CN, zh-TW and ko-KR `lang`, which changes
 * nothing; every face embedded): in Arial and Calibri a Han, kana, bopomofo, Hangul or full-width character comes from
 * MS Gothic, Yu Gothic, Malgun Gothic, Microsoft JhengHei or Microsoft YaHei, the first that has it, in Times New Roman
 * from Yu Gothic, PMingLiU, SimSun, Malgun Gothic or Microsoft YaHei; bold takes each face's bold where it has one. Such a character
 * keeps the face of the one before it while that face has it: "够是够是" is all Yu Gothic (MS Gothic lacks 够),
 * "这是这是" all Microsoft JhengHei, "够这" Yu Gothic then Microsoft JhengHei, "䶶是" Microsoft YaHei; a space, a Latin
 * letter, a run in another colour or another character ("这 是", "这a是", "↉是") starts over, so 是 is MS Gothic there;
 * a full-width comma does not ("这，是" stays in Microsoft JhengHei). An emoji the face lacks whose default
 * presentation is emoji (⭐ ✅ ❌, 😀, and a flag such as 🇯🇵) is drawn in Segoe UI Emoji (`emojiFace`), at its 1.373em
 * advance, where ✓ ✗ ☆ Ⓐ stay in Segoe UI Symbol. In a second export (#403: "x这是x x够x xあアx x한글x" in ten faces, each embedded), Aptos, Segoe UI,
 * Verdana and Tahoma take Arial's East Asian faces (这是 Microsoft JhengHei, 够 Yu Gothic, あア MS Gothic, 한글 Malgun
 * Gothic), Courier New and Consolas the same but あア from Yu Gothic, Cambria and Georgia Times New Roman's (这是
 * PMingLiU). MS Gothic and Yu Gothic take Arial's, less the run's face (#868): measured against its PDF export of synthetic
 * decks, 这, which both lack, is drawn in Microsoft JhengHei, not in SimSun as Times New Roman's would draw it.
 * Malgun Gothic comes before Microsoft JhengHei in that chain: measured against its PDF export of synthetic decks (20
 * characters chosen by which of the linked faces hold them, in MS Gothic, Yu Gothic, Arial, Calibri and Times New Roman
 * runs, 12 and 18pt, regular and bold), 亏, 毁 and 㐀, which MS Gothic and Yu Gothic lack and Malgun Gothic,
 * Microsoft JhengHei and Microsoft YaHei hold, are drawn in Malgun Gothic in all four sans-serif faces, where 这, 们,
 * 说 and ㄅ, which Malgun Gothic lacks, stay in Microsoft JhengHei, 门 and 尔 in Yu Gothic, ⿰ in Microsoft YaHei and
 * ㄱ 한 in Malgun Gothic. Times New Roman's chain ends in Microsoft YaHei: 〸, which only Microsoft JhengHei and YaHei
 * hold, is drawn in Microsoft YaHei there (in Microsoft JhengHei in Arial).
 * shortcut: Courier New's chain keeps Malgun Gothic last (not measured with such characters). ㉄ (U+3244), which
 * only Yu Gothic among the East Asian faces holds, follows the chain to Segoe UI Symbol unless the run is Yu Gothic
 * (normalize/fallback.ts, #947), and ≮ is Cambria Math's glyph, not < with U+0338 in the run's face: a face that maps a
 * character as written comes before one that maps only its decomposition (docs/HTML_PROFILE.md). Chromium still draws
 * ≮ decomposed in the run's face.
 * The held face goes on into a run of identical options ("这"|"是" both Microsoft JhengHei) and starts over
 * at a change of colour or weight and at a line break. ☺ ™ ↔ ♥ ♠ ‼ are laid out at the advances of the run's
 * face where it has them (Arial, Times New Roman, Courier New) and of Segoe UI Symbol where it lacks them (☺ ♥ ♠ in
 * Calibri), and drawn in the text colour; "2⃣", without U+FE0F, keeps 2 in the face and draws U+20E3 in Segoe UI
 * Symbol, as does "*⃣". A third export (#403: "x☻x x☼x x♀x x♂x x♪x x♣x x♦x x↕x x⏏x x◀x x⬆x x⌨x" and "xa⃝x xa⃞x xa⃠x
 * x2⃣x x#⃣x x*⃣x" at 24pt in Arial, Calibri, Segoe UI and Times New Roman) settles which: a Miscellaneous Symbols
 * character (U+2600-U+26FF) the face lacks is laid out at Segoe UI Symbol's advance (☻ 1.000em, ♀ 0.551, ♣ 0.686 in
 * Calibri and Segoe UI), not at Arial's (1.052, 0.750, 0.656), though Arial is the chain's first with it
 * (`miscSymbolFace`); any other follows the chain: ↕ in Segoe UI at Arial's 0.500em, ⏏ ◀ ⬆ ⌨ in every face at Cambria
 * Math's (0.998, 0.835, 0.586, 1.288em), not Segoe UI Symbol's, and U+25A0 in Calibri at Arial's. An enclosing mark the
 * face lacks is drawn apart from its base in the chain's first that has it: U+20DD and U+20DE in Cambria Math (U+20DD
 * in Calibri's own glyph, which has it), U+20E0 and U+20E3 in Segoe UI Symbol, each at no advance. One the face has
 * is drawn apart from its base too, never composed with it: Segoe UI, whose `ccmp` joins 0-9 and # with U+20E3 into one
 * keycap glyph, draws "2⃣" and "#⃣" as its 2 or # and then its U+20E3 at no advance (2 at 162.50pt, U+20E3 and the next
 * x at 175.46pt), as it does "*⃣".
 * A character followed by U+FE0F is drawn from the run's face when the face has it, ignoring the selector
 * (`selectsFaceText`, #588): in its PDF export of a synthetic deck (28pt Arial, Calibri, Segoe UI and Times New Roman
 * in black and in red text, and 60pt Arial), a keycap "1️⃣ #️⃣ *️⃣ 0️⃣" is an outlined box in the text colour, red in red
 * text, and "☺️ ©️ ™️" are the face's own glyphs in the text colour wherever the face has them (Arial, Times New
 * Roman; © and ™ in Calibri), while "☺️" in Calibri and Segoe UI, which lack ☺, is Segoe UI Emoji's colour glyph. An
 * emoji the face lacks follows its presentation: 😀 ⭐ ✅ ❌ 👍 👍🏽, a ZWJ family and, with U+FE0F, ❤️ ✈️ ☀️ are
 * Segoe UI Emoji's colour glyphs, and "❤ ✈" without U+FE0F monochrome glyphs in the text colour, as both renderers
 * draw them. A flag ("🇫🇷")
 * is drawn as its two regional-indicator letters ("FR"), as both renderers draw it.
 * The selector is written as U+FE0E, which Chromium and pdf-core honour by drawing the text glyph.
 * shortcut: faces other than those measured take the Times New Roman faces; measure another face when a deck needs it.
 * Every keycap with U+FE0F (`0️⃣`-`9️⃣`, `#️⃣`, `*️⃣`) is one glyph of Segoe UI Emoji's in the text colour, whatever the run's
 * face (`keycap`, #606): in its PDF export of a synthetic deck (keycaps between "x"s in Arial, Calibri, Times New
 * Roman and Segoe UI at 12 and 24pt, black and C00000), each is a composite of a square ring and the base, filled in
 * the text colour, laid out 1.375em wide at 24pt (33pt: 1.373em on the 0.125pt grid); its outlines, read from the
 * embedded font, are `KEYCAP`'s. Without U+FE0F a keycap stays text ("2⃣" above).
 * shortcut: the keycap glyph's ascent and descent (Segoe UI Emoji's) are not counted in the line box; count them
 * when a deck shows a line with a keycap taller than its runs' faces.
 * It draws U+2011 NON-BREAKING HYPHEN with the face's U+002D glyph (`nonBreakingHyphen`), even in Times New Roman,
 * which has a U+2011 glyph of its own: in the same export it is glyph 16 in Arial and Times New Roman, the one
 * U+002D maps to, and Calibri's hyphen.
 * It emboldens a face without a bold by filling and stroking each glyph with a 0.0286 em line (`syntheticBoldStrokeEm`,
 * #798): measured against its PDF export of synthetic decks with regular-only East Asian faces (#714), 0.7995pt at
 * 28pt (0.02855 em) and 0.5726pt at 20pt (0.02863 em).
 * shortcut: Chromium keeps its own 1/32 em stroke (0.0016 em wider each side), as CSS cannot set a synthetic bold's
 * stroke; the WASM renderer draws 0.0286. From 16pt it also lays each glyph of MS Gothic and SimSun out one 1/600 in
 * step wider (`syntheticBoldAdvance`, #869): measured against its PDF export of synthetic decks (digits, words of four
 * digits, "Lorem ipsum dolor" and "HiHiHi iiii nnnn", regular then bold, 8 to 36pt), every advance of a bold line, its
 * spaces included, is 0.12pt wider at 16, 18, 20, 24, 28 and 36pt (0.87 to 1.06 steps a glyph over each line) and no
 * wider at 8 to 14pt (under 0.15 steps).
 * Franklin Gothic Medium and Segoe UI Light (no bold, both with `hdmx`) keep a bold line's layout but step each glyph
 * inside a word one 600 dpi px wider than its device width (`syntheticBoldAdvance.inWordFaces`, #869, #699): measured
 * against its PDF export of synthetic decks (both faces at 8 to 24pt, regular then bold), the bold words start within
 * 0.1pt of the regular ones and most in-word steps are 1 px wider (Franklin Gothic Medium at 8pt: 22 of 33, 9 the
 * same, 2 narrower, as the in-word catch-up pulls them back); with the px, 373 of 400 and 371 of 402 in-word positions
 * fall within 0.07pt of PowerPoint's, from 32 and 36 without, and bold four-digit words in centred table cells start
 * and end where PowerPoint's do. Arial Black lays out and draws a bold line as its regular one, stroke aside.
 * shortcut: a bold line of Calibri Light or Gabriola (no bold, no `hdmx`) starts its words 1 to 5pt left of the
 * layout and steps its glyphs up to 1 px narrower, by no rule found; they stay on the layout. Measure a face without
 * `hdmx` at more sizes when a deck shows one. Impact widens by 0.1 to 0.3 of a step a glyph at most sizes and up to a
 * whole step at 12pt and stays unwidened. Other faces without a bold are not measured; the switch between 14 and 16pt
 * for MS Gothic and SimSun is taken at 16. Its italic shear (`syntheticItalicShear`) is under `winVerticalGlyphs` below.
 * It draws a picture's inner shadow (`drawsPictureInnerShadow`), the Format Picture > Shadow > Inner effect, on the
 * side its angle points to with a Gaussian of sigma blurRad / 3 (`PPTX_DEFAULTS.shadow.innerSigmaPerBlur`).
 * It blurs an outer shadow with a Gaussian of sigma blurRad / 3 too (`outerShadowSigmaPerBlur`, #840): in its PDF export
 * of synthetic decks (rectangle, ellipse, rounded rectangle and triangle shapes, a filled text box, an opaque picture
 * and bold text, each with a 60% black shadow, dist 10pt, dir 90, blurRad 4, 8 and 20pt), an erfc fitted to the
 * shadow's edge at 144 dpi gives sigma 0.325 to 0.350 times blurRad on every kind; at blurRad 20pt the export draws
 * the shadow as a coarse bitmap, its steps on that Gaussian.
 * It draws a chart marker's outline (`drawsChartMarkerOutline`), the Format Data Series > Marker > Border.
 * It draws a top-right legend at the chart's right edge in a band above the plot area, which keeps its full width
 * (`topRightLegend`, #536): measured against its PDF export of a synthetic deck (a 4.4 x 4.1in stacked column chart,
 * three entries, 10pt legend, 96 dpi), the first key's top is 16.6px below the chart's top edge and the last key's
 * bottom 70.6px, so with its 8px key the first key's center is 1.55 legend font sizes down and an entry comes every
 * 1.725; the top gridline is 87.6px down (14.6px without the legend), half a value label below the band's end, 0.98
 * legend font sizes under the last key's center.
 * shortcut: fitted on one chart (10pt, three entries, 4.1in tall), assuming its key is 0.6 legend font sizes as in
 * LibreOffice; measure other sizes and entry counts when a deck needs them.
 * Its underlines and strikes are POWERPOINT_DECORATION's (`decoration`).
 * It draws a doughnut's hole `holeSize` percent of its outer diameter (`readsDoughnutHoleSize`), as OOXML defines
 * `<c:holeSize>`: in its PDF export of examples/company-report.ts slide 6, `holeSize: 55`, the hole is 0.55 of the ring.
 * It draws a `fit: "shrink"` box at full size (`shrinksText` off, #963): PptxGenJS writes a bare `<a:normAutofit/>`,
 * and PowerPoint computes its `fontScale` only when the text is edited. In its PDF export of synthetic decks, an
 * overflowing 24pt Arial box (2.5 x 1.5in) and a 16pt one (4.4 x 1.6in) draw the same glyph sizes as without fit, and
 * so does examples/text.ts's 16pt box, its lines 19.2pt apart and overflowing the box.
 * It keeps a `vert` or `vert270` text box's insets on the shape's sides, written or not (`turnsDefaultInsets` off, #690):
 * in its PDF export of synthetic 1.4 x 4.6in boxes (16pt Arial) without `margin`, the lines start 7.5pt from the left
 * and right sides (0.1in) and 3.5pt below the top (0.05in), and vertical table cells anchor as these boxes do.
 * It stacks `wordArtVert` text in columns left to right (`stackedText`, #654), each upright character in a cell
 * 1.166 times its face's winAscent + winDescent at its size, its baseline winDescent above the cell's foot, and each
 * column as wide as the largest part above the baseline plus the largest below of the cells of the runs it holds, its
 * hanging spaces' too, times the line spacing (a 12pt run's
 * columns before a 28pt run's 18.6pt, the keycap's, and 36.5pt, its trailing space the 28pt run's; 15.63pt for 12pt
 * columns after a 28pt one, against 18.6, 36.5 and 15.63 modelled); words wrap to
 * the next column, `align` places a column along the box and `valign` the columns across it (`wordArtVertRtl`: right to
 * left). In its PDF export of synthetic boxes (4.6in tall, default insets) characters step 1.303 to 1.306em in Arial
 * (15.64pt at 12pt, 23.50pt at 18pt, 36.40pt at 27.96pt), 1.418 to 1.424em in Calibri and 1.287 to 1.292em in Times New
 * Roman, 1.168, 1.164 and 1.165 times their win heights (1.117, 1.221, 1.107em), and East Asian characters drawn in a
 * 1em-tall fallback face step 1.164 to 1.167em; 27.50pt at 18pt Arial with `charSpacing: 4`. The first baseline sits the
 * cell less winDescent below the top inset (19.70pt at 18pt Arial against 19.65 modelled, 20.78 against 20.80 in
 * Calibri, 19.34 against 19.36 in Times New Roman). Columns step 23.5pt at 18pt Arial (35.28pt with
 * `lineSpacingMultiple: 1.5`, 30pt with `lineSpacing: 30`), and a paragraph's last column is as wide as its runs and its
 * mark (the theme face, Calibri, at the last run's size) reach, so the step into and out of it is half the two widths
 * (24.59, 24.47 and 24.62pt at 18pt Arial against 24.55 modelled, 24.35 to 24.50 in Times New Roman against 24.45);
 * glyphs stay centred across it. A character's underline runs down its column from the cell top of its run's first
 * character there to the cell foot of its last that is not a space, on the column's left, its band the face's below a
 * baseline 1.166 times the largest winDescent part from the column's left side (bands 1.08 to 2.40pt from the left at
 * 18pt Arial against 1.22 to 2.54 modelled, 3.84 to 5.64pt at 28pt Calibri, 1.2 to 1.8pt at 12pt Times New Roman, both
 * directions), in the band of the column's largest run (a 12pt run before or after a 28pt one, or between two, is
 * underlined 2.04pt thick at x 30.48pt with the 28pt run, where 12pt alone is 0.84pt, #761); its strike goes across each
 * character's horizontal advance at the character's baseline, spaces too, in its own run's band (0.60pt at 12pt and
 * 1.44pt at 28pt in one column).
 * It does not autofit stacked columns (`autofits` off): a `fit: "shrink"` box (a bare `<a:normAutofit/>`) and a
 * `fit: "resize"` box (`<a:spAutoFit/>`, which no target grows, #971) draw them as one without fit, at its stored size, the columns wrapping at its
 * height and overflowing it across (in its PDF export of a synthetic deck, 267 glyphs of 18pt Arial and Calibri boxes,
 * 0.3 to 4.4in tall, valign, align and `wordArtVertRtl`, land within 0.01pt of the same boxes without fit, #715).
 * Columns wider than the box overflow it from the anchor: 3 columns of 18pt Arial (72.6pt) in a 1in box with default
 * insets (57.6pt) start 7.4pt left of the inset centred and 14.9pt left anchored at the bottom.
 * A box whose text holds U+FE0F or U+20E3, and a box that takes its slot later, is stacked by glyph ink instead
 * (`stackedText.ink`, STACKED_INK, #740): each character its face's room above, its ink and the room below, a keycap's
 * emoji and its U+20E3 a glyph each, in columns as wide as the emoji's cell where it is: the emoji's part above and the
 * mark's part below where they meet (28.2pt at 18pt Arial, 28.3 modelled, #746).
 * A character steps the cell of the face it is drawn in, a fallback face's for one the run's face lacks: 12 Japanese
 * characters in an 18pt Arial or Calibri run step MS Gothic's 21.0pt cells (#712), and a run of another size or face
 * than the box's first puts its baselines its own cell less winDescent below its cells' tops (a 28pt run after a 12pt
 * one: its first baseline 55.7pt down the column, 55.7 modelled).
 * The factor is one for every face (#757): in its PDF export of a synthetic deck (one column of Latin letters in
 * Arial, Calibri, Times New Roman, Georgia, Verdana, Tahoma, Segoe UI, Cambria, Courier New and Consolas at 10, 12, 14,
 * 18, 24, 28 and 36pt), the mean step is 1.1641 to 1.1681 times the win height, with no face apart (face means 1.1642
 * to 1.1665; Times New Roman 1.1651 to 1.1654 and Courier New 1.1654 to 1.1655 at every size), and 1.166 steps the 70
 * columns 0.008% long on average (0.1pt over 30 steps), where 1.1655 steps them 0.035% short. The spread is the in-word drift of each glyph's position (#699), up to 0.45pt from one step to the next in
 * 36pt Calibri, not the face: Arial alone gives 1.1650 to 1.1681.
 * Yu Gothic, the East Asian face of Times New Roman and the other faces it does not link, has a cell of its own,
 * 1.758em (`faceCellEm`), not 1.166 times its win height (1.287em, a 1.500em cell), nor its typo height with line gap
 * times 1.166 (1.748em): in the same export Japanese in Times New Roman steps 21.08pt at 12pt, 31.64pt at 18pt and
 * 49.22pt at 28pt (1.757, 1.758 and 1.758em), the same in Georgia, Cambria and Courier New at 18pt, its first baseline
 * 26.16pt below the top inset at 18pt (the cell less winDescent, 26.20 modelled) and its columns 49.2pt apart at 28pt.
 * shortcut: Yu Gothic's 1.758em fits no metric of the face; measure another face that misses the factor when a deck
 * shows one.
 * The last column is as wide as the larger of its last run's cell and the mark's (`centresMark`, #785), the mark's
 * centred on the run's, not their largest parts above and below the baseline added: in the same export the column of
 * every face but Segoe UI, whose cell is the larger, is the Calibri mark's (1.166 x 1.2207em) at every size (Verdana at
 * 28pt 40.07pt wide, 40.05 modelled, 41.64 with the parts added; Tahoma 36pt 51.30 against 51.39, 53.38 added; Courier
 * New 36pt 51.33 against 51.39, 52.74 added), and Segoe UI's is its own (43.64pt at 28pt, 43.62 modelled). Over the 70
 * columns the width is 0.22pt off PowerPoint's (root mean square), against 0.62pt with the parts added.
 * Its underline hangs from neither cell's baseline but from the left side of the advance of the column's widest
 * underlined character, in that run's band (#769, docs/HTML_PROFILE.md): in another synthetic export of Arial at 12
 * to 40pt, with a 28pt run before 12, 16, 20 or 27pt ones and Times New Roman, Verdana, Courier New and Georgia at 28pt,
 * every band's right side lies the face's `post` underlinePosition left of that side (2.97pt at 28pt Arial, 3.00 to
 * 3.10 measured; 6.52pt in Courier New, 6.53 measured) and is as thick as that run's (28pt then 20pt draws 1.44pt, the
 * 20pt run's `m` being the widest), the bands of all 60 boxes within 0.28pt of PowerPoint's, against up to 8pt with the
 * column's largest baseline and run.
 *
 * With exact spacing (`exactOverflow`) a wrapped paragraph's columns before its last hold no mark: in the same export
 * 18pt Arial at 40pt sits 18.90pt from the box's left in its first column, 1.1pt left of the last column's place (the
 * Calibri mark's 25.6pt natural width against Arial's 23.4pt), and wrapped 12, 18 and 28pt Arial at spacings of 12 to
 * 50pt sit 0.7 to 4.8pt left of it, within 0.1pt of the runs' own width, in both directions (#779).
 *
 * It places the glyphs of an `eaVert` or `mongolianVert` box with East Asian text by their faces' win metrics
 * (`winVerticalGlyphs`, #714): measured against its PDF export of synthetic decks (Calibri and Arial at 18, 28 and
 * 40pt, mixed with Chinese in Microsoft JhengHei and Japanese in MS Gothic, lines 1.2em apart), a turned Latin
 * glyph's baseline lies (winAscent - winDescent) / 2 left of the line's middle (Calibri 26.26pt from the line's right
 * at 28pt, 26.38 modelled; Arial 26.45, 26.52 modelled), where Chromium's central baseline puts Calibri's by its hhea
 * pair 2.5pt further right. An upright glyph's win height starts at the over edge of the em box centred on the line,
 * so MS Gothic (win height 1em) is centred on the line and Microsoft JhengHei (1.33em) 4.7pt further left at 28pt
 * (35.40pt from the right to its advance's left edge, 35.42 modelled; 22.67 and 22.77 at 18pt, 50.42 and 50.60 at
 * 40pt), and its baseline lies winAscent below its pen along the line (Microsoft JhengHei 30.16pt, 30.12 modelled),
 * where Chromium puts it its vhea ascender below (24.7pt). That em box's middle is the line's whatever the face's
 * vertical metrics (#942): in the same export of 16 East Asian faces at 12 to 48pt, an upright glyph's pen lies
 * (winAscent + winDescent) / 2 left of one point for MS Gothic, Yu Gothic, Malgun Gothic, Gulim, Microsoft JhengHei,
 * Microsoft JhengHei UI, PMingLiU, MingLiU, SimSun and Microsoft YaHei, within 0.011em, where Malgun Gothic's vhea
 * pair, centred on its baseline, put it 0.43em left (10.3pt at 24pt).
 * shortcut: MS Mincho, Batang and SimHei lie 0.14em, DengXian 0.24, Yu Mincho 0.30 and Meiryo 0.44em right of that
 * point, glyphs and bands alike, by a rule not found from their win metrics; find it when a deck uses them in `eaVert`.
 * Their decorations follow the same win baselines (`NormalizedTextRun.verticalShift.decorationX`), measured in the same
 * export (Calibri 24 and Arial 20, underline, double, heavy, strike and double strike on Han, kana and Latin): a strike
 * is the drawing face's OS/2 band about its own win baseline (24pt Microsoft JhengHei 1.20pt thick from 3.05pt right of
 * the Calibri baseline, 1.20 from 3.14 modelled; MS Gothic 1.20 from 4.49, 1.22 from 4.55; Calibri 1.56 from 4.37, 1.57
 * from 4.43), and a line's underline is the run's own band about the lowest win baseline of its underlined runs, one
 * band across their faces (24pt Calibri over Microsoft JhengHei, Calibri and MS Gothic: 1.56pt from 4.46pt left of the
 * Calibri baseline, 1.57 from 4.38 modelled; 20pt Arial over Microsoft JhengHei alone 1.44 from 3.46pt left of where
 * an Arial baseline would lie, 1.46 from 3.40), from
 * where the run's glyphs start along the line before their move down it. The lowest baseline is the line's, not the
 * paragraph's: a wrapped paragraph opening with Han (40pt Calibri) underlines its Latin-only lines on Calibri's baseline,
 * 2.69pt right of the paragraph's lowest, and a line of an MS Gothic character and Latin on MS Gothic's, 2.09pt right;
 * the renderers take it per laid-out line (#797). Its synthetic italic shears by 1/3
 * (`syntheticItalicShear`: `1 0 0.3333 1` text matrices for 28pt Microsoft JhengHei and MS Gothic in horizontal boxes),
 * an upright glyph along the line about its advance's left edge (`1 -0.3333 0 1`, the glyph's origin in place).
 * shortcut: each run's baseline is that of the face of its first character, where PowerPoint takes the faces that draw
 * the line's underlined glyphs; a fallback glyph inside a run keeps its run's. A face a line start picks again places
 * its glyphs by its own win metrics (`NormalizedLineStartFaces` shift, #825).
 * A spaced line of such a box (`spacedVerticalLine`, #822), measured against its PDF export of synthetic decks (Arial,
 * Calibri, regular and bold, at 12, 24 and 40pt, exact 12 to 72pt and 80 to 200%, wrapped and single, top, middle and
 * bottom anchors, Microsoft JhengHei and MS Gothic), puts the single line's 1.2em box three quarters of the room the
 * spacing adds past the over edge (a negative room when the line is shorter than single), but against the under edge
 * while the line is taller than single and at most twice it (below): 24pt at exact 48pt draws its glyphs 9.5pt left of the line's
 * middle (Arial baseline 41.86pt from the box's right, 41.94 modelled; 12pt at exact 72 54.58, 54.53 modelled; 40pt at
 * 200% 85.70, 85.88 modelled). `mongolianVert` moves the same distance the other way.
 * A second deck (Arial and Times New Roman at 12, 24 and 40pt, single, exact 0.8 to 4em and 80 to 200%, a line of
 * Latin alone, one with Han, underlined) puts the switch at twice the single line: 2em and 200% (2.4em) lines lie
 * against the under edge, 2.42em lines three quarters of the room past the over edge (24pt at exact 58pt: 44.55pt
 * from the box's right, 44.62 modelled, 51.92 before). A `mongolianVert` box steps each line on by the single
 * line plus the over room instead of its height (24pt at exact 96pt: the second line's baseline 79.20pt past the
 * first's, 79.20 modelled, 96.00 before; 19pt: 21.48, 21.45 modelled). A line of Latin alone, in either direction and
 * single-spaced too, puts its baseline where a line with East Asian text puts its Latin runs' (#867; 24pt Arial single
 * in eaVert: 22.66pt from the box's right, 22.72 modelled, 23.28 before). Over the deck's 328 lines, 98% start within
 * 0.2pt of PowerPoint's (43% before), all within 0.23pt (19.70pt before).
 * shortcut: the lines of one wrapped paragraph share its run's shift, so a wrapped `mongolianVert` paragraph steps its
 * own lines by its height; measure one when a deck wraps such a paragraph.
 */
export const POWERPOINT: RenderingTargetProfile = Object.freeze({
    readsKern: true,
    contentRowSlackMm: 0,
    addsParagraphSpacing: true,
    turnsDefaultInsets: false,
    shrinksText: false,
    stackedText: { kind: "columns" as const, fontHeightScale: 1.166, faceCellEm: STACKED_FACE_CELL_EM, autofits: false, ink: STACKED_INK, spaceAfterLeft: true, exactOverflow: 0.25, centresMark: true },
    winVerticalGlyphs: true,
    spacedVerticalLine: { share: 0.75, underUpToEm: 2.4 },
    spacedLineBaseline: 0.75,
    fontLineBaseline: true,
    emptyNumberedParagraph: "skipped",
    lineFeedParagraph: "paragraph",
    spacingWholePoints: true,
    percentSpacingEm: PPTX_DEFAULTS.text.singleLineEm,
    escapementSizeRatio: 2 / 3,
    escapementGrowsLine: false,
    fullSizeMark: true,
    advanceGridPt: PPTX_DEFAULTS.units.pointsPerInch / ADVANCE_GRID_PER_INCH,
    kernGridPt: PPTX_DEFAULTS.units.pointsPerInch / KERN_GRID_PER_INCH,
    glyphSizeGridPerInch: PAGE_GRID_PER_INCH,
    inWordDeviceAdvances: IN_WORD_DEVICE_ADVANCES,
    fallbackDeviceAdvances: { "ms gothic": MS_GOTHIC_DEVICE_ADVANCES },
    evenFallbackDeviceWidths: ["ms gothic"],
    baselineGridPerInch: PAGE_GRID_PER_INCH,
    wrapWidthGridPt: PPTX_DEFAULTS.units.pointsPerInch / ADVANCE_GRID_PER_INCH,
    textStretchInches: 1 / PAGE_GRID_PER_INCH,
    pageGrid: PAGE_GRID,
    joinsOpeningBracket: true,
    hangingMarks: HANGING_MARKS,
    breaksAroundHanPunctuation: true,
    justifiesAtSpaces: true,
    syntheticBoldStrokeEm: 0.0286,
    syntheticBoldAdvance: { faces: new Set(["ms gothic", "simsun"]), inWordFaces: new Set(["franklin gothic medium", "segoe ui light"]), fromPt: 16, devicePx: 1, dotsPerInch: PAGE_GRID_PER_INCH },
    syntheticItalicShear: 1 / 3,
    fallbackFaces: FALLBACK_FACES,
    eastAsianFallback: EAST_ASIAN_FALLBACK,
    // Measured against its PDF export of a synthetic deck (Arial 20pt, "这是这是这是这是这是这是" five to a line): each
    // wrapped line starts over as after a space, the second's 是 in MS Gothic, the rest of that line in Microsoft JhengHei.
    picksFallbackAtLineStart: true,
    emojiFace: EMOJI_FACE,
    miscSymbolFace: MISC_SYMBOL_FACE,
    selectsFaceText: true,
    genericFallback: undefined,
    nonBreakingHyphen: "hyphen-minus",
    keycap: KEYCAP,
    drawsPictureInnerShadow: true,
    outerShadowSigmaPerBlur: 1 / 3,
    drawsChartMarkerOutline: true,
    decoration: POWERPOINT_DECORATION,
    highlightBand: HIGHLIGHT_BAND,
    readsDoughnutHoleSize: true,
    // PowerPoint's PDF export of a synthetic deck (an area chart, Lorem [3, 5, 4, 7] then Ipsum [5, 2, 6, 4]) draws the
    // last series in front: Ipsum covers Lorem, which shows only above Ipsum's line (#533).
    firstAreaSeriesInFront: false,
    // PowerPoint's PDF export of a synthetic deck (#507) fills each outline-only point with the automatic accent1, as
    // LibreOffice does.
    chartPointKeepsSeriesFill: false,
    // PowerPoint's PDF export of a synthetic deck (#546: a single-series bar3D chart, each `<c:dPt>` an outline in its
    // chartColors entry, and a bar chart with `lineSize: 0`, each `<a:ln><a:noFill/>`, both `<c:varyColors val="0"/>`)
    // lists Q1 to Q4 in the legend, each keyed in its point's color, where LibreOffice lists the series. Its export of
    // single-series column and horizontal bar charts with four chartColors (each `<c:dPt>` filled in its entry) lists
    // Q1 to Q4 in those fills too; a combo chart's single-series bar type, the same `<c:dPt>`s, keeps the series entry
    // (#552).
    chartLegendListsPoints: true,
    topRightLegend: { kind: "above" as const, firstKeyCenterEm: 1.55, pitchEm: 1.725, bandBelowEm: 0.98 },
    // PowerPoint's PDF export of 73 synthetic bar3D charts with an automatic scale (#589, #620, #643: one to three
    // series, clustered and standard, 3 to 6in wide, 2 to 6in tall) steps them by the padded scale below with no
    // padding, as many steps as leave room for every label: (steps + 1) x 1.06 label heights within the axis it draws
    // (bar3DBox). That matches 71 of the 73 (was 59), and 68 of 69 on PowerPoint's own axis lengths, where counting
    // steps instead of labels matches 66 at best. The misses: three series of 3, 5, 4, 7 on a 6 x 3in standard chart
    // run 0..10 by 5 where five labels fit, and on 6 x 2.4in 0..10 by 10 where three do.
    // A single-series standard chart (PptxGenJS's default grouping) steps by the same room on its flatter box
    // (bar3DBox.singleSeriesHeightRatio): 31 of 32 synthetic charts match (#643), the chartBar3DAxis fixture's 0..10 by 5
    // among them, where the standard shape gave 11; eight names at 45° on 4.5 x 2.4in take 0..10 by 10, PowerPoint by 5.
    bar3DLabelHeightsPerStep: 1.06,
    bar3DStepRounding: -1,
    // PowerPoint's PDF export of 200 synthetic chart axes (#589, #616, #619: column, bar, line, area, scatter, bubble and
    // secondary value axes, 8 to 18pt Arial, 1.3 to 8in) and the 78 measured earlier (#527, #565, #602) takes one step
    // when it has room for it: 1.22 label heights a step along a vertical axis, counted between the rounded bounds (1.15
    // to 1.22 keep within 1 of the best). The length is the one PowerPoint lays out (#620): a column chart's plot is its
    // frame less 13.9pt and 2.14 category label sizes, whatever its height (10pt labels: 34.7pt, 7pt 29.5, 14pt 43.4,
    // 20pt 57). With it 199 of the 201 axes match (R28 0..20 by 10 on 1.3in), and 11 of 12 short column charts (1.1 to
    // 2.4in): 0, 8, 20, 14 runs 0..40 by 20 at 1.1in there and 0..30 by 10 here.
    // A horizontal bar's axis runs 11pt and half its last label in from the right edge, and as far plus half its first
    // label from the left, or 15.2pt past the category names (6.6pt before them, 8.6pt after) when they are wider: 40
    // axes on 1.1 to 12.5in wide bars (#620), 0..20 on 1.5 to 2in 0..40 by 20 and on 2.2in 0..30 by 10, 0..77 on 1.5 to
    // 2.4in 0..100 by 50 and on 1.1 to 1.4in 0..100 by 100. On that length all 40 take the largest step that leaves
    // `length / 3.58 label heights + 0.5` steps between the rounded bounds; 3.56 to 3.59 fit. Across 76 horizontal
    // axes (#598: 8 to 18pt, 1.1 to 12.5in) that keeps 71; no other room or rounding keeps more.
    // shortcut: at 12 and 18pt PowerPoint needs about 3.8 label heights a step where 10pt needs at most 3.6, so 5
    // axes there take a step one size too small (by 1 where it steps by 2); its laid-out length fits 6.6pt + 0.86 label
    // sizes before the names, which changes none of them. Fit a size-dependent room when a deck needs it (#598).
    // 28 more bars (#717: 12, 14 and 18pt; one-letter, thousands and long names; 2.9 to 10in, each side of the 4- and
    // 8-step bounds) keep 21 here: PowerPoint's own spans give 3.82 label heights a step + 0.7, but on this length that
    // keeps 99 of 111 axes, as these values do, and the best room (3.82 + 0.6) 101, still missing six long-name bars
    // that step finer there: their thresholds lie within 1pt of the length, so no room separates them.
    // It never takes more than 11 steps: ranges of 12 to 15 step by 2 on a 228pt column axis at 8pt and on 12.5in
    // bars, where steps of 1 have room; a range of 11 steps by 1 (#598).
    valueAxisStepRoom: {
        vertical: { label: "height" as const, perStep: 1.18, rounding: 0, length: { kind: "band" as const, pt: pt(13.9), em: 2.14 } },
        horizontal: { label: "height" as const, perStep: 3.58, rounding: 0.5, length: { kind: "laidOut" as const, edgePt: pt(11), namesPt: pt(15.2) } },
        maxIncrements: 11,
    },
    // The same 277 axes follow Excel's automatic scale: a minimum under 5/6 of the maximum (or its mirror below 0)
    // drops to 0 (6..10 0..12 by 2, 83..100 0..120 by 20); else a value axis moves it half the range toward 0 with no
    // padding (83.4..100 75..105 by 5, 950..1000 920..1010 by 10), while scatter and bubble axes keep it (950..1000
    // 940..1010 by 10, 95..100 94..102 by 2). Each automatic bound that is not 0 then moves 5% of the range out (0..10
    // 0..12 by 2, 0..9.5 0..10 by 1), in at most 10 steps of 1, 2 or 5 (0..19 0..20 by 2, 0..19.1 0..25 by 5). A bubble
    // chart pads by 15% instead, a bound of its data at 0 too, and keeps a minimum that would pad below 0 (x 0..100
    // -20..120 by 20, y 3..8 0..10 by 1, 95..100 94..102 by 2, x 0.4..3.6 from -2): across 0 that matches 45 bubble
    // axes (#620; y -8..7 -12..10 by 2, -80..70 -120..100 by 20, -15..2 -20..5 by 5), where 1/8 widening and 5% padding
    // took a step too many. A bar3D does not pad. 277 of the 278 earlier axes match on PowerPoint's lengths.
    // A scatter or bubble chart's y axis counts its steps over the padded range, not between the rounded bounds (#643):
    // on 2.1in charts, whose room is 8.8 steps, scatter y 3..8 (padded 0..8.4) is 0..9 by 1 on all 20 charts (2.2 to 6in
    // wide), bubble y 3..8 (0..9.2) 0..10 by 2, and bubble y 3..7 0..9 by 1, 10..14 0..18 by 2 and 0.3..0.7 0..0.9 by
    // 0.1 on 2.1 to 4.5in charts, where counting the 9 rounded steps took 0..10 by 2, 0..20 by 5 and 0..1 by 0.2 at 2.1in.
    automaticScale: {
        kind: "padded" as const,
        ratio: 0.05,
        bar3DRatio: 0,
        maxSteps: 10,
        bubbleRoom: 0.15,
        count: { vertical: "bounds" as const, horizontal: "bounds" as const, scatterValue: "range" as const },
    },
    // The same export draws a bubble chart's y axis at x 0.5, 1.5, 2.5 and 19.5 for catAxisCrossesAt 1, 2, 3 and 20, a
    // scatter chart's at 1, 2 and 3, and a bubble's x axis at y 50 for valAxisCrossesAt 50 (#591).
    bubbleCategoryCrossingShift: -0.5,
    // The same export prints "Lorem" at the depth axis of both single-series charts, where LibreOffice prints none.
    // shortcut: a stacked bar3D's depth label is not measured on PowerPoint and keeps LibreOffice's none (#541).
    bar3DNamesSingleSeries: true,
    // Its PDF export of synthetic clustered bar3D charts (`barGrouping: "clustered"`, one and two series, 3 to 6in, #643)
    // stands the two series side by side in each category, touching, on a floor one row deep, and names no series at the
    // depth axis, one series or two; a standard chart gives each series a row and names it.
    bar3DClusteredSideBySide: true,
    // Its export of the same decks draws the box as the plot area's shape: as tall over its category axis as the plot area over its width, 0.771 of
    // that on a standard chart, the plot area the frame less 23.2pt and 1.72 value-label sizes on the left, 28.5pt on
    // the right and 15pt and 0.84 category-label sizes in all above and below the text bands, the depth one row per
    // series (one on a clustered chart), scaled to fit. On those insets our value axis is within 4.5pt of PowerPoint's
    // on all 124 axes whose scale matches (1.3pt RMS), where a box that fills the plot area was 38pt RMS off.
    // Its export of 32 synthetic single-series standard charts over text categories (#643: Q1..Q4 on 3.2in, 1.6 to 3.6in
    // tall, 12pt, theme face and Arial, legend below; six and eight names on 2.2 to 5 x 2.4in, 10pt Arial) draws a
    // flatter box: 0.45 of the plot area's shape. On it our value axis is within 0.9 to 1.11 of PowerPoint's on the
    // 3.2in charts (0.45 to 0.75 with 0.771), and 31 of 32 take PowerPoint's step; 0.44 and 0.46 miss three and two
    // more. Its text category labels are still fitted on the standard shape's front edge (categoryAxisAutomaticLabels).
    // shortcut: a stacked chart's shape and a data table's band are not measured: a stacked box takes the clustered
    // shape and the table LibreOffice's band; a single-series date axis keeps 0.771, on which its floor labels were
    // fitted (#719; 0.45 there loses 10 of 52 step and angle matches); measure them when a deck draws one.
    bar3DBox: { kind: "plotShape" as const, standardHeightRatio: 0.771, singleSeriesHeightRatio: 0.45, left: pt(23.2), leftEm: 1.72, right: pt(28.5), vertical: pt(15), verticalEm: 0.84 },
    // Its PDF export of a bubble chart with showValue (y 3, 6, 4, 8, sizes 4, 9, 6, 12) prints 3, 6, 4 and 8, and with
    // showSerName "Lorem, 3": the y value, as ECMA-376 21.2.2.189 `showVal` says (`showBubbleSize` is written 0, #565).
    bubbleValueLabelShowsSize: false,
    // Its PDF export of the chartOptionLabels fixture slide (PptxGenJS 4.0.1, area chart with showSerName and
    // showValue) prints "Lorem, 5" (#568).
    dataLabelFieldSeparator: ", ",
    // Its PDF export numbers a radar with data up to 7 0..8 by 2 (the chartOptionAxes fixture slide, #568), up to 23
    // 0..25 by 5 and up to 130 0..140 by 20 (4.4 x 4.1in, #565): a 2D axis's scale, with room above the data, in at
    // most 7 steps (0..8 by 1 is refused, 0..140 by 20 kept); LibreOffice's 3D rounding would give 0..7 by 1.
    // shortcut: every measured radar is about 4in; measure a larger one when a deck steps differently.
    radarScale: { kind: "linear" as const, maxIncrements: 7 },
    // Its PDF export of bar and line combos fills a line type's markers in the color PptxGenJS writes in
    // `<c:marker><c:spPr>`, `chartColors[index of the series in the chart]` (9BBB59 for the third series, Dolor), and
    // outlines them in the line's own C0504D; a line chart alone writes both in the line's color (#604).
    readsComboMarkerFill: true,
    // Its PDF export of pie, doughnut, radar and bar3D charts with `plotArea: { fill, border }` (and a pie with the
    // deprecated `fill` and `border`) fills and frames the plot area: the pie's and doughnut's square, a box about the
    // radar and its spoke names, a box about the bar3D walls and axis labels (#565).
    drawsPlotAreaOnEveryType: true,
    // Its PDF export of bar3D charts draws the value axis line along the side wall's front edge with its tick marks: a
    // red 3pt line with cross major and outside minor ticks for `valAxisLineColor`, `valAxisLineSize: 3`,
    // `valAxisMajorTickMark: "cross"`, `valAxisMinorTickMark: "out"`, none for `valAxisLineShow: false` and
    // `valAxisMajorTickMark: "none"` (#565).
    drawsBar3DValueAxisLine: true,
    // Its PDF export draws the category tick marks below the floor's front edge: outside major ticks between the
    // categories of a text axis (D01), and on a date axis at each labelled slot with outside minor ticks at each
    // month for catAxisMajorUnit 2 and catAxisMinorUnit 1 months (B05, B07, #631).
    drawsBar3DCategoryTicks: true,
    // Its PDF export of synthetic bar3D charts (3, 5, 4, 7, 3 to 6in wide, one to three series, #643) draws a short
    // horizontal tick out from the floor's side edge at each series slot's edge: three for two series, two for one.
    drawsBar3DSeriesTicks: true,
    // Its PDF export of a scatter and a bubble chart with `showDataTable` draws no table, as on a pie (#592).
    drawsScatterDataTable: false,
    // Its PDF export of synthetic scatter and bubble charts scales the x axis as a horizontal value axis, by the room
    // and padded scale above (#616): 95..100 94..102 by 2, 0..100 0..150 by 50 and 1..5 0..6 by 2 on 4.4in charts,
    // 1..5 0..6 by 1 and 10..40 0..45 by 5 on 8.8in ones; 40 x axes measured, all match with 4.15 label heights a step
    // along the plot's width before its labels, counted over the padded range. Across 280 scatter and bubble axes
    // (#643, 2 to 8.8in) that keeps 276.
    // shortcut: that width is 11pt longer than PowerPoint's laid-out axis on a 3.1in bubble chart, so x 0.4..3.6 steps
    // by 1 (-1..5) where PowerPoint steps by 2 (-2..6, X04 in #631); the horizontal bar's laid-out length (edgePt) with
    // any room from 3.4 to 4.15 keeps at most 275, so the 4 misses stay until a deck shows the rule (#643).
    scatterXAxisScale: { kind: "valueAxis" as const, room: { label: "height" as const, perStep: 4.15, rounding: 0 }, count: "range" as const },
    // PowerPoint's PDF export of a synthetic deck (#558: a 4.4 x 4.1in pie, 40/25/20/15, 12pt Arial values, no
    // dataLabelPosition) puts each label 162 to 168px from the center of a 182px ring, as LibreOffice's bestFit rule
    // gives (PPTX_DEFAULTS.chart.pieLabel.bestFitRimRatio: 166, 167, 165 and 168px), and keeps "Lorem" / "40%" of an
    // outEnd label on two lines where LibreOffice wraps it.
    pieUnsetLabelPosition: "bestFit",
    outsidePieLabelWidth: undefined,
    // The same export of a combo of stacked bars A, B and areas R, S (#538) lists A, B, R, S, and puts Q1 on the value
    // axis (`<c:crossBetween val="midCat"/>`), its bars cut at the plot area's edges, as in a line and area combo.
    comboLegendListsAreasFirst: false,
    // Its PDF export of bar and line combos whose bar type has barDir `bar` (#696; bars [3, 5, 4, 7] and [2, 4, 6, 3], a
    // line [4, 8, 7, 9], value axis 0..10) draws horizontal bars and the line as on a column chart: its markers at x
    // 241, 440, 640 and 838px (each category's middle across a 795px plot, 150 dpi), y at 55px per unit up from 0.
    // The bar type's barDir rules whatever the chart's says (the axes PptxGenJS writes from it). With the line on both
    // secondary axes (#703, B5 and B6, 6 x 4.5in) it runs across the secondary categories, labelled in a row under the
    // plot (y 309pt, its ticks at the category bounds) over the primary 0..8 (y 332pt, their line moved down with them),
    // and up a 0..10 axis at the plot's right edge, gridlines across; its labels stand right of it (x 448pt) for
    // `nextTo`, and for `low` (PptxGenJS's default under the chart's barDir `bar`) left of the category names (right
    // edge 56pt, names from 68pt). Markers at each category's middle across, at their values up that axis.
    horizontalComboLinesAcross: true,
    barComboKeepsCategoriesBetweenTicks: false,
    // PowerPoint's PDF export of synthetic PptxGenJS 4.0.1 decks (6 x 4.4in charts, Arial; #586):
    // A column chart with eight categories A..H and `catAxisLabelFrequency: 2` labels A, C, E and G only (#566).
    readsCategoryLabelSkip: true,
    // Its PDF export of synthetic radar charts over monthly date serials with `catLabelFormatCode` (#593): R05
    // (`catAxisMajorUnit: 2` months) names every other spoke, and R06 (catAxisMinVal..catAxisMaxVal over four months)
    // draws about a hundred unnamed spokes, one a day, which PdfLapas does not draw.
    radarReadsDateAxisScale: true,
    // Its PDF export of synthetic line, column and bar3D charts over six serials from 45,292 (#643, catLabelFormatCode
    // "0", "#,##0" and "General") labels gapped ones (45,292, 45,294, 45,299, 45,310 ...) a category each, evenly
    // spaced, with `catAxisBaseTimeUnit: "days"` too, and every other one (45,292, 45,299, 45,320) for `catAxisMajorUnit: 2`.
    numberSerialsOnTimeLine: false,
    // Its export of an eight-month column chart with `catAxisMinorUnit: 1` and no catAxisMinorTimeUnit (M03) ticks
    // monthly, as with `months` (#593).
    dateAxisMinorTimeUnit: "baseUnit" as const,
    // PowerPoint's PDF export of 56 synthetic column and line charts of text categories (#643: 6 to 48 categories of
    // Lorem n, Lorem ipsum n and Lorem ipsum dolor n, 2 to 8in wide, 10pt Arial) lays them out on the date axes' plot
    // below (the chart's width less 17.5pt and 1.97 label sizes). Its labels stay level, wrapped at spaces, where each
    // one's widest word fits a category (Lorem / ipsum / dolor 1 on 31.9pt); else it labels every kth category for the
    // least k whose spacing turns them 45° from 15.6 to 17.7pt up (17.8pt: 45°, 15.5pt: 90°), or 90° from 11.13 to
    // 11.21pt up (11.22pt: every label, 11.1pt: every 6th), 45° first: 48 categories on 2in every 6th at 90°, 12 on 2in
    // every other at 45°. All 56 match angle and labels drawn. This 45° spacing is tighter than a date axis's.
    // Its export of 48 more at 7 and 14pt (#702: Lorem n and Lorem ipsum dolor n, 12 to 48 on 2 to 8in) turns them 45°
    // from 1.55 to 1.58 label sizes (14pt: 22.1pt 45°, 19.7pt 90°; 7pt: 11.35pt 45°), inside the 10pt bound, while the
    // 90° bound holds: 1.565 sizes match all 48 and the 56.
    // A bar3D chart fits them to its floor's front edge on the standard box (#643): of ten single-series charts 2.4in
    // tall (six "#,##0" serials and eight Lorem n, 2.2 to 5in wide), eight match angle and labels drawn; on 2.2in the
    // serials are every other at 45° where ours are all at 90°, and on 2.6in at 90° where ours are at 45°.
    // A turned label is cut as TURNED_LABEL_LENGTH says.
    categoryAxisAutomaticLabels: { kind: "fitted" as const, plotBand: { pt: pt(17.5), em: 1.97 }, sideLegend: SIDE_LEGEND_ROOM, turn45Em: 1.565, turn90Em: 1.117, turnedLength: TURNED_LABEL_LENGTH },
    // PowerPoint's PDF export of 177 synthetic daily line charts without catAxisMajorUnit (#643: 10 to 365 days, 2 to
    // 8in wide, 1.3 to 3.5in tall, 7 to 14pt Arial labels in d-mmm, dd-mmm-yy and dd mmmm yyyy) ticks and labels every
    // 1, 2 or 7 days or every 1, 2, 3, 6 or 12 months from the first date. Its plot is the chart's width less 37.2pt at
    // 10pt, 31.3pt at 7pt and 45.1pt at 14pt (17.5pt and 1.97 label sizes), whatever the chart's height. With D = days
    // x label height (4/3 of its size) / plot width, it takes 1 day up to D 1, 2 days up to 2, 7 days up to 5, else the
    // fewest months whose days (30.44 a month) reach D. The labels are level where the closest two are as far apart as the widest
    // one in two lines at most (01 January / 2024), at 45° where that spacing x sin 45° holds the label's height
    // (19.1pt and wider at 10pt; 18.6pt and narrower turn 90°), else at 90°. Weekly labels that would turn, closer than
    // 29.1pt and wider than 40pt on one line, give way to monthly ones where those are level.
    // 161 of the 177 charts match unit and angle. The misses: monthly labels PowerPoint turns 45° where this keeps
    // them level (3) or keeps level, in three lines or overlapping, where this turns them (3); weekly labels it keeps,
    // turned, where the fallback takes months (4); short weekly labels it turns 90° where this turns them 45° (4); and
    // two near a bound (30 days of d-mmm on 2.5in, 45° there and level here; 60 days at 7pt on 2in, monthly and level
    // there, weekly at 90° here).
    // Its export of 28 monthly (mmm-yy) and yearly (yyyy) line charts (#702: 10 to 60 slots, 2 to 8in) labels every k
    // slots for the least k that reaches D (slots for days), turned as above: 25 match. The misses: 24, 36 and 60 months
    // on 2in, every 4th, 6th and 9th month where D gives 3, 5 and 8. With catAxisMajorTimeUnit "months" and no
    // catAxisMajorUnit it keeps the monthly steps: 6 of 6 (30 to 365 days, 3.1 and 6.5in).
    // With catAxisMajorTimeUnit "days" and no catAxisMajorUnit it takes the least step of 1, 2, 7 or more whole weeks
    // whose days reach D x 1.073 (#718), without the weekly fallback: 25 of 28 line charts (30 to 730 days, 2 to 6.5in:
    // 7 to 42 days; 15 before this rule). The misses: 90 days on 2.95in and 180 on 3in, a step shorter there (D x 1.02
    // and 1.04 reach it), and 50 days on 2in, whose plot is narrower there at 45°. A horizontal
    // bar chart's daily axis takes the same day and week steps up its plot's height, D = slots x label height (1.117 of
    // its size) / that height, its labels level: 11 of 11 (30 to 180 days, 2.1 to 5in tall: 2, 7 and 14 days). A second
    // value axis narrows the plot by its widest label and 4.15pt: 26.4pt for 1000 (22.2pt wide), and 15.2, 37.5 and
    // 20.8pt for 10, 100000 and 100 on 3.1 and 5in; 7 of 9 charts match step and angle (one turns its weekly labels 45°
    // here, 90° there; one labels a 60-day axis on 5in weekly here, with fewer labels there).
    // A bar3D chart's daily axis takes the day steps and then months along its floor's front edge, D = slots x label
    // height (1.24 of its size) / that edge, its labels turned as on a 2D plot, the box rising to make room for them
    // (#719): 62 of 66 charts match the step (14 to 180 days, 2.5 to 8in, 2.1 and 3.5in tall, 8 to 14pt; 8 before),
    // 48 the angle at the 2D plot's 45° bound (sin 45°, 1.41 label heights). The step misses: 14 days on 2.5in and 20
    // on 3.1in, weekly there; 90 days on 5in and 60 at 14pt, weekly there where this takes months.
    // It turns them 90° up to a spacing of about 1.7 label heights (#726): the 9 charts spaced 1.48 to 1.66 label
    // heights here, 45° at the 2D bound, are 90° there.
    // shortcut: 9 more of the 66 differ in angle with no rule found; fit them when a deck shows one (#726).
    // shortcut: Daily axes over 12 months miss 3 of 12 (400 days on 3.1in 2-monthly at 45° there; 550 and 730 days
    // on 2in yearly and level there). At 45° PowerPoint's plot also ends 1.2 to 7.5pt left of this one's and starts
    // about 4.7pt right of it on 3.1 and 5in; no rule found yet (#702). With a second value axis it turns weekly labels
    // 90° where this turns them 45° (2 of 8 charts, 3.1 and 3.4in), all 8 at the same step; no rule found yet (#718).
    dateAxisAutomaticLabels: {
        kind: "fitted" as const,
        plotBand: { pt: pt(17.5), em: 1.97 },
        sideLegend: SIDE_LEGEND_ROOM,
        labelHeightEm: 4 / 3,
        turn45Heights: Math.SQRT2,
        turnedLength: TURNED_LABEL_LENGTH,
        levelLines: 2,
        dayUnits: [
            { days: 1, upTo: 1 },
            { days: 2, upTo: 2 },
            { days: 7, upTo: 5, crowded: { spacingPt: pt(29.1), labelPt: pt(40) } },
        ],
        monthUnits: [1, 2, 3, 6, 12],
        daysPerMonth: 30.44,
        slotBaseUnits: ["months", "years"] as const,
        majorTimeUnits: ["months", "days"] as const,
        horizontalBarLabelHeightEm: 1.117,
        bar3DLabelHeightEm: 1.24,
        bar3DTurn45Heights: 1.7,
        daysUnitRoom: 1.073,
        secondaryAxisPt: pt(4.15),
    },
    // Its export of line and column charts on a time line with `showDataTable` (T01..T08, #593) keeps the axis labels and
    // shares the plot's width among one column per category, named by its date: five columns under eight monthly slots.
    // A bar3D chart's too (#631): on six monthly dates, on four over six months, and on six dates in three months, it
    // names the slots on the floor's edge (Jan-24, Feb-24, Mar-24 for the last) above six table columns.
    dateAxisDataTableColumns: "categories" as const,
    // shortcut: not measured on PowerPoint, so LibreOffice's values (#581, #583); measure them with the copt decks.
    readsSeriesLabelSkip: false,
    readsDataTableFormatCode: false,
    // Its PDF export of a combo chart with a bar type and two line types, `lineSmooth` on the second only, smooths the
    // second line and not the first: each type keeps its own `<c:smooth>` (#594).
    comboLineSmoothFromFirstLineType: false,
    // Its PDF export of a bar and line combo whose line type has `secondaryCatAxis`, with `catAxes: [{}, {}]`, draws a
    // second row of category names under the first (#594), in catAxes[1]'s label color and size; its title under the
    // primary one; `maxMin` reverses the row and the line series together; `high` moves the row above the plot (#603).
    // shortcut: with a maxMin secondary axis it also moves the secondary value axis to the left, where it stays on the
    // right here; move it when a deck needs both.
    secondaryCategoryAxis: { placement: "row" as const, seriesFollowAxis: true },
    // Column charts with `valAxisDisplayUnit: "thousands"` (values 3000 to 7000) and `"hundreds"` (300 to 700) number
    // both axes 0..8, and `valAxisDisplayUnitLabel` prints "Thousands" beside the axis (#566).
    // shortcut: the name is drawn level above the axis, where PowerPoint turns it upright left of the axis; turn it when
    // a deck needs it.
    readsValueAxisDisplayUnits: true,
    // `showDataTable` with each border and the keys on draws the grid, the outline and a key before each series name;
    // with each off, the text alone (#567).
    drawsDataTableBorders: true,
    // A combo chart with two percentStacked bar series ([3, 5, 4, 7] and [5, 2, 6, 4]) and a line ([6, 9, 7, 10]) draws
    // the bars as their shares, up to 1, on the line's 0..10 axis (#537).
    comboPercentBarStack: "shareStacked",
    // The same pies as LibreOffice's (#572) all keep a 393px ring at 96 dpi; the 70/15/8/4/3 label "Amet 3%" sits on
    // the rim.
    bestFitLabelsShrinkPie: false,
});

/** What a face is to the PowerPoint target (`POWERPOINT_FACES`). */
export type PowerPointFaceRole = "theme default" | "symbol fallback" | "East Asian fallback" | "emoji";

/** A face the PowerPoint target draws with, and what goes wrong on a machine without it. */
export type PowerPointFace = {
    readonly name: string;
    readonly role: PowerPointFaceRole;
    readonly withoutIt: string;
};

// What a missing face costs, by role: fontconfig substitutes another face without a warning.
const WITHOUT_IT: Readonly<Record<PowerPointFaceRole, string>> = Object.freeze({
    "theme default": "text and chart text with no fontFace are drawn in a substitute with other advances and line heights, so lines wrap and sit differently",
    "symbol fallback": "arrows, check marks, enclosed numbers and math symbols the run's face lacks come from another face, with other widths",
    "East Asian fallback": "Han, kana and Hangul in a Latin run come from another East Asian face, with other widths, so lines break differently",
    emoji: "emoji the run's face lacks come from another face, at another advance",
});

const facesWithRole = (names: readonly string[], role: PowerPointFaceRole) => names.map(name => ({ name, role, withoutIt: WITHOUT_IT[role] }));

/**
 * The faces the PowerPoint target draws with besides the ones a deck names, each once: the theme's defaults, its
 * fallback chain (`fallbackFaces`, `eastAsianFallback`) and its emoji face. docs/USAGE.md lists them for operators,
 * and the Node entry's checkPowerPointFonts() checks that they are installed.
 */
export const POWERPOINT_FACES: readonly PowerPointFace[] = Object.freeze(
    [
        ...facesWithRole([PPTX_DEFAULTS.theme.bodyFontFace, PPTX_DEFAULTS.theme.headFontFace, PPTX_DEFAULTS.chart.fontFace], "theme default"),
        ...facesWithRole(FALLBACK_FACES, "symbol fallback"),
        ...facesWithRole([...LINKED_EAST_ASIAN_FACES, ...EAST_ASIAN_FALLBACK.otherFaces], "East Asian fallback"),
        ...facesWithRole([EMOJI_FACE], "emoji"),
    ].filter(({ name }, index, all) => all.findIndex(face => face.name === name) === index),
);
