// Expansion of a core document (#1066): each page takes its template, Repeat and Bind nodes are filled from `data`, and
// blocks expand from the caller's library, into the plain DocumentSpec the schema checks and the deck draws. Pure: the
// input is read, never written, and every value in the result is new. Browser-safe.
import { checkedSpec, CoreValidationError, type CoreValidationIssue } from "./schema";
import type { BlockLibrary, DocumentInput, DocumentSpec } from "./spec";

/**
 * What expandSpec() and CoreOptions read the expansion from: `data` for Bind and Repeat nodes, `blocks` for blocks.
 *
 * @experimental The core spec may change in a minor release.
 */
export type ExpandOptions = { data?: unknown; blocks?: BlockLibrary };

// A data path: keys (as JavaScript names) and list indexes, such as `client.rows[0].total`.
const DATA_PATH = /^[A-Za-z_$][\w$]*(\[\d+\])*(\.[A-Za-z_$][\w$]*(\[\d+\])*)*$/;
const DATA_SEGMENT = /([A-Za-z_$][\w$]*)|\[(\d+)\]/g;
// Keys that reach outside the data through its prototype; never read, even as own keys.
const UNSAFE_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const ITEM_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const BLOCK_NAME = /^(.+)@([1-9]\d*)$/;
// Blocks inside blocks: deeper than this is a block that uses itself.
const MAX_BLOCK_DEPTH = 8;
const TEMPLATE_KEYS = new Set(["objects", "slots", "background", "pageNumber"]);
const BLOCK_USE_KEYS = new Set(["kind", "id", "use", "params"]);
const REPEAT_KEYS = new Set(["repeat", "as", "each", "nodes"]);
// The page fields a page takes from its template when it sets none.
const TEMPLATE_PAGE_FIELDS = ["background", "pageNumber"] as const;

type Plain = Record<string, unknown>;

/**
 * Where a node is read in: the repeat items in scope, the block whose parameters it reads (and how ids are named where
 * it is used), and how its ids are named.
 */
type Context = {
    readonly scope: readonly { name: string; value: unknown }[];
    readonly block: { use: string; params: Plain; idOf: (id: string) => string } | undefined;
    readonly depth: number;
    readonly idOf: (id: string) => string;
};

/** A node to expand: where the input has it (`src`, the path an issue names) and the context it is read in. */
type Entry = { node: unknown; src: string; context: Context };

function isPlain(value: unknown): value is Plain {
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
        return false;
    }

    const prototype: unknown = Object.getPrototypeOf(value);

    return prototype === Object.prototype || prototype === null;
}

/** A copy of `value` if it is JSON (plain objects, lists, strings, finite numbers, booleans, null). */
function jsonCopy(value: unknown): { kind: "json"; value: unknown } | { kind: "invalid" } {
    if (typeof value === "string" || typeof value === "boolean" || value === null || (typeof value === "number" && Number.isFinite(value))) {
        return { kind: "json", value };
    }

    if (Array.isArray(value)) {
        const items: unknown[] = [];

        for (const item of value) {
            const copy = jsonCopy(item);

            if (copy.kind === "invalid") {
                return copy;
            }

            items.push(copy.value);
        }

        return { kind: "json", value: items };
    }

    if (!isPlain(value)) {
        return { kind: "invalid" };
    }

    const entries: [string, unknown][] = [];

    for (const [key, item] of Object.entries(value)) {
        const copy = jsonCopy(item);

        if (copy.kind === "invalid") {
            return copy;
        }

        entries.push([key, copy.value]);
    }

    // fromEntries defines each key, so a "__proto__" key stays a key and sets no prototype.
    return { kind: "json", value: Object.fromEntries(entries) };
}

/** `node` as a Bind, Param or Repeat node, by its single key or its `repeat`. */
function nodeKind(node: Plain): "bind" | "param" | "repeat" | "block" | "other" {
    const keys = Object.keys(node);

    if (keys.length === 1 && typeof node.bind === "string") {
        return "bind";
    }

    if (keys.length === 1 && typeof node.param === "string") {
        return "param";
    }

    if (typeof node.repeat === "string") {
        return "repeat";
    }

    return node.kind === "block" ? "block" : "other";
}

