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
import { writeFileAtomic } from "./atomic-write.js";
import {
  decodeMarkdownCache,
  encodeMarkdownCache,
  type MarkdownCacheLayout,
} from "./contextdb-markdown-cache.js";
import {
  loadKnowledgeReceiptsFile,
  loadPins,
  type ContextDbPin,
  type KnowledgeCachePinsDocument,
} from "./contextdb-state.js";

export interface ContextDbCacheDocument {
  kb_id: string;
  doc_id: string;
  name?: string;
  digest: string;
  file: string;
  markdown?: MarkdownCacheLayout;
  required: boolean;
  updated_at: string;
}

export interface ContextDbCacheIndex {
  schema_version: typeof CONTEXTDB_SCHEMA_VERSION;
  current_snapshot_id: string | null;
  updated_at: string | null;
  content_hash: string | null;
  documents: Record<string, ContextDbCacheDocument>;
  history?: Record<string, ContextDbCacheDocument>;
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
  const parsed = parseCacheIndex(index);
  writeJsonAtomic(getContextDbCacheIndexPath(cwd), parsed);
  const directory = getContextDbCacheDir(cwd);
  const catalogFile = path.join(directory, "目录.md");
  try {
    writeFileAtomic(catalogFile, renderCacheCatalog(directory, parsed));
  } catch (error) {
    console.warn(
      `Cannot refresh ContextDB cache catalog ${catalogFile}: ${String(error)}`,
    );
  }
}

/** Build a browsable view from the cache index and the files on disk. */
function renderCacheCatalog(
  directory: string,
  index: ContextDbCacheIndex,
): string {
  const available = new Set<string>();
  for (const file of fs.readdirSync(directory, { withFileTypes: true })) {
    if (file.isFile() && /^[a-f0-9]{64}\.json$/u.test(file.name))
      available.add(file.name);
    if (!file.isDirectory()) continue;
    for (const child of fs.readdirSync(path.join(directory, file.name), {
      withFileTypes: true,
    })) {
      if (child.isFile() && /--[a-f0-9]{12,64}\.(?:json|md)$/u.test(child.name))
        available.add(`${file.name}/${child.name}`);
    }
  }
  const current = Object.values(index.documents)
    .map((document) => ({
      ...document,
      displayName:
        (typeof document.name === "string" && document.name.trim()) ||
        document.doc_id,
    }))
    .sort(
      (a, b) =>
        a.kb_id.localeCompare(b.kb_id) ||
        a.displayName.localeCompare(b.displayName, "zh-CN") ||
        a.doc_id.localeCompare(b.doc_id),
    );
  const lines = [
    "# ContextDB 文档缓存目录",
    "",
    "由 BSCF 根据 [缓存索引](./index.json) 生成。点击文档名称可打开对应的缓存文件。",
    "",
    "| 文档名称 | 知识库 | 文档 ID | 版本摘要 |",
    "| --- | --- | --- | --- |",
  ];
  const indexed = new Set<string>();
  for (const document of current) {
    const file = document.file.slice(PATHS.CONTEXTDB_CACHE.length + 1);
    indexed.add(file);
    const label = escapeCatalogText(document.displayName);
    const link = available.has(file)
      ? `[${label}](${catalogLink(file)})`
      : `${label}（缓存缺失）`;
    lines.push(
      `| ${link} | ${escapeCatalogText(document.kb_id)} | ${escapeCatalogText(document.doc_id)} | ${document.digest.slice(0, 12)} |`,
    );
  }
  const older = [...available].filter((file) => !indexed.has(file)).sort();
  if (older.length) {
    const names = new Map(
      current.map((document) => [
        `document:${document.kb_id}:${document.doc_id}`,
        document.displayName,
      ]),
    );
    lines.push(
      "",
      "## 索引外的缓存文件",
      "",
      "历史版本使用可匹配的当前文档名称。对应版本可通过任务回执核对。",
      "",
    );
    for (const file of older) {
      const historical = index.history?.[`${PATHS.CONTEXTDB_CACHE}/${file}`];
      const key = historical
        ? documentKey(historical)
        : file.endsWith(".json")
          ? readCatalogCacheKey(path.join(directory, file))
          : undefined;
      const name = historical?.name ?? (key ? names.get(key) : undefined);
      const label = name
        ? `${escapeCatalogText(name)}（${(historical?.digest ?? file).slice(0, 12)}）`
        : escapeCatalogText(file);
      lines.push(`- [${label}](${catalogLink(file)})`);
    }
  }
  return lines.join("\n") + "\n";
}

function catalogLink(file: string): string {
  return (
    "./" +
    file
      .split("/")
      .map((segment) =>
        encodeURIComponent(segment).replace(/[()]/gu, (value) =>
          value === "(" ? "%28" : "%29",
        ),
      )
      .join("/")
  );
}

