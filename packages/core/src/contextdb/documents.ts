import { documentPageSchema, type ContextDbDocumentChunk } from "./schema.js";

export interface DocumentPageReader {
  read(page: number, signal: AbortSignal): Promise<unknown>;
}

export interface ReadDocumentOptions {
  doc_id: string;
  page_count: number;
  reader: DocumentPageReader;
  signal?: AbortSignal;
}

export async function readDocumentChunks(
  options: ReadDocumentOptions,
): Promise<ContextDbDocumentChunk[]> {
  if (!options.doc_id.trim()) throw new Error("doc_id must not be empty");
  if (!Number.isInteger(options.page_count) || options.page_count < 1) {
    throw new Error("page_count must be a positive integer");
  }
  const signal = options.signal ?? new AbortController().signal;
  const chunks: ContextDbDocumentChunk[] = [];
  for (let page = 0; page < options.page_count; page += 1) {
    if (signal.aborted) throw new Error("document read aborted");
    const parsed = documentPageSchema.parse(await options.reader.read(page, signal));
    if (
      parsed.doc_id !== options.doc_id ||
      parsed.page !== page ||
      parsed.page_count !== options.page_count
    ) {
      throw new Error("document page metadata does not match the requested document");
    }
    chunks.push(...parsed.chunks);
  }
  validateCompleteChunks(chunks, options.doc_id);
  return chunks;
}

function validateCompleteChunks(
  chunks: ContextDbDocumentChunk[],
  docId: string,
): void {
  if (chunks.length === 0) throw new Error("document returned no chunks");
  const total = chunks[0]?.total;
  if (total === undefined) throw new Error("document returned no chunks");
  if (chunks.length !== total) throw new Error("document chunks are incomplete");
  chunks.forEach((chunk, index) => {
    if (chunk.doc_id !== docId || chunk.total !== total || chunk.index !== index) {
      throw new Error("document chunks must be contiguous and complete");
    }
  });
}
