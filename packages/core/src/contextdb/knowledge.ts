import type {
  ContextDbDocumentSource,
  ContextDbReceiptStatus,
} from "./schema.js";

export const MAX_KNOWLEDGE_QUERY_CHARS = 100;
export const MAX_KNOWLEDGE_QUERY_WORDS = 5;
export const DEFAULT_KNOWLEDGE_TOP_K = 5;
export const MAX_KNOWLEDGE_TOP_K = 20;

export interface KnowledgeSearchRequest {
  query: string;
  bases: string[];
  top_k: number;
  view: "summary";
}

export type KnowledgeSearchHit = ContextDbDocumentSource;

export interface KnowledgeSearchResult {
  status: Extract<ContextDbReceiptStatus, "hit" | "empty">;
  hits: KnowledgeSearchHit[];
}

export interface KnowledgeSearchOptions {
  query: string;
  bases: string[];
  top_k?: number;
  timeout_ms?: number;
  execute: (
    request: KnowledgeSearchRequest,
    signal: AbortSignal,
  ) => Promise<unknown>;
}

export class KnowledgeSearchError extends Error {
  public readonly kind: "invalid_query" | "timeout" | "invalid_response" | "execution";

  public constructor(
    kind: KnowledgeSearchError["kind"],
    message: string,
  ) {
    super(message);
    this.name = "KnowledgeSearchError";
    this.kind = kind;
  }
}

export function validateKnowledgeQuery(query: string): string {
  const trimmed = query.trim();
  if (!trimmed) throw invalidQuery("query must not be empty");
  if (trimmed.length > MAX_KNOWLEDGE_QUERY_CHARS) {
    throw invalidQuery(`query must be at most ${MAX_KNOWLEDGE_QUERY_CHARS} characters`);
  }
  if (trimmed.split(/\s+/u).length > MAX_KNOWLEDGE_QUERY_WORDS) {
    throw invalidQuery(
      `query must contain at most ${MAX_KNOWLEDGE_QUERY_WORDS} words`,
    );
  }
  if (/[\\/]/u.test(trimmed)) {
    throw invalidQuery("query must not contain a file path");
  }
  return trimmed;
}

export function validateKnowledgeTopK(topK: number | undefined): number {
  const value = topK ?? DEFAULT_KNOWLEDGE_TOP_K;
  if (!Number.isInteger(value) || value < 1 || value > MAX_KNOWLEDGE_TOP_K) {
    throw invalidQuery(`top_k must be an integer from 1 to ${MAX_KNOWLEDGE_TOP_K}`);
  }
  return value;
}

export async function searchKnowledge(
  options: KnowledgeSearchOptions,
): Promise<KnowledgeSearchResult> {
  const request: KnowledgeSearchRequest = {
    query: validateKnowledgeQuery(options.query),
    bases: validateBases(options.bases),
    top_k: validateKnowledgeTopK(options.top_k),
    view: "summary",
  };
  const timeout = options.timeout_ms ?? 10_000;
  if (!Number.isInteger(timeout) || timeout < 1) {
    throw new KnowledgeSearchError("invalid_query", "timeout_ms must be positive");
  }
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const result = await Promise.race([
      options.execute(request, controller.signal).catch((error: unknown) => {
        throw new KnowledgeSearchError("execution", errorMessage(error));
      }),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          controller.abort();
          reject(new KnowledgeSearchError("timeout", `knowledge query timed out after ${timeout}ms`));
        }, timeout);
      }),
    ]);
    return normalizeKnowledgeResponse(result);
  } catch (error) {
    if (error instanceof KnowledgeSearchError) throw error;
    throw new KnowledgeSearchError("invalid_response", errorMessage(error));
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

function validateBases(bases: string[]): string[] {
  if (!Array.isArray(bases) || bases.length === 0) {
    throw invalidQuery("bases must contain at least one knowledge base");
  }
  return bases.map((base, index) => {
    if (typeof base !== "string" || !base.trim()) {
      throw invalidQuery(`bases[${index}] must be a non-empty string`);
    }
    if (/[\\/\s]/u.test(base)) {
      throw invalidQuery(`bases[${index}] must be a knowledge base id`);
    }
    return base;
  });
}

function normalizeKnowledgeResponse(input: unknown): KnowledgeSearchResult {
  if (input === null || typeof input !== "object" || Array.isArray(input)) {
    throw new KnowledgeSearchError("invalid_response", "knowledge response must be an object");
  }
  const hits = (input as { hits?: unknown }).hits;
  if (!Array.isArray(hits)) {
    throw new KnowledgeSearchError("invalid_response", "knowledge response.hits must be an array");
  }
  const normalized = hits.map((hit, index) => normalizeHit(hit, index));
  return { status: normalized.length === 0 ? "empty" : "hit", hits: normalized };
}

function normalizeHit(input: unknown, index: number): KnowledgeSearchHit {
  if (input === null || typeof input !== "object" || Array.isArray(input)) {
    throw new KnowledgeSearchError("invalid_response", `knowledge response.hits[${index}] must be an object`);
  }
  const hit = input as Record<string, unknown>;
  const fragmentIndex = hit.fragment_index;
  if (
    fragmentIndex !== null &&
    (typeof fragmentIndex !== "number" || !Number.isInteger(fragmentIndex) || fragmentIndex < 0)
  ) {
    throw new KnowledgeSearchError(
      "invalid_response",
      `knowledge response.hits[${index}].fragment_index must be a non-negative integer or null`,
    );
  }
  return {
    kb_id: requireString(hit.kb_id, `knowledge response.hits[${index}].kb_id`),
    doc_id: requireString(hit.doc_id, `knowledge response.hits[${index}].doc_id`),
    fragment_index: fragmentIndex as number | null,
    document_summary: requireString(
      hit.document_summary,
      `knowledge response.hits[${index}].document_summary`,
    ),
    excerpt_summary: requireNullableString(
      hit.excerpt_summary,
      `knowledge response.hits[${index}].excerpt_summary`,
    ),
    cache_file: requireNullableString(
      hit.cache_file,
      `knowledge response.hits[${index}].cache_file`,
    ),
    digest: requireDigest(hit.digest, `knowledge response.hits[${index}].digest`),
  };
}

function requireString(input: unknown, label: string): string {
  if (typeof input !== "string" || !input.trim()) {
    throw new KnowledgeSearchError("invalid_response", `${label} must be a non-empty string`);
  }
  return input;
}

function requireNullableString(input: unknown, label: string): string | null {
  if (input === null) return null;
  return requireString(input, label);
}

function requireDigest(input: unknown, label: string): string {
  const value = requireString(input, label);
  if (!/^[a-f0-9]{64}$/u.test(value)) {
    throw new KnowledgeSearchError("invalid_response", `${label} must be a SHA-256 digest`);
  }
  return value;
}

function invalidQuery(message: string): KnowledgeSearchError {
  return new KnowledgeSearchError("invalid_query", message);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
