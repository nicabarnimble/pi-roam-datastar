import { readFile } from "node:fs/promises";
import { pluginFile } from "@earendil-works/chord/plugins";
import { SIGN_IN_STORAGE, defineFacet, contribute, int } from "@earendil-works/pi-roam/v1";
import { Http, type HttpRequest, type HttpResponse, type HttpRoute, thingServer } from "@earendil-works/pi-roam/v1/server";
import { Counter, StreamDiagnostics } from "./contract.ts";
import { decodeSignals, latest, patches, signalBodyLimit, sseHeaders } from "./datastar.ts";
import { datastarPlugin } from "./plugin.ts";
import { launcher, output, page } from "./renderer.ts";
import { followCounter, increment, navigationLink, signedIn, snapshot, targetOf } from "./roam.ts";

const asset = datastarPlugin.route("datastar-v1.0.5.js");
const pattern = datastarPlugin.route("counter/:workspace/:thing");
const Count = datastarPlugin.thingValue(Counter, "count", { version: 1, schema: int(), empty: 0 });
const fail = (status: number): HttpResponse => ({ kind: "error", status });

function bearer(request: HttpRequest): boolean {
  return /^Bearer\s+\S+$/i.test(request.headers.get("authorization") ?? "") && !request.query.has("pi-roam-token");
}

export default defineFacet((host) => {
  const active = new Set<object>();
  host.serve(StreamDiagnostics, () => ({ watches: async () => active.size }));
  thingServer(host, Counter, {
    values: [Count],
    implement: ({ thing, self }) => {
      const count = Count.at(self, thing);
      return { count: () => count.value, increment: (ctx) => count.update((n) => n + 1, ctx) };
    },
  });

  const base = ({ workspace, thing }: NonNullable<ReturnType<typeof targetOf>>) => datastarPlugin.route(`counter/${workspace}/${thing}`);

  const stream: HttpRoute = async (request, ctx) => {
    if (!signedIn(ctx) || !bearer(request)) return fail(403);
    // Chord falls back from HEAD to GET. Never acquire a stream for HEAD.
    if (request.method !== "GET") return fail(405);
    const target = targetOf(request);
    if (!target) return fail(400);
    try {
      decodeSignals(request.query.get("datastar") ?? "{}");
    } catch (error) {
      return fail(error instanceof RangeError ? 413 : 400);
    }
    const controller = new AbortController();
    const body = latest<number>(controller.signal, (count) => patches(output(count), { count }));
    if (!await followCounter(ctx, target, controller, body.push, active)) return fail(403);
    return { kind: "bytes", mime: "text/event-stream; charset=utf-8", inline: true, headers: sseHeaders, read: body.read };
  };

  contribute(host, datastarPlugin.id("http"), (self) => self.contribute(Http, {
    routes: {
      [`GET ${asset}`]: { public: true, handler: async () => {
        const bytes = await readFile(pluginFile("vendor/datastar-v1.0.5.js"));
        return { kind: "bytes", mime: "text/javascript; charset=utf-8", inline: true,
          size: bytes.byteLength, read: async (offset, size) => bytes.subarray(offset, offset + size) };
      } },
      [`GET ${pattern}/open`]: { public: true, page: true, handler: async (request) => {
        const target = targetOf(request);
        return target ? { kind: "html", body: launcher(request.nonce, `${base(target)}/link`, SIGN_IN_STORAGE) } : fail(400);
      } },
      [`POST ${pattern}/link`]: async (request, ctx) => {
        const signIn = signedIn(ctx);
        if (!signIn || !bearer(request)) return fail(403);
        const target = targetOf(request);
        if (!target) return fail(400);
        if (!await snapshot(ctx, target)) return fail(403);
        return { kind: "json", value: await navigationLink(ctx, signIn, `${base(target)}/page`) };
      },
      [`GET ${pattern}/page`]: { page: true, handler: async (request, ctx) => {
        const signIn = signedIn(ctx);
        if (!signIn) return fail(403);
        const target = targetOf(request);
        if (!target) return fail(400);
        const initial = await snapshot(ctx, target);
        if (!initial) return fail(403);
        const root = base(target);
        return { kind: "html", body: page({ ...initial, nonce: request.nonce, open: `${root}/open`, asset,
          events: `${root}/events`, increment: `${root}/increment`, signIn, storageKey: SIGN_IN_STORAGE }) };
      } },
      [`GET ${pattern}/events`]: stream,
      [`POST ${pattern}/increment`]: async (request, ctx) => {
        if (!signedIn(ctx) || !bearer(request)) return fail(403);
        const target = targetOf(request);
        if (!target) return fail(400);
        if (request.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase() !== "application/json") return fail(415);
        // Chord enforces the limit while reading the body and maps malformed JSON to 400.
        const payload = await request.json(signalBodyLimit);
        if (payload === null || typeof payload !== "object" || Array.isArray(payload) || Object.keys(payload).length !== 0) return fail(400);
        return await increment(ctx, target) ? { kind: "json", status: 204, value: null } : fail(403);
      },
    },
  }));
});
