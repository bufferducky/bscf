import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import {
  appendKnowledgeReceipt,
  digestJson,
  KnowledgeSearchError,
  mergePolicyBundles,
  parsePolicyDocument,
  policyBundleSchema,
  searchKnowledge,
  validatePolicyBundleForUse,
  type ContextDbDocumentSource,
  type PolicyBundle,
  type KnowledgeSearchRequest,
} from "@baisui/bscf-core/contextdb";
import { Command } from "commander";
import { DIR_NAMES, FILE_NAMES, PATHS } from "../constants/paths.js";
import {
  applyCacheSync,
  cacheTransaction,
  withCacheLock,
  getContextDbCacheIndexPath,
  cacheKey,
  cacheDocument,
  gcContextDbCache,
  loadCacheIndex,
  readCachedDocument,
  getCacheStatus,
} from "../utils/contextdb-cache.js";
import {
  digestReceipts,
  loadContextState,
  updateOfflineState,
  initializeTaskContextState,
  loadKnowledgeReceiptsFile,
  loadPins,
  updateContextKnowledge,
  updateContextPolicy,
  writePins,
  type KnowledgeCachePinsDocument,
} from "../utils/context-state.js";
import { resolveContextBinding } from "../utils/context-binding.js";
import {
  requireBoundPolicy,
  selectPolicyBundle,
  resolveTaskBinding,
  type PolicyDocument,
} from "../utils/context-policy.js";

const execFileAsync = promisify(execFile);

export interface ContextCommandOptions {
  task?: string;
  manifest?: string;
  policy?: string;
  policy_doc?: string[];
  policyDoc?: string[];
  ensure?: boolean;
  json?: boolean;
}

export interface ContextSearchCommandOptions extends ContextCommandOptions {
  query: string;
  kb?: string[];
  top_k?: string;
}

interface SyncDocumentInput {
  name?: string;
  kb_id: string;
  doc_id: string;
  value: Record<string, unknown>;
  required?: boolean;
  digest?: string;
  updated_at?: string;
}

interface SyncManifest {
  snapshot_id?: string | null;
  content_hash?: string | null;
  updated_at?: string;
  documents: SyncDocumentInput[];
  policy?: unknown;
  coverage?: "full" | "selected";
}

export function registerContextCommand(program: Command): void {
  const context = program
    .command("context")
    .description("Inspect and synchronize ContextDB task context");

  context
    .command("check")
    .description("Check ContextDB cache freshness for the active task")
    .option("--task <dir>", "Task directory, relative to the project root")
    .option("--json", "Output machine-readable JSON")
    .action((options: ContextCommandOptions) => {
      try {
        const result = checkContext(options);
        printResult(result, options.json);
        if (result.status === "missing" || result.status === "unknown")
          process.exitCode = 2;
      } catch (error) {
        reportCommandError(error);
      }
    });

  context
    .command("search")
    .description("Search ContextDB and record a bounded knowledge receipt")
    .argument("<query>", "Short, redacted knowledge query")
    .option("--task <dir>", "Task directory, relative to the project root")
    .option("--kb <name>", "Knowledge base name", collect)
    .option("--top-k <n>", "Maximum returned hits", "5")
    .option("--json", "Output machine-readable JSON")
    .action(
      async (
        query: string,
        options: Omit<ContextSearchCommandOptions, "query">,
      ) => {
        try {
          const result = await searchContext({ ...options, query });
          printResult(result, options.json);
        } catch (error) {
          reportCommandError(error);
        }
      },
    );

  context
    .command("sync")
    .description("Synchronize ContextDB documents into the project cache")
    .option(
      "--ensure",
      "Check the latest document list, reusing a verified cache when offline",
    )
    .option("--task <dir>", "Task directory, relative to the project root")
    .option(
      "--manifest <file>",
      "Local JSON fixture or manifest for offline sync",
    )
    .option(
      "--policy <file>",
      "Policy bundle JSON file, or BSCF_CONTEXTDB_POLICY",
    )
    .option(
      "--policy-doc <doc-id>",
      "ContextDB policy document ID, repeatable",
      collect,
    )
    .option("--json", "Output machine-readable JSON")
    .action(async (options: ContextCommandOptions) => {
      try {
        const result = await syncContext(options);
        if (result.offline_reuse)
          console.warn(
            "ContextDB offline: using the last verified local cache. Verification requires a live version check.",
          );
        printResult(result, options.json);
      } catch (error) {
        reportCommandError(error);
      }
    });

  context
    .command("cache")
    .description("Manage the project-level ContextDB cache")
    .command("gc")
    .description("Remove unreferenced ContextDB document cache files")
    .option("--json", "Output machine-readable JSON")
    .action(async (options: ContextCommandOptions) => {
      try {
        const cwd = process.cwd();
        const result = await withCacheLock(cwd, () => gcContextDbCache(cwd));
        printResult(result, options.json);
      } catch (error) {
        reportCommandError(error);
      }
    });
}

