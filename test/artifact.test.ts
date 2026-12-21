import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

const root = new URL("../", import.meta.url);

test("ships upstream Datastar v1.0.5 under MIT with no extra runtime dependencies", async () => {
  const [manifest, license, asset] = await Promise.all([
    readFile(new URL("package.json", root), "utf8"),
    readFile(new URL("vendor/LICENSE-Datastar.md", root), "utf8"),
    readFile(new URL("vendor/datastar-v1.0.5.js", root)),
  ]);
  const pkg = JSON.parse(manifest);
  assert.equal(pkg.license, "MIT");
  assert.deepEqual(pkg.dependencies ?? {}, {});
  assert.deepEqual(Object.keys(pkg.peerDependencies), ["@earendil-works/pi-roam"]);
  assert.match(license, /^Copyright © Star Federation/);
  assert.match(license, /Permission is hereby granted, free of charge/);
  assert.equal(createHash("sha256").update(asset).digest("hex"),
    "7380e0344b7f937d80ad70ededa1c28578173157ee4748be1850991491d911fd");
});
