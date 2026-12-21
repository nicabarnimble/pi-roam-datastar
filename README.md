# Pi Roam Datastar

`nicabar.datastar` (NIC-200) is an MIT-licensed Milestone 1 server plugin. A counter is a normal Roam Thing with persisted state. Viewer grants Read; Participant grants Write and Read. No web facet, React/Elanor changes, or Roam fork.

## Open a counter

Load the plugin in Roam. Create a `nicabar.datastar.counter` Thing with Roam's normal Thing creation API and grant access on the Thing or its workspace. On the **same origin** where you signed in to Roam, open `/x/nicabar.datastar/counter/<workspace-id>/<thing-id>/open`. The integration suite provisions the Thing and grants using Roam's public testing API. There is no plugin-specific account, cookie, create route, or navigation item.

| Route suffix | Purpose |
| --- | --- |
| `GET /open` | Public launcher with no counter data. Reads Roam's existing origin-scoped sign-in from local storage. |
| `POST /link` | Bearer + Read required; requests a Roam URL token bound to `/page`. |
| `GET /page` | Read required; an ordinary navigation uses the single-use `pi-roam-token`. The page removes it from the address bar and checks that the browser's stored bearer belongs to the same sign-in. |
| `GET /events` | Bearer + Read required; sends a fresh snapshot, then latest-value patches and 15-second heartbeat comments. |
| `POST /increment` | Bearer + Write required; accepts `{}` from Datastar and returns 204. The browser does not retry writes. |

The separate public `/x/nicabar.datastar/datastar-v1.0.5.js` route serves a pinned upstream bundle. The page uses the response's nonce, never `unsafe-eval`. The app relies on the existing Roam sign-in on this origin; it neither transfers credentials between origins nor copies the durable bearer into HTML or a URL. Redact query strings for `/page` in any proxy access logs. An established stream has no replay log; opening it again reads the current persisted count and does not repeat a POST. The proving slice has no application-wide rate or concurrency limit and no exactly-once guarantee if a caller independently resubmits a POST.

### Layers