export function checkContext(options: ContextCommandOptions): ReturnType<
  typeof getCacheStatus
> & {
  task: string;
} {
  const result = checkContextFreshness(options);
  if (result.status === "current" && resolveContextBinding(process.cwd())) {
    requireBoundPolicy(
      process.cwd(),
      resolveTaskDir(process.cwd(), options.task),
    );
  }
  return result;
}

export function checkContextFreshness(
  options: ContextCommandOptions,
  cwd = process.cwd(),
): ReturnType<typeof getCacheStatus> & {
  task: string;
} {
  const taskDir = resolveTaskDir(cwd, options.task);
  const pinsPath = path.join(
    taskDir,
    DIR_NAMES.KNOWLEDGE_CACHE,
    FILE_NAMES.KNOWLEDGE_CACHE_PINS,
  );
  const pins = loadPins(pinsPath);
  if (!pins || Object.keys(pins.pins).length === 0) {
    return {
      task: path.relative(cwd, taskDir).split(path.sep).join("/"),
      current_snapshot_id: null,
      entries: [],
      status: "missing",
    };
  }
  const status = getCacheStatus(cwd, pins);
  return {
    task: path.relative(cwd, taskDir).split(path.sep).join("/"),
    ...status,
  };
}

export async function syncContext(
  options: ContextCommandOptions,
  cwd = process.cwd(),
): Promise<Record<string, unknown>> {
  return withCacheLock(cwd, () => syncLocked(options, cwd));
}

