import fs from "node:fs";
import path from "node:path";
import {
  digestEvidenceInput,
  digestJson,
  evidenceIndexSchema,
  type EvidenceIndex,
  type EvidenceInput,
  type EvidencePlugin,
  type EvidenceRepository,
  type EvidenceTest,
} from "@baisui/bscf-core/contextdb";
import { FILE_NAMES } from "../constants/paths.js";
import {
  loadContextState,
  loadKnowledgeReceiptsFile,
  loadPins,
} from "./context-state.js";
import {
  aggregateRepositorySnapshot,
  captureRepositorySnapshots,
} from "./workspace-repositories.js";

export interface EvidencePaths {
  task: string;
  contextState: string;
  receipts: string;
  pins: string;
  evidence: string;
}

export function evidencePaths(taskDir: string): EvidencePaths {
  return {
    task: path.join(taskDir, FILE_NAMES.TASK_JSON),
    contextState: path.join(taskDir, FILE_NAMES.CONTEXT_STATE),
    receipts: path.join(taskDir, FILE_NAMES.KNOWLEDGE_RECEIPTS),
    pins: path.join(
      taskDir,
      "knowledge-cache",
      FILE_NAMES.KNOWLEDGE_CACHE_PINS,
    ),
    evidence: path.join(taskDir, FILE_NAMES.EVIDENCE),
  };
}

export function readTaskJson(taskDir: string): Record<string, unknown> {
  const value = JSON.parse(
    fs.readFileSync(evidencePaths(taskDir).task, "utf8"),
  ) as unknown;
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("task.json must be a JSON object");
  }
  return value as Record<string, unknown>;
}

export function readArtifactDigests(
  taskDir: string,
): Record<string, string | null> {
  const names = [
    FILE_NAMES.TASK_JSON,
    FILE_NAMES.PRD,
    "design.md",
    "implement.md",
    "implement.jsonl",
    "check.jsonl",
  ];
  return Object.fromEntries(
    names.map((name) => {
      const file = path.join(taskDir, name);
      return [
        name,
        fs.existsSync(file) ? digestJson(fs.readFileSync(file, "utf8")) : null,
      ];
    }),
  );
}

export function buildEvidenceInput(
  root: string,
  taskDir: string,
  tests: EvidenceTest[],
  plugins: EvidencePlugin[],
  checked?: EvidenceRepository[],
): EvidenceInput {
  const paths = evidencePaths(taskDir);
  const contextState = loadContextState(paths.contextState);
  // Renewing a task lease does not change its owner, code or review scope.
  for (const repository of Object.values(contextState?.repositories ?? {})) {
    if (repository.lock) repository.lock.lease_until = null;
  }
  const repositorySnapshots = captureRepositorySnapshots(
    root,
    taskDir,
    checked,
  );
  if (contextState && checked) {
    const ids = new Set(checked.map((repo) => repo.id));
    contextState.repositories = Object.fromEntries(
      Object.entries(contextState.repositories).filter(([id]) => ids.has(id)),
    );
  }
  return {
    task: readTaskJson(taskDir),
    artifacts: readArtifactDigests(taskDir),
    // Lifecycle and delivery results are outputs. Keep the original pending
    // shape in the digest so publishing a verdict does not stale a check.
    context_state: contextState
      ? {
          ...contextState,
          phase: "lifecycle",
          // Connectivity status is verification metadata and must not invalidate
          // check evidence when verify records an offline cache reuse.
          offline: { cache_only: false, reason: null },
        }
      : null,
    receipts: loadKnowledgeReceiptsFile(paths.receipts),
    pins: loadPins(paths.pins),
    snapshot: aggregateRepositorySnapshot(repositorySnapshots),
    repository_snapshots: repositorySnapshots,
    checks: tests,
    plugins,
  };
}

export function evidenceInputDigest(input: EvidenceInput): string {
  return digestEvidenceInput(input);
}

export function loadEvidenceFile(taskDir: string): EvidenceIndex {
  const file = evidencePaths(taskDir).evidence;
  const value = JSON.parse(fs.readFileSync(file, "utf8")) as unknown;
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("evidence.json must be a JSON object");
  return evidenceIndexSchema.parse(value);
}