/** `"a", "b" and "c"`, or `none`. */
function names(list: readonly string[]): string {
    return list.length === 0 ? "none" : list.map(name => JSON.stringify(name)).join(", ");
}

/**
 * The document with its templates, Repeat and Bind nodes and blocks expanded, and `sources`, the input path of each
 * list item and bound value of the result by its path, so an issue the schema finds in the result names where the input
 * has it (sourcePath). Every problem of the expansion itself is in `issues`.
 */
function expandDocument(input: unknown, options: ExpandOptions): { document: unknown; issues: CoreValidationIssue[]; sources: Map<string, string> } {
    const issues: CoreValidationIssue[] = [];
    const sources = new Map<string, string>();
    const issue = (path: string, message: string): void => {
        issues.push({ path, message });
    };
    const blocks: Plain = isPlain(options.blocks) ? options.blocks : {};

    /** The value at a data path, from the repeat item it names or from `data`. */
    const read = (path: string, context: Context): { kind: "value"; value: unknown } | { kind: "missing"; message: string } => {
        if (!DATA_PATH.test(path)) {
            return { kind: "missing", message: `"${path}" is not a data path: write keys and indexes, such as "client.name" or "rows[0].total"` };
        }

        const segments = [...path.matchAll(DATA_SEGMENT)];
        const first = segments[0]?.[1] ?? "";
        let item: { name: string; value: unknown } | undefined;

        for (const named of context.scope) {
            item = named.name === first ? named : item;
        }

        if (item === undefined && !("data" in options)) {
            return { kind: "missing", message: `no data at "${path}": no "data" option was given` };
        }

        let value = item === undefined ? options.data : item.value;
        let at = item === undefined ? "data" : `"${first}"`;

        for (const [index, segment] of segments.entries()) {
            const [, key, position] = segment;

            if (index === 0 && item !== undefined) {
                continue;
            }

            if (key !== undefined) {
                if (UNSAFE_KEYS.has(key)) {
                    return { kind: "missing", message: `"${path}" reads "${key}", which is not data` };
                }

                if (!isPlain(value) || !Object.hasOwn(value, key)) {
                    return { kind: "missing", message: `no data at "${path}": ${at} has no key "${key}"` };
                }

                value = value[key];
                at = `"${path.slice(0, (segment.index ?? 0) + segment[0].length)}"`;
                continue;
            }

            const number = Number(position);

            if (!Array.isArray(value) || number >= value.length) {
                return { kind: "missing", message: `no data at "${path}": ${at} has no item ${number}` };
            }

            value = value[number];
            at = `"${path.slice(0, (segment.index ?? 0) + segment[0].length)}"`;
        }

        return { kind: "value", value };
    };

    /** `node` expanded: Bind and Param nodes replaced, lists expanded, ids named by the context; `dst` is its result path. */
    const walk = (node: unknown, src: string, dst: string, context: Context): unknown => {
        if (Array.isArray(node)) {
            return walkList(
                node.map((item: unknown, index) => ({ node: item, src: `${src}[${index}]`, context })),
                dst,
                walk,
            );
        }

        if (!isPlain(node)) {
            return node;
        }

        const kind = nodeKind(node);

        if (kind === "bind") {
            // `as`: nodeKind found a string `bind`.
            const path = node.bind as string;

            if (context.block) {
                issue(src, `block ${context.block.use} reads only its parameters, not data: give the value to a parameter, as { bind: "${path}" } where the block is used`);

                return node;
            }

            const found = read(path, context);
            const copy = found.kind === "value" ? jsonCopy(found.value) : undefined;

            if (found.kind === "missing") {
                issue(src, found.message);
            } else if (copy?.kind !== "json") {
                issue(src, `the data at "${path}" is not a JSON value`);
            }

            sources.set(dst, `${src} (data "${path}")`);

            return copy?.kind === "json" ? copy.value : node;
        }

        if (kind === "param") {
            // `as`: nodeKind found a string `param`.
            const name = node.param as string;

            if (!context.block) {
                issue(src, `{ param: "${name}" } stands for a block's parameter, only in a block's objects`);

                return node;
            }

            if (!Object.hasOwn(context.block.params, name)) {
                issue(src, `block ${context.block.use} has no parameter "${name}"; it has ${names(Object.keys(context.block.params))}`);

                return node;
            }

            return context.block.params[name];
        }

        if (kind === "repeat" || kind === "block") {
            issue(src, `a ${kind === "repeat" ? "repeat" : "block"} stands for list items, so it goes in a list`);

            return node;
        }

        const entries: [string, unknown][] = [];

        for (const [key, value] of Object.entries(node)) {
            const keyDst = dst ? `${dst}.${key}` : key;

            if (key === "id" && typeof value === "string") {
                entries.push([key, context.idOf(value)]);
            } else if (key === "id" && isPlain(value) && nodeKind(value) === "param") {
                // An id from a parameter is named where the block is used, as the parameter was before #1095, so a repeat
                // keeps it unique.
                const resolved = walk(value, src ? `${src}.${key}` : key, keyDst, context);

                entries.push([key, typeof resolved === "string" && context.block ? context.block.idOf(resolved) : resolved]);
            } else if (key === "continue" && node.kind === "flow" && isPlain(value)) {
                entries.push([key, flowContinue(value, src ? `${src}.${key}` : key, keyDst, context)]);
            } else if (key === "component" && node.kind === "component") {
                // Component props are the component's own JSON, never expanded; the schema copies them.
                entries.push([key, value]);
            } else {
                entries.push([key, walk(value, src ? `${src}.${key}` : key, keyDst, context)]);
            }
        }

        return Object.fromEntries(entries);
    };

    /**
     * A flow's `continue` with its `template` expanded: the template's objects before the flow's `slot` as `under`, those
     * after it as `over`, other slots with their defaults, and the template's background and page number unless it sets
     * its own. Their ids stay as the template has them; the layout names them after each page (docs/CORE.md).
     */
    const flowContinue = (node: Plain, src: string, dst: string, context: Context): unknown => {
        const { template: name, slot, ...fields } = node;

        if (name === undefined) {
            if (slot !== undefined) {
                issue(`${src}.slot`, "a slot is a template's: name the template too");
            }

            return walk(fields, src, dst, context);
        }

        const template = typeof name === "string" ? templates.get(name) : undefined;

        if (template === undefined) {
            issue(`${src}.template`, `no template ${JSON.stringify(name)}; the document has ${names([...templates.keys()])}`);

            return walk(fields, src, dst, context);
        }

        for (const key of ["under", "over"]) {
            if (Object.hasOwn(fields, key)) {
                issue(`${src}.${key}`, `the objects of template ${name} are the continuation's; leave out "${key}"`);
            }
        }

        const templateSrc = `templates.${name}`;
        // The template reads the data the flow reads, even in a block; its ids are named per page when it is laid out.
        const templateContext: Context = { ...context, block: undefined, idOf: id => id };
        const under: Entry[] = [];
        const over: Entry[] = [];
        const markers: string[] = [];
        let into = under;

        // `as`: the templates map holds only templates whose `objects` is a list, checked when it was read.
        for (const [index, object] of (template.objects as unknown[]).entries()) {
            if (!isPlain(object) || object.kind !== "slot" || typeof object.name !== "string") {
                into.push({ node: object, src: `${templateSrc}.objects[${index}]`, context: templateContext });
                continue;
            }

            markers.push(object.name);

            if (object.name === slot) {
                into = over;
                continue;
            }

            const fill = isPlain(template.slots) && Object.hasOwn(template.slots, object.name) ? template.slots[object.name] : [];

            for (const [fillIndex, fillObject] of (Array.isArray(fill) ? fill : []).entries()) {
                into.push({ node: fillObject, src: `${templateSrc}.slots.${object.name}[${fillIndex}]`, context: templateContext });
            }
        }

        if (slot !== undefined && !markers.includes(String(slot))) {
            issue(`${src}.slot`, `template ${name} has no slot ${JSON.stringify(slot)}; it has ${names(markers)}`);
        }

        const pageFields: [string, unknown][] = [];

        for (const field of TEMPLATE_PAGE_FIELDS) {
            if (!Object.hasOwn(fields, field) && Object.hasOwn(template, field)) {
                sources.set(`${dst}.${field}`, `${templateSrc}.${field}`);
                pageFields.push([field, walk(template[field], `${templateSrc}.${field}`, `${dst}.${field}`, templateContext)]);
            }
        }

        // `as`: walk() of a plain object gives a plain object.
        return { ...(walk(fields, src, dst, context) as Plain), ...Object.fromEntries(pageFields), under: walkList(under, `${dst}.under`, walk), over: walkList(over, `${dst}.over`, walk) };
    };

    /** The objects a block use stands for, each with its source path and the block's context. */
    const blockEntries = (node: Plain, src: string, context: Context): Entry[] => {
        for (const key of Object.keys(node)) {
            if (!BLOCK_USE_KEYS.has(key)) {
                issue(`${src}.${key}`, `Unrecognized key: "${key}"; a block use has kind, id, use and params`);
            }
        }

        const use = node.use;
        const name = typeof use === "string" ? BLOCK_NAME.exec(use) : null;

        if (typeof use !== "string" || name === null) {
            issue(`${src}.use`, 'expected a block as "name@version", such as "disclaimer@2"');

            return [];
        }

        const definition = Object.hasOwn(blocks, use) ? blocks[use] : undefined;

        if (!isPlain(definition) || !Array.isArray(definition.objects)) {
            const versions: string[] = [];

            for (const key of Object.keys(blocks)) {
                versions.push(...(key.startsWith(`${name[1]}@`) ? [key.slice(name[1]!.length + 1)] : []));
            }

            const message =
                definition !== undefined
                    ? `block ${use} of the "blocks" option is not { objects, params? }`
                    : versions.length
                      ? `block ${name[1]} has no version ${name[2]}; the "blocks" option has versions ${versions.join(", ")}`
                      : `no block ${name[1]} in the "blocks" option`;

            issue(`${src}.use`, message);

            return [];
        }

        if (context.depth >= MAX_BLOCK_DEPTH) {
            issue(src, `blocks nest more than ${MAX_BLOCK_DEPTH} deep at ${use}: does a block use itself?`);

            return [];
        }

        // The use's parameters are expanded where the block is used: from data, or the parameters of the block around it.
        // Each value is walked on its own, so a parameter named `id` is not renamed as a spec id.
        let given: unknown = {};

        if (isPlain(node.params) && nodeKind(node.params) === "other") {
            const entries: [string, unknown][] = [];

            for (const [key, value] of Object.entries(node.params)) {
                entries.push([key, walk(value, `${src}.params.${key}`, `(params).${key}`, context)]);
            }

            given = Object.fromEntries(entries);
        } else if (node.params !== undefined) {
            given = walk(node.params, `${src}.params`, "(params)", context);
        }

        const declared = isPlain(definition.params) ? definition.params : {};
        const params: Plain = {};

        if (!isPlain(given)) {
            issue(`${src}.params`, "expected the block's parameters as an object");

            return [];
        }

        for (const key of Object.keys(given)) {
            if (!Object.hasOwn(declared, key)) {
                issue(`${src}.params.${key}`, `block ${use} has no parameter "${key}"; it has ${names(Object.keys(declared))}`);
            }
        }

        for (const [key, declaration] of Object.entries(declared)) {
            const { type, default: fallback } = isPlain(declaration) ? declaration : {};
            const copy = fallback === undefined ? undefined : jsonCopy(fallback);
            const value = Object.hasOwn(given, key) ? given[key] : copy?.kind === "json" ? copy.value : undefined;

            if (value === undefined) {
                issue(`${src}.params`, `block ${use} needs the parameter "${key}"`);
                continue;
            }

            if (typeof type === "string" && typeof value !== type) {
                issue(`${src}.params.${key}`, `block ${use} takes a ${type} as "${key}"`);
            }

            params[key] = value;
        }

        const useId = typeof node.id === "string" ? context.idOf(node.id) : undefined;
        let missingId = false;
        const blockContext: Context = {
            scope: [],
            block: { use, params, idOf: context.idOf },
            depth: context.depth + 1,
            idOf: id => {
                if (useId === undefined && !missingId) {
                    missingId = true;
                    issue(src, `block ${use} has ids, which are named "<the use's id>/<id>": give the use an id`);
                }

                return `${useId ?? ""}/${id}`;
            },
        };
        const entries: Entry[] = [];

        for (const [index, object] of definition.objects.entries()) {
            entries.push({ node: object, src: `${src} > ${use} > objects[${index}]`, context: blockContext });
        }

        return entries;
    };

    /** The list of `entries` expanded: a Repeat once per item, a block as its objects, each item by `item`. */
    const walkList = (entries: readonly Entry[], dst: string, item: (node: unknown, src: string, dst: string, context: Context) => unknown): unknown[] => {
        const list: unknown[] = [];
        const add = (entry: Entry): void => {
            const { node, src, context } = entry;
            const kind = isPlain(node) ? nodeKind(node) : "other";

            if (isPlain(node) && kind === "repeat") {
                // `as`: nodeKind found a string `repeat`.
                const path = node.repeat as string;
                const name = node.as ?? "item";

                for (const key of Object.keys(node)) {
                    if (!REPEAT_KEYS.has(key)) {
                        issue(`${src}.${key}`, `Unrecognized key: "${key}"; a repeat has repeat, as, and each or nodes`);
                    }
                }

                if (context.block) {
                    issue(src, `block ${context.block.use} reads only its parameters, not data: a block cannot repeat`);

                    return;
                }

                if (typeof name !== "string" || !ITEM_NAME.test(name) || UNSAFE_KEYS.has(name)) {
                    issue(`${src}.as`, 'expected a name for the item, such as "row": letters, digits and _');

                    return;
                }

                // `each` is one node per item; `nodes` several, in order (an array `each` would be one row of cells).
                const hasEach = Object.hasOwn(node, "each");

                if (hasEach === Object.hasOwn(node, "nodes")) {
                    issue(`${src}.each`, hasEach ? "expected either each or nodes, not both" : "expected what to repeat for each item, as each or nodes");

                    return;
                }

                if (!hasEach && !Array.isArray(node.nodes)) {
                    issue(`${src}.nodes`, "expected a list of the nodes to repeat for each item");

                    return;
                }

                const found = read(path, context);

                if (found.kind === "missing") {
                    issue(`${src}.repeat`, found.message);

                    return;
                }

                if (!Array.isArray(found.value)) {
                    issue(`${src}.repeat`, `the data at "${path}" is not a list`);

                    return;
                }

                for (const [index, value] of found.value.entries()) {
                    const itemContext = { ...context, scope: [...context.scope, { name, value }], idOf: (id: string) => context.idOf(`${id}/${index}`) };

                    if (hasEach) {
                        add({ node: node.each, src: `${src}.each`, context: itemContext });
                        continue;
                    }

                    for (const [nodeIndex, inner] of (node.nodes as unknown[]).entries()) {
                        add({ node: inner, src: `${src}.nodes[${nodeIndex}]`, context: itemContext });
                    }
                }

                return;
            }

            if (isPlain(node) && kind === "block") {
                for (const inner of blockEntries(node, src, context)) {
                    add(inner);
                }

                return;
            }

            const at = `${dst}[${list.length}]`;

            sources.set(at, src);
            list.push(item(node, src, at, context));
        };

        for (const entry of entries) {
            add(entry);
        }

        return list;
    };

    if (!isPlain(input)) {
        return { document: input, issues, sources };
    }

    // The templates' own shape, checked once; their objects are checked on each page that uses them.
    const templates = new Map<string, Plain>();
    const templateInput = input.templates;

    if (templateInput !== undefined && !isPlain(templateInput)) {
        issue("templates", "expected the templates as an object, by name");
    }

    for (const [name, template] of Object.entries(isPlain(templateInput) ? templateInput : {})) {
        const at = `templates.${name}`;

        if (!isPlain(template) || !Array.isArray(template.objects)) {
            issue(at, "expected a template: { objects, slots?, background?, pageNumber? }");
            continue;
        }

        const markers: string[] = [];

        for (const key of Object.keys(template)) {
            if (!TEMPLATE_KEYS.has(key)) {
                issue(`${at}.${key}`, `Unrecognized key: "${key}"; a template has objects, slots, background and pageNumber`);
            }
        }

        for (const [index, object] of template.objects.entries()) {
            if (!isPlain(object) || object.kind !== "slot") {
                continue;
            }

            if (typeof object.name !== "string" || Object.keys(object).length !== 2) {
                issue(`${at}.objects[${index}]`, 'expected a slot as { kind: "slot", name }');
            } else if (markers.includes(object.name)) {
                issue(`${at}.objects[${index}].name`, `slot "${object.name}" is already in the template`);
            } else {
                markers.push(object.name);
            }
        }

        if (template.slots !== undefined && !isPlain(template.slots)) {
            issue(`${at}.slots`, "expected the slots' default objects as an object, by slot name");
        }

        for (const [slot, objects] of Object.entries(isPlain(template.slots) ? template.slots : {})) {
            if (!markers.includes(slot)) {
                issue(`${at}.slots.${slot}`, `no { kind: "slot", name: "${slot}" } in the template's objects; it has slots ${names(markers)}`);
            } else if (!Array.isArray(objects)) {
                issue(`${at}.slots.${slot}`, "expected the slot's default objects as a list");
            }
        }

        templates.set(name, template);
    }

    /** A page: its template's objects, slots filled, under its own objects, and its template's page fields; then expanded. */
    const page = (node: unknown, src: string, dst: string, context: Context): unknown => {
        if (!isPlain(node) || node.template === undefined) {
            if (isPlain(node) && node.slots !== undefined) {
                issue(`${src}.slots`, "slots fill a template's slots, and this page has no template");
            }

            return walk(node, src, dst, context);
        }

        const { template: name, slots, objects = [], ...fields } = node;
        const template = typeof name === "string" ? templates.get(name) : undefined;

        if (template === undefined) {
            issue(`${src}.template`, `no template ${JSON.stringify(name)}; the document has ${names([...templates.keys()])}`);

            return walk({ ...fields, objects }, src, dst, context);
        }

        if (!Array.isArray(objects)) {
            return walk({ ...fields, objects }, src, dst, context);
        }

        // The template's nodes are named after the page: its id, or its place in the expanded document.
        const pageName = typeof fields.id === "string" ? context.idOf(fields.id) : `page${dst.slice("pages[".length, -1)}`;
        const templateContext: Context = { ...context, idOf: id => `${pageName}/${id}` };
        const templateSrc = `templates.${name}`;
        // `as`: the templates map holds only templates whose `objects` is a list, checked above.
        const templateObjects = template.objects as unknown[];
        const defaults = isPlain(template.slots) ? template.slots : {};
        const filled = slots === undefined ? {} : slots;
        const markers: string[] = [];
        const entries: Entry[] = [];

        for (const [index, object] of templateObjects.entries()) {
            if (!isPlain(object) || object.kind !== "slot" || typeof object.name !== "string") {
                entries.push({ node: object, src: `${templateSrc}.objects[${index}]`, context: templateContext });
                continue;
            }

            const slot = object.name;
            const own = isPlain(filled) && Object.hasOwn(filled, slot) ? filled[slot] : undefined;
            const fallback = Object.hasOwn(defaults, slot) ? defaults[slot] : [];
            const [fill, fillSrc, fillContext] = own === undefined ? [fallback, `${templateSrc}.slots.${slot}`, templateContext] : [own, `${src}.slots.${slot}`, context];

            markers.push(slot);
            for (const [fillIndex, fillObject] of (Array.isArray(fill) ? fill : []).entries()) {
                entries.push({ node: fillObject, src: `${fillSrc}[${fillIndex}]`, context: fillContext });
            }

            if (own !== undefined && !Array.isArray(own)) {
                issue(`${src}.slots.${slot}`, "expected the slot's objects as a list");
            }
        }

        if (!isPlain(filled)) {
            issue(`${src}.slots`, "expected the slots' objects as an object, by slot name");
        }

        for (const slot of Object.keys(isPlain(filled) ? filled : {})) {
            if (!markers.includes(slot)) {
                issue(`${src}.slots.${slot}`, `template ${name} has no slot "${slot}"; it has ${names(markers)}`);
            }
        }

        for (const [index, object] of objects.entries()) {
            entries.push({ node: object, src: `${src}.objects[${index}]`, context });
        }

        const expanded = walk(fields, src, dst, context);
        const pageFields: [string, unknown][] = [];

        for (const field of TEMPLATE_PAGE_FIELDS) {
            if (!Object.hasOwn(fields, field) && Object.hasOwn(template, field)) {
                sources.set(`${dst}.${field}`, `${templateSrc}.${field}`);
                pageFields.push([field, walk(template[field], `${templateSrc}.${field}`, `${dst}.${field}`, templateContext)]);
            }
        }

        // `as`: walk() of a plain object gives a plain object.
        return { ...(expanded as Plain), ...Object.fromEntries(pageFields), objects: walkList(entries, `${dst}.objects`, walk) };
    };

    const root: Context = { scope: [], block: undefined, depth: 0, idOf: id => id };
    const fields: [string, unknown][] = [];

    for (const [key, value] of Object.entries(input)) {
        if (key === "templates") {
            continue;
        }

        fields.push([
            key,
            key === "pages" && Array.isArray(value)
                ? walkList(
                      value.map((item: unknown, index) => ({ node: item, src: `pages[${index}]`, context: root })),
                      "pages",
                      page,
                  )
                : walk(value, key, key, root),
        ]);
    }

    return { document: Object.fromEntries(fields), issues, sources };
}