/** 先校验云端清单、完整分片和策略，再发布缓存与任务绑定。 */
async function syncLocked(
  options: ContextCommandOptions,
  cwd: string,
): Promise<Record<string, unknown>> {
  const taskDir = resolveTaskDir(cwd, options.task);
  const taskJsonPath = path.join(taskDir, FILE_NAMES.TASK_JSON);
  const taskId = readTaskId(taskJsonPath);
  const binding = resolveTaskBinding(cwd, taskDir);
  if (options.ensure && !binding)
    return { task: taskDir, status: "not_applicable" };
  const statePaths = initializeTaskContextState(taskDir, taskId);
  const remote =
    binding && !options.manifest && !process.env.BSCF_CONTEXTDB_MANIFEST;
  let manifest: SyncManifest;
  try {
    manifest = remote
      ? await readRemoteManifest(cwd, binding.knowledge_base)
      : await loadSyncManifest(
          cwd,
          options.manifest,
          options.policy,
          options.policyDoc ?? options.policy_doc,
        );
  } catch (error) {
    if (!remote || !options.ensure || !(error instanceof ProviderUnavailable))
      throw error;
    const current = requireBoundPolicy(cwd, taskDir);
    if (
      !current ||
      checkContextFreshness({ task: taskDir }, cwd).status !== "current"
    )
      throw error;
    updateOfflineState(
      statePaths.contextState,
      true,
      "ContextDB unavailable, using verified local cache",
    );
    return {
      task: taskDir,
      status: "current",
      offline_reuse: true,
      policy_digest: current.digest,
      rules: current.rules.map((rule) => rule.id),
    };
  }
  const excluded = new Set<string>();
  const parsedManifestPolicy = manifest.policy
    ? validatePolicyBundleForUse(policyBundleSchema.parse(manifest.policy))
    : null;
  const policy =
    parsedManifestPolicy ??
    (binding
      ? selectPolicyBundle(
          manifest.documents.map((document) => ({
            doc_id: document.doc_id,
            value: document.value,
          })) satisfies PolicyDocument[],
          binding.policy_bundle,
          excluded,
        )
      : null);
  if (
    binding?.policy_bundle &&
    policy &&
    policy.bundle_id !== binding.policy_bundle
  ) {
    throw new Error(
      `ContextDB policy bundle '${policy.bundle_id}' does not match configured '${binding.policy_bundle}'`,
    );
  }
  if (binding && !policy) {
    throw new Error(
      `No ContextDB Policy bundle found in knowledge base '${binding.knowledge_base}'`,
    );
  }
  return cacheTransaction((backup) => {
    const index = loadCacheIndex(cwd);
    const keys = new Set<string>();
    const documents = manifest.documents.map((input) => {
      const key = cacheKey(input.kb_id, input.doc_id);
      if (keys.has(key))
        throw new Error("Duplicate ContextDB document: " + key);
      keys.add(key);
      return cacheDocument(cwd, input, backup, index);
    });
    const selected = documents.filter((doc) => !excluded.has(doc.doc_id));
    const taskKeys = new Set(
      selected.map((doc) => cacheKey(doc.kb_id, doc.doc_id)),
    );
    const previousPins = loadPins(statePaths.pins);
    const pins =
      structuredClone(previousPins) ??
      ({
        schema_version: 1 as const,
        pins: {},
      } satisfies KnowledgeCachePinsDocument);
    if (binding) {
      pins.pins = Object.fromEntries(
        Object.entries(pins.pins).filter(
          ([, pin]) => pin.kb_id !== binding.knowledge_base,
        ),
      );
    }
    backup(getContextDbCacheIndexPath(cwd));
    const catalog = path.join(
      path.dirname(getContextDbCacheIndexPath(cwd)),
      "目录.md",
    );
    if (!fs.existsSync(catalog) || fs.lstatSync(catalog).isFile())
      backup(catalog);
    applyCacheSync(
      cwd,
      pins,
      documents,
      {
        current_snapshot_id: manifest.snapshot_id ?? null,
        content_hash: manifest.content_hash ?? null,
        updated_at: manifest.updated_at,
        fullKnowledgeBase: remote ? binding.knowledge_base : undefined,
        taskKeys,
      },
      backup,
    );

    const existingReceipts = loadKnowledgeReceiptsFile(statePaths.receipts);
    const latest = [...(existingReceipts?.receipts ?? [])]
      .reverse()
      .find((receipt) => receipt.rule_id === "contextdb.sync");
    if (
      policy &&
      binding &&
      latest &&
      previousPins &&
      sameTaskSources(latest.sources, taskKeys, previousPins, pins) &&
      hasCurrentPolicy(cwd, taskDir, policy)
    ) {
      if (loadContextState(statePaths.contextState)?.offline.cache_only)
        updateOfflineState(statePaths.contextState, false, null);
      return {
        task: taskDir,
        status: "current",
        documents: selected.length,
        policy_digest: policy.digest,
        rules: policy.rules.map((rule) => rule.id),
      };
    }
    for (const file of [
      statePaths.pins,
      statePaths.contextState,
      statePaths.receipts,
    ])
      backup(file);
    writePins(statePaths.pins, pins);
    if (policy) {
      updateContextPolicy(
        statePaths.contextState,
        policy,
        binding
          ? {
              knowledge_base: binding.knowledge_base,
              policy_bundle: policy.bundle_id,
            }
          : undefined,
      );
    }

    const sourceDocuments: ContextDbDocumentSource[] = selected.map(
      (document) => ({
        kb_id: document.kb_id,
        doc_id: document.doc_id,
        fragment_index: null,
        document_summary:
          document.name ?? `${document.kb_id}/${document.doc_id}`,
        excerpt_summary: null,
        cache_file: null,
        digest: document.digest,
      }),
    );
    const receipt = {
      stage: "planning" as const,
      query: "context sync",
      bases: [...new Set(selected.map((document) => document.kb_id))],
      status: selected.length > 0 ? ("hit" as const) : ("empty" as const),
      time: new Date().toISOString(),
      on_error: "block" as const,
      rule_id: "contextdb.sync",
      sources: sourceDocuments,
      coverage: manifest.coverage ?? "selected",
    };
    const nextReceipts = appendKnowledgeReceipt(statePaths.receipts, receipt);
    updateContextKnowledge(
      statePaths.contextState,
      digestReceipts(nextReceipts),
      digestJson({
        task_id: taskId,
        documents: selected.map((document) => document.digest),
      }),
    );
    return {
      task: path.relative(cwd, taskDir).split(path.sep).join("/"),
      snapshot_id: manifest.snapshot_id ?? null,
      content_hash: manifest.content_hash ?? null,
      documents: selected.length,
      policy_digest: policy?.digest ?? null,
      rules: policy?.rules.map((rule) => rule.id),
      receipts_before: existingReceipts?.receipts.length ?? 0,
      receipts_after: nextReceipts.receipts.length,
    };
  });
}

/** 忽略清单顺序、同步时间和其他规则包的快照变动，保留本任务仍然有效的检查证据。 */
function sameTaskSources(
  sources: ContextDbDocumentSource[],
  taskKeys: Set<string>,
  previous: KnowledgeCachePinsDocument,
  next: KnowledgeCachePinsDocument,
): boolean {
  if (
    sources.length !== taskKeys.size ||
    Object.keys(previous.pins).length !== Object.keys(next.pins).length
  )
    return false;
  const digests = new Map(
    sources.map((source) => [
      cacheKey(source.kb_id, source.doc_id),
      source.digest,
    ]),
  );
  for (const key of taskKeys) {
    const pin = next.pins[key];
    if (
      !pin ||
      digests.get(key) !== pin.digest ||
      previous.pins[key]?.digest !== pin.digest ||
      previous.pins[key]?.required !== pin.required
    )
      return false;
  }
  return true;
}

