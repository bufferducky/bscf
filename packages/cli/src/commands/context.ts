import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import {
  appendKnowledgeReceipt,
  digestJson,
  KnowledgeSearchError,
  policyBundleSchema,
  searchKnowledge,
  validatePolicyBundleForUse,
  type ContextDbDocumentSource,
  type KnowledgeSearchRequest,
} from "@baisui/bscf-core/contextdb";
import { Command } from "commander";
import { DIR_NAMES, FILE_NAMES, PATHS } from "../constants/paths.js";
import {
  applyCacheSync,
  cacheDocument,
  gcContextDbCache,
  getCacheStatus,
  type ContextDbCacheDocument,
} from "../utils/contextdb-cache.js";
import {
  digestReceipts,
  initializeTaskContextState,
  loadKnowledgeReceiptsFile,
  loadPins,
  updateFlowKnowledge,
  updateFlowPolicy,
  writePins,
  type KnowledgeCachePinsDocument,
} from "../utils/contextdb-state.js";

const execFileAsync = promisify(execFile);

export interface ContextCommandOptions {
  task?: string;
  manifest?: string;
  policy?: string;
  json?: boolean;
}

export interface ContextSearchCommandOptions extends ContextCommandOptions {
  query: string;
  kb?: string[];
  top_k?: string;
}

