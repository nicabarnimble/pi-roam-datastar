import assert from "node:assert/strict";
import { cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as ctx, SIGN_IN_STORAGE, type Source } from "@earendil-works/pi-roam/v1";
import { SignInFlow } from "@earendil-works/pi-roam/v1/server/sign-in";
import { testServer, thingsStore } from "@earendil-works/pi-roam/v1/testing";
import { chromium, type BrowserContext } from "playwright-core";
import { Counter, StreamDiagnostics } from "../contract.ts";
import { datastarPlugin } from "../plugin.ts";
import { reverseProxy, type Exchange } from "./proxy.ts";
import { RelayFixture } from "./relay-fixture/contract.ts";

const root = fileURLToPath(new URL("../", import.meta.url));
const source: Source = { kind: "plugin", plugin: datastarPlugin.name };
const bearer = (token: string) => ({ authorization: `Bearer ${token}` });
const changes = (url: string) => new URL(url, "http://example.test").pathname.endsWith("/events");

function patchTime(exchange: Exchange, count: number) {
  let text = "";
  for (const chunk of exchange.chunks) {
    text += chunk.text;
    if (text.includes(`data: signals {"count":${count}}\n\n`)) return chunk.at;
  }
}

async function eventually(check: () => boolean | Promise<boolean>, description: string) {
  const deadline = performance.now() + 4000;
  do {
    if (await check()) return;
    await delay(20);
  } while (performance.now() < deadline);
  assert.fail(description);
}

async function bounded(promise: Promise<unknown>) {
  const stop = new AbortController();
  try {
    await Promise.race([promise, delay(3000, null, { signal: stop.signal }).then(() => assert.fail("Stream stayed open"))]);
  } finally {
    stop.abort();
  }
}

async function open(context: BrowserContext, url: string, token: string) {
  const page = await context.newPage();
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.addInitScript(({ key, token }) => {
    localStorage.setItem(key, token); // Only the already-completed upstream sign-in's storage handoff is seeded.
    window.addEventListener("securitypolicyviolation", (event) => {
      document.documentElement?.setAttribute("data-csp-violation", event.violatedDirective);
    });
  }, { key: SIGN_IN_STORAGE, token });
  const html = page.waitForResponse((r) => new URL(r.url()).pathname.endsWith("/page"));
  const events = page.waitForResponse((r) => changes(r.url()));
  await page.goto(url, { waitUntil: "commit" });
  const [documentResponse, stream] = await Promise.all([html, events]);
  assert.equal(documentResponse.status(), 200);
  assert.equal(stream.status(), 200);
  assert.equal(stream.headers()["content-type"], "text/event-stream; charset=utf-8");
  assert.equal(stream.headers()["cache-control"], "no-store, no-transform");
  assert.equal(stream.headers()["x-accel-buffering"], "no");
  assert.equal(stream.headers()["content-length"], undefined);
  assert.equal(await stream.headerValue("set-cookie"), null);
  assert.equal(await documentResponse.headerValue("set-cookie"), null);
  const csp = (await documentResponse.headerValue("content-security-policy"))!;
  const script = csp.split(";").find((directive) => directive.trimStart().startsWith("script-src "))!;
  const [, nonce] = /'nonce-([^']+)'/.exec(script)!;
  assert.ok(nonce);
  assert.match(script, /\/_chord\/web\//);
  assert.doesNotMatch(script, /'unsafe-(?:eval|inline)'/);
  const markup = await documentResponse.text();
  assert.ok(markup.includes(`data-nonce="${nonce}"`));
  assert.ok(markup.includes(`nonce="${nonce}"`));
  assert.ok(!markup.includes(token));
  const navHeaders = await documentResponse.request().allHeaders();
  assert.equal(navHeaders.authorization, undefined);
  assert.equal(navHeaders.cookie, undefined);
  assert.equal(new URL(documentResponse.url()).searchParams.has("pi-roam-token"), true);
  assert.equal(page.url(), url, "spent token removed from current URL");
  const streamHeaders = await stream.request().allHeaders();
  assert.ok(streamHeaders.authorization === bearer(token).authorization);
  assert.equal(streamHeaders.cookie, undefined);
  assert.equal(await page.locator("html").getAttribute("data-csp-violation"), null);
  assert.deepEqual(errors, []);
  return { page, stream, document: documentResponse, errors, nonce };
}

