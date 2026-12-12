// What diffDecks() and diffHtml() report: one tagged union of changes, each naming its slide and object in both decks.
import type { NormalizedSlideObject, NormalizedTextRun } from "@pdflapas/model";
import type { PropertyChange } from "./value";

/**
 * A slide both decks have: its 0-based index in the first deck (`a`) and in the second (`b`). `copy`: slide `b` is an
 * added slide that copies slide `a` (slideAdded's `copyOf`), which stays paired with its own partner.
 */
export type SlideRef = { a: number; b: number; copy?: true };

/** An object both slides have: its 0-based index in each slide's `objects`, its kind, and its name in the second deck. */
export type ObjectRef = { a: number; b: number; kind: NormalizedSlideObject["kind"]; name: string };

/**
 * A run's fields that are not its formatting: its text, the spacing fields derived from that text
 * (`wordCharacterSpacing`, `spaceCharacterSpacing`, `columnCell`) and what line-break operations replace (`softBreakBefore`).
 */
export type RunTextField = "text" | "wordCharacterSpacing" | "spaceCharacterSpacing" | "columnCell" | "softBreakBefore";

/** A run's formatting: the run without its RunTextField fields. */
export type TextRunFormat = Omit<NormalizedTextRun, RunTextField>;

/** What profile HTML says of a run's formatting (diffHtml): the run element's attributes (HtmlAttributes). */
export type HtmlRunFormat = { html: HtmlAttributes };

/**
 * What profile HTML holds that diffHtml does not read into model fields, by element and attribute:
 * `selector[attribute]` keys, the selector relative to the element that owns the map (empty for that element itself,
 * `div.text-content`, `svg.shape-svg > rect.shape-geometry`), each inline CSS declaration as `[style.<property>]` and
 * an element's text as `[#text]`.
 */
export type HtmlAttributes = Readonly<Record<string, string>>;

/** What changed in profile HTML that diffHtml does not read into model fields (HtmlAttributes): its path and raw values. */
export type AttributeChange = { path: string; before?: string; after?: string };

/**
 * One operation of a word-level text diff, in reading order: text both versions have (`equal`), text only the first has
 * (`delete`) or only the second (`insert`). Text keeps the formatting of the run it comes from, so a word whose
 * formatting changed is deleted in its old formatting and inserted in its new one. A line break is a run's
 * `softBreakBefore`; a paragraph break falls between two paragraphs.
 */
export type TextOp<Format = TextRunFormat> =
    /**
     * `move`: the id of the textMoved change this deleted or inserted text is one end of; `within`: the id of the move
     * this text was edited inside of (its line says it: `and edited: "old" -> "new"`).
     */
    { op: "equal" | "delete" | "insert"; kind: "text"; text: string; format: Format; move?: number; within?: number } | { op: "equal" | "delete" | "insert"; kind: "lineBreak" | "paragraphBreak" };

/**
 * How diffDecks, diffHtml, blacklineModel and blacklineSideBySide compare. `ignoreWhitespace` (default false): spaces,
 * tabs and line breaks inside a paragraph all compare equal, so text that differs only in them is unchanged; paragraph
 * breaks still count.
 */
export type DiffOptions = { ignoreWhitespace?: boolean };

/**
 * One end of a moved text: the slide and object of the textChanged change, or of the tableCellChanged with `cell`, its
 * row and column, or (`whole`) of the objectAdded or objectRemoved whose text it is in, named as that change names it;
 * and the index in its ops of the first op that carries the move.
 */
export type TextMoveEnd = { slide: SlideRef; op: number; cell?: { row: number; column: number } } & ({ object: ObjectRef; whole?: undefined } | { whole: "added" | "removed"; object: number; objectKind: NormalizedSlideObject["kind"]; name: string });

/** A change inside a table cell. Paths are relative to the cell (`fill.color`, `text.paragraphs[0].align`). */
export type CellChange<Format = TextRunFormat> = { kind: "textChanged"; ops: TextOp<Format>[] } | ({ kind: "styleChanged" } & PropertyChange) | ({ kind: "attributeChanged" } & AttributeChange);

/**
 * One change between two versions of a deck. Indices are 0-based. `styleChanged` names the deck (no `slide`), a slide
 * (no `object`) or an object; its path starts at the deck (`pageSize.width`), the slide (`background`) or the object
 * (`style.fill.color`, `text.paragraphs[1].align`, a paragraph index of the second deck). `attributeChanged` comes only
 * from diffHtml, and `Format` is a run's formatting as the decks state it: model fields (diffDecks) or HTML attributes
 * (diffHtml, HtmlRunFormat).
 */
