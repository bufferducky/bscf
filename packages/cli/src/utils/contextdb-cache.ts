import fs from "node:fs";
import path from "node:path";
import {
  CONTEXTDB_SCHEMA_VERSION,
  digestJson,
  readKnowledgeCache,
  writeJsonAtomic,
  writeKnowledgeCache,
} from "@baisui/bscf-core/contextdb";
import { FILE_NAMES, PATHS } from "../constants/paths.js";
import {
  loadPins,
  type ContextDbPin,
  type KnowledgeCachePinsDocument,
} from "./contextdb-state.js";

export interface ContextDbCacheDocument {
  kb_id: string;
  doc_id: string;
  digest: string;
  file: string;
  required: boolean;
  updated_at: string;
}

export interface ContextDbCacheIndex {
  schema_version: typeof CONTEXTDB_SCHEMA_VERSION;
  current_snapshot_id: string | null;
  updated_at: string | null;
  content_hash: string | null;
  documents: Record<string, ContextDbCacheDocument>;
}

export type CacheFreshness = "current" | "stale" | "missing" | "unknown";

export interface CacheStatusEntry {
  key: string;
  digest: string;
  freshness: CacheFreshness;
  required: boolean;
  file: string | null;
  reason: string | null;
}

export interface CacheStatus {
  current_snapshot_id: string | null;
  entries: CacheStatusEntry[];
  status: CacheFreshness;
}

export function getContextDbCacheDir(cwd: string): string {
  return path.join(cwd, PATHS.CONTEXTDB_CACHE.replaceAll("/", path.sep));
}

export function getContextDbCacheIndexPath(cwd: string): string {
  return path.join(cwd, PATHS.CONTEXTDB_CACHE_INDEX.replaceAll("/", path.sep));
}

export function getContextDbCacheFile(cwd: string, digest: string): string {
  if (!/^[a-f0-9]{64}$/u.test(digest))
    throw new Error("invalid ContextDB cache digest");
  return path.join(getContextDbCacheDir(cwd), `${digest}.json`);
}

export function emptyCacheIndex(): ContextDbCacheIndex {
  return {
    schema_version: CONTEXTDB_SCHEMA_VERSION,
    current_snapshot_id: null,
    updated_at: null,
    content_hash: null,
    documents: {},
  };
}