test("two real Roam sign-ins and Datastar browsers stream through an HTTP reverse proxy", async (t) => {
  const fixtureRoot = await mkdtemp(join(tmpdir(), "counter-relay-"));
  t.after(() => rm(fixtureRoot, { force: true, recursive: true }));
  const relayFixture = join(fixtureRoot, "relay-fixture");
  await cp(new URL("relay-fixture/", import.meta.url), relayFixture, { recursive: true });
  const roam = await testServer({ bases: "installed", plugins: [root, relayFixture] }, ctx);
  t.after(() => roam.close(ctx));
  const proxy = await reverseProxy(roam.port);
  t.after(() => proxy.close());
  await roam.host.root(async (call) => {
    const fixture = await call.get(RelayFixture, {});
    await fixture.configure({ origin: proxy.origin, proof: proxy.proof }, call);
  }, ctx);
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH, chromiumSandbox: false });
  t.after(() => browser.close());
  const store = await thingsStore(roam.host, ctx);
  const workspace = store.pi;
  const thing = await store.make({ workspace, kind: Counter.name, by: source, name: "Milestone counter", input: {} }, ctx);
  const address = `${proxy.origin}${datastarPlugin.route(`counter/${workspace}/${thing}`)}`;
  const path = new URL(address).pathname;
  const issue = (name: string) => roam.host.root(async (call) => {
    const flow = await call.get(SignInFlow, {});
    const issued = await flow.complete({ provider: "counter-test", subject: name, name, label: "Browser", makes: "person", kind: "browser" }, call);
    assert.equal(issued.kind, "signed-in");
    return issued;
  }, ctx);
  const [a, b] = await Promise.all([issue("Client A"), issue("Client B")]);
  const role = (person: typeof a.person, access: "participant" | "viewer" | "none") =>
    store.setRole({ workspace, thing, party: { kind: "person", person }, role: access, source, by: source }, ctx);
  await role(a.person, "participant");
  await role(b.person, "participant");
  assert.notEqual(a.person, b.person);
  assert.notEqual(a.issued.signIn, b.issued.signIn);
  const [aContext, bContext] = await Promise.all([browser.newContext(), browser.newContext()]);
  const check = async (endpoint: string, status: number, init?: RequestInit) => {
    const response = await fetch(address + endpoint, { ...init, signal: AbortSignal.timeout(4000) });
    await response.text();
    assert.equal(response.status, status, endpoint);
  };
  const post = (token: string, body = "{}"): RequestInit => ({ method: "POST", body,
    headers: { ...bearer(token), "content-type": "application/json" } });
  const unverified = await fetch(`http://127.0.0.1:${roam.port}${path}/open`, {
    headers: { "x-forwarded-host": new URL(proxy.origin).host }, signal: AbortSignal.timeout(4000),
  });
  assert.equal(unverified.status, 403, "Chord requires a verified relay");
  await unverified.text();
  await check("/page", 401);
  await check("/events", 401);
  await check("/increment", 401, { method: "POST" });
  await check("/page", 401, { headers: { cookie: `pi.sign-in=${a.issued.token}` } });
  await check("/events?datastar=%5B%5D", 400, { headers: bearer(a.issued.token) });
  await check("/events", 405, { method: "HEAD", headers: bearer(a.issued.token) });
  await check("/increment", 403, { ...post(a.issued.token), headers: {
    ...bearer(a.issued.token), "content-type": "application/json", origin: "https://example.test",
  } });
  await check("/increment", 400, post(a.issued.token, '{"count":100}'));
  await check("/increment", 413, post(a.issued.token, " ".repeat(1025) + "{}"));
  const A = await open(aContext, address + "/open", a.issued.token);
  const B = await open(bContext, address + "/open", b.issued.token);
  assert.notEqual(A.nonce, B.nonce);
  const spent = await fetch(B.document.url(), { signal: AbortSignal.timeout(4000) });
  await spent.text();
  assert.equal(spent.status, 401, "URL token is single-use");
  const exchangeFor = (token: string) => proxy.exchanges.findLast((x) => x.url.startsWith(path + "/events?") && x.incoming.authorization === bearer(token).authorization)!;
  const bExchange = exchangeFor(b.issued.token);
  await eventually(() => patchTime(bExchange, 0) !== undefined, "B did not receive the initial SSE snapshot");
  const presence = roam.host.references(Counter.contract);
  const holds = () => presence.value.filter((entry) => entry.params.thing === thing).length;
  const watches = () => roam.host.root(async (call) => (await call.get(StreamDiagnostics, {})).watches({}, call), ctx);
  const counts = (n: number) => eventually(async () => holds() === n && await watches() === n, `Expected ${n} active Chord holds and watches`);
  await counts(2);

  const seen = Promise.withResolvers<number>();
  await B.page.exposeFunction("counterUpdated", () => seen.resolve(performance.now()));
  await B.page.evaluate(() => {
    const main = document.querySelector("main")!;
    const listener = new MutationObserver(() => {
      if (document.querySelector("output")?.textContent === "1") {
        listener.disconnect();
        (window as unknown as { counterUpdated(): void }).counterUpdated();
      }
    });
    listener.observe(main, { childList: true, subtree: true, characterData: true });
  });
  const writes = () => proxy.exchanges.filter((x) => x.method === "POST" && x.url === path + "/increment" && x.status === 204);
  const written = A.page.waitForResponse((r) => r.url() === address + "/increment");
  await A.page.getByRole("button", { name: "Increment" }).click();
  const postResponse = await written;
  assert.equal(postResponse.status(), 204);
  const postHeaders = await postResponse.request().allHeaders();
  assert.ok(postHeaders.authorization === bearer(a.issued.token).authorization);
  assert.equal(postHeaders.cookie, undefined);
  await bounded(seen.promise);
  const [write] = writes();
  assert.ok(write, "browser POST entered the reverse proxy");
  const sseTime = patchTime(bExchange, 1);
  assert.ok(sseTime !== undefined, "proxy received count 1 on the existing SSE connection");
  const wireMs = sseTime - write.started;
  const domMs = (await seen.promise) - write.started;
  t.diagnostic(`POST ingress → B SSE at proxy: ${wireMs.toFixed(3)} ms; → B DOM: ${domMs.toFixed(3)} ms`);
  assert.ok(wireMs >= 0 && wireMs < 1000);
  assert.ok(domMs >= 0 && domMs < 1000);
  assert.equal(exchangeFor(b.issued.token), bExchange, "B did not reconnect");
  assert.equal(bExchange.ended, false, "B's original stream stayed open");
  assert.equal(B.page.url(), address + "/open");
  await B.page.waitForFunction(() => document.querySelector("main")?.dataset.count === "1", undefined, { timeout: 3000 });
  assert.equal(await B.page.locator("html").getAttribute("data-csp-violation"), null);
  assert.deepEqual([...A.errors, ...B.errors], []);

  await B.page.close();
  await bounded(bExchange.closed);
  await counts(1);
  await A.page.close();
  await counts(0);
  t.diagnostic("client disconnect → zero Chord data watches and zero Counter holds");

  const reconnected = await open(bContext, address + "/open", b.issued.token);
  const latest = exchangeFor(b.issued.token);
  assert.notEqual(latest, bExchange);
  await eventually(() => patchTime(latest, 1) !== undefined, "Reconnected stream did not receive count 1");
  assert.equal(await reconnected.page.locator("output").textContent(), "1");
  assert.equal(writes().length, 1);
  await counts(1);
  const bWritten = reconnected.page.waitForResponse((r) => r.url() === address + "/increment");
  await reconnected.page.getByRole("button", { name: "Increment" }).click();
  const bPost = await bWritten;
  assert.equal(bPost.status(), 204);
  const bHeaders = await bPost.request().allHeaders();
  assert.ok(bHeaders.authorization === bearer(b.issued.token).authorization);
  assert.equal(bHeaders.cookie, undefined);
  await reconnected.page.waitForFunction(() => document.querySelector("output")?.textContent === "2", undefined, { timeout: 3000 });
  assert.equal(writes().length, 2);
  // Write loss alone must not close a stream with Read; full Read loss must close it.
  await role(b.person, "viewer");
  await check("/increment", 403, post(b.issued.token));
  assert.equal(latest.ended, false);
  await role(b.person, "none");
  await bounded(latest.closed);
  await counts(0);
  await check("/page", 403, { headers: bearer(b.issued.token) });
  await check("/link", 403, { method: "POST", headers: bearer(b.issued.token) });
  await check("/events", 403, { headers: bearer(b.issued.token) });
  await check("/increment", 403, post(b.issued.token));
  const delivered = latest.chunks.length;
  await check("/increment", 204, post(a.issued.token));
  assert.equal(latest.chunks.length, delivered, "no delivery after role revocation");
  assert.equal(await reconnected.page.locator("output").textContent(), "2");
  assert.deepEqual(roam.errors, []);
  t.diagnostic("reconnect restored count 1 without a write; Viewer retained SSE, then loss of Read ended SSE and denied reads/writes");
});
