import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as NodeReadableStream } from "node:stream/web";

export type FetchServer = { readonly port: number; stop(): Promise<void> };

/**
 * A local HTTP server that answers each request with `fetch`, the shape of a fetch handler: tests serve images and pages
 * without the network. `hostname` defaults to every interface, so `localhost` reaches it over IPv4 and IPv6.
 */
export async function serveFetch(fetch: (request: Request) => Response | Promise<Response>, hostname?: string): Promise<FetchServer> {
    const server = createServer(async (incoming, outgoing) => {
        const headers = new Headers();

        for (const [name, value] of Object.entries(incoming.headers)) {
            if (typeof value === "string") {
                headers.set(name, value);
            }
        }

        const response = await fetch(new Request(`http://${incoming.headers.host ?? "localhost"}${incoming.url ?? "/"}`, { method: incoming.method, headers }));

        outgoing.writeHead(response.status, Object.fromEntries(response.headers));
        if (response.body === null) {
            outgoing.end();

            return;
        }

        // The client may hang up mid-body (a size limit, a timeout): that ends the response, not the test. The cast: the
        // global ReadableStream is node:stream/web's, under another declaration.
        await pipeline(Readable.fromWeb(response.body as unknown as NodeReadableStream<Uint8Array>), outgoing).catch(() => {});
    });

    await new Promise<void>(resolve => server.listen(0, hostname, resolve));

    return {
        // Listening on a TCP port, so the address is an AddressInfo, not a pipe's path.
        port: (server.address() as AddressInfo).port,
        // Also drops open connections, such as a request whose response never comes.
        stop: () => {
            server.closeAllConnections();

            return new Promise<void>(resolve => server.close(() => resolve()));
        },
    };
}
