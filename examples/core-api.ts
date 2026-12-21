// The experimental core spec API: a document as plain JSON data, drawn without PptxGenJS calls.
// Run: node examples/core-api.ts (writes core-api.pdf and core-api.json to the working directory; no network access).
import { writeFile } from "node:fs/promises";
import { closeDefaultRenderer } from "@pdflapas/pptxgenjs";
import { component, type CoreOptions, type DocumentSpec, image, shape, svg, table, text, toPdf } from "@pdflapas/pptxgenjs/core";

// A 1x1 gray PNG.
const png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR4nGNoAAAAggCBd81ytgAAAABJRU5ErkJggg==";
const chart = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 30 20"><rect x="2" y="8" width="6" height="12" fill="#2E75B6"/><rect x="12" y="4" width="6" height="16" fill="#2E75B6"/><rect x="22" y="0" width="6" height="20" fill="#ED7D31"/></svg>`;

// Units are PptxGenJS's: frames in inches or "50%" of the page, sizes and spacing in points, colours "#RRGGBB".
const spec: DocumentSpec = {
    version: 1,
    pageSize: "16:9",
    pages: [
        {
            objects: [
                text({ x: 0.5, y: 0.3, w: 9, h: 0.8 }, [{ runs: ["Quarterly ", { text: "results", bold: true, color: "#2E75B6" }], size: 32 }]),
                shape({ x: 0.5, y: 1.3, w: 4, h: 1.6 }, { preset: "roundRect" }, { fill: "#EEF2FF", line: { color: "#2E75B6", width: 1 } }),
                text({ x: 0.7, y: 1.4, w: 3.6, h: 1.4 }, "Revenue up 12%\nCosts flat", { style: { size: 18 }, valign: "middle" }),
                image({ x: 5, y: 1.3, w: 1.6, h: 1.6 }, { data: png }, { altText: "Gray square" }),
                svg({ x: 7, y: 1.3, w: 2.4, h: 1.6 }, chart, { altText: "Revenue by quarter" }),
                component({ x: 0.5, y: 3.2, w: 4, h: 1 }, { type: "acme/note", version: 1, props: { text: "Figures are unaudited." } }),
            ],
        },
        {
            objects: [
                table(
                    { x: 0.5, y: 0.5 },
                    [
                        [
                            { content: "Region", bold: true, fill: "#DDDDDD" },
                            { content: "Q1", bold: true, fill: "#DDDDDD", align: "right" },
                        ],
                        ["North", { content: "12", align: "right" }],
                        ["South", { content: "9", align: "right" }],
                    ],
                    { columns: [3, 1.5], style: { size: 14, border: { color: "#999999", width: 1 } } },
                ),
            ],
        },
    ],
};

// A component's definition is code, so it is registered for each build, not stored in the spec.
const components: CoreOptions["components"] = registrar => {
    registrar.registerComponent<{ text: string }>("acme/note", 1, {
        validate: props => {
            if (typeof props.text !== "string") {
                throw new Error("acme/note needs a text prop");
            }
        },
        render: props => `<div style="font-family: Calibri; font-size: 14px; color: #555555">${props.text.replaceAll("&", "&amp;").replaceAll("<", "&lt;")}</div>`,
    });
};

// The spec is JSON: store it, send it, build it later.
await writeFile("core-api.json", JSON.stringify(spec, null, 2));
// Default target "powerpoint" and the shared WASM renderer; a spec that is not valid throws CoreValidationError.
const { value: pdf, warnings } = await toPdf(spec, { components });

await writeFile("core-api.pdf", pdf);
console.log(`Wrote core-api.pdf (${pdf.length} bytes, ${warnings.length} warnings) and core-api.json`);
await closeDefaultRenderer();