function hasCurrentPolicy(
  cwd: string,
  taskDir: string,
  policy: PolicyBundle,
): boolean {
  try {
    const previous = requireBoundPolicy(cwd, taskDir);
    return (
      previous?.digest === policy.digest &&
      previous.bundle_id === policy.bundle_id
    );
  } catch {
    // 任务绑定缺失或损坏时，用本次已校验的清单重建。
    return false;
  }
}

export async function searchContext(
  options: ContextSearchCommandOptions,
  execute: (
    request: KnowledgeSearchRequest,
    signal: AbortSignal,
  ) => Promise<unknown> = runKnowledgeSearch,
): Promise<Record<string, unknown>> {
  const cwd = process.cwd();
  const taskDir = resolveTaskDir(cwd, options.task);
  const taskId = readTaskId(path.join(taskDir, FILE_NAMES.TASK_JSON));
  const statePaths = initializeTaskContextState(taskDir, taskId);
  const bases = options.kb ?? configuredKnowledgeBases();
  if (bases.length === 0) {
    throw new Error(
      "ContextDB search requires --kb <name> or BSCF_CONTEXTDB_KB",
    );
  }
  const existingReceipts = loadKnowledgeReceiptsFile(statePaths.receipts);
  const query = options.query;
  const topK = parseTopK(options.top_k);
  try {
    const result = await searchKnowledge({
      query,
      bases,
      top_k: topK,
      execute,
    });
    const receipt = {
      stage: "planning" as const,
      query: query.trim(),
      bases,
      status: result.status,
      time: new Date().toISOString(),
      on_error: "continue" as const,
      rule_id: "contextdb.search",
      sources: result.hits,
    };
    const nextReceipts = appendKnowledgeReceipt(statePaths.receipts, receipt);
    updateContextKnowledge(
      statePaths.contextState,
      digestReceipts(nextReceipts),
      digestJson({
        task_id: taskId,
        query: query.trim(),
        hits: result.hits.map((hit) => hit.digest),
      }),
    );
    return {
      task: path.relative(cwd, taskDir).split(path.sep).join("/"),
      query: query.trim(),
      bases,
      status: result.status,
      hits: result.hits.length,
      receipts_before: existingReceipts?.receipts.length ?? 0,
      receipts_after: nextReceipts.receipts.length,
    };
  } catch (error) {
    const errorKind =
      error instanceof KnowledgeSearchError ? error.kind : "execution";
    const receiptQuery = boundedReceiptQuery(query);
    const receipt = {
      stage: "planning" as const,
      query: receiptQuery,
      bases,
      status: "error" as const,
      time: new Date().toISOString(),
      on_error: "continue" as const,
      rule_id: "contextdb.search",
      sources: [],
      error_kind: errorKind,
    };
    const nextReceipts = appendKnowledgeReceipt(statePaths.receipts, receipt);
    updateContextKnowledge(
      statePaths.contextState,
      digestReceipts(nextReceipts),
      digestJson({
        task_id: taskId,
        query: receiptQuery,
        error_kind: errorKind,
      }),
    );
    throw error;
  }
}

async function loadSyncManifest(
  cwd: string,
  manifestPath?: string,
  policyPath?: string,
  policyDocs?: string[],
): Promise<SyncManifest> {
  const configured = manifestPath ?? process.env.BSCF_CONTEXTDB_MANIFEST;
  if (configured) {
    const file = path.isAbsolute(configured)
      ? configured
      : path.resolve(cwd, configured);
    return await withPolicy(
      parseManifest(JSON.parse(fs.readFileSync(file, "utf-8")) as unknown),
      cwd,
      policyPath,
      policyDocs,
    );
  }
  const kb = process.env.BSCF_CONTEXTDB_KB;
  if (!kb) {
    throw new Error(
      "ContextDB sync requires --manifest <file> or BSCF_CONTEXTDB_MANIFEST. " +
        "Set BSCF_CONTEXTDB_KB to use the ctxdb provider.",
    );
  }
  return await withPolicy(
    await readRemoteManifest(cwd, kb),
    cwd,
    policyPath,
    policyDocs,
  );
}