interface SyncDocumentInput {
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
    .option("--task <dir>", "Task directory, relative to the project root")
    .option(
      "--manifest <file>",
      "Local JSON fixture or manifest for offline sync",
    )
    .option(
      "--policy <file>",
      "Policy bundle JSON file, or BSCF_CONTEXTDB_POLICY",
    )
    .option("--json", "Output machine-readable JSON")
    .action(async (options: ContextCommandOptions) => {
      try {
        const result = await syncContext(options);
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
    .action((options: ContextCommandOptions) => {
      try {
        const result = gcContextDbCache(process.cwd());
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
  const taskDir = resolveTaskDir(process.cwd(), options.task);
  const pinsPath = path.join(
    taskDir,
    DIR_NAMES.KNOWLEDGE_CACHE,
    FILE_NAMES.KNOWLEDGE_CACHE_PINS,
  );
  const pins = loadPins(pinsPath);
  if (!pins || Object.keys(pins.pins).length === 0) {
    return {
      task: path.relative(process.cwd(), taskDir).split(path.sep).join("/"),
      current_snapshot_id: null,
      entries: [],
      status: "missing",
    };
  }
  return {
    task: path.relative(process.cwd(), taskDir).split(path.sep).join("/"),
    ...getCacheStatus(process.cwd(), pins),
  };
}

export async function syncContext(
  options: ContextCommandOptions,
): Promise<Record<string, unknown>> {
  const cwd = process.cwd();
  const taskDir = resolveTaskDir(cwd, options.task);
  const taskJsonPath = path.join(taskDir, FILE_NAMES.TASK_JSON);
  const taskId = readTaskId(taskJsonPath);
  const statePaths = initializeTaskContextState(taskDir, taskId);
  const manifest = await loadSyncManifest(
    cwd,
    options.manifest,
    options.policy,
  );
  const policy = manifest.policy
    ? validatePolicyBundleForUse(policyBundleSchema.parse(manifest.policy))
    : null;
  const documents: ContextDbCacheDocument[] = [];
  for (const input of manifest.documents) {
    const cached = cacheDocument(cwd, input);
    documents.push(cached);
  }
  const pins =
    loadPins(statePaths.pins) ??
    ({
      schema_version: 1 as const,
      pins: {},
    } satisfies KnowledgeCachePinsDocument);
  applyCacheSync(cwd, pins, documents, {
    current_snapshot_id: manifest.snapshot_id ?? null,
    content_hash: manifest.content_hash ?? null,
    updated_at: manifest.updated_at,
  });
  writePins(statePaths.pins, pins);
  if (policy) updateFlowPolicy(statePaths.flowState, policy);

  const sourceDocuments: ContextDbDocumentSource[] = documents.map(
    (document) => ({
      kb_id: document.kb_id,
      doc_id: document.doc_id,
      fragment_index: null,
      document_summary: `${document.kb_id}/${document.doc_id}`,
      excerpt_summary: null,
      cache_file: document.file,
      digest: document.digest,
    }),
  );
  const existingReceipts = loadKnowledgeReceiptsFile(statePaths.receipts);
  const receipt = {
    stage: "planning" as const,
    query: "context sync",
    bases: [...new Set(documents.map((document) => document.kb_id))],
    status: documents.length > 0 ? ("hit" as const) : ("empty" as const),
    time: new Date().toISOString(),
    on_error: "block" as const,
    rule_id: "contextdb.sync",
    sources: sourceDocuments,
  };
  const nextReceipts = appendKnowledgeReceipt(statePaths.receipts, receipt);
  updateFlowKnowledge(
    statePaths.flowState,
    digestReceipts(nextReceipts),
    digestJson({
      task_id: taskId,
      documents: documents.map((document) => document.digest),
    }),
  );
  return {
    task: path.relative(cwd, taskDir).split(path.sep).join("/"),
    snapshot_id: manifest.snapshot_id ?? null,
    content_hash: manifest.content_hash ?? null,
    documents: documents.length,
    policy_digest: policy?.digest ?? null,
    receipts_before: existingReceipts?.receipts.length ?? 0,
    receipts_after: nextReceipts.receipts.length,
  };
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
    updateFlowKnowledge(
      statePaths.flowState,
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
    updateFlowKnowledge(
      statePaths.flowState,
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
    );
  }
  const kb = process.env.BSCF_CONTEXTDB_KB;
  if (!kb) {
    throw new Error(
      "ContextDB sync requires --manifest <file> or BSCF_CONTEXTDB_MANIFEST. " +
        "Set BSCF_CONTEXTDB_KB to use the ctxdb provider.",
    );
  }
  return await withPolicy(await readRemoteManifest(kb), cwd, policyPath);
}

async function withPolicy(
  manifest: SyncManifest,
  cwd: string,
  policyPath?: string,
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
  const policyDoc = process.env.BSCF_CONTEXTDB_POLICY_DOC;
  const kb = process.env.BSCF_CONTEXTDB_KB;
  if (!policyDoc || !kb) return manifest;
  const response = await runCtxdb([
    "kb",
    "document-get",
    `--kb-name=${kb}`,
    policyDoc,
    "--json",
  ]);
  try {
    return { ...manifest, policy: extractPolicyBundle(response) };
  } catch {
    const chunksResponse = await runCtxdb([
      "kb",
      "document-chunks",
      `--kb-name=${kb}`,
      policyDoc,
      "--json",
    ]);
    const chunks = extractArray(chunksResponse, ["chunks", "items", "data"]);
    const text = chunks
      .map((chunk) => {
        if (!chunk || typeof chunk !== "object" || Array.isArray(chunk))
          return "";
        const value = chunk as Record<string, unknown>;
        return stringValue(value.text) ?? stringValue(value.content) ?? "";
      })
      .filter(Boolean)
      .join("\n");
    return { ...manifest, policy: extractPolicyBundle(text) };
  }
}

function extractPolicyBundle(input: unknown): unknown {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    if (typeof input === "string") {
      try {
        return extractPolicyBundle(JSON.parse(input) as unknown);
      } catch {
        throw new Error("ContextDB policy document is not valid JSON");
      }
    }
    throw new Error("ContextDB policy document must contain a JSON bundle");
  }
  const value = input as Record<string, unknown>;
  if (
    value.schema_version === 1 &&
    typeof value.bundle_id === "string" &&
    typeof value.digest === "string" &&
    Array.isArray(value.rules)
  ) {
    return value;
  }
  for (const key of ["policy", "bundle", "data", "document", "value", "text"]) {
    if (value[key] !== undefined) return extractPolicyBundle(value[key]);
  }
  throw new Error("ContextDB policy document does not contain a policy bundle");
}

async function readRemoteManifest(kb: string): Promise<SyncManifest> {
  const list = await runCtxdb([
    "kb",
    "documents-list",
    `--kb-name=${kb}`,
    "--json",
  ]);
  const rawDocuments = extractArray(list, ["documents", "items", "data"]);
  const documents: SyncDocumentInput[] = [];
  for (const raw of rawDocuments) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
    const item = raw as Record<string, unknown>;
    const docId = stringValue(item.id) ?? stringValue(item.doc_id);
    if (!docId) continue;
    const chunksResult = await runCtxdb([
      "kb",
      "document-chunks",
      `--kb-name=${kb}`,
      docId,
      "--json",
    ]);
    const chunks = extractArray(chunksResult, ["chunks", "items", "data"]);
    const value = { kb_id: kb, doc_id: docId, chunks };
    documents.push({
      kb_id: kb,
      doc_id: docId,
      value,
      required: true,
      updated_at: stringValue(item.updated_at) ?? undefined,
    });
  }
  return { documents, updated_at: new Date().toISOString() };
}

async function runCtxdb(
  args: string[],
  signal?: AbortSignal,
): Promise<unknown> {
  const result = await execFileAsync("ctxdb", args, {
    encoding: "utf-8",
    maxBuffer: 10 * 1024 * 1024,
    timeout: 30_000,
    signal,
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
