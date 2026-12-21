import fs from "node:fs";
import path from "node:path";
import {
  digestJson,
  discoverPolicyDocument,
  mergePolicyBundles,
  validatePolicyBundleForUse,
  type PolicyBundle,
  type EvidenceIndex,
} from "@baisui/bscf-core/contextdb";
import { loadCacheIndex, readCachedDocument } from "./contextdb-cache.js";
import {
  getTaskContextPaths,
  loadKnowledgeReceiptsFile,
  loadFlowState,
  loadPins,
  ZERO_DIGEST,
} from "./contextdb-state.js";
import { readTaskJson } from "./evidence.js";

export const SUPPLY_KB = "gyl-specs";
const backendNames = ["supply_mall_server", "supply_merchant_server"];

/** 创建时仓库范围可能尚未填写，开始实施后优先使用任务声明的仓库。 */
export function isSupplyTask(root: string, taskDir: string): boolean {
  const repositories = readTaskJson(taskDir).repositories;
  if (backendNames.includes(path.basename(root))) return true;
  if (Array.isArray(repositories) && repositories.length) {
    return repositories.some(
      (repo: { id?: string; path?: string }) =>
        backendNames.includes(repo.id ?? "") ||
        backendNames.includes(path.basename(repo.path ?? "")),
    );
  }
  return backendNames.some((name) =>
    fs.existsSync(path.join(root, name, ".git")),
  );
}

interface SupplyDocument {
  doc_id: string;
  value: Record<string, unknown>;
}

/** 从同一份缓存正文解析规范，固定合并顺序，避免列表排序变化使证据失效。 */
export function supplyBundle(documents: SupplyDocument[]): PolicyBundle {
  const policies: PolicyBundle[] = [];
  for (const { value } of [...documents].sort((a, b) =>
    a.doc_id.localeCompare(b.doc_id),
  )) {
    if (!Array.isArray(value.chunks))
      throw new Error("Missing gyl-specs chunks");
    const policy = discoverPolicyDocument({
      content: value.chunks
        .map(
          (chunk: { content?: string; text?: string }) =>
            chunk.content ?? chunk.text,
        )
        .join("\n\n"),
      metadata: value.metadata,
      document_digest:
        typeof value.content_hash === "string" ? value.content_hash : null,
    });
    if (policy?.bundle_id === "supply-backend") policies.push(policy);
  }
  if (
    !policies.some((policy) =>
      policy.rules.some(
        (rule) =>
          rule.id === "backend-comments" && rule.enforcement === "required",
      ),
    )
  ) {
    throw new Error("gyl-specs lacks required supply-backend/backend-comments");
  }
  return validatePolicyBundleForUse(mergePolicyBundles(policies));
}

/** 对照任务固定的正文和规则，拒绝空策略、部分写入或失效的绑定。 */
export function requireSupplyPolicy(
  root: string,
  taskDir: string,
): PolicyBundle {
  const paths = getTaskContextPaths(taskDir);
  const state = loadFlowState(paths.flowState);
  const pins = loadPins(paths.pins);
  const message =
    "Missing or invalid supply-backend policy. Run bscf context sync --task " +
    JSON.stringify(taskDir);
  const receipt = loadKnowledgeReceiptsFile(paths.receipts)
    ?.receipts.reverse()
    .find((entry) => entry.rule_id === "contextdb.sync");
  if (
    !state?.policy.rules ||
    state.policy.authority === ZERO_DIGEST ||
    !pins ||
    receipt?.status !== "hit"
  )
    throw new Error(message);
  const index = loadCacheIndex(root);
  const documents: SupplyDocument[] = [];
  for (const source of receipt.sources) {
    if (source.kb_id !== SUPPLY_KB) continue;
    const key = SUPPLY_KB + "/" + source.doc_id;
    const cached = index.documents[key];
    if (
      cached?.digest !== source.digest ||
      pins.pins[key]?.digest !== source.digest
    )
      throw new Error(message);
    const value = readCachedDocument(root, cached);
    if (
      !value ||
      typeof value !== "object" ||
      digestJson(value) !== source.digest
    )
      throw new Error(message);
    documents.push({
      doc_id: cached.doc_id,
      value: value as Record<string, unknown>,
    });
  }
  const bundle = supplyBundle(documents);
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

/** AI 评估和最终复核必须指向同一次检查，即使代码及策略没有变化。 */
export function supplyBinding(
  evidence: Pick<
    EvidenceIndex,
    "task_id" | "current_run" | "input_digest" | "snapshot" | "contextdb"
  >,
): {
  task_id: string;
  current_run: string;
  input_digest: string;
  snapshot: string;
  policy_digest: string;
} {
  const { task_id, current_run, input_digest, snapshot, contextdb } = evidence;
  const policy_digest = contextdb.policy_digest;
  if (
    !current_run?.startsWith("check-") ||
    !input_digest ||
    !snapshot ||
    !policy_digest
  )
    throw new Error("Incomplete supply binding, run bscf check --json");
  return { task_id, current_run, input_digest, snapshot, policy_digest };
}

export function supplyEvidenceDigest(evidence: EvidenceIndex): string {
  return digestJson({
    binding: supplyBinding(evidence),
    tests: evidence.tests,
    plugins: evidence.plugins,
  });
}

/** 复核与交付共用同一判定，缺失、跳过或旧版本的必检结论都不能放行。 */
export function requireSupplyEvaluation(
  root: string,
  taskDir: string,
  evidence: EvidenceIndex,
): void {
  const policy = requireSupplyPolicy(root, taskDir);
  if (evidence.contextdb.policy_digest !== policy.digest)
    throw new Error("Supply policy changed, run bscf check again");
  const digest = supplyEvidenceDigest(evidence);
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
  if (failed.length || evidence.evaluation_status !== "passed")
    throw new Error(
      "Run bscf evaluate. Required supply rules pending or failed: " +
        failed.map((rule) => rule.id).join(", "),
    );
}