async function withPolicy(
  manifest: SyncManifest,
  cwd: string,
  policyPath?: string,
  policyDocs?: string[],
): Promise<SyncManifest> {
  const configured = policyPath ?? process.env.BSCF_CONTEXTDB_POLICY;
  if (manifest.policy !== undefined) return manifest;
  if (configured) {
    const file = path.isAbsolute(configured)
      ? configured
      : path.resolve(cwd, configured);
    return {
      ...manifest,
      policy: JSON.parse(fs.readFileSync(file, "utf-8")) as unknown,
    };
  }
  const policyDocumentIds = configuredPolicyDocuments(policyDocs);
  const kb = process.env.BSCF_CONTEXTDB_KB;
  if (policyDocumentIds.length === 0) return manifest;
  if (!kb) {
    throw new Error(
      "ContextDB policy documents require BSCF_CONTEXTDB_KB to be configured",
    );
  }
  const loaded = await Promise.all(
    policyDocumentIds.map(async (docId) => {
      const remoteDocument = await readRemoteDocument(kb, docId);
      return {
        docId,
        remoteDocument,
        policy: parsePolicyDocument({
          content: remoteDocument.text,
          metadata: remoteDocument.metadata,
          document_digest: remoteDocument.content_hash,
        }),
      };
    }),
  );
  const documents = [...manifest.documents];
  const existing = new Set(
    documents.map((document) => `${document.kb_id}/${document.doc_id}`),
  );
  for (const item of loaded) {
    const key = `${kb}/${item.docId}`;
    if (existing.has(key)) continue;
    documents.push(remoteDocumentInput(kb, item.docId, item.remoteDocument));
    existing.add(key);
  }
  return {
    ...manifest,
    documents,
    policy: mergePolicyBundles(loaded.map((item) => item.policy)),
  };
}

function configuredPolicyDocuments(explicit?: string[]): string[] {
  const values = [
    ...(explicit ?? []),
    ...(process.env.BSCF_CONTEXTDB_POLICY_DOCS ?? "").split(","),
    process.env.BSCF_CONTEXTDB_POLICY_DOC ?? "",
  ]
    .map((value) => value.trim())
    .filter(Boolean);
  return [...new Set(values)];
}

async function readRemoteManifest(
  cwd: string,
  kb: string,
): Promise<SyncManifest> {
  const list = await runCtxdb([
    "kb",
    "documents-list",
    `--kb-name=${kb}`,
    "--json",
  ]);
  const rawDocuments = extractArray(list, ["documents", "items", "data"]);
  const index = loadCacheIndex(cwd);
  const documents: SyncDocumentInput[] = [];
  const documentIds = new Set<string>();
  const count = numberValue(
    list && typeof list === "object" && "count" in list ? list.count : null,
  );
  if (count !== null && count !== rawDocuments.length)
    throw new Error("Incomplete ContextDB document list");
  for (const raw of rawDocuments) {
    const item = asObject(raw, "ContextDB document");
    const docId = stringValue(item.id) ?? stringValue(item.doc_id);
    if (!docId || documentIds.has(docId))
      throw new Error("Missing or duplicate ContextDB document ID");
    documentIds.add(docId);
    const cached = index.documents[kb + "/" + docId];
    // 新稿待审期间不参与同步。已知的文档若进入待审，保留上次缓存并报告无法核对发布版本。
    if (item.ingest_status === "pending_review" && !cached) continue;
    const name = stringValue(item.name);
    if (item.ingest_status && item.ingest_status !== "succeeded")
      throw new Error("ContextDB document is not ready: " + docId);
    const hash = remoteDigest(item.content_hash, "document content_hash");
    if (hash && cached) {
      try {
        const value = readCachedDocument(cwd, cached) as Record<
          string,
          unknown
        > | null;
        if (
          value?.content_hash === hash &&
          Array.isArray(value.chunks) &&
          digestJson(value) === cached.digest &&
          digestJson(value.metadata ?? null) ===
            digestJson(item.metadata ?? null)
        ) {
          documents.push({
            kb_id: kb,
            doc_id: docId,
            value,
            name,
            required: true,
            updated_at: cached.updated_at,
          });
          continue;
        }
      } catch {
        // 摘要不匹配的缓存按缺失处理，重新下载并校验全部分片。
      }
    }
    const chunks = await readRemoteChunks(kb, docId);
    documents.push({
      name,
      ...remoteDocumentInput(kb, docId, {
        metadata: item.metadata ?? null,
        content_hash: hash,
        current_snapshot_id: stringValue(item.current_snapshot_id) ?? null,
        updated_at: stringValue(item.updated_at) ?? null,
        chunks,
        text: chunks.map((chunk) => documentChunkText(chunk)).join("\n\n"),
      }),
    });
  }
  return {
    documents,
    snapshot_id:
      stringValue(
        list && typeof list === "object" && "snapshot_id" in list
          ? list.snapshot_id
          : null,
      ) ?? null,
    content_hash:
      stringValue(
        list && typeof list === "object" && "content_hash" in list
          ? list.content_hash
          : null,
      ) ?? null,
    updated_at: new Date().toISOString(),
    coverage: "full",
  };
}

