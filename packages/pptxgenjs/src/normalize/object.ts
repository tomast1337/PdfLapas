import type PptxGenJS from "pptxgenjs";
import type { NormalizedObjectStyle } from "@pdflapas/model";
import type { PageSize } from "#src/pageLayouts";
import { normalizeGeometry, normalizeTransform, type PositionOptions, type TransformOptions } from "./geometry";
import { normalizeFill, normalizeLine, normalizeShadow } from "./style";
import { DEFAULT_RENDERING_TARGET, type RenderingTarget } from "#src/target/index";
import { SPEC_ID, specId } from "./specId";

/**
 * PdfLapas options of every slide object beyond PptxGenJS's: `allowOverlap: true` marks an object meant to overlap others,
 * so layoutWarnings() reports no `overlap` for it (docs/SNAPSHOTS.md). Nothing draws differently.
 */
export type LayoutOptions = { allowOverlap?: boolean };

export type ObjectStyleOptions = {
    objectName?: string;
    fill?: PptxGenJS.ShapeFillProps;
    line?: PptxGenJS.ShapeLineProps;
    shadow?: PptxGenJS.ShadowProps;
} & PositionOptions &
    TransformOptions &
    LayoutOptions;

export type NormalizeObjectFlags = {
    fill?: boolean;
    line?: boolean;
    shadow?: boolean;
};

export function normalizeObjectStyle(options: ObjectStyleOptions, defaults: PositionOptions, pageSize: PageSize, objectName: string, flags: NormalizeObjectFlags = {}, target: RenderingTarget = DEFAULT_RENDERING_TARGET): NormalizedObjectStyle {
    const transform = normalizeTransform(options);

    return {
        geometry: normalizeGeometry(options, defaults, pageSize),
        transform,
        fill: flags.fill ? normalizeFill(options.fill) : undefined,
        line: flags.line ? normalizeLine(options.line) : undefined,
        shadow: flags.shadow ? normalizeShadow(options.shadow, transform, target) : undefined,
        objectName: options.objectName ?? objectName,
        ...(options.allowOverlap === true ? { allowOverlap: true } : {}),
        ...specId(options, SPEC_ID),
    };
}
