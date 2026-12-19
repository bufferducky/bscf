import { readJson, writeJsonAtomic } from "./storage.js";
import {
  CONTEXTDB_SCHEMA_VERSION,
  knowledgeReceiptsSchema,
  type ContextDbReceipt,
  type KnowledgeReceiptsDocument,
} from "./schema.js";

export function loadKnowledgeReceipts(filePath: string): KnowledgeReceiptsDocument {
  try {
    return knowledgeReceiptsSchema.parse(readJson(filePath));
  } catch (error) {
    if (isMissingFile(error)) {
      return { schema_version: CONTEXTDB_SCHEMA_VERSION, receipts: [] };
    }
    throw error;
  }
}

export function appendKnowledgeReceipt(
  filePath: string,
  receipt: ContextDbReceipt,
): KnowledgeReceiptsDocument {
  const current = loadKnowledgeReceipts(filePath);
  const next = knowledgeReceiptsSchema.parse({
    schema_version: CONTEXTDB_SCHEMA_VERSION,
    receipts: [...current.receipts, receipt],
  });
  writeJsonAtomic(filePath, next);
  return next;
}

function isMissingFile(error: unknown): boolean {
  return error instanceof Error &&
    "code" in error &&
    (error as NodeJS.ErrnoException).code === "ENOENT";
}