function remoteDocumentInput(
  kb: string,
  docId: string,
  document: RemoteDocument,
): SyncDocumentInput {
  return {
    kb_id: kb,
    doc_id: docId,
    value: {
      kb_id: kb,
      doc_id: docId,
      metadata: document.metadata,
      content_hash: document.content_hash,
      current_snapshot_id: document.current_snapshot_id,
      chunks: document.chunks,
    },
    required: true,
    updated_at: document.updated_at ?? undefined,
  };
}

interface RemoteDocument {
  metadata: unknown;
  content_hash: string | null;
  current_snapshot_id: string | null;
  updated_at: string | null;
  chunks: Record<string, unknown>[];
  text: string;
}

async function readRemoteDocument(
  kb: string,
  docId: string,
): Promise<RemoteDocument> {
  const response = await runCtxdb([
    "kb",
    "document-get",
    `--kb-name=${kb}`,
    docId,
    "--json",
  ]);
  const document = extractDocumentObject(response, docId);
  const chunks = await readRemoteChunks(kb, docId);
  return {
    metadata: document.metadata,
    content_hash: remoteDigest(
      document.content_hash,
      `document '${docId}' content_hash`,
    ),
    current_snapshot_id: stringValue(document.current_snapshot_id) ?? null,
    updated_at: stringValue(document.updated_at) ?? null,
    chunks,
    text: chunks.map((chunk) => documentChunkText(chunk)).join("\n\n"),
  };
}

async function readRemoteChunks(
  kb: string,
  docId: string,
): Promise<Record<string, unknown>[]> {
  const chunks: Record<string, unknown>[] = [];
  let total: number | null = null;
  while (total === null || chunks.length < total) {
    const args = [
      "kb",
      "document-chunks",
      `--kb-name=${kb}`,
      docId,
      ...(chunks.length > 0 ? [`--offset=${chunks.length}`] : []),
      "--json",
    ];
    const page = await runCtxdb(args);
    const pageChunks = extractDocumentChunks(page, docId, chunks.length);
    const pageTotal = readTotal(page);
    total ??= pageTotal;
    if (total !== pageTotal) {
      throw new Error(
        `ContextDB document '${docId}' changed its chunk total while reading`,
      );
    }
    chunks.push(...pageChunks);
    if (pageChunks.length === 0 || chunks.length > total) {
      throw new Error(
        `ContextDB document '${docId}' returned incomplete chunks`,
      );
    }
  }
  return chunks;
}

function extractDocumentObject(
  input: unknown,
  docId: string,
): Record<string, unknown> {
  const envelope = asObject(input, "ContextDB document-get response");
  const document = asObject(
    envelope.document ?? envelope.data ?? envelope,
    "ContextDB document-get document",
  );
  const returnedId = stringValue(document.id) ?? stringValue(document.doc_id);
  if (returnedId && returnedId !== docId) {
    throw new Error(
      `ContextDB document-get returned '${returnedId}' for '${docId}'`,
    );
  }
  return document;
}

function extractDocumentChunks(
  input: unknown,
  docId: string,
  offset: number,
): Record<string, unknown>[] {
  const envelope = asObject(input, "ContextDB document-chunks response");
  const returnedId =
    stringValue(envelope.document_id) ?? stringValue(envelope.doc_id);
  if (returnedId && returnedId !== docId) {
    throw new Error(
      `ContextDB document-chunks returned '${returnedId}' for '${docId}'`,
    );
  }
  const chunks = extractArray(envelope, ["chunks", "items", "data"]);
  return chunks.map((chunk, index) => {
    const value = asObject(
      chunk,
      `ContextDB document '${docId}' chunk ${offset + index}`,
    );
    const chunkIndex =
      numberValue(value.chunk_index) ?? numberValue(value.index);
    if (chunkIndex !== offset + index) {
      throw new Error(
        `ContextDB document '${docId}' chunks are not contiguous`,
      );
    }
    documentChunkText(value);
    return value;
  });
}

function readTotal(input: unknown): number {
  const envelope = asObject(input, "ContextDB document-chunks response");
  const total = numberValue(envelope.total);
  if (total === null || total < 1 || total > 2000) {
    throw new Error(
      "ContextDB document-chunks total must be an integer from 1 to 2000",
    );
  }
  return total;
}