function readCatalogCacheKey(file: string): string | undefined {
  try {
    const envelope = JSON.parse(fs.readFileSync(file, "utf-8")) as {
      key?: unknown;
    } | null;
    return typeof envelope?.key === "string" ? envelope.key : undefined;
  } catch {
    return undefined;
  }
}

function escapeCatalogText(text: string): string {
  return text
    .replace(/\s+/gu, " ")
    .trim()
    .replace(
      /[&<>"'\\`*_~[\]|!]/gu,
      (character) => `&#${character.charCodeAt(0)};`,
    );
}

export function cacheDocument(
  cwd: string,
  input: {
    kb_id: string;
    doc_id: string;
    name?: string;
    value: Record<string, unknown>;
    required?: boolean;
    digest?: string;
    updated_at?: string;
  },
): ContextDbCacheDocument {
  const digest = digestJson(input.value);
  const kb_id = requireText(input.kb_id, "kb_id");
  const doc_id = requireText(input.doc_id, "doc_id");
  const key = documentKey({ kb_id, doc_id });
  const index = loadCacheIndex(cwd);
  const previous = [
    index.documents[cacheKey(kb_id, doc_id)],
    ...Object.values(index.history ?? {}),
  ].find(
    (document) => document?.digest === digest && documentKey(document) === key,
  );
  const markdown =
    previous && !previous.markdown ? null : encodeMarkdownCache(input.value);
  if (previous?.markdown && !markdown)
    throw new Error("Cannot encode indexed ContextDB Markdown cache");
  const file = previous
    ? storedCachePath(cwd, previous)
    : chooseCachePath(
        cwd,
        kb_id,
        input.name ?? doc_id,
        key,
        digest,
        markdown ? "md" : "json",
      );
  if (markdown) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    writeFileAtomic(file, markdown.body);
  } else {
    writeKnowledgeCache(
      file,
      key,
      input.value as Parameters<typeof writeKnowledgeCache>[2],
    );
  }
  const name = input.name ?? previous?.name;
  const document: ContextDbCacheDocument = {
    kb_id,
    doc_id,
    ...(name ? { name } : {}),
    digest,
    file: path.relative(cwd, file).split(path.sep).join("/"),
    ...(markdown ? { markdown: markdown.layout } : {}),
    required: input.required ?? false,
    updated_at: input.updated_at ?? new Date().toISOString(),
  };
  return document;
}

function documentKey(
  document: Pick<ContextDbCacheDocument, "kb_id" | "doc_id">,
): string {
  return `document:${document.kb_id}:${document.doc_id}`;
}

