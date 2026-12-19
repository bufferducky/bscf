import { digestJson } from "./digest.js";
import { readJson, writeJsonAtomic } from "./storage.js";
import { CONTEXTDB_SCHEMA_VERSION } from "./schema.js";
import type { JsonValue } from "./json.js";

export interface KnowledgeCacheEnvelope {
  schema_version: typeof CONTEXTDB_SCHEMA_VERSION;
  key: string;
  digest: string;
  value: JsonValue;
}

export function writeKnowledgeCache(
  filePath: string,
  key: string,
  value: JsonValue,
): KnowledgeCacheEnvelope {
  const envelope: KnowledgeCacheEnvelope = {
    schema_version: CONTEXTDB_SCHEMA_VERSION,
    key: requireKey(key),
    digest: digestJson(value),
    value,
  };
  writeJsonAtomic(filePath, envelope);
  return envelope;
}

export function readKnowledgeCache(
  filePath: string,
  expectedKey: string,
): JsonValue | null {
  let input: unknown;
  try {
    input = readJson(filePath);
  } catch (error) {
    if (isMissingFile(error)) return null;
    throw error;
  }
  const envelope = parseEnvelope(input);
  if (envelope.key !== requireKey(expectedKey)) {
    throw new Error("knowledge cache key does not match");
  }
  if (digestJson(envelope.value) !== envelope.digest) {
    throw new Error("knowledge cache digest does not match");
  }
  return envelope.value;
}

function parseEnvelope(input: unknown): KnowledgeCacheEnvelope {
  if (input === null || typeof input !== "object" || Array.isArray(input)) {
    throw new Error("knowledge cache must be a JSON object");
  }
  const object = input as Record<string, unknown>;
  if (object.schema_version !== CONTEXTDB_SCHEMA_VERSION) {
    throw new Error(`knowledge cache.schema_version must be ${CONTEXTDB_SCHEMA_VERSION}`);
  }
  const key = requireKey(object.key);
  if (typeof object.digest !== "string" || !/^[a-f0-9]{64}$/u.test(object.digest)) {
    throw new Error("knowledge cache.digest must be a SHA-256 digest");
  }
  return {
    schema_version: CONTEXTDB_SCHEMA_VERSION,
    key,
    digest: object.digest,
    value: object.value as JsonValue,
  };
}

function requireKey(input: unknown): string {
  if (typeof input !== "string" || !input.trim()) {
    throw new Error("knowledge cache key must be a non-empty string");
  }
  return input;
}

function isMissingFile(error: unknown): boolean {
  return error instanceof Error &&
    "code" in error &&
    (error as NodeJS.ErrnoException).code === "ENOENT";
}
