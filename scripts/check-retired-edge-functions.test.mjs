import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import {
  findRetiredEdgeFunctionEntries,
  RETIRED_EDGE_FUNCTIONS,
} from "./check-retired-edge-functions.mjs";

function temporaryFunctionsRoot(t) {
  const root = mkdtempSync(path.join(tmpdir(), "najmah-function-policy-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

test("accepts active functions and shared libraries", (t) => {
  const root = temporaryFunctionsRoot(t);
  mkdirSync(path.join(root, "generate-story"));
  mkdirSync(path.join(root, "export-story-pdf"));
  mkdirSync(path.join(root, "_shared"));

  assert.deepEqual(findRetiredEdgeFunctionEntries(root), []);
});

for (const retiredName of RETIRED_EDGE_FUNCTIONS) {
  test(`rejects retired source directory: ${retiredName}`, (t) => {
    const root = temporaryFunctionsRoot(t);
    mkdirSync(path.join(root, retiredName));

    assert.deepEqual(findRetiredEdgeFunctionEntries(root), [retiredName]);
  });
}

test("rejects a prohibited file entry, not only a directory", (t) => {
  const root = temporaryFunctionsRoot(t);
  writeFileSync(path.join(root, "claim-admin"), "not deployable");

  assert.deepEqual(findRetiredEdgeFunctionEntries(root), ["claim-admin"]);
});

test("reports every prohibited entry in deterministic order", (t) => {
  const root = temporaryFunctionsRoot(t);
  mkdirSync(path.join(root, "n8n-story-generate"));
  mkdirSync(path.join(root, "claim-admin"));

  assert.deepEqual(findRetiredEdgeFunctionEntries(root), [
    "claim-admin",
    "n8n-story-generate",
  ]);
});
