// Kerned lines that start on and off PowerPoint's 1/576 in advance grid, with the words per line PowerPoint's PDF
// export of the same synthetic deck gave (#395): Arial at 12, 14, 16 and 18pt and Calibri at 12, 14, 18 and 20pt, each
// box on the grid, left aligned, margin 0, sized so a line ends within a few 1/14400 in of it. PowerPoint rounds each
// kern pair to 1/14400 in, 0.005pt (target/powerpoint.ts, `kernGridPt`), and keeps a line no wider than the box: 64 of
// 64 boxes, where pairs unrounded give 33, rounded half up 47, the pair before the line's first word counted in it 60
// and the pair after its last word left out 58. 10 boxes end exactly at the box, 10 one 1/14400 in past it.
import { type GlyphAdvances, PPTX_DEFAULTS } from "../packages/pptxgenjs/src/defaults";
import type { PuppeteerGen } from "../packages/pptxgenjs/src/node";
import { RENDERING_TARGETS } from "../packages/pptxgenjs/src/target";

type Face = "Arial" | "Calibri";
/**
 * Each face's texts summed at their sizes as PowerPoint counts them (advances rounded to 0.125pt, pairs to 0.005pt),
 * with the faces the deck was measured with: an installed face giving another is not PowerPoint's.
 */
const MEASURED_WIDTH_PT: Readonly<Record<Face, number>> = { Arial: 20139.72, Calibri: 18005.87 };

export type KernBreakCase = {
    readonly face: Face;
    readonly fontSize: number;
    readonly text: string;
    /** The box's width, on the 1/576 in grid. */
    readonly widthPt: number;
    /** How many words PowerPoint put on each line. */
    readonly lines: readonly number[];
};

