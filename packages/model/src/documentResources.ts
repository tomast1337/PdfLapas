// Loading a paginated document's URLs through the caller's loader, in rounds (#873): the renderer lists what the
// document names, the caller loads it, the renderer takes the bytes, until nothing is missing. The WASM and native
// renderers share it, so both refuse the same things with the same errors.

/** What a paginated document's `loadResource` is asked to load: an `<img>` or `url()` image, a linked or imported stylesheet, an `@font-face` font. */
export type DocumentResourceKind = "image" | "stylesheet" | "font";

/** How a renderer draws a paginated (not profile) HTML document's URLs. */
export type DocumentRenderOptions = {
    /** Absolute URL relative URLs resolve against, unless the document's `<base href>` says otherwise (resolved against it). */
    baseUrl?: string;
    /**
     * Returns the bytes at `url`, an absolute URL, or nothing. Without it, a document loads no file or URL. The renderer
     * never fetches anything itself; a URL the loader returns nothing for, or throws for, fails the render.
     */
    // eslint-disable-next-line pdflapas/no-nullable-return -- the caller's loader: nothing is its plain "not found", which render() refuses with the URL
    loadResource?: (url: string, kind: DocumentResourceKind) => Promise<Uint8Array | undefined> | Uint8Array | undefined;
};

/**
 * What one render() loads through `loadResource` at most; past any limit render() throws naming it. Loaded images also
 * pass the pixel limits a data URI does (IMAGE_PIXEL_LIMITS), their format read from the bytes; fonts must be TrueType or
 * OpenType files, as `fonts` must.
 */
export const DOCUMENT_RESOURCE_LIMITS = {
    /** URLs loaded. */
    maxResources: 256,
    /** Bytes of one resource. */
    maxResourceBytes: 50 * 1024 * 1024,
    /** Bytes of all resources together. */
    maxTotalBytes: 128 * 1024 * 1024,
    /** Rounds of loading: the document's own URLs, then each level of stylesheets that loaded stylesheets import. */
    maxStylesheetDepth: 8,
} as const;

/** The renderer calls the rounds go through (pdf-core's `set_resources`, `add_resource` and `document_resources`). */
export type DocumentResourceBinding = {
    setResources(baseUrl: string | undefined, loader: boolean): void;
    addResource(kind: DocumentResourceKind, url: string, bytes: Uint8Array): void;
    /** The URLs still missing, each as "kind url". */
    documentResources(html: string, widthIn: number, heightIn: number): string[];
};

/**
 * Loads what `html` names through `options.loadResource`, round by round, then calls `then` with every loaded resource
 * added to `binding`, and frees them after. `method` names the caller in errors. The binding's resources are set and
 * added again right before each call into it, with no await between, so calls interleaving on one binding never see
 * each other's.
 */
export async function withDocumentResources<T>(binding: DocumentResourceBinding, html: string, [width, height]: readonly [number, number], options: DocumentRenderOptions, method: string, then: () => T): Promise<T> {
    const { baseUrl, loadResource } = options;

    if (loadResource !== undefined && typeof loadResource !== "function") {
        throw new TypeError(`${method}(): options.loadResource must be a function (url, kind) => Promise<Uint8Array | undefined>`);
    }

    const loaded: [DocumentResourceKind, string, Uint8Array][] = [];
    const setResources = (): void => {
        binding.setResources(baseUrl, loadResource !== undefined);

        for (const [kind, url, bytes] of loaded) {
            binding.addResource(kind, url, bytes);
        }
    };
    let total = 0;

    for (let round = 0; loadResource !== undefined; round++) {
        setResources();
        const wanted = binding.documentResources(html, width, height);

        if (wanted.length === 0) {
            break;
        }

        if (round === DOCUMENT_RESOURCE_LIMITS.maxStylesheetDepth) {
            throw new Error(`${method}(): stylesheets import stylesheets more than ${DOCUMENT_RESOURCE_LIMITS.maxStylesheetDepth} levels deep (DOCUMENT_RESOURCE_LIMITS.maxStylesheetDepth); next: ${wanted[0]}`);
        }

        if (loaded.length + wanted.length > DOCUMENT_RESOURCE_LIMITS.maxResources) {
            throw new Error(`${method}(): the document names more than ${DOCUMENT_RESOURCE_LIMITS.maxResources} resources (DOCUMENT_RESOURCE_LIMITS.maxResources)`);
        }

        // All of a round at once; applied in the order listed, so the PDF does not depend on which loads first.
        const results = await Promise.all(
            wanted.map(async entry => {
                const space = entry.indexOf(" ");
                const kind = entry.slice(0, space) as DocumentResourceKind;
                const url = entry.slice(space + 1);
                let bytes: unknown;

                try {
                    bytes = await loadResource(url, kind);
                } catch (error) {
                    throw new Error(`${method}(): loadResource failed for the ${kind} ${url}: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
                }

                return [kind, url, bytes] as const;
            }),
        );

        for (const [kind, url, bytes] of results) {
            if (bytes === undefined || bytes === null) {
                throw new Error(`${method}(): loadResource returned nothing for the ${kind} ${url}, which the document needs`);
            }

            if (!(bytes instanceof Uint8Array)) {
                throw new TypeError(`${method}(): loadResource must return a Uint8Array or nothing; it returned ${typeof bytes} for the ${kind} ${url}`);
            }

            if (bytes.byteLength > DOCUMENT_RESOURCE_LIMITS.maxResourceBytes) {
                throw new Error(`${method}(): the ${kind} ${url} is ${bytes.byteLength} bytes, over the limit of ${DOCUMENT_RESOURCE_LIMITS.maxResourceBytes} (DOCUMENT_RESOURCE_LIMITS.maxResourceBytes)`);
            }

            total += bytes.byteLength;

            if (total > DOCUMENT_RESOURCE_LIMITS.maxTotalBytes) {
                throw new Error(`${method}(): the document's resources are over ${DOCUMENT_RESOURCE_LIMITS.maxTotalBytes} bytes together at the ${kind} ${url} (DOCUMENT_RESOURCE_LIMITS.maxTotalBytes)`);
            }

            // A copy: the caller may reuse its buffer while a later round loads.
            loaded.push([kind, url, new Uint8Array(bytes)]);
        }
    }

    setResources();

    try {
        return then();
    } finally {
        // Frees the loaded bytes in the renderer's memory.
        binding.setResources(undefined, false);
    }
}
