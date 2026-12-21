import fs from "node:fs";
import path from "node:path";
import {
  CONTEXTDB_SCHEMA_VERSION,
  digestJson,
  evidenceIndexSchema,
  flowStateSchema,
  knowledgeReceiptsSchema,
  writeJsonAtomic,
  type EvidenceIndex,
  type FlowState,
  type KnowledgeReceiptsDocument,
  type PolicyBundle,
} from "@baisui/bscf-core/contextdb";
import { DIR_NAMES, FILE_NAMES } from "../constants/paths.js";
import {
  repositoryBranch,
  repositoryFingerprint,
  repositoryHead,
  resolveTaskRepositories,
} from "./workspace-repositories.js";

export const ZERO_DIGEST = "0".repeat(64);
export const PENDING_VERIFICATION = {
  status: "pending",
  snapshot: null,
} as const;

export interface ContextDbPin {
  kb_id: string;
  doc_id: string;
  digest: string;
  required: boolean;
  snapshot_id: string | null;
}

export interface KnowledgeCachePinsDocument {
  schema_version: typeof CONTEXTDB_SCHEMA_VERSION;
  pins: Record<string, ContextDbPin>;
}

export interface TaskContextPaths {
  taskDir: string;
  flowState: string;
  receipts: string;
  evidence: string;
  pins: string;
}

export function getTaskContextPaths(taskDir: string): TaskContextPaths {
  return {
    taskDir,
    flowState: path.join(taskDir, FILE_NAMES.FLOW_STATE),
    receipts: path.join(taskDir, FILE_NAMES.KNOWLEDGE_RECEIPTS),
    evidence: path.join(taskDir, FILE_NAMES.EVIDENCE),
    pins: path.join(
      taskDir,
      DIR_NAMES.KNOWLEDGE_CACHE,
      FILE_NAMES.KNOWLEDGE_CACHE_PINS,
    ),
  };
}

export function createInitialFlowState(taskId: string): FlowState {
  return {
    schema_version: CONTEXTDB_SCHEMA_VERSION,
    task_id: taskId,
    phase: "planning",
    repositories: {},
    policy: {
      authority: ZERO_DIGEST,
      bundle_digests: {},
      enforcement: {},
      exceptions: [],
    },
    planning: { receipt: ZERO_DIGEST, artifact_digest: ZERO_DIGEST },
    review: { snapshot: ZERO_DIGEST, receipt: ZERO_DIGEST },
    verify: { ...PENDING_VERIFICATION },
    offline: { cache_only: false, reason: null },
  };
}

export function createInitialEvidence(taskId: string): EvidenceIndex {
  return {
    schema_version: CONTEXTDB_SCHEMA_VERSION,
    task_id: taskId,
    status: "pending",
    current_run: null,
    input_digest: null,
    contextdb: {
      receipts_digest: null,
      policy_digest: null,
      cache_digests: {},
    },
    snapshot: null,
    tests: [],
    plugins: [],
    warnings: [],
    evaluation_status: null,
    evaluations: [],
    review: null,
    verification: null,
    gate: null,
  };
}

export function createInitialPins(): KnowledgeCachePinsDocument {
  return { schema_version: CONTEXTDB_SCHEMA_VERSION, pins: {} };
}

export function initializeTaskContextState(
  taskDir: string,
  taskId: string,
): TaskContextPaths {
  const paths = getTaskContextPaths(taskDir);
  fs.mkdirSync(path.join(taskDir, DIR_NAMES.KNOWLEDGE_CACHE), {
    recursive: true,
  });
  writeIfMissing(paths.flowState, createInitialFlowState(taskId));
  writeIfMissing(paths.receipts, {
    schema_version: CONTEXTDB_SCHEMA_VERSION,
    receipts: [],
  } satisfies KnowledgeReceiptsDocument);
  writeIfMissing(paths.evidence, createInitialEvidence(taskId));
  writeIfMissing(paths.pins, createInitialPins());
  return paths;
}

export function ensureTaskRepositories(
  taskDir: string,
  workspaceRoot: string,
): FlowState {
  const paths = getTaskContextPaths(taskDir);
  const current = loadFlowState(paths.flowState);
  if (!current)
    throw new Error(`Missing or invalid flow state: ${paths.flowState}`);
  const task = JSON.parse(
    fs.readFileSync(path.join(taskDir, FILE_NAMES.TASK_JSON), "utf8"),
  ) as { id?: unknown };
  const owner = typeof task.id === "string" ? task.id : path.basename(taskDir);
  const leaseUntil = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
  const repositories = resolveTaskRepositories(workspaceRoot, taskDir);
  const nextRepositories = { ...current.repositories };
  for (const repository of repositories) {
    if (nextRepositories[repository.id]) {
      if (nextRepositories[repository.id].lock?.owner === null) {
        nextRepositories[repository.id] = {
          ...nextRepositories[repository.id],
          lock: { owner, lease_until: leaseUntil },
        };
      }
      continue;
    }
    const fingerprint = repositoryFingerprint(repository.gitRoot);
    nextRepositories[repository.id] = {
      path: repository.path,
      base: repositoryHead(repository.gitRoot),
      branch: repositoryBranch(repository.gitRoot),
      baseline_dirty_fingerprint: fingerprint,
      scope: repository.scope ?? [],
      fingerprint,
      status: "planned",
      lock: { owner, lease_until: leaseUntil },
    };
  }
  const next: FlowState = { ...current, repositories: nextRepositories };
  writeJsonAtomic(paths.flowState, flowStateSchema.parse(next));
  return next;
}

export function loadFlowState(filePath: string): FlowState | null {
  return loadOptional(filePath, flowStateSchema.parse);
}

