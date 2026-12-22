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
  loadContextState,
  loadPins,
  ZERO_DIGEST,
} from "./context-state.js";
import { readTaskJson } from "./evidence.js";

export const SUPPLY_KB = "gyl-specs";
const backendNames = ["supply_mall_server", "supply_merchant_server"];
const frontendName = "baisui-supply-ams";

interface SupplyScope {
  backend: boolean;
  frontend: boolean;
}

/** Bind each required review to the stable ID of its published frontend spec. */
const frontendSpecs = {
  "frontend-layout": "df7bd22d-1734-46c6-aefe-8ac9fcd42f6f",
  "frontend-components": "52e29546-f580-4a8b-be20-983ec48c486c",
  "frontend-hooks": "18038c20-a7bc-4187-848b-a36a18590d56",
  "frontend-state": "d4a57bbc-0967-4cd4-8f99-1ee1550e6a12",
  "frontend-type-safety": "33d14126-a9f5-4a2e-a91a-2cd37e0d1caf",
  "frontend-code-quality": "5b1b5abd-f935-4666-9162-dddaea29fa5e",
};
const frontendIndex = "f86a17e4-9600-45b1-b2f2-83cdc0ba093c";

/** 创建时仓库范围可能尚未填写，开始实施后优先使用任务声明的仓库。 */
export function supplyScope(root: string, taskDir: string): SupplyScope {
  const scope = { backend: false, frontend: false };
  const addRepository = (name: string): void => {
    if (backendNames.includes(name)) scope.backend = true;
    if (name === frontendName || name.startsWith(frontendName + "-"))
      scope.frontend = true;
  };
  addRepository(path.basename(root));
  const repositories = readTaskJson(taskDir).repositories;
  if (Array.isArray(repositories) && repositories.length) {
    for (const raw of repositories as unknown[]) {
      if (!raw || typeof raw !== "object") continue;
      const repo = raw as { id?: unknown; path?: unknown };
      if (typeof repo.id === "string") addRepository(repo.id);
      if (typeof repo.path === "string")
        addRepository(path.basename(repo.path.replaceAll("\\", "/")));
    }
  } else if (!scope.backend && !scope.frontend) {
    for (const name of [...backendNames, frontendName]) {
      if (fs.existsSync(path.join(root, name, ".git"))) addRepository(name);
    }
  }
  return scope;
}

export function isSupplyTask(root: string, taskDir: string): boolean {
  const scope = supplyScope(root, taskDir);
  return scope.backend || scope.frontend;
}

interface SupplyDocument {
  doc_id: string;
  value: Record<string, unknown>;
}

/** 从同一份缓存正文解析规范，固定合并顺序，避免列表排序变化使证据失效。 */
export function supplyBundle(
  documents: SupplyDocument[],
  scope: SupplyScope,
): PolicyBundle {
  const policies: PolicyBundle[] = [];
  if (scope.backend) policies.push(backendBundle(documents));
  if (scope.frontend) policies.push(frontendBundle(documents));
  if (policies.length === 1) return policies[0];
  return validatePolicyBundleForUse(
    mergePolicyBundles(
      policies.map((policy) => ({ ...policy, bundle_id: "supply-fullstack" })),
    ),
  );
}

function backendBundle(documents: SupplyDocument[]): PolicyBundle {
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

function frontendBundle(documents: SupplyDocument[]): PolicyBundle {
  const byId = new Map(
    documents.map((document) => [document.doc_id, document.value]),
  );
  const getDocument = (id: string): Record<string, unknown> => {
    const value = byId.get(id);
    if (!value || !Array.isArray(value.chunks) || value.chunks.length === 0)
      throw new Error(
        "gyl-specs lacks required supply frontend document: " + id,
      );
    return value;
  };
  const index = getDocument(frontendIndex);
  const rules = Object.entries(frontendSpecs).map(([id, docId]) => ({
    id,
    enforcement: "required" as const,
    verifier: "ai" as const,
    on_unknown: "block" as const,
    digest: digestJson({ id, document: getDocument(docId) }),
  }));
  return {
    schema_version: 1,
    bundle_id: "supply-frontend",
    digest: digestJson({ index, rules }),
    rules,
    exceptions: [],
  };
}

/** 对照任务固定的正文和规则，拒绝空策略、部分写入或失效的绑定。 */
export function requireSupplyPolicy(
  root: string,
  taskDir: string,
): PolicyBundle {
  const paths = getTaskContextPaths(taskDir);
  const state = loadContextState(paths.contextState);
  const pins = loadPins(paths.pins);
  const scope = supplyScope(root, taskDir);
  const policyId =
    scope.frontend && scope.backend
      ? "supply-fullstack"
      : scope.frontend
        ? "supply-frontend"
        : "supply-backend";
  const message =
    `Missing or invalid ${policyId} policy. Run bscf context sync --task ` +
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
  const bundle = supplyBundle(documents, scope);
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