function documentChunkText(input: Record<string, unknown>): string {
  const text = stringValue(input.content) ?? stringValue(input.text);
  if (!text)
    throw new Error("ContextDB document chunk content must not be empty");
  return text;
}

function remoteDigest(input: unknown, label: string): string | null {
  const value = stringValue(input);
  if (!value) return null;
  if (!/^[a-f0-9]{64}$/u.test(value)) {
    throw new Error(`${label} must be a lowercase SHA-256 digest`);
  }
  return value;
}

function asObject(input: unknown, label: string): Record<string, unknown> {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new Error(`${label} must be an object`);
  }
  return input as Record<string, unknown>;
}

function numberValue(input: unknown): number | null {
  return typeof input === "number" && Number.isSafeInteger(input)
    ? input
    : null;
}

class ProviderUnavailable extends Error {}

async function runCtxdb(
  args: string[],
  signal?: AbortSignal,
): Promise<unknown> {
  const result = await execFileAsync("ctxdb", args, {
    encoding: "utf-8",
    maxBuffer: 10 * 1024 * 1024,
    timeout: 30_000,
    signal,
  }).catch((cause: unknown) => {
    throw new ProviderUnavailable(
      cause instanceof Error ? cause.message : String(cause),
    );
  });
  try {
    return JSON.parse(result.stdout) as unknown;
  } catch {
    throw new Error("ctxdb returned invalid JSON");
  }
}

async function runKnowledgeSearch(
  request: KnowledgeSearchRequest,
  signal: AbortSignal,
): Promise<unknown> {
  const response = await runCtxdb(
    [
      "kb",
      "search",
      request.query,
      `--kb-name=${request.bases.join(",")}`,
      `--top-k=${request.top_k}`,
      "--knowledge-view=source",
      "--verbose",
      "--json",
    ],
    signal,
  );
  const hits = extractArray(response, ["hits", "chunks", "items", "data"]);
  return {
    hits: hits.map((value, index) => normalizeSearchHit(value, request, index)),
  };
}

function normalizeSearchHit(
  input: unknown,
  request: KnowledgeSearchRequest,
  index: number,
): Record<string, unknown> {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new Error(`ctxdb search hit ${index} must be an object`);
  }
  const value = input as Record<string, unknown>;
  const kbId = stringValue(value.kb_id) ?? request.bases[0];
  const docId =
    stringValue(value.doc_id) ??
    stringValue(value.document_id) ??
    stringValue(value.id);
  if (!kbId || !docId)
    throw new Error(`ctxdb search hit ${index} has no document id`);
  const fragmentIndex =
    typeof value.fragment_index === "number" &&
    Number.isInteger(value.fragment_index)
      ? value.fragment_index
      : null;
  const documentSummary =
    stringValue(value.document_summary) ??
    stringValue(value.doc_name) ??
    stringValue(value.title) ??
    `${kbId}/${docId}`;
  return {
    kb_id: kbId,
    doc_id: docId,
    fragment_index: fragmentIndex,
    document_summary: documentSummary,
    excerpt_summary: null,
    cache_file: null,
    digest:
      stringValue(value.digest) ??
      digestJson({
        kb_id: kbId,
        doc_id: docId,
        fragment_index: fragmentIndex,
        documentSummary,
        content: stringValue(value.content) ?? null,
      }),
  };
}

function parseManifest(input: unknown): SyncManifest {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new Error("ContextDB manifest must be an object");
  }
  const value = input as Record<string, unknown>;
  if (!Array.isArray(value.documents))
    throw new Error("ContextDB manifest.documents must be an array");
  const documents = value.documents.map((raw, index) => {
    if (!raw || typeof raw !== "object" || Array.isArray(raw))
      throw new Error(`manifest.documents[${index}] must be an object`);
    const document = raw as Record<string, unknown>;
    const kbId = stringValue(document.kb_id);
    const docId = stringValue(document.doc_id);
    if (!kbId || !docId)
      throw new Error(`manifest.documents[${index}] requires kb_id and doc_id`);
    const rawValue = document.value;
    const value =
      rawValue && typeof rawValue === "object" && !Array.isArray(rawValue)
        ? (rawValue as Record<string, unknown>)
        : { text: stringValue(document.text) ?? "" };
    return {
      kb_id: kbId,
      doc_id: docId,
      name: stringValue(document.name),
      value,
      required: document.required === true,
      digest: stringValue(document.digest),
      updated_at: stringValue(document.updated_at),
    } satisfies SyncDocumentInput;
  });
  return {
    snapshot_id: stringValue(value.snapshot_id),
    content_hash: stringValue(value.content_hash),
    updated_at: stringValue(value.updated_at),
    documents,
    policy: value.policy,
    coverage:
      value.coverage === "full" || value.coverage === "selected"
        ? value.coverage
        : "selected",
  };
}

