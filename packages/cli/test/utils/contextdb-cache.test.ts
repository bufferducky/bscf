import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  applyCacheSync,
  cacheDocument,
  emptyCacheIndex,
  getCacheStatus,
  gcContextDbCache,
  getContextDbCacheFile,
  readCachedDocument,
  writeCacheIndex,
} from "../../src/utils/contextdb-cache.js";
import { createInitialPins } from "../../src/utils/contextdb-state.js";

describe("ContextDB cache", () => {
  let root: string | undefined;

  afterEach(() => {
    vi.restoreAllMocks();
    if (root) fs.rmSync(root, { recursive: true, force: true });
  });

  it("reports current, stale, and missing pins", () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "bscf-cache-"));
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
    expect(
      fs.readFileSync(path.join(root, ".bscf/cache/contextdb/目录.md"), "utf8"),
    ).toContain(
      `[doc-1](./gyl-specs/doc-1--${document.digest.slice(0, 12)}.json)`,
    );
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
    root = fs.mkdtempSync(path.join(os.tmpdir(), "bscf-cache-gc-"));
    const task = path.join(
      root,
      ".bscf",
      "tasks",
      "12-19-task",
      "knowledge-cache",
    );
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
    expect(
      fs.readFileSync(path.join(root, ".bscf/cache/contextdb/目录.md"), "utf8"),
    ).not.toContain(document.digest);
  });

  it("renders a document name as text and links to its registered file", () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "bscf-cache-title-"));
    const document = cacheDocument(root, {
      kb_id: "gyl-specs",
      doc_id: "doc-1",
      value: { text: "cached" },
    });
    const index = emptyCacheIndex();
    index.documents["gyl-specs/doc-1"] = {
      ...document,
      name: "标题 [注] | <b>\n",
    };
    writeCacheIndex(root, index);
    const catalog = fs.readFileSync(
      path.join(root, ".bscf/cache/contextdb/目录.md"),
      "utf8",
    );
    expect(catalog).toContain(
      `[标题 &#91;注&#93; &#124; &#60;b&#62;](./gyl-specs/doc-1--${document.digest.slice(0, 12)}.json)`,
    );
  });

  it("keeps the cache usable when the catalog cannot be written", () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "bscf-cache-catalog-error-"));
    const document = cacheDocument(root, {
      kb_id: "gyl-specs",
      doc_id: "doc-1",
      value: { text: "cached" },
    });
    fs.mkdirSync(path.join(root, ".bscf/cache/contextdb/目录.md"));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const pins = createInitialPins();
    applyCacheSync(root, pins, [document], {
      current_snapshot_id: "snap-1",
      content_hash: null,
    });
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("目录.md"));
    expect(getCacheStatus(root, pins).status).toBe("current");
  });

  it("reuses an existing legacy file for the same document version", () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "bscf-cache-legacy-"));
    const input = {
      kb_id: "gyl-specs",
      doc_id: "doc-1",
      name: "供应链规范.md",
      value: { text: "one" },
    };
    const named = cacheDocument(root, input);
    const legacy = getContextDbCacheFile(root, named.digest);
    fs.renameSync(path.join(root, named.file), legacy);
    const reused = cacheDocument(root, input);
    expect(path.resolve(root, reused.file)).toBe(legacy);
    expect(readCachedDocument(root, reused)).toEqual(input.value);
    expect(fs.existsSync(path.join(root, named.file))).toBe(false);
  });

  it("disambiguates collisions and sanitizes paths without changing the display name", () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "bscf-cache-unsafe-name-"));
    const input = {
      kb_id: "../库/供应链",
      name: "../CON.模型:字段?/" + "字".repeat(100) + ".md",
      value: { text: "same" },
    };
    const a = cacheDocument(root, { ...input, doc_id: "doc-a" });
    const b = cacheDocument(root, { ...input, doc_id: "doc-b" });
    expect(a.file).toMatch(/^\.bscf\/cache\/contextdb\/[^/]+\/[^/]+\.json$/u);
    expect(path.basename(a.file)).not.toMatch(/[<>:"/\\|?*]/u);
    expect(a.name).toBe(input.name);
    expect(b.digest).toBe(a.digest);
    expect(b.file).not.toBe(a.file);
    expect(readCachedDocument(root, a)).toEqual(input.value);
    expect(readCachedDocument(root, b)).toEqual(input.value);
    expect(() =>
      readCachedDocument(root!, { ...b, file: "../outside.json" }),
    ).toThrow(/Invalid ContextDB cache path/);
  });
});