- `roam.ts`: person/sign-in checks, `ctx.get` holds as the request principal, method admission, `Watchable` and `abortWhenLost` lifetime. `server.ts` binds routes and the counter's Chord storage. The watch-count contract is server-local; no diagnostic HTTP route.
- `datastar.ts`: v1.0.5 element and signal events, bounded signal decoding, heartbeat comments, and one replaceable pending value. The streaming response has no `size` and asks proxies not to buffer or transform it (`X-Accel-Buffering: no`, `Cache-Control: no-store, no-transform`).
- `renderer.ts`: server-rendered launcher and counter markup. `vendor/datastar-v1.0.5.js` is the unmodified [`bundles/datastar.js`](https://github.com/starfederation/datastar/blob/v1.0.5/bundles/datastar.js) (not the Rocket bundle), source revision `fb03989a5fbb5584d15198e1a4bac151a848ef08`, SHA-256 `7380e0344b7f937d80ad70ededa1c28578173157ee4748be1850991491d911fd`. Upstream MIT terms: `vendor/LICENSE-Datastar.md`; source map available upstream.

## Verify on Node 24

Use an unmodified checkout of [earendil-works/pi](https://github.com/earendil-works/pi) at `dadd95045c6902b9c05c4f19a0e35bd7c788c553`. Roam is not available from the public npm registry at this revision. From this repository with a fresh `node_modules` (remove the local directory first when reinstalling so npm does not operate on workspace links):

```sh
# In an adjacent shallow checkout of upstream Pi:
#   npm ci --ignore-scripts && npm run build
# Then in pi-roam-datastar (adjust PI_REF to the checkout):
PI_REF=/path/to/pi
npm ci --ignore-scripts --legacy-peer-deps
mkdir -p node_modules/@earendil-works
ln -s "$PI_REF/apps/roam" node_modules/@earendil-works/pi-roam
ln -s "$PI_REF/packages/chord" node_modules/@earendil-works/chord
npm run typecheck
# Use a system Chromium, or first run: npx playwright-core install chromium
CHROMIUM_PATH="$(command -v chromium)" npm test
```

With Playwright's installed Chromium use `npm test` without `CHROMIUM_PATH`. `--conditions=source` and Roam's public test loader select the real workspace exports; Pi's root build provides dist for other workspace packages that don't use that condition. The test uses ordinary `SignInFlow.complete` to issue two real browser sign-ins, seeds only the step where Roam's sign-in page normally leaves the token in browser storage, and does not use `testServer.token()` or a fake authenticator. Separate Chromium contexts go through a Node streaming reverse proxy admitted via a **test-only, verified** Chord relay. Roam's middleware, things permissions and HTTP server are real. The test measures POST arrival at the proxy to the first complete SSE patch at the proxy and to the mutation observed in B's live DOM. It verifies disconnect using the actual Chord reference-presence API and the active data watch count.

## Upstream findings

Paths and lines below refer to Pi revision `dadd95045c6902b9c05c4f19a0e35bd7c788c553`.

| Area | Upstream evidence |
| --- | --- |
| Plugin layout and public surface | `apps/roam/docs/plugins.md:5–28,90–117,154–195,206–240` describes the manifest, `plugin.ts`, public `contract.ts`, server facet and import rules. `apps/roam/examples/hello/{plugin.json,plugin.ts,contract.ts,server.ts}` is the runnable layout, including versioned read/write ticks. `apps/roam/package.json:14–24,40–76` exports `/v1`, `/v1/server`, `/v1/testing` and built-in contracts. The only direct Chord import here is the documented `pluginFile` exception (`apps/roam/docs/plugins.md:186–188`, `packages/chord/src/node/plugins/index.ts:24`). |
| Routing and admission | `apps/roam/src/api/v1/shared/plugin.ts:308` builds `/x/<plugin>/…`; `apps/roam/docs/plugins.md:589–597` documents contributing `Http` and holding as the caller. `packages/chord/src/node/http/router.ts:12–25,138,184–190` defines the route surface; `packages/chord/src/node/http/http.ts:253–296` admits the origin and authenticates before entering the scoped handler, returns 401 without a principal unless `public`, and admits a foreign authenticated top-level GET only for `page` routes. `crossSite` is always anonymous. |
| No-cookie bootstrap | `apps/roam/plugins/sign-in/link-page.ts:20–34` keeps the issued bearer in `localStorage`; `apps/roam/src/app.ts:93–109` names `SIGN_IN_STORAGE` and `PAGE_SIGN_IN_STORAGE`. `apps/roam/src/web/page.tsx:125–135,151–174,189–190` uses bearer fetch and a WebSocket subprotocol; a browser navigation sends neither. `apps/roam/plugins/sign-in/sign-ins.ts:78–85,287–301,419–425,497–529` accepts path-bound `pi-roam-token` before bearer/subprotocol, consumes a valid `once` token within 60s, and never reads a cookie for sign-in. `apps/roam/plugins/sign-in/contract.server.ts:111–121` exports the URL-token method. Datastar v1.0.5 feeds action-supplied headers into fetch and encodes GET signals as `datastar` query JSON, POST signals as body JSON (`library/src/plugins/actions/fetch.ts:81–99,139–150,555–562`). No upstream auth change needed for a browser already signed in to this origin. |
| CSP | `packages/chord/src/node/http/headers.ts:53–68,85–92,117–146`: 16 bytes of randomness encoded as base64 per response. Real Roam `script-src` is `<admitted-origin>/_chord/web/ 'nonce-<base64>' 'wasm-unsafe-eval'` with default built-ins (web path: `packages/chord/src/node/surfaces/web.ts:105,127`; Wasm only: `apps/roam/plugins/terminals/server.ts:17–21`). There is no JS `'unsafe-eval'`. `packages/chord/src/node/http/http.ts:258–259,345–347` uses the same public `HttpRequest.nonce` (`request.ts:28–29`) for the header and route. Datastar v1.0.5 `library/src/engine/csp.ts:7–29,38–54` consumes `data-nonce` and compiles with a nonce-bearing script instead of `Function`. No policy override or nonce gap. |
| SSE writes and proxy | `apps/roam/src/server.ts:473–505,762` mounts Chord's real Node listener. `packages/chord/src/node/http/response.ts:20–31,131–155,167–218` sets MIME and optional length; unsized bodies pull with HWM 0, accept short chunks, and use the empty chunk as EOF. `packages/chord/src/node/http/node.ts:211–256` writes each chunk immediately to Node's response and waits for `drain` under backpressure; headers are not separately flushed before the first write. The plugin queues an initial snapshot as soon as its watch opens. `headers.ts:84–92` defaults to `no-store` and `no-referrer`; the plugin supplies the SSE-specific headers. Radius's device-side handler forwards response data as credit permits and pauses/resumes upstream (`apps/roam/plugins/radius/remote-http.ts:54–98,120–128,154–177`). The end-to-end latency test uses the in-process reverse proxy, **not** a deployed Radius service. |
| Holds and revocation | `packages/chord/src/node/http/node.ts:128–134,227–243` and `http.ts:211–227,287–296` cancel on disconnect and keep the request scope until the response ends. Scoped holds are released on seal (`packages/chord/src/host/host.ts:461–466`); data watches start at the current revision and stop on context abort (`packages/chord/src/watch.ts:44–72,159–174`). `apps/roam/src/things/admission.ts:61–89` derives access from live grants. `apps/roam/src/things/contract.server.ts:1262–1290` uses `ref.state` to detect failed/ended references or loss of their member, including an already-lost grant. |

### Questions for upstream

- **Node support:** this proof boots the real server via `/v1/testing` on Node 24 (`apps/roam/src/api/v1/testing/test-server.ts:500–502,583–610`). The production CLI explicitly exits on Node 24 (`apps/roam/package.json:129–131`, `apps/roam/src/bin.ts:6`, `apps/roam/src/minimum-node.ts:5–17`). Node 24 production support would need an upstream decision; this proof does not bypass the CLI check.
- **Reverse proxies:** Chord does not accept a different loopback `Host` port as local. A proxy preserving a different browser origin needs explicit host/relay admission, not unrestricted forwarded headers (`packages/chord/src/node/http/admission.ts:43–77,113–151`). Confirm the supported deployment path and idle timeouts for long-lived plugin SSE when using Radius or a generic proxy.
- **Sign-in revocation vs. role revocation:** live role removal closes this stream. Roam's sign-in revoke hooks close recorded WebSocket links (`apps/roam/plugins/sign-in/sign-ins.ts:198–200,305–323,407–417`; `apps/roam/src/server.ts:470–501,751`), not ordinary HTTP requests already authenticated. Requests made after sign-out are checked again; immediate teardown on sign-in-only revocation would need an additional lifetime check or public HTTP hook before production use.