function configuredKnowledgeBases(): string[] {
  return (process.env.BSCF_CONTEXTDB_KB ?? "")
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean);
}

function parseTopK(value: string | undefined): number {
  const topK = Number(value ?? 5);
  if (!Number.isInteger(topK) || topK < 1 || topK > 20) {
    throw new Error("top-k must be an integer from 1 to 20");
  }
  return topK;
}

function boundedReceiptQuery(query: string): string {
  const words = query
    .replace(/[\\/]/gu, " ")
    .trim()
    .split(/\s+/u)
    .filter(Boolean)
    .slice(0, 5)
    .join(" ")
    .slice(0, 100)
    .trim();
  return words || "invalid-query";
}

function collect(value: string, previous: string[] = []): string[] {
  return [...previous, value];
}

export function resolveTaskDir(cwd: string, taskRef?: string): string {
  const requested =
    taskRef ?? process.env.BSCF_TASK_DIR ?? readLegacyCurrentTask(cwd);
  if (requested) {
    const candidate = path.isAbsolute(requested)
      ? requested
      : path.resolve(
          cwd,
          requested.startsWith(`${DIR_NAMES.WORKFLOW}/`)
            ? requested
            : path.join(PATHS.TASKS, requested),
        );
    return assertTaskDir(cwd, candidate);
  }
  const tasksDir = path.join(cwd, PATHS.TASKS.replaceAll("/", path.sep));
  const candidates = fs.existsSync(tasksDir)
    ? fs
        .readdirSync(tasksDir, { withFileTypes: true })
        .filter(
          (entry) => entry.isDirectory() && entry.name !== DIR_NAMES.ARCHIVE,
        )
        .map((entry) => path.join(tasksDir, entry.name))
        .filter((directory) => hasActiveTask(directory))
    : [];
  if (candidates.length === 1) {
    const only = candidates[0];
    if (only) return only;
  }
  throw new Error(
    candidates.length === 0
      ? "No active task found. Pass --task <dir>."
      : "Multiple active tasks found. Pass --task <dir>.",
  );
}

function assertTaskDir(cwd: string, candidate: string): string {
  const root = path.resolve(cwd, DIR_NAMES.WORKFLOW);
  const resolved = path.resolve(candidate);
  if (resolved !== root && !resolved.startsWith(`${root}${path.sep}`)) {
    throw new Error("Task directory must be inside .bscf");
  }
  if (!fs.existsSync(path.join(resolved, FILE_NAMES.TASK_JSON))) {
    throw new Error(`Task metadata not found: ${resolved}`);
  }
  return resolved;
}

function readLegacyCurrentTask(cwd: string): string | undefined {
  const file = path.join(cwd, DIR_NAMES.WORKFLOW, FILE_NAMES.CURRENT_TASK);
  try {
    const value = fs.readFileSync(file, "utf-8").trim();
    return value || undefined;
  } catch {
    return undefined;
  }
}

function hasActiveTask(directory: string): boolean {
  try {
    const task = JSON.parse(
      fs.readFileSync(path.join(directory, FILE_NAMES.TASK_JSON), "utf-8"),
    ) as Record<string, unknown>;
    return ["planning", "in_progress", "review"].includes(String(task.status));
  } catch {
    return false;
  }
}

function readTaskId(taskJsonPath: string): string {
  const task = JSON.parse(fs.readFileSync(taskJsonPath, "utf-8")) as Record<
    string,
    unknown
  >;
  const id = stringValue(task.id) ?? stringValue(task.name);
  if (!id) throw new Error(`Task metadata has no id: ${taskJsonPath}`);
  return id;
}

function extractArray(input: unknown, keys: string[]): unknown[] {
  if (Array.isArray(input)) return input;
  if (!input || typeof input !== "object") return [];
  const value = input as Record<string, unknown>;
  for (const key of keys)
    if (Array.isArray(value[key])) return value[key] as unknown[];
  return [];
}

function stringValue(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value : undefined;
}

function printResult(result: unknown, json?: boolean): void {
  if (json) {
    console.log(JSON.stringify(result, null, 2));
    return;
  }
  if (result && typeof result === "object") {
    for (const [key, value] of Object.entries(result)) {
      if (Array.isArray(value)) console.log(`${key}: ${value.length}`);
      else console.log(`${key}: ${String(value)}`);
    }
  } else console.log(String(result));
}

function reportCommandError(error: unknown): void {
  console.error(
    "Error:",
    error instanceof Error ? error.message : String(error),
  );
  process.exitCode = 1;
}
