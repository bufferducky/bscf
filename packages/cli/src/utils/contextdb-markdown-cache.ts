const separator = "\n\n";
const separatorBytes = Buffer.from(separator);
const contentFields = ["content", "text"] as const;
type ContentField = (typeof contentFields)[number];

interface MarkdownChunk {
  start: number;
  end: number;
  fields: ContentField[];
  metadata: Record<string, unknown>;
}

export interface MarkdownCacheLayout {
  metadata: Record<string, unknown>;
  chunks: MarkdownChunk[];
}

/** Keep readable text in the file and the data needed to reconstruct the legacy value in the index. */
export function encodeMarkdownCache(
  value: Record<string, unknown>,
): { body: string; layout: MarkdownCacheLayout } | null {
  const { chunks, ...metadata } = value;
  if (!Array.isArray(chunks) || chunks.length === 0) return null;
  const body: string[] = [];
  const spans: MarkdownChunk[] = [];
  let offset = 0;
  for (const raw of chunks as unknown[]) {
    if (!isRecord(raw)) return null;
    const field = contentFields.find(
      (key) => typeof raw[key] === "string" && raw[key].trim(),
    );
    if (!field) return null;
    const text = raw[field] as string;
    const bytes = Buffer.from(text);
    if (bytes.toString("utf8") !== text) return null;
    const fields = contentFields.filter((key) => raw[key] === text);
    const chunkMetadata = Object.fromEntries(
      Object.entries(raw).filter(
        ([key]) => !fields.some((item) => item === key),
      ),
    );
    if (body.length) offset += separatorBytes.length;
    spans.push({
      start: offset,
      end: offset + bytes.length,
      fields,
      metadata: chunkMetadata,
    });
    body.push(text);
    offset += bytes.length;
  }
  return { body: body.join(separator), layout: { metadata, chunks: spans } };
}

/** Reconstruct the exact hashed value and reject bytes outside the recorded chunks. */
export function decodeMarkdownCache(
  body: Buffer,
  layout: unknown,
): Record<string, unknown> {
  if (
    !isRecord(layout) ||
    !isRecord(layout.metadata) ||
    !Array.isArray(layout.chunks) ||
    !layout.chunks.length
  )
    throw new Error("Invalid ContextDB Markdown cache layout");
  const chunks: Record<string, unknown>[] = [];
  let offset = 0;
  for (const raw of layout.chunks as unknown[]) {
    if (chunks.length) {
      if (
        !body
          .subarray(offset, offset + separatorBytes.length)
          .equals(separatorBytes)
      )
        throw new Error("Invalid ContextDB Markdown chunk separator");
      offset += separatorBytes.length;
    }
    if (
      !isRecord(raw) ||
      !isRecord(raw.metadata) ||
      raw.start !== offset ||
      typeof raw.end !== "number" ||
      !Number.isSafeInteger(raw.end) ||
      raw.end <= offset ||
      raw.end > body.length ||
      !Array.isArray(raw.fields) ||
      !raw.fields.length ||
      !raw.fields.every(isContentField)
    )
      throw new Error("Invalid ContextDB Markdown chunk layout");
    const bytes = body.subarray(offset, raw.end);
    const text = bytes.toString("utf8");
    if (!Buffer.from(text).equals(bytes))
      throw new Error("Invalid ContextDB Markdown UTF-8");
    const chunk = { ...raw.metadata };
    for (const field of raw.fields as ContentField[]) chunk[field] = text;
    chunks.push(chunk);
    offset = raw.end;
  }
  if (offset !== body.length)
    throw new Error("Unexpected bytes in ContextDB Markdown cache");
  return { ...layout.metadata, chunks };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function isContentField(value: unknown): value is ContentField {
  return value === "content" || value === "text";
}
