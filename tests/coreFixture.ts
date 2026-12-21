// A core spec with every kind of object (#459), shared by tests that build it in this process and in a fresh one.
import { component, type DocumentSpec, image, shape, svg, table, text, toHtml } from "../packages/pptxgenjs/src/core/node";

const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
// Ids inside an SVG are scoped per object, so two copies must not clash.
const SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 4 4"><defs><clipPath id="c"><rect width="2" height="4"/></clipPath></defs><circle clip-path="url(#c)" cx="2" cy="2" r="2"/></svg>';
const rows: string[][] = [["Name", "Value"]];

for (let index = 1; index <= 30; index++) {
    rows.push([`Row ${index}`, `Value ${index}`]);
}

const SPEC: DocumentSpec = {
    version: 1,
    pageSize: "16:9",
    pages: [
        {
            objects: [
                text({ x: 1, y: 0.5, w: 8, h: 1 }, [{ runs: ["Quarterly ", { text: "results", bold: true }] }]),
                shape({ x: 1, y: 2, w: 2, h: 1 }, { preset: "roundRect" }, { fill: "#2E75B6" }),
                image({ x: 4, y: 2, w: 1, h: 1 }, { data: PNG }),
                component({ x: 6, y: 2, w: 2, h: 1 }, { type: "badge", version: 1, props: { label: "Badge" } }),
                svg({ x: 1, y: 3.5, w: 1, h: 1 }, SVG),
                svg({ x: 3, y: 3.5, w: 1, h: 1 }, SVG),
            ],
        },
        { objects: [table({ x: 0.5, y: 0.5 }, rows, { columns: [3, 3], paginate: { headerRows: 1 } })] },
    ],
};

/** The HTML of the core fixture spec. */
export async function coreFixtureHtml(): Promise<string> {
    const { value } = await toHtml(SPEC, {
        components: registrar => {
            registrar.registerComponent<{ label: string }>("badge", 1, { render: ({ label }, { idPrefix }) => `<p id="${idPrefix}-badge">${label}</p>` });
        },
    });

    return value.html;
}
