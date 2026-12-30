import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { digestJson } from "@baisui/bscf-core/contextdb";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  applyCacheSync,
  cacheDocument,
  emptyCacheIndex,
  getCacheStatus,
  gcContextDbCache,
  getContextDbCacheFile,
  loadCacheIndex,
  readCachedDocument,
  writeCacheIndex,
} from "../../src/utils/contextdb-cache.js";
import { createInitialPins } from "../../src/utils/context-state.js";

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

  it("stores Markdown once and reconstructs exact Unicode chunks and metadata", () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "bscf-cache-markdown-"));
    const value = {
      kb_id: "gyl-specs",
      doc_id: "doc-1",
      metadata: { kind: "policy" },
      content_hash: "a".repeat(64),
      chunks: [
        {
          chunk_index: 0,
          content: "# 供应链 🌐\r\n\r\n- 原始行尾\r\n",
          toc_path: ["供应链"],
        },
        { chunk_index: 1, text: "  ## 字段约束\n\n保存坐标。 " },
      ],
    };
    const doc = cacheDocument(root, {
      kb_id: "gyl-specs",
      doc_id: "doc-1",
      name: "供应链规范.md",
      value,
    });
    const pins = createInitialPins();
    applyCacheSync(root, pins, [doc], {
      current_snapshot_id: null,
      content_hash: null,
    });
    const dir = path.join(root, ".bscf/cache/contextdb");
    const body = path.join(root, doc.file);
    expect(doc.file).toBe(`.bscf/cache/contextdb/gyl-specs/供应链规范.md`);
    expect(fs.readdirSync(path.dirname(body))).toEqual([path.basename(body)]);
    const markdown = value.chunks[0].content + "\n\n" + value.chunks[1].text;
    expect(fs.readFileSync(body, "utf8")).toBe(markdown);
    const index = fs.readFileSync(path.join(dir, "index.json"), "utf8");
    expect(index).not.toContain("保存坐标");
    const indexed = loadCacheIndex(root).documents["gyl-specs/doc-1"];
    expect(indexed.digest).toBe(digestJson(value));
    expect(readCachedDocument(root, indexed)).toEqual(value);
    expect(getCacheStatus(root, pins).status).toBe("current");
    fs.writeFileSync(body, markdown.replace("原始行尾", "错误行尾"));
    expect(getCacheStatus(root, pins).status).toBe("unknown");
    fs.writeFileSync(body, markdown + "\nextra");
    expect(getCacheStatus(root, pins).status).toBe("unknown");
    fs.writeFileSync(body, markdown);
    const deleted = gcContextDbCache(root);
    expect(deleted.removed).toContain(doc.digest);
    expect(fs.existsSync(body)).toBe(false);
  });

  it("collects legacy versions despite archived pins without touching foreign Markdown", () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "bscf-cache-history-"));
    const old = cacheDocument(root, {
      kb_id: "kb",
      doc_id: "old",
      value: { text: "obsolete" },
    });
    const task = path.join(root, ".bscf/tasks/archive/old");
    fs.mkdirSync(path.join(task, "knowledge-cache"), { recursive: true });
    const pins = createInitialPins();
    const current = cacheDocument(root, {
      kb_id: "kb",
      doc_id: "live",
      name: "规范.md",
      value: { chunks: [{ content: "live" }] },
    });
    applyCacheSync(root, pins, [current], {
      current_snapshot_id: null,
      content_hash: null,
    });
    const index = loadCacheIndex(root);
    index.history = { [old.file]: old };
    writeCacheIndex(root, index);
    pins.pins["kb/old"] = {
      kb_id: "kb",
      doc_id: "old",
      digest: old.digest,
      required: true,
      snapshot_id: null,
    };
    fs.writeFileSync(
      path.join(task, "knowledge-cache/pins.json"),
      JSON.stringify(pins),
    );
    const foreign = path.join(root, ".bscf/cache/contextdb/kb/笔记.md");
    fs.writeFileSync(foreign, "keep");
    const result = gcContextDbCache(root);
    expect(result.removed).toEqual([old.digest]);
    expect(loadCacheIndex(root).history).toBeUndefined();
    expect(fs.existsSync(path.join(root, old.file))).toBe(false);
    expect(fs.readFileSync(foreign, "utf8")).toBe("keep");
    expect(readCachedDocument(root, current)).toEqual({
      chunks: [{ content: "live" }],
    });
  });

  it("separates same-title Markdown documents and safely handles rename", () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "bscf-same-title-"));
    const pins = createInitialPins();
    const metadata = { current_snapshot_id: null, content_hash: null };
    const a = {
      kb_id: "kb",
      doc_id: "a",
      name: "规范.md",
      value: { chunks: [{ content: "first" }] },
    };
    const b = { ...a, doc_id: "b", value: { chunks: [{ content: "second" }] } };
    const first = cacheDocument(root, a);
    const second = cacheDocument(root, b);
    applyCacheSync(root, pins, [first, second], metadata);
    expect(second.file).not.toBe(first.file);
    const changed = cacheDocument(root, {
      ...b,
      value: { chunks: [{ content: "updated" }] },
    });
    expect(changed.file).toBe(second.file);
    const renamed = cacheDocument(root, { ...a, name: "新规范.md" });
    applyCacheSync(root, pins, [renamed, changed], metadata);
    expect(fs.existsSync(path.join(root, first.file))).toBe(false);
    expect(readCachedDocument(root, renamed)).toEqual(a.value);
    expect(readCachedDocument(root, changed)).toEqual({
      chunks: [{ content: "updated" }],
    });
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