export type DeckChange<Format = TextRunFormat> =
    /**
     * `copyOf`: the first deck's slide it copies, the same but for its place or style, or edited (copySource); the
     * changes that follow, naming `{ a: copyOf, b: slide }`, are its edits against that slide.
     */
    | { kind: "slideAdded"; slide: number; copyOf?: number }
    | { kind: "slideRemoved"; slide: number }
    /** The slide is in another place relative to the slides around it. */
    | { kind: "slideMoved"; slide: SlideRef }
    /**
     * `ops`: a text object some of whose text moved (textMoved, `whole`), its text as inserted (added) or deleted
     * (removed) operations, the moved words carrying the move as a textChanged's do.
     */
    | { kind: "objectAdded"; slide: SlideRef; object: number; objectKind: NormalizedSlideObject["kind"]; name: string; ops?: TextOp<Format>[] }
    | { kind: "objectRemoved"; slide: SlideRef; object: number; objectKind: NormalizedSlideObject["kind"]; name: string; ops?: TextOp<Format>[] }
    /**
     * The object left slide `from` (a slide pair) for slide `to`, as one object: removed from one and added to the
     * other, and alike (pairAcross). `slide` is `{ a: from.a, b: to.b }`, as in the object's own changes that follow.
     */
    | { kind: "objectMovedToSlide"; slide: SlideRef; object: ObjectRef; from: SlideRef; to: SlideRef }
    /** Its frame's top left corner moved, in px. */
    | { kind: "objectMoved"; slide: SlideRef; object: ObjectRef; before: { x: number; y: number }; after: { x: number; y: number } }
    /**
     * Its paint order changed against `other`, an object its frame overlaps: now in front of it (`inFront`) or behind.
     * Reported for the objects outside the longest run kept in paint order, against the first such object of b.
     */
    | { kind: "objectReordered"; slide: SlideRef; object: ObjectRef; other: ObjectRef; inFront: boolean }
    /** Its frame's size changed, in px; a side without a size has none. */
    | { kind: "objectResized"; slide: SlideRef; object: ObjectRef; before: { width?: number; height?: number }; after: { width?: number; height?: number } }
    | { kind: "textChanged"; slide: SlideRef; object: ObjectRef; ops: TextOp<Format>[] }
    | ({ kind: "styleChanged"; slide?: SlideRef; object?: ObjectRef } & PropertyChange)
    /**
     * Profile HTML the diff does not read into model fields changed (diffHtml): the path is the model path of what owns
     * it, if any, then its HtmlAttributes key (`[data-text-fit]`, `text.paragraphs[0] [style.text-align]`).
     */
    | ({ kind: "attributeChanged"; slide?: SlideRef; object?: ObjectRef } & AttributeChange)
    /** An image's source, or a chart extension's SVG, changed: its content hash (`contentHash`) before and after. */
    | { kind: "imageChanged"; slide: SlideRef; object: ObjectRef; before: string; after: string }
    /**
     * Text deleted at `from` and inserted at its new place (`slide`, `object`, `cell`, the first insert op `op`), either
     * end possibly in a whole removed or added object (TextMoveEnd's `whole`), as one
     * move: the ops of the words both places have carry `move`, this change's id, and words only one place has (an edit
     * made with the move) stay plain deletions or insertions inside it. `text`: the moved text at its new place, from
     * its first shared word to its last, whitespace collapsed; `before`: the same at its old place, when it differs.
     */
    | ({ kind: "textMoved"; move: number; text: string; before?: string; from: TextMoveEnd } & TextMoveEnd)
    /**
     * A table cell and what changed inside it: its `row` and `column` in the second table, and where it `was` in the
     * first. Rows pair by their cells' text and columns by theirs, so a row inserted above moves the cell down. Columns
     * count grid positions: a merged cell is at the row and column it starts at, the positions its spans cover skipped.
     */
    | { kind: "tableCellChanged"; slide: SlideRef; object: ObjectRef; row: number; column: number; was: { row: number; column: number }; changes: CellChange<Format>[] }
    /** A table row or column only the second table has: its index there (a column's on the grid, as in tableCellChanged). */
    | { kind: "rowAdded" | "columnAdded"; slide: SlideRef; object: ObjectRef; index: number }
    /** A table row or column only the first table has: its index there. */
    | { kind: "rowRemoved" | "columnRemoved"; slide: SlideRef; object: ObjectRef; index: number }
    /** A table row or column in another place relative to those around it: its index in each table. */
    | { kind: "rowMoved" | "columnMoved"; slide: SlideRef; object: ObjectRef; index: { a: number; b: number } };