export function loadCacheIndex(cwd: string): ContextDbCacheIndex {
  const file = getContextDbCacheIndexPath(cwd);
  if (!fs.existsSync(file)) return emptyCacheIndex();
  try {
    return parseCacheIndex(
      JSON.parse(fs.readFileSync(file, "utf-8")) as unknown,
    );
  } catch (error) {
    throw new Error(
      `Invalid ContextDB cache index ${file}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

export function writeCacheIndex(cwd: string, index: ContextDbCacheIndex): void {
  writeJsonAtomic(getContextDbCacheIndexPath(cwd), parseCacheIndex(index));
}

export function cacheDocument(
  cwd: string,
  input: {
    kb_id: string;
    doc_id: string;
    value: Record<string, unknown>;
    required?: boolean;
    digest?: string;
    updated_at?: string;
  },
): ContextDbCacheDocument {
  const digest = digestJson(input.value);
  const file = getContextDbCacheFile(cwd, digest);
  writeKnowledgeCache(
    file,
    `document:${input.kb_id}:${input.doc_id}`,
    input.value as Parameters<typeof writeKnowledgeCache>[2],
  );
  const document: ContextDbCacheDocument = {
    kb_id: requireText(input.kb_id, "kb_id"),
    doc_id: requireText(input.doc_id, "doc_id"),
    digest,
    file: path.relative(cwd, file).split(path.sep).join("/"),
    required: input.required ?? false,
    updated_at: input.updated_at ?? new Date().toISOString(),
  };
  return document;
}

export function readCachedDocument(
  cwd: string,
  document: ContextDbCacheDocument,
): unknown | null {
  const file = path.isAbsolute(document.file)
    ? document.file
    : path.join(cwd, document.file.replaceAll("/", path.sep));
  if (!fs.existsSync(file)) return null;
  return readKnowledgeCache(
    file,
    `document:${document.kb_id}:${document.doc_id}`,
  );
}

export function getCacheStatus(
  cwd: string,
  pins: KnowledgeCachePinsDocument,
): CacheStatus {
  const index = loadCacheIndex(cwd);
  const entries = Object.entries(pins.pins).map(([key, pin]) => {
    const document = index.documents[key];
    if (!document) {
      return entry(key, pin, "missing", null, "document is not in cache index");
    }
    if (document.digest !== pin.digest) {
      return entry(
        key,
        pin,
        "stale",
        document.file,
        "pin digest differs from current cache",
      );
    }
    try {
      const value = readCachedDocument(cwd, document);
      if (value === null)
        return entry(
          key,
          pin,
          "missing",
          document.file,
          "cache file is missing",
        );
      return entry(key, pin, "current", document.file, null);
    } catch (error) {
      return entry(
        key,
        pin,
        "unknown",
        document.file,
        error instanceof Error ? error.message : String(error),
      );
    }
  });
  const status = entries.some((item) => item.freshness === "unknown")
    ? "unknown"
    : entries.some((item) => item.freshness === "missing")
      ? "missing"
      : entries.some((item) => item.freshness === "stale")
        ? "stale"
        : "current";
  return { current_snapshot_id: index.current_snapshot_id, entries, status };
}

export function applyCacheSync(
  cwd: string,
  taskPins: KnowledgeCachePinsDocument,
  documents: ContextDbCacheDocument[],
  metadata: {
    current_snapshot_id: string | null;
    content_hash: string | null;
    updated_at?: string;
  },
): void {
  const index = loadCacheIndex(cwd);
  for (const document of documents) {
    const key = cacheKey(document.kb_id, document.doc_id);
    index.documents[key] = document;
    const pin: ContextDbPin = {
      kb_id: document.kb_id,
      doc_id: document.doc_id,
      digest: document.digest,
      required: document.required,
      snapshot_id: metadata.current_snapshot_id,
    };
    taskPins.pins[key] = pin;
  }
  index.current_snapshot_id = metadata.current_snapshot_id;
  index.content_hash = metadata.content_hash;
  index.updated_at = metadata.updated_at ?? new Date().toISOString();
  writeCacheIndex(cwd, index);
}

export function cacheKey(kbId: string, docId: string): string {
  return `${requireText(kbId, "kb_id")}/${requireText(docId, "doc_id")}`;
}

export function gcContextDbCache(
  cwd: string,
  tasksDir?: string,
): {
  removed: string[];
  retained: string[];
} {
  const index = loadCacheIndex(cwd);
  const referenced = new Set<string>();
  const root =
    tasksDir ?? path.join(cwd, PATHS.TASKS.replaceAll("/", path.sep));
  collectPinDigests(root, referenced);
  const removed: string[] = [];
  const retained: string[] = [];
  for (const [key, document] of Object.entries(index.documents)) {
    if (referenced.has(document.digest)) {
      retained.push(document.digest);
      continue;
    }
    const file = getContextDbCacheFile(cwd, document.digest);
    if (fs.existsSync(file)) {
      fs.rmSync(file, { force: true });
      removed.push(document.digest);
    }
    const remaining = Object.fromEntries(
      Object.entries(index.documents).filter(
        ([candidate]) => candidate !== key,
      ),
    );
    index.documents = remaining;
  }
  writeCacheIndex(cwd, index);
  return { removed, retained };
}

function collectPinDigests(directory: string, output: Set<string>): void {
  if (!fs.existsSync(directory)) return;
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      collectPinDigests(full, output);
      continue;
    }
    if (entry.name !== FILE_NAMES.KNOWLEDGE_CACHE_PINS) continue;
    const pins = loadPins(full);
    if (!pins) continue;
    for (const pin of Object.values(pins.pins)) output.add(pin.digest);
  }
}

function entry(
  key: string,
  pin: ContextDbPin,
  freshness: CacheFreshness,
  file: string | null,
  reason: string | null,
): CacheStatusEntry {
  return {
    key,
    digest: pin.digest,
    freshness,
    required: pin.required,
    file,
    reason,
  };
}

function parseCacheIndex(input: unknown): ContextDbCacheIndex {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new Error("cache index must be an object");
  }
  const value = input as Record<string, unknown>;
  if (value.schema_version !== CONTEXTDB_SCHEMA_VERSION) {
    throw new Error(
      `cache index.schema_version must be ${CONTEXTDB_SCHEMA_VERSION}`,
    );
  }
  if (
    !value.documents ||
    typeof value.documents !== "object" ||
    Array.isArray(value.documents)
  ) {
    throw new Error("cache index.documents must be an object");
  }
  const documents: Record<string, ContextDbCacheDocument> = {};
  for (const [key, raw] of Object.entries(value.documents)) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw))
      throw new Error(`cache document ${key} must be an object`);
    const document = raw as Record<string, unknown>;
    if (
      typeof document.kb_id !== "string" ||
      typeof document.doc_id !== "string" ||
      typeof document.digest !== "string" ||
      !/^[a-f0-9]{64}$/u.test(document.digest) ||
      typeof document.file !== "string" ||
      typeof document.required !== "boolean" ||
      typeof document.updated_at !== "string"
    )
      throw new Error(`cache document ${key} has invalid fields`);
    documents[key] = document as unknown as ContextDbCacheDocument;
  }
  return {
    schema_version: CONTEXTDB_SCHEMA_VERSION,
    current_snapshot_id: nullableText(value.current_snapshot_id),
    updated_at: nullableText(value.updated_at),
    content_hash: nullableDigest(value.content_hash),
    documents,
  };
}

function requireText(value: unknown, label: string): string {
  if (typeof value !== "string" || !value.trim())
    throw new Error(`${label} must be a non-empty string`);
  return value;
}

function nullableText(value: unknown): string | null {
  return value === null || value === undefined
    ? null
    : requireText(value, "value");
}

function nullableDigest(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== "string" || !/^[a-f0-9]{64}$/u.test(value))
    throw new Error("content_hash must be a SHA-256 digest or null");
  return value;
}
