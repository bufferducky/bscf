import { describe, expect, it } from "vitest";

import {
  KnowledgeSearchError,
  searchKnowledge,
  validateKnowledgeQuery,
} from "../../src/contextdb/index.js";

const digest = "a".repeat(64);

describe("ContextDB knowledge adapter", () => {
  it("validates short queries before invoking the executor", async () => {
    let called = false;
    await expect(
      searchKnowledge({
        query: "one/two",
        bases: ["gyl-specs"],
        execute: async () => {
          called = true;
          return { hits: [] };
        },
      }),
    ).rejects.toMatchObject({ kind: "invalid_query" });
    expect(called).toBe(false);
  });

  it("normalizes hit and empty responses", async () => {
    const hit = await searchKnowledge({
      query: "policy cache",
      bases: ["gyl-specs"],
      execute: async (request) => {
        expect(request.view).toBe("summary");
        expect(request.top_k).toBe(5);
        return {
          hits: [
            {
              kb_id: "gyl-specs",
              doc_id: "doc-1",
              fragment_index: 0,
              document_summary: "policy",
              excerpt_summary: "cache",
              cache_file: null,
              digest,
            },
          ],
        };
      },
    });
    expect(hit.status).toBe("hit");

    const empty = await searchKnowledge({
      query: "unrelated",
      bases: ["gyl-wiki"],
      execute: async () => ({ hits: [] }),
    });
    expect(empty).toEqual({ status: "empty", hits: [] });
  });

  it("classifies timeout and invalid responses", async () => {
    await expect(
      searchKnowledge({
        query: "slow query",
        bases: ["gyl-specs"],
        timeout_ms: 1,
        execute: async () => new Promise(() => undefined),
      }),
    ).rejects.toMatchObject({ kind: "timeout" });

    await expect(
      searchKnowledge({
        query: "bad response",
        bases: ["gyl-specs"],
        execute: async () => ({ nope: true }),
      }),
    ).rejects.toBeInstanceOf(KnowledgeSearchError);
  });

  it("trims valid queries", () => {
    expect(validateKnowledgeQuery("  policy cache  ")).toBe("policy cache");
  });
});