// The measured deck's boxes in order: face, size, text, box width (pt), PowerPoint's words per line.
const BOXES: readonly (readonly [Face, number, string, number, readonly number[]])[] = [
    ["Arial", 12, "TURPIS Cillum Aliquam Quis, Labore VITAE ante Minim ipsum Adipiscing ALIQUA SIT CONSEQUAT", 234.125, [5, 5, 3]],
    ["Arial", 16, "Ullamco Fugiat Minim RAVENNA TURPIS AD eiusmod OFFICIA ESSE. Non PROIDENT Deserunt", 163.375, [3, 3, 2, 2, 2]],
    ["Arial", 14, "In Commodo Labore Incididunt. CUPIDATAT Viverra Consequat Feugiat ipsum ALIQUAM irure Varius Consectetur", 143.5, [3, 2, 2, 2, 3, 1]],
    ["Arial", 16, "Do, Labore. Feugiat Pariatur nulla Amet Tristique FEUGIAT DUIS ANIM Viverra Ea", 211.75, [4, 4, 4]],
    ["Arial", 14, "Phasellus EIUSMOD VITAE Dolor Occaecat Varius, CULPA Tristique, AUTE velit VIVAMUS", 214.625, [4, 4, 3]],
    ["Arial", 16, "Aliqua. commodo VENIAM LABORE. Ad Voluptate Occaecat Turpis SED IN, YALTA PLATEA.", 228.125, [3, 3, 5, 1]],
    ["Arial", 16, "Exercitation Reprehenderit Cupidatat yalta aliquam, PHASELLUS. Fames Labore, PARIATUR LOREM, Deserunt,", 218.0, [2, 3, 3, 3]],
    ["Arial", 16, "Aliquam, Id et veniam DUIS Aute ex Velit Volutpat Varius. VOLUPTATE Fames Occaecat NOSTRUD Laborum", 218.0, [5, 5, 3, 2]],
    ["Arial", 16, "Cupidatat, Amet UT YALTA. PARIATUR ex SUNT labore EXERCITATION, Ut. Nisi Sint. NULLA.", 176.125, [3, 3, 2, 3, 2]],
    ["Arial", 16, "yalta NISI RAVENNA EX. FAMES, CONSECTETUR consequat PHARETRA Sunt ANIM. PHASELLUS VOLUPTATE", 239.875, [4, 2, 3, 3]],
    ["Arial", 16, "Velit Velit Minim Occaecat Feugiat EA RAVENNA, ESSE Anim LABORUM Labore lorem, Commodo", 222.25, [4, 4, 3, 2]],
    ["Arial", 18, "Cillum tellus. IRURE UT Commodo Duis, DUIS Aliquam DOLOR Ullamco", 203.75, [4, 3, 2, 1]],
    ["Arial", 18, "Varius, Eiusmod Dolor Et Sint, Turpis Aliquam TRISTIQUE non Deserunt", 165.375, [2, 4, 1, 2, 1]],
    ["Arial", 16, "IN TEMPOR Ante. Minim. Velit, Cupidatat VEL PLATEA Cillum. Adipiscing", 205.75, [4, 4, 2]],
    ["Arial", 16, "FAMES SINT Elit Vivamus ALIQUA VELIT Vitae Quis Ante Exercitation irure Vitae", 171.125, [3, 3, 3, 3]],
    ["Arial", 16, "Aliquam VIVERRA Tempor COMMODO EX VOLUTPAT. Dolor ALIQUIP Ipsum RAVENNA NON", 193.875, [3, 2, 3, 3]],
    ["Arial", 16, "VARIUS FAMES MAGNA Esse Nisi, nulla LABORIS Viverra Magna sunt eiusmod. turpis Culpa Amet UT", 182.875, [3, 4, 3, 3, 2]],
    ["Arial", 18, "PHASELLUS CUPIDATAT ID AUTE Ea Labore, Anim laboris Id turpis Magna Adipiscing Incididunt Ex", 190.0, [1, 3, 3, 4, 3]],
    ["Arial", 16, "NISI Vel, Id, Lorem Occaecat Exercitation. CONSECTETUR EIUSMOD Anim ANTE IRURE. Pharetra Laboris,", 181.375, [4, 2, 1, 3, 3]],
    ["Arial", 12, "Volutpat Nulla ENIM Excepteur, Esse. UT Ravenna. LABORUM, EST Ex Velit ravenna ESSE. ad phasellus", 163.625, [3, 4, 4, 4]],
    ["Arial", 18, "Cillum Eiusmod, Ea DESERUNT FAMES laboris Ante Est. Occaecat Ravenna UT, Velit, Ex", 211.0, [3, 2, 3, 3, 2]],
    ["Arial", 16, "Turpis Feugiat fames. Sed Consequat consequat labore ANTE Proident Platea Deserunt Proident YALTA SED Vel", 216.375, [4, 3, 3, 3, 2]],
    ["Arial", 12, "PHARETRA Minim Ravenna FUGIAT, DO yalta AD Exercitation EXERCITATION Vitae Laboris", 117.375, [2, 2, 3, 1, 1, 2]],
    ["Arial", 18, "Vel occaecat LABORUM Laboris LOREM, Nisi VOLUTPAT LOREM Quis Ipsum EIUSMOD Labore.", 203.0, [3, 3, 2, 3, 1]],
    ["Calibri", 18, "Commodo EX INCIDIDUNT viverra. amet PARIATUR NULLA Nisi COMMODO labore. Culpa INCIDIDUNT Sit.", 225.0, [3, 3, 3, 4]],
    ["Calibri", 18, "FUGIAT. Ex EST, Turpis ID Laboris Tortor CUPIDATAT LACUS Labore, NISI Proident Mollit", 238.625, [6, 3, 4]],
    ["Calibri", 14, "Laborum PROIDENT. Amet Volutpat Sunt Ipsum AUTE. Yalta Aliqua Proident Eiusmod", 141.75, [2, 3, 4, 2]],
    ["Calibri", 14, "FUGIAT Sint. Laborum PLATEA incididunt nisi Proident Yalta PHARETRA aliqua ut CILLUM Tempor ANIM", 124.625, [3, 3, 2, 3, 2, 1]],
    ["Calibri", 12, "Tellus Dolor Commodo. Ea, REPREHENDERIT PARIATUR VARIUS, Sunt Deserunt Qui. Esse ullamco. velit Vitae PHARETRA,", 197.875, [4, 4, 6, 1]],
    ["Calibri", 20, "Voluptate Ravenna Enim tortor VOLUTPAT Ut Minim Enim Qui Dolor", 217.75, [3, 4, 3]],
    ["Calibri", 20, "Adipiscing FEUGIAT, commodo, Nostrud NISI. ADIPISCING Consequat. AUTE. ANTE, in", 244.0, [2, 3, 3, 2]],
    ["Calibri", 14, "Non Phasellus, Aute ravenna. UT Quis Vitae Dolore. Fames ALIQUA DOLOR, Sint. platea,", 118.875, [3, 3, 3, 3, 1]],
    ["Calibri", 14, "AD PROIDENT VOLUPTATE Vitae, sed COMMODO RAVENNA ANIM. VOLUTPAT dolore COMMODO, ET Laborum", 189.75, [4, 4, 4, 1]],
    ["Calibri", 14, "REPREHENDERIT RAVENNA UT Laborum Dolor vitae deserunt mollit CONSEQUAT Sunt Elit ALIQUAM", 135.625, [1, 3, 3, 3, 2]],
    ["Calibri", 12, "VITAE. VARIUS Amet Quis VIVAMUS FEUGIAT Sint Incididunt TORTOR Excepteur. CONSECTETUR dolor Duis", 115.5, [3, 3, 3, 1, 2, 1]],
    ["Calibri", 12, "Ante. Sed Magna cillum Sunt Veniam. Consequat VITAE Exercitation, FEUGIAT Id", 135.25, [4, 3, 3, 1]],
    ["Calibri", 12, "Deserunt Officia, FAMES QUI CUPIDATAT DO Reprehenderit Nostrud, Volutpat Yalta ad", 189.625, [4, 4, 3]],
    ["Calibri", 12, "Tellus Platea enim, occaecat QUI minim Yalta Commodo est, Reprehenderit. AUTE Duis", 202.25, [6, 5, 1]],
    ["Calibri", 20, "vel Nostrud ID pariatur IPSUM Quis SUNT OFFICIA ALIQUAM CULPA PHARETRA", 213.375, [4, 4, 2, 1]],
    ["Calibri", 14, "EA Veniam Consequat AD ravenna volutpat. platea NON veniam elit ullamco ID Fugiat Ea TURPIS", 156.75, [4, 3, 5, 3]],
    ["Calibri", 18, "ante Labore Laboris Turpis, Anim LABORIS Sit Aliquip NISI TURPIS Varius", 140.375, [2, 2, 3, 3, 1]],
    ["Calibri", 18, "FEUGIAT MOLLIT PARIATUR, In anim Aliquip Est Exercitation Id, Qui aliquam Amet.", 138.625, [2, 3, 2, 3, 2]],
    ["Calibri", 18, "Tellus PARIATUR anim, Dolor ANTE, Dolor Est id VENIAM LABORUM QUIS", 133.875, [2, 3, 3, 1, 2]],
    ["Calibri", 12, "EXCEPTEUR Voluptate Viverra SINT CONSECTETUR Tempor QUIS EIUSMOD Aliquip TURPIS NULLA.", 225.875, [4, 5, 2]],
    ["Calibri", 14, "phasellus. Aliquam. Feugiat VARIUS Sint Ex ALIQUA Nisi DESERUNT Pharetra Quis Mollit Feugiat.", 225.125, [4, 5, 4]],
    ["Calibri", 14, "FEUGIAT EXERCITATION Tempor. YALTA. enim, Officia ANTE QUI. Ex DUIS, DOLOR lorem", 160.125, [2, 3, 5, 2]],
    ["Calibri", 12, "Ea IPSUM, Occaecat CILLUM IN phasellus LACUS Enim duis Feugiat. VITAE. Lorem Consequat Vivamus VEL", 160.25, [5, 4, 3, 3]],
    ["Calibri", 18, "Est COMMODO Est anim NON Excepteur Tortor. Aliquam TORTOR cupidatat id", 197.375, [4, 3, 2, 2]],
    ["Calibri", 14, "sint Occaecat INCIDIDUNT, Labore. ET ESSE CUPIDATAT Veniam laborum MAGNA OCCAECAT Aliqua,", 133.75, [2, 2, 3, 2, 2, 1]],
    ["Calibri", 12, "Labore Incididunt Labore Ravenna VOLUPTATE nulla Pharetra EX Consequat DESERUNT. Incididunt Commodo qui,", 246.25, [5, 5, 3]],
    ["Arial", 12, "TORTOR Tortor FAMES UT Do Officia VOLUTPAT Sit, TEMPOR PHARETRA Voluptate", 204.625, [6, 3, 2]],
    ["Arial", 12, "PLATEA ADIPISCING FEUGIAT, Do. Turpis UT RAVENNA platea Lacus, Ad Elit Tristique", 203.5, [4, 5, 3]],
    ["Arial", 12, "IPSUM, Esse Veniam Adipiscing Id. Et DOLOR Voluptate. Officia Ad et PLATEA NULLA aliquam Anim", 160.75, [3, 4, 4, 3, 1]],
    ["Arial", 12, "ALIQUAM Ipsum Pharetra PHARETRA, Nulla Ante Officia Tellus TORTOR turpis. Lorem", 156.75, [3, 3, 3, 2]],
    ["Arial", 14, "Quis, eiusmod. elit. Turpis Commodo sed Reprehenderit Proident PROIDENT, Dolor est AMET, AUTE deserunt TRISTIQUE.", 178.75, [4, 2, 2, 3, 3, 1]],
    ["Arial", 16, "FAMES. Tortor occaecat IN Commodo Ad, Irure CONSEQUAT Incididunt Deserunt Ante YALTA Sint, Non Et", 188.125, [3, 4, 2, 4, 2]],
    ["Arial", 14, "OCCAECAT Excepteur. EXERCITATION QUI Platea COMMODO Elit Yalta Turpis Tortor", 215.0, [2, 3, 5]],
    ["Calibri", 12, "MOLLIT Cupidatat Ex, Minim TELLUS Amet. Exercitation In laborum Exercitation", 113.375, [3, 3, 2, 2]],
    ["Calibri", 18, "Consectetur voluptate Cupidatat occaecat VITAE Est In PROIDENT tortor ULLAMCO", 228.375, [2, 4, 4]],
    ["Calibri", 18, "Deserunt In, Lorem Ante duis VOLUTPAT adipiscing NISI, ALIQUA ex, Viverra NISI qui Pariatur. Id.", 249.5, [5, 3, 5, 2]],
    ["Calibri", 18, "Exercitation Vivamus Anim CONSEQUAT. DOLORE Quis Sunt labore lacus aliquip et", 197.625, [3, 3, 4, 1]],
    ["Calibri", 14, "NOSTRUD. Incididunt Exercitation Ut Fames FAMES ELIT sunt Veniam IN ESSE.", 139.0, [2, 3, 3, 3]],
    ["Calibri", 12, "Adipiscing. Anim Phasellus. Deserunt, DOLOR Cillum CUPIDATAT elit Ut Mollit, ELIT UT Yalta. EST", 191.5, [4, 6, 4]],
    ["Calibri", 12, "Pharetra Esse VOLUPTATE, Vitae, Fames, Nisi feugiat Occaecat Feugiat CUPIDATAT Feugiat Platea CUPIDATAT MOLLIT EXERCITATION", 196.25, [5, 5, 4, 1]],
];

