import fs from "node:fs";
import path from "node:path";
import {
  digestEvidenceInput,
  digestJson,
  evidenceIndexSchema,
  type EvidenceIndex,
  type EvidenceInput,
  type EvidencePlugin,
  type EvidenceTest,
} from "@baisui/bscf-core/contextdb";
import { FILE_NAMES } from "../constants/paths.js";
import {
  loadFlowState,
  loadKnowledgeReceiptsFile,
  loadPins,
} from "./contextdb-state.js";
import {
  aggregateRepositorySnapshot,
  captureRepositorySnapshots,
} from "./workspace-repositories.js";

export interface EvidencePaths {
  task: string;
  flowState: string;
  receipts: string;
  pins: string;
  evidence: string;
}

export function evidencePaths(taskDir: string): EvidencePaths {
  return {
    task: path.join(taskDir, FILE_NAMES.TASK_JSON),
    flowState: path.join(taskDir, FILE_NAMES.FLOW_STATE),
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
): EvidenceInput {
  const paths = evidencePaths(taskDir);
  const flowState = loadFlowState(paths.flowState);
  // Renewing a task lease does not change its owner, code or review scope.
  for (const repository of Object.values(flowState?.repositories ?? {})) {
    if (repository.lock) repository.lock.lease_until = null;
  }
  const repositorySnapshots = captureRepositorySnapshots(root, taskDir);
  return {
    task: readTaskJson(taskDir),
    artifacts: readArtifactDigests(taskDir),
    // Lifecycle transitions are recorded separately from check freshness.
    // Moving from implementation to review or verify must not invalidate the
    // commands and policy evidence produced for the same task snapshot.
    flow_state: flowState ? { ...flowState, phase: "lifecycle" } : null,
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