/** Where the input has the node at `path` of the expanded document: the longest prefix `sources` knows, and the rest. */
function sourcePath(path: string, sources: ReadonlyMap<string, string>): string {
    let end = path.length;

    while (end > 0) {
        const source = sources.get(path.slice(0, end));

        if (source !== undefined) {
            return `${source}${path.slice(end)}`;
        }

        end = Math.max(path.lastIndexOf(".", end - 1), path.lastIndexOf("[", end - 1));
    }

    return path;
}

/**
 * The document expanded and checked, or every problem in it: those of the expansion, then the schema's, each at the
 * path the input has it (a template's object at `templates.<name>.objects[i]`, a block's at `<use> > name@version >
 * objects[i]`, a bound value with its data path), less those inside a node the expansion already refused.
 */
export function checkedExpansion(input: unknown, options: ExpandOptions): { kind: "valid"; spec: DocumentSpec } | { kind: "invalid"; issues: CoreValidationIssue[] } {
    const { document, issues, sources } = expandDocument(input, options);
    const checked = checkedSpec(document);

    if (checked.kind === "valid" && issues.length === 0) {
        return checked;
    }

    const listed = new Set<string>();
    const all: CoreValidationIssue[] = [];

    for (const found of [...issues, ...(checked.kind === "invalid" ? checked.issues : [])]) {
        const expansion = issues.includes(found);
        const path = expansion ? found.path : sourcePath(found.path, sources);
        let refused = false;

        // An issue under one of expansion's own follows from it. Expansion's own issues at the same path (a repeat's
        // template, refused for each row) never refuse each other, so the shortest path always stays listed.
        for (const own of issues) {
            refused ||= own !== found && path.startsWith(own.path) && !(expansion && path === own.path);
        }

        // A template's object is checked on each page that uses it, and says the same each time.
        if (!refused && !listed.has(`${path}\n${found.message}`)) {
            listed.add(`${path}\n${found.message}`);
            all.push({ path, message: found.message });
        }
    }

    return { kind: "invalid", issues: all };
}

/**
 * The DocumentSpec a document stands for: each page on a template with the template's objects under its own, its
 * slots filled and the template's background and page number unless it sets its own; Repeat and Bind nodes filled from
 * `options.data`; blocks replaced by their objects from `options.blocks`; ids inside templates, repeats and blocks
 * named as docs/CORE.md ("Expansion") says. toModel(), toHtml() and toPdf() draw this spec. Throws CoreValidationError
 * listing every problem; the input is copied, never modified, and the same input gives the same spec.
 *
 * @experimental The core spec may change in a minor release.
 */
export function expandSpec(spec: DocumentInput, options: ExpandOptions = {}): DocumentSpec {
    const checked = checkedExpansion(spec, options);

    if (checked.kind === "invalid") {
        throw new CoreValidationError(checked.issues);
    }

    return checked.spec;
}
