import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  appendKnowledgeReceipt,
  loadKnowledgeReceipts,
  readKnowledgeCache,
  writeKnowledgeCache,
} from "../../src/contextdb/index.js";

const temporaryDirectories: string[] = [];
const digest = "a".repeat(64);

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

describe("ContextDB cache and receipt persistence", () => {
  it("pins and verifies a cache value by digest", () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "bscf-contextdb-"));
    temporaryDirectories.push(directory);
    const target = path.join(directory, "cache.json");
    writeKnowledgeCache(target, "doc-1", { summary: "policy" });

    expect(readKnowledgeCache(target, "doc-1")).toEqual({ summary: "policy" });
    expect(() => readKnowledgeCache(target, "other-doc")).toThrow(/key/);
  });

  it("loads a missing receipt file as empty and appends validated receipts", () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "bscf-contextdb-"));
    temporaryDirectories.push(directory);
    const target = path.join(directory, "receipts.json");
    expect(loadKnowledgeReceipts(target).receipts).toEqual([]);

    const next = appendKnowledgeReceipt(target, {
      stage: "planning",
      query: "policy cache",
      bases: ["gyl-specs"],
      status: "hit",
      time: "2026-12-18T10:00:00Z",
      on_error: "block",
      rule_id: "context.required",
      sources: [
        {
          kb_id: "gyl-specs",
          doc_id: "doc-1",
          fragment_index: null,
          document_summary: "policy",
          excerpt_summary: null,
          cache_file: null,
          digest,
        },
      ],
    });
    expect(next.receipts).toHaveLength(1);
    expect(loadKnowledgeReceipts(target).receipts).toHaveLength(1);
  });
});
