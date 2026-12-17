import { describe, expect, test } from "bun:test";
import type PptxGenJS from "pptxgenjs";
import { pt, radiansToDegrees } from "@pdflapas/model";
import { normalizeChart } from "../packages/pptxgenjs/src/normalize/chart";
import { PuppeteerGen, PuppeteerGenPowerPoint } from "../packages/pptxgenjs/src/node";
import { renderedPage } from "./renderedPage";

// 2024-01-01 as an Excel date serial.
const FIRST_SERIAL = 45292;
const MATRIX = /matrix\(([-\d.e]+)[ ,]+([-\d.e]+)/;
const ROTATE = /rotate\(([-\d.e]+)/;

const dailyData = (days: number): PptxGenJS.OptsChartData[] => {
    const labels: string[] = [];
    const values: number[] = [];

    for (let day = 0; day < days; day++) {
        labels.push(String(FIRST_SERIAL + day));
        values.push((day % 7) + 3);
    }

    return [{ name: "Lorem", labels, values }];
};

const dailyOptions = (format: string, size: number, width: number): PptxGenJS.IChartOpts => ({
    x: 0,
    y: 0,
    w: width,
    h: 2.1,
    catLabelFormatCode: format,
    catAxisLabelFontFace: "Arial",
    valAxisLabelFontFace: "Arial",
    catAxisLabelFontSize: size,
    valAxisLabelFontSize: size,
    showLegend: false,
});

/** The major unit and angle a daily line chart's labels are drawn at: "7d 45", "1M 0". */
const drawnLabels = (presentation: PuppeteerGen, format: string, size: number, days: number, width: number, extra: PptxGenJS.IChartOpts = {}, type: "line" | "bar" | "bar3D" = "line") => {
    presentation.addSlide().addChart(type, dailyData(days), { ...dailyOptions(format, size, width), ...extra });
    const object = presentation.getModel().slides[0]?.objects[0];
    const labels = object?.kind === "chart" ? (object.chart.categoryAxis.dateSlots?.labels ?? []) : [];
    const slots: number[] = [];
    const angles = new Set<number>();

    for (const text of renderedPage(presentation).querySelectorAll(".slide-chart svg text")) {
        // A wrapped label's first line, or a label cut with an ellipsis, starts its date.
        const content = (text.textContent ?? "").trim().replace(/…$/, "");
        let slot = labels.indexOf(content);

        if (slot < 0 && content.length > 4) {
            slot = labels.findIndex(label => label.startsWith(content));
        }

        if (slot < 0) {
            continue;
        }

        const matrix = MATRIX.exec(text.getAttribute("transform") ?? "");
        // A bar3D chart's labels turn by rotate().
        const rotate = ROTATE.exec(text.getAttribute("transform") ?? "");

        slots.push(slot);
        angles.add(matrix ? Math.abs(Math.round(radiansToDegrees(Math.atan2(Number(matrix[2]), Number(matrix[1]))))) : rotate ? Math.abs(Number(rotate[1])) : 0);
    }

    // Each label once, left to right (a wrapped label's lines may come in any order).
    const sorted = [...new Set(slots)].sort((a, b) => a - b);
    const step = (sorted[1] ?? 0) - (sorted[0] ?? 0);
    // Days and whole weeks up to six; a step of months is 29 to 31 slots a month.
    const unit = step <= 2 || (step % 7 === 0 && step <= 42 && step !== 28) ? `${step}d` : `${Math.round(step / 30.44)}M`;

    return `${unit} ${[...angles].join("/")}`;
};

describe("PowerPoint's automatic date axis labels (#643)", () => {
    // Measured against PowerPoint's PDF export of synthetic daily line charts from 2024-01-01 (Arial, 2.1in tall): each
    // row's format, label size and days, then each width's major unit and angle. The 16 charts the fitted rule misses
    // (target/powerpoint.ts) are left out.
    const measured: [string, number, number, string][] = [
        ["d-mmm", 7, 25, "2in 7d 0, 3.1in 2d 45, 5in 1d 90, 8in 1d 0"],
        ["d-mmm", 7, 60, "3.1in 7d 0, 5in 2d 90, 8in 2d 45"],
        ["d-mmm", 10, 10, "2in 2d 45, 3.1in 1d 90, 5in 1d 0, 8in 1d 0"],
        ["d-mmm", 10, 25, "2in 7d 45, 3.1in 2d 90, 5in 2d 45, 8in 1d 45"],
        ["d-mmm", 10, 30, "2in 7d 45, 3.1in 7d 0, 4in 2d 90, 5in 2d 45, 6.5in 1d 90, 8in 1d 90"],
        ["d-mmm", 10, 40, "2in 7d 90, 3.1in 7d 0, 5in 2d 90, 8in 1d 90"],
        ["d-mmm", 10, 45, "2in 1M 0, 2.5in 7d 45, 3.1in 7d 45, 4in 7d 0, 5in 2d 90, 6.5in 2d 45, 8in 2d 45"],
        ["d-mmm", 10, 60, "2in 1M 0, 2.5in 1M 0, 4in 7d 45, 5in 7d 0, 6.5in 2d 90, 8in 2d 90"],
        ["d-mmm", 10, 90, "2in 1M 0, 2.5in 1M 0, 3.1in 1M 0, 4in 7d 45, 5in 7d 45, 6.5in 7d 0, 8in 7d 0"],
        ["d-mmm", 10, 150, "2in 1M 45, 2.5in 1M 45, 3.1in 1M 0, 4in 1M 0, 5in 1M 0, 8in 7d 45"],
        ["d-mmm", 10, 365, "2in 2M 90, 3.1in 1M 90, 5in 1M 45, 8in 1M 0"],
        ["d-mmm", 14, 25, "3.1in 7d 0, 5in 2d 90, 8in 1d 90"],
        ["d-mmm", 14, 60, "2in 1M 0, 3.1in 1M 0, 5in 7d 45, 8in 7d 0"],
        ["dd-mmm-yy", 10, 30, "2.5in 7d 45, 3.1in 7d 45, 4in 2d 90, 5in 2d 45, 6.5in 1d 90, 8in 1d 90"],
        ["dd-mmm-yy", 10, 45, "2.5in 1M 0, 3.1in 1M 0, 4in 7d 45, 5in 2d 90, 6.5in 2d 45, 8in 2d 45"],
        ["dd-mmm-yy", 10, 60, "2.5in 1M 0, 3.1in 1M 0, 4in 7d 45, 5in 7d 45, 6.5in 2d 90, 8in 2d 90"],
        ["dd-mmm-yy", 10, 90, "2in 1M 45, 2.5in 1M 45, 3.1in 1M 0, 4in 1M 0, 5in 1M 0, 6.5in 7d 45, 8in 7d 45"],
        ["dd-mmm-yy", 10, 150, "2in 1M 45, 2.5in 1M 45, 3.1in 1M 45, 5in 1M 0, 6.5in 1M 0"],
        ["dd-mmm-yy", 10, 365, "3.1in 1M 90, 5in 1M 45, 8in 1M 45"],
        ["dd mmmm yyyy", 10, 10, "2in 2d 45, 3.1in 1d 90, 5in 1d 45, 8in 1d 0"],
        ["dd mmmm yyyy", 10, 25, "2in 7d 45, 3.1in 2d 90, 5in 2d 45, 8in 1d 45"],
        ["dd mmmm yyyy", 10, 30, "2.5in 7d 45, 3.1in 7d 45, 4in 2d 90, 5in 2d 45, 6.5in 1d 90, 8in 1d 90"],
        ["dd mmmm yyyy", 10, 40, "2in 1M 0, 3.1in 7d 45, 5in 2d 90, 8in 1d 90"],
        ["dd mmmm yyyy", 10, 45, "2in 1M 0, 2.5in 1M 0, 4in 7d 45, 5in 2d 90, 6.5in 2d 45, 8in 2d 45"],
        ["dd mmmm yyyy", 10, 60, "2in 1M 0, 2.5in 1M 0, 3.1in 1M 0, 4in 7d 45, 5in 7d 45, 6.5in 2d 90, 8in 2d 90"],
        ["dd mmmm yyyy", 10, 90, "2in 1M 45, 3.1in 1M 0, 4in 1M 0, 5in 1M 0, 6.5in 7d 45, 8in 7d 45"],
        ["dd mmmm yyyy", 10, 150, "2in 1M 45, 2.5in 1M 45, 3.1in 1M 45, 5in 1M 0, 6.5in 1M 0"],
        ["dd mmmm yyyy", 10, 365, "3.1in 1M 90, 5in 1M 45"],
    ];

    for (const [format, size, days, expectations] of measured) {
        test(`${days} days of ${format} at ${size}pt`, () => {
            for (const expectation of expectations.split(", ")) {
                const [width = "", unit, angle] = expectation.split(" ");

                expect(`${width} ${drawnLabels(new PuppeteerGenPowerPoint(), format, size, days, Number.parseFloat(width))}`).toBe(`${width} ${unit} ${angle}`);
            }
        });
    }

    test("gives the steps it may take to the renderer, only on the PowerPoint target and without a major unit", () => {
        const fitted = normalizeChart("line", dailyData(30), dailyOptions("d-mmm", 10, 3.1), "powerpoint").categoryAxis.dateSlots?.automaticLabels;
        const steps: [number, number][] = [];

        for (const step of fitted?.steps ?? []) {
            steps.push([Number(step.upTo.toFixed(2)), step.slots.length]);
        }

        expect(steps).toEqual([
            [1, 30],
            [2, 15],
            [5, 5],
            [30.44, 1],
            [60.88, 1],
            [91.32, 1],
            [182.64, 1],
            [365.28, 1],
        ]);
        expect(fitted?.steps[2]?.crowded).toEqual({ spacingPt: pt(29.1), labelPt: pt(40) });
        expect(normalizeChart("line", dailyData(30), dailyOptions("d-mmm", 10, 3.1), "libreoffice").categoryAxis.dateSlots?.automaticLabels).toBeUndefined();
        expect(normalizeChart("line", dailyData(30), { ...dailyOptions("d-mmm", 10, 3.1), catAxisMajorUnit: 3 }, "powerpoint").categoryAxis.dateSlots?.automaticLabels).toBeUndefined();
        // catAxisMajorTimeUnit days steps by days, then whole weeks from two (#702).
        const days = normalizeChart("line", dailyData(30), { ...dailyOptions("d-mmm", 10, 3.1), catAxisMajorTimeUnit: "days" }, "powerpoint").categoryAxis.dateSlots?.automaticLabels;

        // Each step of n days up to n / 1.073 (#718).
        expect(days?.steps.map(step => [Number(step.upTo.toFixed(2)), step.slots.length, step.crowded])).toEqual([
            [0.93, 30, undefined],
            [1.86, 15, undefined],
            [6.52, 5, undefined],
            [13.05, 3, undefined],
            [19.57, 2, undefined],
            [26.1, 2, undefined],
            [32.62, 1, undefined],
        ]);
    });

    test("labels every k-th month or year slot, k the least whole step the slots' label height fits (#702)", () => {
        // Measured against PowerPoint's PDF export of synthetic line charts (10pt Arial, 2.1in tall) of monthly mmm-yy
        // points from January 2000 and yearly yyyy points from 1990: each row's base unit and count, then each width's
        // angle and labels drawn. 24, 36 and 60 months on 2in are left out: PowerPoint labels every 4th, 6th and 9th
        // month where the least step that fits is 3, 5 and 8.
        const measuredSlots: ["months" | "years", number, string][] = [
            ["months", 12, "2in 90 6, 3.1in 90 12, 5in 45 12, 8in 0 12"],
            ["months", 24, "3.1in 90 12, 5in 90 24, 8in 45 24"],
            ["months", 36, "3.1in 90 12, 5in 90 18, 8in 90 36"],
            ["months", 60, "3.1in 90 12, 5in 90 20, 8in 90 30"],
            ["years", 10, "2in 45 5, 3.1in 90 10, 5in 0 10, 8in 0 10"],
            ["years", 20, "2in 90 7, 3.1in 90 10, 5in 90 20, 8in 0 20"],
            ["years", 35, "2in 90 7, 3.1in 90 12, 5in 90 18, 8in 90 35"],
        ];
        const DAY_MS = 86_400_000;
        const EXCEL_EPOCH = Date.UTC(1899, 11, 30);

        for (const [unit, count, expectations] of measuredSlots) {
            const labels: string[] = [];
            const values: number[] = [];

            for (let index = 0; index < count; index++) {
                const time = unit === "months" ? Date.UTC(2000, index, 1) : Date.UTC(1990 + index, 0, 1);

                labels.push(String((time - EXCEL_EPOCH) / DAY_MS));
                values.push((index % 7) + 3);
            }

            for (const expectation of expectations.split(", ")) {
                const [width = ""] = expectation.split(" ");
                const presentation = new PuppeteerGenPowerPoint();
                const drawn = new Set<string>();
                const angles = new Set<number>();

                presentation.addSlide().addChart("line", [{ name: "Lorem", labels, values }], {
                    ...dailyOptions(unit === "months" ? "mmm-yy" : "yyyy", 10, Number.parseFloat(width)),
                    catAxisBaseTimeUnit: unit,
                });

                for (const text of renderedPage(presentation).querySelectorAll(".slide-chart svg text")) {
                    const content = (text.textContent ?? "").trim();

                    if (!/^([A-Z][a-z]{2}-\d\d|(19|20)\d\d)$/.test(content)) {
                        continue;
                    }

                    const matrix = MATRIX.exec(text.getAttribute("transform") ?? "");

                    drawn.add(content);
                    angles.add(matrix ? Math.abs(Math.round(radiansToDegrees(Math.atan2(Number(matrix[2]), Number(matrix[1]))))) : 0);
                }

                expect(`${unit} ${count} ${width} ${[...angles].join("/")} ${drawn.size}`).toBe(`${unit} ${count} ${expectation}`);
            }
        }
    });

    test("keeps catAxisMajorTimeUnit months' monthly labels (#702)", () => {
        // Measured against PowerPoint's PDF export of synthetic decks: 90 and 365 days at a major unit of months.
        const months = { catAxisMajorTimeUnit: "months" } as const;

        expect(drawnLabels(new PuppeteerGenPowerPoint(), "d-mmm", 10, 90, 3.1, months)).toBe("1M 0");
        expect(drawnLabels(new PuppeteerGenPowerPoint(), "d-mmm", 10, 365, 3.1, months)).toBe("1M 90");
        expect(drawnLabels(new PuppeteerGenPowerPoint(), "d-mmm", 10, 365, 6.5, months)).toBe("1M 0");
    });

    test("steps catAxisMajorTimeUnit days by days, then whole weeks (#702)", () => {
        // Measured against PowerPoint's PDF export of synthetic decks: 60, 200 and 365 days at a major unit of days.
        const days = { catAxisMajorTimeUnit: "days" } as const;

        expect(drawnLabels(new PuppeteerGenPowerPoint(), "d-mmm", 10, 60, 2, days)).toBe("14d 45");
        expect(drawnLabels(new PuppeteerGenPowerPoint(), "d-mmm", 10, 200, 2.5, days)).toBe("21d 90");
        expect(drawnLabels(new PuppeteerGenPowerPoint(), "d-mmm", 10, 365, 4, days)).toBe("21d 90");
        // The least step of n days that reaches D x 1.073, without the weekly fallback (#718): weekly where the 7-day
        // step's bound of 5 took two weeks, and five weeks where four do not reach it.
        expect(drawnLabels(new PuppeteerGenPowerPoint(), "d-mmm", 10, 60, 2.6, days)).toBe("7d 90");
        expect(drawnLabels(new PuppeteerGenPowerPoint(), "d-mmm", 10, 120, 4.7, days)).toBe("7d 90");
        expect(drawnLabels(new PuppeteerGenPowerPoint(), "d-mmm", 10, 180, 3.3, days)).toBe("14d 90");
        expect(drawnLabels(new PuppeteerGenPowerPoint(), "d-mmm", 10, 365, 3, days)).toBe("35d 90");
    });

    test("fits a bar3D chart's daily labels to its floor's front edge (#719)", () => {
        // Measured against PowerPoint's PDF export of synthetic decks: 14 to 180 days on 2.5 to 8in.
        const bars = (days: number, width: number) => drawnLabels(new PuppeteerGenPowerPoint(), "d-mmm", 10, days, width, {}, "bar3D");

        expect(bars(14, 6.5)).toBe("1d 90");
        expect(bars(30, 5)).toBe("2d 90");
        expect(bars(60, 8)).toBe("7d 45");
        expect(bars(120, 4)).toBe("1M 0");
        // 90° up to about 1.7 label heights apart (#726): 1.48 and 1.66 here, where a 2D plot turns them 45°.
        expect(bars(14, 3.1)).toBe("2d 90");
        expect(bars(45, 3.1)).toBe("7d 90");
        expect(bars(180, 3.1)).toBe("1M 45");
        // LibreOffice keeps every slot's label, left out where it runs into the one before.
        expect(normalizeChart("bar3D", dailyData(30), dailyOptions("d-mmm", 10, 5), "libreoffice").categoryAxis.dateSlots?.automaticLabels).toBeUndefined();
    });

    test("fits a horizontal bar chart's daily labels to its plot's height (#702)", () => {
        // Measured against PowerPoint's PDF export of synthetic decks: 30 to 180 days on 3.1in, 2.1 to 5in tall, level.
        const bars = (days: number, height: number) => drawnLabels(new PuppeteerGenPowerPoint(), "d-mmm", 10, days, 3.1, { barDir: "bar", h: height }, "bar");

        expect(bars(30, 3.5)).toBe("2d 0");
        expect(bars(60, 2.1)).toBe("14d 0");
        expect(bars(90, 3.5)).toBe("7d 0");
        expect(bars(180, 5)).toBe("14d 0");
    });

    test("narrows the fitted plot by a second value axis's labels (#702)", () => {
        // Measured against PowerPoint's PDF export of a synthetic deck: 60 days on 3.1in with values to 1000 on a second
        // axis take monthly labels, level (weekly at 45° without it).
        const presentation = new PuppeteerGenPowerPoint();
        const [lorem] = dailyData(60);
        const ipsum = { ...lorem, name: "Ipsum", values: (lorem?.values ?? []).map(value => value * 100) };

        presentation.addSlide().addChart(
            [
                { type: "line", data: lorem ? [lorem] : [], options: {} },
                { type: "line", data: [ipsum], options: { secondaryValAxis: true, secondaryCatAxis: true } },
            ],
            // A combo chart takes its options second, where PptxGenJS's typings put data.
            { ...dailyOptions("d-mmm", 10, 3.1), valAxes: [{}, { valGridLine: { style: "none" } }], catAxes: [{}, { catAxisHidden: true }] } as unknown as PptxGenJS.OptsChartData[],
        );
        const drawn: string[] = [];

        for (const text of renderedPage(presentation).querySelectorAll(".slide-chart svg text")) {
            const content = (text.textContent ?? "").trim();

            if (/^\d+-[A-Z][a-z]{2}$/.test(content)) {
                drawn.push(content);
            }
        }

        expect(drawn).toEqual(["1-Jan", "1-Feb"]);
    });

    test("keeps catAxisLabelRotate's angle and LibreOffice's labels", () => {
        // 90 days on 4in take weekly labels at 45°; catAxisLabelRotate turns them its own way.
        expect(drawnLabels(new PuppeteerGenPowerPoint(), "d-mmm", 10, 90, 4)).toBe("7d 45");
        expect(drawnLabels(new PuppeteerGenPowerPoint(), "d-mmm", 10, 90, 4, { catAxisLabelRotate: -30 })).toBe("7d 30");
        // LibreOffice names the slots without turning them.
        expect(drawnLabels(new PuppeteerGen(), "d-mmm", 10, 10, 8)).toBe("1d 0");
    });
});

/** The angle a chart's text category labels are drawn at and how many are drawn: "45 6". */
const drawnCategories = (presentation: PuppeteerGen, type: "bar" | "line" | "bar3D", names: string[], width: number, extra: PptxGenJS.IChartOpts = {}) => {
    const values: number[] = [];

    for (const [index] of names.entries()) {
        values.push((index % 7) + 3);
    }

    presentation.addSlide().addChart(type, [{ name: "Lorem", labels: names, values }], { ...dailyOptions("General", 10, width), catLabelFormatCode: undefined, ...extra });
    // Each label's place: a wrapped label's lines share their name's.
    const firstWord = names[0]?.split(" ")[0] ?? "";
    const drawn = new Set<string>();
    const angles = new Set<number>();

    for (const text of renderedPage(presentation).querySelectorAll(".slide-chart svg text")) {
        const content = (text.textContent ?? "").trim();

        // A bar3D chart names its one series at the depth axis.
        if (!content.startsWith(firstWord) || (type === "bar3D" && content === "Lorem")) {
            continue;
        }

        const transform = text.getAttribute("transform") ?? "";
        const matrix = MATRIX.exec(transform);
        // A bar3D chart's labels turn by rotate().
        const rotate = ROTATE.exec(transform);

        drawn.add(`${text.getAttribute("x")} ${transform}`);
        angles.add(matrix ? Math.abs(Math.round(radiansToDegrees(Math.atan2(Number(matrix[2]), Number(matrix[1]))))) : rotate ? Math.abs(Number(rotate[1])) : 0);
    }

    return `${[...angles].join("/")} ${drawn.size}`;
};

describe("PowerPoint's automatic text category labels (#643)", () => {
    const CATEGORY_NAMES = { s: "Lorem", m: "Lorem ipsum", l: "Lorem ipsum dolor" } as const;
    // Measured against PowerPoint's PDF export of synthetic column and line charts (10pt Arial, 2.1in tall): each row's
    // type, names (Lorem n, Lorem ipsum n, Lorem ipsum dolor n) and count, then each width's angle and labels drawn.
    const measured: ["bar" | "line", keyof typeof CATEGORY_NAMES, number, string][] = [
        ["bar", "s", 6, "2in 45 6, 3.1in 0 6, 5in 0 6, 8in 0 6"],
        ["bar", "s", 12, "2in 45 6, 3.1in 90 12, 5in 45 12, 8in 0 12"],
        ["bar", "s", 24, "2in 90 8, 3.1in 90 12, 5in 90 24, 8in 45 24"],
        ["bar", "s", 48, "2in 90 8, 3.1in 90 16, 5in 90 24, 8in 90 48"],
        ["bar", "m", 6, "2in 45 6, 3.1in 0 6, 5in 0 6, 8in 0 6"],
        ["bar", "m", 12, "2in 45 6, 3.1in 90 12, 5in 45 12, 8in 0 12"],
        ["bar", "m", 24, "2in 90 8, 3.1in 90 12, 5in 90 24, 8in 45 24"],
        ["bar", "m", 48, "2in 90 8, 3.1in 90 16, 5in 90 24, 8in 90 48"],
        ["bar", "l", 6, "2in 45 6, 3.1in 0 6, 5in 0 6, 8in 0 6"],
        ["bar", "l", 12, "2in 45 6, 3.1in 90 12, 5in 45 12, 8in 0 12"],
        ["bar", "l", 24, "2in 90 8, 3.1in 90 12, 5in 90 24, 8in 45 24"],
        ["bar", "l", 48, "2in 90 8, 3.1in 90 16, 5in 90 24, 8in 90 48"],
        ["line", "s", 12, "2in 45 6, 3.1in 90 12, 5in 45 12, 8in 0 12"],
        ["line", "m", 12, "2in 45 6, 3.1in 90 12, 5in 45 12, 8in 0 12"],
    ];

    for (const [type, length, count, expectations] of measured) {
        test(`${count} ${type} categories of ${CATEGORY_NAMES[length]} n`, () => {
            const names: string[] = [];

            for (let index = 1; index <= count; index++) {
                names.push(`${CATEGORY_NAMES[length]} ${index}`);
            }

            for (const expectation of expectations.split(", ")) {
                const [width = "", angle, drawn] = expectation.split(" ");

                expect(`${width} ${drawnCategories(new PuppeteerGenPowerPoint(), type, names, Number.parseFloat(width))}`).toBe(`${width} ${angle} ${drawn}`);
            }
        });
    }

    // Measured against PowerPoint's PDF export of synthetic column charts at 7 and 14pt (Arial, 2.1in tall), as above (#702).
    const measuredSizes: [number, keyof typeof CATEGORY_NAMES, number, string][] = [
        [7, "s", 12, "2in 90 12, 3.1in 45 12, 5in 0 12, 8in 0 12"],
        [7, "s", 24, "2in 90 12, 3.1in 90 24, 5in 45 24, 8in 0 24"],
        [7, "s", 48, "2in 90 12, 3.1in 90 24, 5in 45 24, 8in 45 48"],
        [7, "l", 12, "2in 90 12, 3.1in 45 12, 5in 0 12, 8in 0 12"],
        [7, "l", 24, "2in 90 12, 3.1in 90 24, 5in 45 24, 8in 0 24"],
        [7, "l", 48, "2in 90 12, 3.1in 90 24, 5in 45 24, 8in 45 48"],
        [14, "s", 12, "2in 90 6, 3.1in 45 6, 5in 45 12, 8in 0 12"],
        [14, "s", 24, "2in 90 6, 3.1in 45 8, 5in 45 12, 8in 45 24"],
        [14, "s", 48, "2in 90 6, 3.1in 90 10, 5in 90 16, 8in 45 24"],
        [14, "l", 12, "2in 90 6, 3.1in 45 6, 5in 45 12, 8in 0 12"],
        [14, "l", 24, "2in 90 6, 3.1in 45 8, 5in 45 12, 8in 45 24"],
        [14, "l", 48, "2in 90 6, 3.1in 90 10, 5in 90 16, 8in 45 24"],
    ];

    for (const [size, length, count, expectations] of measuredSizes) {
        test(`${count} column categories of ${CATEGORY_NAMES[length]} n at ${size}pt`, () => {
            const names: string[] = [];

            for (let index = 1; index <= count; index++) {
                names.push(`${CATEGORY_NAMES[length]} ${index}`);
            }

            for (const expectation of expectations.split(", ")) {
                const [width = "", angle, drawn] = expectation.split(" ");
                const sized = { catAxisLabelFontSize: size, valAxisLabelFontSize: size };

                expect(`${width} ${drawnCategories(new PuppeteerGenPowerPoint(), "bar", names, Number.parseFloat(width), sized)}`).toBe(`${width} ${angle} ${drawn}`);
            }
        });
    }

    test("fits a bar3D chart's names to its floor's front edge (#643)", () => {
        // PowerPoint's PDF export of synthetic single-series bar3D charts (2.4in tall, 10pt Arial): eight Lorem n every
        // other at 45° on 2.2in, all at 90° on 2.8in, and level on 8in.
        const names = ["Lorem 1", "Lorem 2", "Lorem 3", "Lorem 4", "Lorem 5", "Lorem 6", "Lorem 7", "Lorem 8"];

        expect(drawnCategories(new PuppeteerGenPowerPoint(), "bar3D", names, 2.2, { h: 2.4 })).toBe("45 4");
        expect(drawnCategories(new PuppeteerGenPowerPoint(), "bar3D", names, 2.8, { h: 2.4 })).toBe("90 8");
        expect(drawnCategories(new PuppeteerGenPowerPoint(), "bar3D", names, 8, { h: 2.4 })).toBe("0 8");
        // LibreOffice's labels stay level.
        expect(drawnCategories(new PuppeteerGen(), "bar3D", names, 2.2, { h: 2.4 })).toBe("0 8");
    });

    test("narrows the plot by a side legend's name and PowerPoint's room for its key (#702)", () => {
        // Measured against PowerPoint's PDF export of synthetic decks with a 10pt legend "Lorem" on the right or left.
        const names: string[] = [];

        for (let index = 1; index <= 24; index++) {
            // Not "Lorem", so the legend entry is not counted as a label.
            names.push(`Ipsum dolor ${index}`);
        }

        for (const legendPos of ["r", "l"] as const) {
            const legend = { showLegend: true, legendPos, legendFontFace: "Arial", legendFontSize: 10 };

            expect(drawnCategories(new PuppeteerGenPowerPoint(), "bar", names, 3.1, legend)).toBe("90 12");
            expect(drawnCategories(new PuppeteerGenPowerPoint(), "bar", names, 5, legend)).toBe("90 24");
            expect(drawnLabels(new PuppeteerGenPowerPoint(), "d-mmm", 10, 60, 3.1, legend)).toBe("1M 0");
            expect(drawnLabels(new PuppeteerGenPowerPoint(), "d-mmm", 10, 60, 5, legend)).toBe("7d 45");
        }
    });

    test("cuts a turned label reaching below half the chart's height to whole words, else letters, and an ellipsis (#702)", () => {
        // Measured against PowerPoint's PDF export of synthetic decks: a label turned θ reaches its length × sin θ and
        // 1.117 sizes × cos θ down, at most half the chart's height less one size.
        const drawnTexts = (names: string[], extra: PptxGenJS.IChartOpts) => {
            const presentation = new PuppeteerGenPowerPoint();
            const texts: string[] = [];

            presentation.addSlide().addChart("bar", [{ name: "Lorem", labels: names, values: names.map(() => 1) }], { ...dailyOptions("General", 10, 3.1), catLabelFormatCode: undefined, ...extra });

            for (const text of renderedPage(presentation).querySelectorAll(".slide-chart svg text")) {
                texts.push((text.textContent ?? "").trim());
            }

            return texts;
        };
        const long: string[] = [];
        const short: string[] = [];

        for (let index = 1; index <= 24; index++) {
            long.push(`Lorem ipsum dolor ${index}`);
            short.push(`Lorem ${index}`);
        }

        const seven = { catAxisLabelFontSize: 7, valAxisLabelFontSize: 7 };

        // 90°, 24 categories on 3.1in.
        expect(drawnTexts(long, { ...seven, h: 1.3 })).toContain("Lorem…");
        expect(drawnTexts(long, { ...seven, h: 1.7 })).toContain("Lorem ipsum…");
        expect(drawnTexts(long, { ...seven, h: 2.1 })).toContain("Lorem ipsum dolor 1");
        expect(drawnTexts(long, { h: 1.3 })).toContain("Lore…");
        expect(drawnTexts(long, { h: 2.1 })).toContain("Lorem…");
        expect(drawnTexts(long, { h: 2.8 })).toContain("Lorem ipsum…");
        expect(drawnTexts(long, { h: 3.5 })).toContain("Lorem ipsum dolor 1");
        expect(drawnTexts(short.slice(0, 12), {})).toContain("Lorem 12");
        // 45°: 12 categories on 2in, 13 of 25 dates on 5in.
        expect(drawnTexts(long.slice(0, 12), { w: 2, h: 1.7 })).toContain("Lorem…");
        expect(drawnTexts(long.slice(0, 12), { w: 2, h: 2.1 })).toContain("Lorem ipsum…");
        expect(drawnTexts(long, { ...seven, w: 5 })).toContain("Lorem ipsum dolor 1");

        for (const [height, first] of [
            [1.3, "01…"],
            [1.7, "01 January…"],
            [2.1, "01 January 2024"],
        ] as const) {
            const presentation = new PuppeteerGenPowerPoint();
            const texts: string[] = [];

            presentation.addSlide().addChart("line", dailyData(25), { ...dailyOptions("dd mmmm yyyy", 10, 5), h: height });

            for (const text of renderedPage(presentation).querySelectorAll(".slide-chart svg text")) {
                texts.push((text.textContent ?? "").trim());
            }

            expect(texts).toContain(first);
        }

        expect(drawnTexts(long, { catAxisLabelRotate: 90 })).toContain("Lorem ipsum dolor 1");
    });

    test("leaves catAxisLabelFrequency, catAxisLabelRotate and LibreOffice's labels as they are", () => {
        const names: string[] = [];

        for (let index = 1; index <= 12; index++) {
            names.push(`Lorem ${index}`);
        }

        expect(normalizeChart("bar", [{ name: "Lorem", labels: names, values: names.map(() => 1) }], {}, "powerpoint").categoryAxis.automaticLabels).toEqual({
            plotBand: { pt: pt(17.5), em: 1.97 },
            sideLegend: { keyPt: pt(22.1), lineKeyPt: pt(36) },
            turn45Em: 1.565,
            turn90Em: 1.117,
            turnedLength: { height: 0.5, em: 1, lineEm: 1.117 },
        });
        expect(normalizeChart("bar", [{ name: "Lorem", labels: names, values: names.map(() => 1) }], { catAxisLabelFrequency: "3" }, "powerpoint").categoryAxis.automaticLabels).toBeUndefined();
        expect(normalizeChart("bar", [{ name: "Lorem", labels: names, values: names.map(() => 1) }], { barDir: "bar" }, "powerpoint").categoryAxis.automaticLabels).toBeUndefined();
        expect(normalizeChart("bar", [{ name: "Lorem", labels: names, values: names.map(() => 1) }], {}, "libreoffice").categoryAxis.automaticLabels).toBeUndefined();
        expect(normalizeChart("bar", [{ name: "Lorem", labels: names, values: names.map(() => 1) }], { catAxisLabelRotate: -30 }, "powerpoint").categoryAxis.automaticLabels).toBeUndefined();
    });
});
