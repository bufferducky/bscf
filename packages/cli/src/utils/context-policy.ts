import fs from "node:fs";
import path from "node:path";
import { repositoryHasChanges } from "./repository-snapshot.js";
import {
  readWorkspaceRepositorySpecs,
  resolveWorkspaceRepositories,
} from "./workspace-repositories.js";
import {
  digestJson,
  discoverPolicyDocument,
  mergePolicyBundles,
  validatePolicyBundleForUse,
  type EvidenceIndex,
  type PolicyBundle,
} from "@baisui/bscf-core/contextdb";
import { loadCacheIndex, readCachedDocument } from "./contextdb-cache.js";
import {
  getTaskContextPaths,
  loadKnowledgeReceiptsFile,
  loadContextState,
  loadPins,
  ZERO_DIGEST,
} from "./context-state.js";
import { readTaskJson } from "./evidence.js";
import {
  resolveContextBinding,
  type ContextBinding,
} from "./context-binding.js";

export interface PolicyDocument {
  doc_id: string;
  value: Record<string, unknown>;
}

export interface PolicyEvidenceBinding {
  task_id: string;
  current_run: string;
  input_digest: string;
  snapshot: string;
  policy_digest: string;
  knowledge_base?: string;
  policy_bundle?: string;
}

/** 按任务声明和已映射仓库的实际改动取并集，未配置路由时沿用项目绑定。 */
export function resolveTaskBinding(
  root: string,
  taskDir: string,
): ContextBinding | null {
  const binding = resolveContextBinding(root);
  if (!binding) return null;
  const file = path.join(root, ".bscf", "config.yaml");
  if (!fs.existsSync(file)) return binding;
  const lines = fs.readFileSync(file, "utf8").split(/\r?\n/u);
  const start = lines.findIndex((line) =>
    /^policy_routes:\s*(?:#.*)?$/u.test(line),
  );
  if (start < 0) return binding;

  const task = readTaskJson(taskDir);
  const selected = new Set<string>();
  const routes = new Map<string, string>();
  for (const line of lines.slice(start + 1)) {
    const entry = line.split("#")[0].trim();
    if (!entry) continue;
    if (!line.startsWith(" ")) break;
    const match = /^([A-Za-z0-9_./-]+):\s*([A-Za-z0-9_.-]+)$/u.exec(entry);
    if (!match || routes.has(match[1])) {
      throw new Error("Invalid or duplicate policy_routes entry: " + entry);
    }
    const [, directory, bundle] = match;
    routes.set(directory, bundle);
    if (fs.existsSync(path.join(root, directory, ".git"))) {
      const [repo] = resolveWorkspaceRepositories(root, [
        { id: directory, path: directory },
      ]);
      if (repositoryHasChanges(repo.gitRoot)) selected.add(bundle);
    }
  }
  if (!routes.size)
    throw new Error("policy_routes requires at least one project");
  const declared = Array.isArray(task.repositories) ? task.repositories : [];
  const paths = new Set<unknown>(declared.map((repo) => repo.path));
  if (typeof task.package === "string") {
    const project = readWorkspaceRepositorySpecs(root).find(
      (spec) => spec.id === task.package,
    );
    if (project || !paths.size || routes.has(task.package))
      paths.add(project?.path ?? task.package);
  }
  for (const directory of paths) {
    if (typeof directory !== "string")
      throw new Error("Task repository requires a path");
    const normalized = path.normalize(directory).replace(/\/$/u, "");
    const target = routes.get(normalized) ?? binding.policy_bundle;
    if (!target) throw new Error("No policy route for " + directory);
    selected.add(target);
  }
  if (!selected.size) return binding;
  return { ...binding, policy_bundle: [...selected].sort().join("+") };
}

/**
 * Discover a Policy bundle from ContextDB documents. Ordinary knowledge
 * documents are ignored, and an omitted selector is safe only for one bundle.
 */
export function selectPolicyBundle(
  documents: PolicyDocument[],
  requestedBundle?: string,
  excludedDocuments?: Set<string>,
): PolicyBundle | null {
  const groups = new Map<string, PolicyBundle[]>();
  for (const document of [...documents].sort((left, right) =>
    left.doc_id.localeCompare(right.doc_id),
  )) {
    const content = documentContent(document.value);
    if (!content.trim()) continue;
    const policy = discoverPolicyDocument({
      content,
      metadata: document.value.metadata,
      document_digest:
        typeof document.value.content_hash === "string"
          ? document.value.content_hash
          : null,
    });
    if (!policy) continue;
    if (
      requestedBundle &&
      !requestedBundle.split("+").includes(policy.bundle_id)
    ) {
      excludedDocuments?.add(document.doc_id);
      continue;
    }
    const group = groups.get(policy.bundle_id) ?? [];
    group.push(policy);
    groups.set(policy.bundle_id, group);
  }

  if (requestedBundle) {
    // 每个包先独立校验，合并后复用核心的规则去重与摘要计算。
    const bundles = requestedBundle.split("+").map((id) => {
      const selected = groups.get(id);
      if (!selected) {
        throw new Error(`ContextDB policy bundle '${id}' was not found`);
      }
      return validateSelectedBundle(selected);
    });
    if (bundles.length === 1) return bundles[0];
    return validateSelectedBundle(
      bundles.map((bundle) => ({ ...bundle, bundle_id: requestedBundle })),
    );
  }
  if (groups.size === 0) return null;
  if (groups.size > 1) {
    throw new Error(
      `Multiple ContextDB policy bundles found: ${[...groups.keys()]
        .sort()
        .join(", ")}. Configure contextdb.policy_bundle`,
    );
  }
  const [, policies] = [...groups.entries()][0];
  return validateSelectedBundle(policies);
}

function validateSelectedBundle(policies: PolicyBundle[]): PolicyBundle {
  return validatePolicyBundleForUse(mergePolicyBundles(policies));
}

function documentContent(value: Record<string, unknown>): string {
  if (Array.isArray(value.chunks)) {
    return value.chunks
      .map(
        (chunk: { content?: string; text?: string }) =>
          chunk.content ?? chunk.text ?? "",
      )
      .join("\n\n");
  }
  return typeof value.text === "string" ? value.text : "";
}

/** Reuse the complete local snapshot for a configured project. */
export function requireBoundPolicy(
  root: string,
  taskDir: string,
): PolicyBundle | null {
  const binding = resolveTaskBinding(root, taskDir);
  if (!binding) return null;
  const task = readTaskJson(taskDir);
  if (task.contextdb !== undefined) {
    throw new Error(
      "Task-level ContextDB configuration is not supported. Configure .bscf/config.yaml.",
    );
  }

  const paths = getTaskContextPaths(taskDir);
  const state = loadContextState(paths.contextState);
  const pins = loadPins(paths.pins);
  const receipts = loadKnowledgeReceiptsFile(paths.receipts);
  const receipt = [...(receipts?.receipts ?? [])]
    .reverse()
    .find((entry) => entry.rule_id === "contextdb.sync");
  const message =
    "Missing or invalid ContextDB policy binding. Run bscf context sync --task " +
    JSON.stringify(taskDir);
  if (
    !state?.policy.rules ||
    state.policy.authority === ZERO_DIGEST ||
    !pins ||
    receipt?.status !== "hit"
  ) {
    throw new Error(message);
  }
  if (receipt.coverage !== "full" && !binding.policy_bundle) {
    throw new Error(
      "A complete ContextDB sync is required before automatic policy selection",
    );
  }

  const index = loadCacheIndex(root);
  const documents: PolicyDocument[] = [];
  for (const source of receipt.sources) {
    if (source.kb_id !== binding.knowledge_base) continue;
    const key = `${binding.knowledge_base}/${source.doc_id}`;
    const cached = index.documents[key];
    if (
      cached?.digest !== source.digest ||
      pins.pins[key]?.digest !== source.digest
    ) {
      throw new Error(message);
    }
    const value = readCachedDocument(root, cached);
    if (
      !value ||
      typeof value !== "object" ||
      digestJson(value) !== source.digest
    ) {
      throw new Error(message);
    }
    documents.push({
      doc_id: cached.doc_id,
      value: value as Record<string, unknown>,
    });
  }

  const bundle = selectPolicyBundle(documents, binding.policy_bundle);
  if (!bundle) throw new Error(message);
  if (
    state.policy.binding?.knowledge_base !== binding.knowledge_base ||
    state.policy.binding?.policy_bundle !== bundle.bundle_id
  ) {
    throw new Error(message);
  }
  const { rules, enforcement, authority, bundle_digests } = state.policy;
  if (
    bundle.digest !== authority ||
    bundle_digests[bundle.bundle_id] !== authority ||
    Object.keys(rules).length !== bundle.rules.length ||
    bundle.rules.some(
      (rule) =>
        rules[rule.id]?.digest !== rule.digest ||
        rules[rule.id]?.enforcement !== rule.enforcement ||
        enforcement[rule.id] !== rule.digest,
    )
  ) {
    throw new Error(message);
  }
  return bundle;
}

/** AI evaluation and final review must point at the same check and policy. */
export function policyBinding(
  evidence: Pick<
    EvidenceIndex,
    "task_id" | "current_run" | "input_digest" | "snapshot" | "contextdb"
  >,
  binding?: ContextBinding,
): PolicyEvidenceBinding {
  const { task_id, current_run, input_digest, snapshot, contextdb } = evidence;
  const policy_digest = contextdb.policy_digest;
  if (
    !current_run?.startsWith("check-") ||
    !input_digest ||
    !snapshot ||
    !policy_digest
  ) {
    throw new Error("Incomplete ContextDB binding, run bscf check --json");
  }
  return {
    task_id,
    current_run,
    input_digest,
    snapshot,
    policy_digest,
    ...(binding?.knowledge_base
      ? { knowledge_base: binding.knowledge_base }
      : {}),
    ...(binding?.policy_bundle ? { policy_bundle: binding.policy_bundle } : {}),
  };
}

export function policyEvidenceDigest(evidence: EvidenceIndex): string {
  return digestJson({
    binding: policyBinding(evidence),
    tests: evidence.tests,
    plugins: evidence.plugins,
  });
}

/** Required policy records are current, complete, and bound to this evidence. */
export function requirePolicyEvaluation(
  root: string,
  taskDir: string,
  evidence: EvidenceIndex,
): void {
  const policy = requireBoundPolicy(root, taskDir);
  if (!policy) return;
  if (evidence.contextdb.policy_digest !== policy.digest) {
    throw new Error("ContextDB policy changed, run bscf check again");
  }
  const digest = policyEvidenceDigest(evidence);
  const failed = policy.rules.filter((rule) => {
    if (rule.enforcement !== "required") return false;
    const record = evidence.evaluations?.find(
      (entry) => entry.rule_id === rule.id,
    );
    const exempt = policy.exceptions.some((item) => item.rule_id === rule.id);
    return (
      record?.status !== (exempt ? "skipped" : "passed") ||
      record.evidence_digest !== digest ||
      record.rule_digest !== rule.digest ||
      record.enforcement !== "required" ||
      record.policy_digest !== policy.digest ||
      record.diff_digest !== evidence.snapshot ||
      record.check_input_digest !== evidence.input_digest
    );
  });
  if (failed.length || evidence.evaluation_status !== "passed") {
    throw new Error(
      "Run bscf evaluate. Required ContextDB rules pending or failed: " +
        failed.map((rule) => rule.id).join(", "),
    );
  }
}