export function loadKnowledgeReceiptsFile(
  filePath: string,
): KnowledgeReceiptsDocument | null {
  return loadOptional(filePath, knowledgeReceiptsSchema.parse);
}

export function loadEvidence(filePath: string): EvidenceIndex | null {
  return loadOptional(filePath, evidenceIndexSchema.parse);
}

export function loadPins(filePath: string): KnowledgeCachePinsDocument | null {
  return loadOptional(filePath, parsePins);
}

export function writePins(
  filePath: string,
  pins: KnowledgeCachePinsDocument,
): void {
  writeJsonAtomic(filePath, parsePins(pins));
}

export function updateOfflineState(
  filePath: string,
  cacheOnly: boolean,
  reason: string | null,
): FlowState {
  const current = loadFlowState(filePath);
  if (!current) throw new Error(`Missing or invalid flow state: ${filePath}`);
  const next: FlowState = {
    ...current,
    offline: { cache_only: cacheOnly, reason },
  };
  writeJsonAtomic(filePath, flowStateSchema.parse(next));
  return next;
}

/** Keep phase changes and verification results in one atomic state update. */
export function updateFlowProgress(
  filePath: string,
  update: Partial<Pick<FlowState, "phase" | "verify">>,
): FlowState {
  const current = loadFlowState(filePath);
  if (!current) throw new Error(`Missing or invalid flow state: ${filePath}`);
  const phase = update.phase ?? current.phase;
  const verify = update.verify ?? current.verify;
  if (
    current.phase === phase &&
    current.verify.status === verify.status &&
    current.verify.snapshot === verify.snapshot
  )
    return current;
  const next: FlowState = { ...current, phase, verify };
  writeJsonAtomic(filePath, flowStateSchema.parse(next));
  return next;
}

export function updateFlowKnowledge(
  filePath: string,
  receiptDigest: string,
  artifactDigest: string,
): FlowState {
  const current = loadFlowState(filePath);
  if (!current) throw new Error(`Missing or invalid flow state: ${filePath}`);
  const next: FlowState = {
    ...current,
    planning: { receipt: receiptDigest, artifact_digest: artifactDigest },
    offline: { cache_only: false, reason: null },
  };
  writeJsonAtomic(filePath, flowStateSchema.parse(next));
  return next;
}

export function updateFlowPolicy(
  filePath: string,
  bundle: PolicyBundle,
): FlowState {
  const current = loadFlowState(filePath);
  if (!current) throw new Error(`Missing or invalid flow state: ${filePath}`);
  const next: FlowState = {
    ...current,
    policy: {
      authority: bundle.digest,
      bundle_digests: { [bundle.bundle_id]: bundle.digest },
      enforcement: Object.fromEntries(
        bundle.rules.map((rule) => [rule.id, rule.digest]),
      ),
      rules: Object.fromEntries(
        bundle.rules.map((rule) => [
          rule.id,
          {
            enforcement: rule.enforcement,
            digest: rule.digest,
            verifier: rule.verifier ?? "default",
            on_unknown: rule.on_unknown ?? "block",
            plugin_id: rule.plugin_id ?? null,
          },
        ]),
      ),
      exceptions: bundle.exceptions,
    },
  };
  writeJsonAtomic(filePath, flowStateSchema.parse(next));
  return next;
}

export function digestReceipts(receipts: KnowledgeReceiptsDocument): string {
  return digestJson(receipts);
}

function writeIfMissing(filePath: string, value: unknown): void {
  if (!fs.existsSync(filePath)) writeJsonAtomic(filePath, value);
}

function loadOptional<T>(
  filePath: string,
  parse: (value: unknown) => T,
): T | null {
  try {
    return parse(JSON.parse(fs.readFileSync(filePath, "utf-8")) as unknown);
  } catch (error) {
    if (isMissing(error)) return null;
    throw new Error(
      `Invalid ContextDB state ${filePath}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

function parsePins(input: unknown): KnowledgeCachePinsDocument {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new Error("knowledge cache pins must be an object");
  }
  const value = input as Record<string, unknown>;
  if (value.schema_version !== CONTEXTDB_SCHEMA_VERSION) {
    throw new Error(
      `knowledge cache pins.schema_version must be ${CONTEXTDB_SCHEMA_VERSION}`,
    );
  }
  if (
    !value.pins ||
    typeof value.pins !== "object" ||
    Array.isArray(value.pins)
  ) {
    throw new Error("knowledge cache pins.pins must be an object");
  }
  const pins: Record<string, ContextDbPin> = {};
  for (const [key, raw] of Object.entries(value.pins)) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      throw new Error(`knowledge cache pin ${key} must be an object`);
    }
    const pin = raw as Record<string, unknown>;
    if (
      typeof pin.kb_id !== "string" ||
      typeof pin.doc_id !== "string" ||
      typeof pin.digest !== "string" ||
      !/^[a-f0-9]{64}$/u.test(pin.digest) ||
      typeof pin.required !== "boolean" ||
      (pin.snapshot_id !== null && typeof pin.snapshot_id !== "string")
    ) {
      throw new Error(`knowledge cache pin ${key} has invalid fields`);
    }
    pins[key] = {
      kb_id: pin.kb_id,
      doc_id: pin.doc_id,
      digest: pin.digest,
      required: pin.required,
      snapshot_id: pin.snapshot_id,
    };
  }
  return { schema_version: CONTEXTDB_SCHEMA_VERSION, pins };
}

function isMissing(error: unknown): boolean {
  return (
    error instanceof Error &&
    "code" in error &&
    (error as NodeJS.ErrnoException).code === "ENOENT"
  );
}