function safeSegment(value: string, fallback: string): string {
  const cleaned = value
    .normalize("NFC")
    .replace(/[<>:"/\\|?*\p{Cc}\p{Cf}]/gu, "-")
    .replace(/\s+/gu, " ")
    .replace(/^[. ]+|[. ]+$/gu, "");
  let result = "";
  for (const char of cleaned) {
    if (Buffer.byteLength(result + char) > 100) break;
    result += char;
  }
  result = result.replace(/[. ]+$/gu, "") || fallback;
  return /^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(?:\.|$)/iu.test(result)
    ? "_" + result
    : result;
}

function chooseCachePath(
  cwd: string,
  kb: string,
  title: string,
  key: string,
  digest: string,
  extension: "json" | "md",
): string {
  const legacy = getContextDbCacheFile(cwd, digest);
  if (
    extension === "json" &&
    fs.lstatSync(legacy, { throwIfNoEntry: false })?.isFile() &&
    readCatalogCacheKey(legacy) === key
  )
    return legacy;
  const name = safeSegment(
    title.trim().replace(/\.(?:md|markdown|json|txt)$/iu, ""),
    "文档",
  );
  const cleaned = safeSegment(kb, "知识库");
  const kbDir =
    cleaned === kb ? cleaned : `${cleaned}--${digestJson(kb).slice(0, 12)}`;
  const directory = path.join(getContextDbCacheDir(cwd), kbDir);
  const info = fs.lstatSync(directory, { throwIfNoEntry: false });
  if (info && !info.isDirectory())
    throw new Error(`Invalid ContextDB cache directory: ${directory}`);
  const contenders = [name, `${name}--${digestJson(key).slice(0, 12)}`];
  for (const stem of contenders) {
    for (let size = 12; size <= 64; size += 4) {
      const file = path.join(
        directory,
        `${stem}--${digest.slice(0, size)}.${extension}`,
      );
      const existing = fs.lstatSync(file, { throwIfNoEntry: false });
      if (!existing) return file;
      if (
        extension === "md" ||
        !existing.isFile() ||
        readCatalogCacheKey(file) !== key
      )
        continue;
      try {
        const body = readKnowledgeCache(file, key);
        if (body !== null && digestJson(body) === digest) return file;
      } catch {
        // An unindexed existing file may belong to a different version.
      }
    }
  }
  throw new Error("No available ContextDB cache path for " + key);
}

function storedCachePath(
  cwd: string,
  document: ContextDbCacheDocument,
): string {
  const root = getContextDbCacheDir(cwd);
  const file = path.resolve(cwd, document.file);
  const relative = path.relative(root, file);
  const segments = relative.split(path.sep);
  const suffix = /--([a-f0-9]{12,64})\.(json|md)$/u.exec(path.basename(file));
  const extension = document.markdown ? "md" : "json";
  const isLegacy =
    extension === "json" && relative === `${document.digest}.json`;
  const isNamed =
    !path.isAbsolute(relative) &&
    segments.length === 2 &&
    segments[0] !== ".." &&
    suffix?.[2] === extension &&
    document.digest.startsWith(suffix[1]);
  const parent = isNamed
    ? fs.lstatSync(path.dirname(file), { throwIfNoEntry: false })
    : undefined;
  if (
    (!isLegacy && !isNamed) ||
    (parent && !parent.isDirectory()) ||
    fs.lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink()
  )
    throw new Error(`Invalid ContextDB cache path: ${document.file}`);
  return file;
}

export function readCachedDocument(
  cwd: string,
  document: ContextDbCacheDocument,
): unknown | null {
  const file = storedCachePath(cwd, document);
  let value: unknown;
  if (document.markdown) {
    let body: Buffer;
    try {
      body = fs.readFileSync(file);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
    value = decodeMarkdownCache(body, document.markdown);
  } else {
    value = readKnowledgeCache(file, documentKey(document));
  }
  if (value !== null && digestJson(value) !== document.digest)
    throw new Error("ContextDB cache value does not match the indexed digest");
  return value;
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
  const currentFiles = new Set(documents.map((document) => document.file));
  for (const document of documents) {
    const key = cacheKey(document.kb_id, document.doc_id);
    const previous = index.documents[key];
    if (previous && previous.file !== document.file) {
      index.history ??= {};
      index.history[previous.file] = previous;
    }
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
  if (index.history) {
    index.history = Object.fromEntries(
      Object.entries(index.history).filter(([file]) => !currentFiles.has(file)),
    );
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
  collectReferencedDigests(root, referenced);
  const removed = new Set<string>();
  const retained = new Set<string>();
  for (const section of ["documents", "history"] as const) {
    const group = index[section];
    if (!group) continue;
    const remaining = new Map(Object.entries(group));
    for (const [key, document] of Object.entries(group)) {
      if (referenced.has(document.digest)) {
        retained.add(document.digest);
        continue;
      }
      const file = storedCachePath(cwd, document);
      if (fs.existsSync(file)) {
        // Verify ownership before deleting even if the index points to it.
        try {
          if (readCachedDocument(cwd, document) === null) continue;
        } catch {
          retained.add(document.digest);
          continue;
        }
        fs.rmSync(file, { force: true });
        removed.add(document.digest);
      }
      remaining.delete(key);
    }
    index[section] = Object.fromEntries(remaining);
  }
  writeCacheIndex(cwd, index);
  return { removed: [...removed], retained: [...retained] };
}

function collectReferencedDigests(
  directory: string,
  output: Set<string>,
): void {
  if (!fs.existsSync(directory)) return;
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      collectReferencedDigests(full, output);
      continue;
    }
    if (!entry.isFile() && !entry.isSymbolicLink()) continue;
    if (entry.name === FILE_NAMES.KNOWLEDGE_CACHE_PINS) {
      const pins = loadPins(full);
      for (const pin of Object.values(pins?.pins ?? {})) output.add(pin.digest);
    } else if (entry.name === FILE_NAMES.KNOWLEDGE_RECEIPTS) {
      for (const receipt of loadKnowledgeReceiptsFile(full)?.receipts ?? []) {
        for (const source of receipt.sources) {
          if (source.cache_file && source.digest) output.add(source.digest);
        }
      }
    }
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
  return {
    schema_version: CONTEXTDB_SCHEMA_VERSION,
    current_snapshot_id: nullableText(value.current_snapshot_id),
    updated_at: nullableText(value.updated_at),
    content_hash: nullableDigest(value.content_hash),
    documents: parseCacheDocuments(value.documents),
    ...(value.history === undefined
      ? {}
      : { history: parseCacheDocuments(value.history) }),
  };
}

function parseCacheDocuments(
  input: unknown,
): Record<string, ContextDbCacheDocument> {
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw new Error("cache document map must be an object");
  const documents: Record<string, ContextDbCacheDocument> = {};
  for (const [key, raw] of Object.entries(input)) {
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
  return documents;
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
