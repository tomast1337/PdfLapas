import { type ComponentType, createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { z } from "zod";
import { type ComponentDefinition, type ComponentProps, parseComponentProps } from "@pdflapas/pptxgenjs/html";

/** Structural interface keeps the optional adapter independent of the renderer runtime. */
export type ReactComponentRegistrar = {
    registerComponent(type: string, version: number, definition: ComponentDefinition): unknown;
};

/**
 * `schema` or `parseProps` checks the saved props before the component sees them. One is required: the props come from the
 * model, which may be stored or built by someone else. A component that trusts its model says so with
 * `parseProps: props => props as Props`.
 */
export type ReactComponentOptions<Props extends object> = { schema: z.ZodType<Props>; parseProps?: never } | { schema?: never; parseProps: (props: ComponentProps) => Props };

/** Register a synchronous React-to-HTML renderer. React code never enters the saved document. */
export function registerReactComponent<Props extends object, Presentation extends ReactComponentRegistrar>(
    presentation: Presentation,
    type: string,
    version: number,
    component: ComponentType<Props>,
    options: ReactComponentOptions<NoInfer<Props>>,
): Presentation {
    // `?? {}`: JavaScript callers get past the type.
    const { schema, parseProps }: { schema?: z.ZodType<Props>; parseProps?: (props: ComponentProps) => Props } = options ?? {};

    if (schema && parseProps) {
        throw new Error("Choose a component schema or parseProps, not both");
    }

    const parse = schema ? (props: ComponentProps) => parseComponentProps(schema, props) : parseProps;

    if (!parse) {
        throw new TypeError(`registerReactComponent("${type}") needs a schema or parseProps to check the saved props`);
    }

    presentation.registerComponent(type, version, {
        render: (savedProps, context) => {
            const props = parse(savedProps);

            // The object's position gives each static React tree its own useId namespace, the same on every render.
            return renderToStaticMarkup(createElement(component, props), { identifierPrefix: `pptx-react-${context.idPrefix}-` });
        },
    });

    return presentation;
}