/** PowerPoint's width of `text` at `fontSize` in `font`, pt: its advances on the advance grid plus its pairs on the kern grid. */
export function kernBreakWidth(font: GlyphAdvances, fontSize: number, text: string): number {
    const { advanceGridPt = Number.NaN, kernGridPt = Number.NaN } = RENDERING_TARGETS.powerpoint;
    const characters = [...text];
    const code = (character: string | undefined) => character?.codePointAt(0) ?? 0;
    let width = 0;

    for (const [at, character] of characters.entries()) {
        const pairPt = ((font.kerning?.get(code(character))?.get(code(characters[at + 1])) ?? 0) * fontSize) / font.unitsPerEm;

        width += Math.round(((font.advances.get(code(character)) ?? 0) * fontSize) / font.unitsPerEm / advanceGridPt) * advanceGridPt;
        width += Math.sign(pairPt) * Math.round(Math.abs(pairPt) / kernGridPt) * kernGridPt;
    }

    return width;
}

/** The measured boxes of each face in `fonts` that gives the measured deck's widths. */
export function kernBreakCases(fonts: Readonly<Partial<Record<Face, GlyphAdvances>>>): KernBreakCase[] {
    const totals: Record<Face, number> = { Arial: 0, Calibri: 0 };

    for (const [face, fontSize, text] of BOXES) {
        const font = fonts[face];

        if (font !== undefined) {
            totals[face] += kernBreakWidth(font, fontSize, text);
        }
    }

    const cases: KernBreakCase[] = [];

    for (const [face, fontSize, text, widthPt, lines] of BOXES) {
        if (fonts[face] !== undefined && Math.abs(totals[face] - MEASURED_WIDTH_PT[face]) < 1e-6) {
            cases.push({ face, fontSize, text, widthPt, lines });
        }
    }

    return cases;
}

/** Each case in a box of its own on a slide of its own, margin 0, top anchored, as in the measured deck. */
export function kernBreakDeck(presentation: PuppeteerGen, cases: readonly KernBreakCase[]): PuppeteerGen {
    for (const { face, fontSize, text, widthPt } of cases) {
        // 0.002pt over the grid width, as the measured deck: PptxGenJS's EMU rounding never takes the box a step under.
        presentation.addSlide().addText(text, { x: 0.3, y: 0.3, w: (widthPt + 0.002) / PPTX_DEFAULTS.units.pointsPerInch, h: 4, margin: 0, valign: "top", align: "left", fontFace: face, fontSize });
    }

    return presentation;
}
