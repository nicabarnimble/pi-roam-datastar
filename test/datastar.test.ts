import assert from "node:assert/strict";
import { test } from "node:test";
import { decodeSignals, latest, patches } from "../datastar.ts";

const inspect = new TextDecoder();

test("encodes Datastar element and signal events including multiline HTML", () => {
  assert.equal(inspect.decode(patches("<output>\r\n1\r</output>", { count: 1 })),
    'event: datastar-patch-elements\ndata: elements <output>\ndata: elements 1\ndata: elements </output>\n\n' +
    'event: datastar-patch-signals\ndata: signals {"count":1}\n\n');
});

test("bounds and validates the signals payload", () => {
  assert.deepEqual(decodeSignals('{}'), {});
  assert.throws(() => decodeSignals('[]'), TypeError);
  assert.throws(() => decodeSignals('null'), TypeError);
  assert.throws(() => decodeSignals('{'), SyntaxError);
  assert.throws(() => decodeSignals(JSON.stringify({ s: "é".repeat(513) })), RangeError);
});

test("coalesces to the latest count, sends heartbeat comments, and wakes a blocked read on abort", async () => {
  const stop = new AbortController();
  const feed = latest<number>(stop.signal, (n) => new Uint8Array([n]), 5);
  for (let i = 0; i < 256; i++) feed.push(i);
  assert.deepEqual(await feed.read(), new Uint8Array([255]));
  assert.equal(inspect.decode(await feed.read()), ": heartbeat\n\n");
  const blocked = feed.read();
  stop.abort();
  feed.push(1);
  assert.equal((await blocked).byteLength, 0);
  assert.equal((await feed.read()).byteLength, 0);
});
