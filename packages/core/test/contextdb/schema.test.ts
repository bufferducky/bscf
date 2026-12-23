import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import {
  documentPageSchema,
  evidenceIndexSchema,
  contextStateSchema,
  knowledgeReceiptsSchema,
} from "../../src/contextdb/index.js";

const fixtures = path.join(import.meta.dirname, "fixtures");

function loadFixture(name: string): unknown {
  return JSON.parse(readFileSync(path.join(fixtures, name), "utf-8")) as unknown;
}

describe("ContextDB schemas", () => {
  it("parses hit, empty, and error receipt fixtures", () => {
    for (const name of [
      "knowledge-receipts-hit.json",
      "knowledge-receipts-empty.json",
      "knowledge-receipts-error.json",
    ]) {
      expect(knowledgeReceiptsSchema.parse(loadFixture(name)).receipts).toHaveLength(1);
    }
  });

  it("parses context state and evidence fixtures", () => {
    expect(contextStateSchema.parse(loadFixture("context-state.json")).task_id).toBe(
      "task-demo",
    );
    expect(
      evidenceIndexSchema.parse(loadFixture("evidence.json")).verification?.status,
    ).toBe("passed");
  });

  it("rejects a document page with a missing chunk index", () => {
    expect(() =>
      documentPageSchema.parse(loadFixture("document-page-missing-chunk.json")),
    ).toThrow(/contiguous indexes/);
  });

  it("rejects a digest with the wrong format", () => {
    const fixture = loadFixture("knowledge-receipts-hit.json") as {
      receipts: { sources: { digest: string }[] }[];
    };
    const source = fixture.receipts[0]?.sources[0];
    expect(source).toBeDefined();
    if (source) source.digest = "not-a-digest";
    const result = knowledgeReceiptsSchema.safeParse(fixture);
    expect(result.success).toBe(false);
  });

  it("rejects the removed delivery status fields", () => {
    const fixture = loadFixture("evidence.json") as Record<string, unknown>;
    fixture.status = "passed";
    fixture.review = null;
    fixture.gate = null;
    expect(evidenceIndexSchema.safeParse(fixture).success).toBe(false);
  });

  it("validates optional diagnostic digests without requiring them on prior runs", () => {
    const fixture = loadFixture("evidence.json") as Record<string, unknown>;
    expect(evidenceIndexSchema.parse(fixture)).not.toHaveProperty("input_digests");
    fixture.input_digests = { artifacts: "a".repeat(64) };
    expect(evidenceIndexSchema.parse(fixture).input_digests).toEqual(fixture.input_digests);
    fixture.input_digests = { artifacts: "invalid" };
    expect(() => evidenceIndexSchema.parse(fixture)).toThrow(/input_digests.artifacts/);
  });
});
