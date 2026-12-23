/**
 * Caller markup (chart SVG, component HTML) parsed and serialized with parse5, the parser and serializer
 * jsdom uses, so the bytes are the ones jsdom's `innerHTML` and `outerHTML` gave, without a DOM.
 */
import { type DepthLimitedTree, parseWithinDepth } from "@pdflapas/model";
import { type DefaultTreeAdapterTypes, defaultTreeAdapter, html, parseFragment, serialize as parse5Serialize, serializeOuter as parse5SerializeOuter } from "parse5";
import type { Html } from "./markup";

// Scripting off, as jsdom parses and serializes, and as Blitz parses: a `<noscript>` holds elements, not text (#1134).
// `as Html`: the serializer escapes every text and attribute value it writes.
/** `outerHTML` of a parsed element. */
export const serializeOuter = (node: DefaultTreeAdapterTypes.Element): Html => parse5SerializeOuter(node, { scriptingEnabled: false }) as Html;
/** `innerHTML` of a fragment. */
export const serialize = (node: DefaultTreeAdapterTypes.DocumentFragment): Html => parse5Serialize(node, { scriptingEnabled: false }) as Html;

export type FragmentElement = DefaultTreeAdapterTypes.Element;
type FragmentParent = DefaultTreeAdapterTypes.ParentNode;

export const HTML_NAMESPACE = html.NS.HTML;
export const SVG_NAMESPACE = html.NS.SVG;

/**
 * Parses `markup` as `innerHTML` does: as the content of a `<div>` or of a `<template>`
 * (what parse5 and jsdom's `template.innerHTML` use). `too-deep` when its elements nest deeper than `maxDepth`.
 */
export function parseMarkup(markup: string, context: "div" | "template", maxDepth: number): DepthLimitedTree<DefaultTreeAdapterTypes.DocumentFragment> {
    return parseWithinDepth(
        defaultTreeAdapter,
        treeAdapter => (context === "div" ? parseFragment(defaultTreeAdapter.createElement(context, html.NS.HTML, []), markup, { scriptingEnabled: false, treeAdapter }) : parseFragment(markup, { scriptingEnabled: false, treeAdapter })),
        "fragment",
        maxDepth,
    );
}

function isElement(node: DefaultTreeAdapterTypes.ChildNode): node is FragmentElement {
    return "tagName" in node;
}

/** The first element child of `parent` (`firstElementChild`); `none` when it has only text, comments or nothing. */
export function firstElementChild(parent: FragmentParent): { kind: "element"; element: FragmentElement } | { kind: "none" } {
    const element = parent.childNodes.find(isElement);

    return element === undefined ? { kind: "none" } : { kind: "element", element };
}

/** Every element below `parent`, in tree order (`querySelectorAll("*")`). */
export function* descendants(parent: FragmentParent): Generator<FragmentElement> {
    for (const child of parent.childNodes) {
        if (!isElement(child)) {
            continue;
        }

        yield child;
        yield* descendants(child);
    }
}

/** The attribute's name as the DOM's `Attr.name` gives it, with its prefix (`xlink:href`). */
export function attributeName(attribute: FragmentElement["attrs"][number]): string {
    return attribute.prefix ? `${attribute.prefix}:${attribute.name}` : attribute.name;
}

/** An attribute's value as `Element.getAttribute` reads it; `absent` where the DOM gives null. */
export type AttributeValue = { kind: "value"; value: string } | { kind: "absent" };

export function getAttribute(element: FragmentElement, name: string): AttributeValue {
    const attribute = element.attrs.find(candidate => attributeName(candidate) === name);

    return attribute === undefined ? { kind: "absent" } : { kind: "value", value: attribute.value };
}

/** As `Element.setAttribute`: an existing attribute keeps its place, a new one goes last. */
export function setAttribute(element: FragmentElement, name: string, value: string): void {
    const existing = element.attrs.find(attribute => attributeName(attribute) === name);

    if (existing) {
        existing.value = value;
    } else {
        element.attrs.push({ name, value });
    }
}

export function removeAttribute(element: FragmentElement, name: string): void {
    element.attrs = element.attrs.filter(attribute => attributeName(attribute) !== name);
}
