import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  applyCacheSync,
  cacheDocument,
  emptyCacheIndex,
  getCacheStatus,
  gcContextDbCache,
  writeCacheIndex,
} from "../../src/utils/contextdb-cache.js";
import { createInitialPins } from "../../src/utils/contextdb-state.js";

describe("ContextDB cache", () => {
  it("reports current, stale, and missing pins", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "bscf-cache-"));
    const document = cacheDocument(root, {
      kb_id: "gyl-specs",
      doc_id: "doc-1",
      value: { text: "cached" },
      required: true,
    });
    const pins = createInitialPins();
    applyCacheSync(root, pins, [document], {
      current_snapshot_id: "snap-1",
      content_hash: null,
    });

    expect(getCacheStatus(root, pins).status).toBe("current");
    const pinned = pins.pins["gyl-specs/doc-1"];
    if (!pinned) throw new Error("expected document pin");
    pinned.digest = "0".repeat(64);
    expect(getCacheStatus(root, pins).status).toBe("stale");
    pins.pins["gyl-specs/doc-2"] = {
      kb_id: "gyl-specs",
      doc_id: "doc-2",
      digest: "1".repeat(64),
      required: true,
      snapshot_id: "snap-1",
    };
    expect(getCacheStatus(root, pins).status).toBe("missing");
  });

  it("garbage-collects cache files that no task pin references", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "bscf-cache-gc-"));
    const task = path.join(root, ".bscf", "tasks", "12-19-task", "knowledge-cache");
    fs.mkdirSync(task, { recursive: true });
    const document = cacheDocument(root, {
      kb_id: "gyl-specs",
      doc_id: "doc-1",
      value: { text: "cached" },
    });
    const index = emptyCacheIndex();
    index.documents["gyl-specs/doc-1"] = document;
    writeCacheIndex(root, index);

    const result = gcContextDbCache(root);
    expect(result.removed).toContain(document.digest);
    expect(fs.existsSync(path.join(root, document.file))).toBe(false);
  });
});
