import { describe, expect, it } from "vitest";

import { readDocumentChunks } from "../../src/contextdb/index.js";

function page(index: number, text: string, total = 2): Record<string, unknown> {
  return {
    schema_version: 1,
    doc_id: "doc-1",
    page: index,
    page_count: 2,
    chunks: [
      {
        doc_id: "doc-1",
        index,
        total,
        text,
        digest: `${String(index + 1).repeat(64)}`,
      },
    ],
  };
}

describe("ContextDB document adapter", () => {
  it("reads all pages and verifies complete chunk indexes", async () => {
    const chunks = await readDocumentChunks({
      doc_id: "doc-1",
      page_count: 2,
      reader: { read: async (index) => page(index, `chunk-${index}`) },
    });
    expect(chunks.map((chunk) => chunk.text)).toEqual(["chunk-0", "chunk-1"]);
  });

  it("rejects incomplete pages", async () => {
    await expect(
      readDocumentChunks({
        doc_id: "doc-1",
        page_count: 2,
        reader: { read: async (index) => page(index, `chunk-${index}`, 3) },
      }),
    ).rejects.toThrow();
  });
});
