import {
  CONTEXTDB_SCHEMA_VERSION,
  type EvaluationVerifier,
  type PolicyException,
  type Schema,
} from "./schema.js";
import { digestJson, digestText } from "./digest.js";

export interface PolicyRule {
  id: string;
  enforcement: "required" | "optional";
  digest: string;
  verifier?: EvaluationVerifier;
  on_unknown?: "block" | "warn" | "skip";
  plugin_id?: string | null;
}

export interface PolicyBundle {
  schema_version: typeof CONTEXTDB_SCHEMA_VERSION;
  bundle_id: string;
  digest: string;
  rules: PolicyRule[];
  exceptions: PolicyException[];
}

export interface PolicyDocumentSource {
  content: string;
  metadata?: unknown;
  document_digest?: string | null;
}

export const policyBundleSchema: Schema<PolicyBundle> = {
  parse: parsePolicyBundle,
  safeParse(input: unknown):
    | { success: true; data: PolicyBundle }
    | { success: false; error: Error } {
    try {
      return { success: true, data: parsePolicyBundle(input) };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error : new Error(String(error)),
      };
    }
  },
};

export function validatePolicyBundleForUse(
  bundle: PolicyBundle,
  now: Date = new Date(),
): PolicyBundle {
  if (bundle.rules.length === 0) {
    throw new Error(`ContextDB policy bundle '${bundle.bundle_id}' is empty`);
  }
  if (!bundle.rules.some((rule) => rule.enforcement === "required")) {
    throw new Error(
      `ContextDB policy bundle '${bundle.bundle_id}' has no required rules`,
    );
  }
  const ruleIds = new Set(bundle.rules.map((rule) => rule.id));
  for (const exception of bundle.exceptions) {
    if (!ruleIds.has(exception.rule_id)) {
      throw new Error(
        `policy bundle exception references unknown rule '${exception.rule_id}'`,
      );
    }
    const expiresAt = Date.parse(exception.expires_at);
    if (!Number.isFinite(expiresAt)) {
      throw new Error(
        `policy bundle exception '${exception.rule_id}' has an invalid expiry`,
      );
    }
    if (expiresAt <= now.getTime()) {
      throw new Error(
        `policy bundle exception '${exception.rule_id}' has expired`,
      );
    }
  }
  return bundle;
}

/**
 * 合并同一团队 bundle 下的多篇 Markdown policy 文档。
 *
 * 每篇文档先独立完成正文、摘要和 PolicyBundle 校验，再在这里检查 bundle
 * 身份和 rule ID 冲突。合并摘要包含所有来源 bundle digest，任一文档变化都会
 * 使任务策略和后续证据失效。
 */
export function mergePolicyBundles(bundles: PolicyBundle[]): PolicyBundle {
  if (bundles.length === 0) {
    throw new Error("policy bundle merge requires at least one bundle");
  }
  const bundleId = bundles[0]?.bundle_id;
  if (!bundleId) throw new Error("policy bundle merge has no bundle id");
  if (bundles.some((bundle) => bundle.bundle_id !== bundleId)) {
    throw new Error("policy bundle documents must use the same bundle_id");
  }
  const rules: PolicyRule[] = [];
  const ruleIds = new Set<string>();
  const exceptions: PolicyException[] = [];
  for (const bundle of bundles) {
    for (const rule of bundle.rules) {
      if (ruleIds.has(rule.id)) {
        throw new Error(`policy bundle merge contains duplicate rule id '${rule.id}'`);
      }
      ruleIds.add(rule.id);
      rules.push(rule);
    }
    exceptions.push(...bundle.exceptions);
  }
  const sortedDigests = bundles.map((bundle) => bundle.digest).sort();
  const digest = digestJson({
    bundle_id: bundleId,
    bundle_digests: sortedDigests,
    rules,
    exceptions,
  });
  return policyBundleSchema.parse({
    schema_version: CONTEXTDB_SCHEMA_VERSION,
    bundle_id: bundleId,
    digest,
    rules,
    exceptions,
  });
}

/**
 * 从 ContextDB Markdown 文档的结构化元数据中生成机器可校验的策略 bundle。
 *
 * 普通正文仍然只作为规范资料使用。只有文档 metadata 或 YAML front matter
 * 明确声明 `bscf.kind: policy` 时，才会生成内部 PolicyBundle。缺少摘要字段时
 * 使用文档摘要和结构化规则的确定性 SHA-256，保证正文版本变化会使策略摘要失效。
 */
export function parsePolicyDocument(source: PolicyDocumentSource): PolicyBundle {
  const policy = discoverPolicyDocument(source);
  if (!policy) {
    throw new Error(
      "ContextDB policy document must declare bscf.kind: policy in metadata or Markdown front matter",
    );
  }
  return policy;
}

/** 普通知识文档可跳过，已声明的策略必须通过完整校验。 */
export function discoverPolicyDocument(source: PolicyDocumentSource): PolicyBundle | null {
  const content = source.content;
  if (typeof content !== "string" || !content.trim()) {
    throw new Error("ContextDB policy document content must not be empty");
  }
  const documentDigest = resolveDocumentDigest(source.document_digest, content);
  const metadataPolicy = findPolicyMetadata(source.metadata);
  const frontMatterPolicy = parsePolicyFrontMatter(content);
  const structured = metadataPolicy ?? frontMatterPolicy;
  if (!structured) return null;
  return normalizePolicyMetadata(structured, documentDigest);
}

function parsePolicyBundle(input: unknown): PolicyBundle {
  const object = requireObject(input, "policy bundle");
  if (object.schema_version !== CONTEXTDB_SCHEMA_VERSION) {
    throw new Error(`policy bundle.schema_version must be ${CONTEXTDB_SCHEMA_VERSION}`);
  }
  const rulesInput = requireArray(object.rules, "policy bundle.rules");
  const ids = new Set<string>();
  const rules = rulesInput.map((value, index) => {
    const rule = requireObject(value, `policy bundle.rules[${index}]`);
    const id = requireNonEmptyString(rule.id, `policy bundle.rules[${index}].id`);
    if (ids.has(id)) throw new Error(`policy bundle contains duplicate rule id '${id}'`);
    ids.add(id);
    return {
      id,
      enforcement: requireEnum(
        rule.enforcement,
        ["required", "optional"],
        `policy bundle.rules[${index}].enforcement`,
      ),
      digest: requireDigest(rule.digest, `policy bundle.rules[${index}].digest`),
      verifier: parseVerifier(rule.verifier, `policy bundle.rules[${index}].verifier`),
      on_unknown: parseOnUnknown(
        rule.on_unknown,
        `policy bundle.rules[${index}].on_unknown`,
      ),
      plugin_id: optionalText(rule.plugin_id, `policy bundle.rules[${index}].plugin_id`),
    } satisfies PolicyRule;
  });
  return {
    schema_version: CONTEXTDB_SCHEMA_VERSION,
    bundle_id: requireNonEmptyString(object.bundle_id, "policy bundle.bundle_id"),
    digest: requireDigest(object.digest, "policy bundle.digest"),
    rules,
    exceptions: requireArray(object.exceptions, "policy bundle.exceptions").map(
      (value, index) => parseException(value, `policy bundle.exceptions[${index}]`),
    ),
  };
}

function resolveDocumentDigest(
  documentDigest: string | null | undefined,
  content: string,
): string {
  if (!documentDigest?.trim()) {
    return digestText(content);
  }
  return requireDigest(documentDigest, "policy document_digest");
}

function findPolicyMetadata(input: unknown): Record<string, unknown> | null {
  if (!isObject(input)) return null;
  if (input.kind === "policy") return input;
  for (const key of ["bscf", "policy"]) {
    const nested = findPolicyMetadata(input[key]);
    if (nested) return nested;
  }
  return null;
}

function normalizePolicyMetadata(
  input: Record<string, unknown>,
  documentDigest: string,
): PolicyBundle {
  if (input.kind !== "policy") {
    throw new Error("ContextDB policy metadata must set bscf.kind to policy");
  }
  const bundleId = requireNonEmptyString(
    input.bundle_id ?? input.bundleId,
    "policy metadata.bundle_id",
  );
  const rawRules = requireArray(input.rules, "policy metadata.rules");
  const rules = rawRules.map((value, index) => {
    const rule = requireObject(value, `policy metadata.rules[${index}]`);
    const id = requireNonEmptyString(
      rule.id,
      `policy metadata.rules[${index}].id`,
    );
    const enforcement = requireEnum(
      rule.enforcement,
      ["required", "optional"],
      `policy metadata.rules[${index}].enforcement`,
    );
    return {
      id,
      enforcement,
      digest:
        optionalDigest(rule.digest, `policy metadata.rules[${index}].digest`) ??
        digestJson({
          document_digest: documentDigest,
          bundle_id: bundleId,
          id,
          enforcement,
          verifier: parseVerifier(rule.verifier, `policy metadata.rules[${index}].verifier`),
          on_unknown: parseOnUnknown(
            rule.on_unknown,
            `policy metadata.rules[${index}].on_unknown`,
          ),
          plugin_id: optionalText(
            rule.plugin_id,
            `policy metadata.rules[${index}].plugin_id`,
          ),
        }),
      verifier: parseVerifier(rule.verifier, `policy metadata.rules[${index}].verifier`),
      on_unknown: parseOnUnknown(
        rule.on_unknown,
        `policy metadata.rules[${index}].on_unknown`,
      ),
      plugin_id: optionalText(rule.plugin_id, `policy metadata.rules[${index}].plugin_id`),
    } satisfies PolicyRule;
  });
  const exceptions = requireArray(
    input.exceptions ?? [],
    "policy metadata.exceptions",
  ).map((value, index) =>
    parseException(value, `policy metadata.exceptions[${index}]`),
  );
  const digest =
    optionalDigest(input.digest ?? input.bundle_digest, "policy metadata.digest") ??
    digestJson({
      document_digest: documentDigest,
      bundle_id: bundleId,
      rules: rules.map(({ id, enforcement, digest: ruleDigest }) => ({
        id,
        enforcement,
        digest: ruleDigest,
      })),
      exceptions,
    });
  return policyBundleSchema.parse({
    schema_version: CONTEXTDB_SCHEMA_VERSION,
    bundle_id: bundleId,
    digest,
    rules,
    exceptions,
  });
}

function parseVerifier(input: unknown, label: string): EvaluationVerifier {
  if (input === undefined || input === null || input === "") return "default";
  return requireEnum(
    input,
    ["check", "default", "ai", "builtin", "plugin", "manual"],
    label,
  ) as EvaluationVerifier;
}

function parseOnUnknown(
  input: unknown,
  label: string,
): "block" | "warn" | "skip" {
  if (input === undefined || input === null || input === "") return "block";
  return requireEnum(input, ["block", "warn", "skip"], label) as
    | "block"
    | "warn"
    | "skip";
}

function optionalText(input: unknown, label: string): string | null {
  if (input === undefined || input === null || input === "") return null;
  return requireNonEmptyString(input, label);
}

function parsePolicyFrontMatter(content: string): Record<string, unknown> | null {
  const normalized = content.replace(/\r\n?/gu, "\n");
  const match = /^---\n([\s\S]*?)\n---(?:\n|$)/u.exec(normalized);
  if (!match) return null;
  const lines = (match[1] ?? "").split("\n");
  const bscfIndex = lines.findIndex((line) => line.trim() === "bscf:");
  if (bscfIndex < 0) return null;
  const bscfIndent = indentation(lines[bscfIndex] ?? "");
  const policy: Record<string, unknown> = Object.create(null) as Record<
    string,
    unknown
  >;
  let section: "rules" | "exceptions" | null = null;
  let current: Record<string, unknown> | null = null;
  for (let index = bscfIndex + 1; index < lines.length; index += 1) {
    const line = lines[index] ?? "";
    if (!line.trim() || line.trim().startsWith("#")) continue;
    const indent = indentation(line);
    if (indent <= bscfIndent) break;
    const trimmed = line.trim();
    if (indent === bscfIndent + 2) {
      const field = parseYamlField(trimmed);
      if (!field) continue;
      if (field.key === "rules" || field.key === "exceptions") {
        section = field.key;
        policy[field.key] = [];
        current = null;
      } else {
        policy[field.key] = field.value;
        section = null;
        current = null;
      }
      continue;
    }
    if (
      section &&
      indent === bscfIndent + 4 &&
      trimmed.startsWith("-")
    ) {
      const item: Record<string, unknown> = Object.create(null) as Record<
        string,
        unknown
      >;
      const first = parseYamlField(trimmed.slice(1).trim());
      if (first) item[first.key] = first.value;
      (policy[section] as unknown[]).push(item);
      current = item;
      continue;
    }
    if (current && indent >= bscfIndent + 6) {
      const field = parseYamlField(trimmed);
      if (field) current[field.key] = field.value;
    }
  }
  return policy;
}

function parseYamlField(line: string): { key: string; value: unknown } | null {
  const separator = line.indexOf(":");
  if (separator <= 0) return null;
  const key = line.slice(0, separator).trim();
  if (!/^[A-Za-z0-9_-]+$/u.test(key)) return null;
  const value = stripYamlComment(line.slice(separator + 1).trim());
  return { key, value: parseYamlScalar(value) };
}

function parseYamlScalar(value: string): unknown {
  if (!value) return "";
  if (
    (value.startsWith("\"") && value.endsWith("\"")) ||
    (value.startsWith("'") && value.endsWith("'"))
  ) {
    return value.slice(1, -1);
  }
  if (value === "true") return true;
  if (value === "false") return false;
  if (value === "null") return null;
  if (value.startsWith("[") && value.endsWith("]")) {
    try {
      return JSON.parse(value) as unknown;
    } catch {
      return value;
    }
  }
  return value;
}

function stripYamlComment(value: string): string {
  return value.replace(/\s+#.*$/u, "").trim();
}

function indentation(line: string): number {
  return line.length - line.trimStart().length;
}

function optionalDigest(input: unknown, label: string): string | undefined {
  if (input === undefined || input === null || input === "") return undefined;
  return requireDigest(input, label);
}

function isObject(input: unknown): input is Record<string, unknown> {
  return input !== null && typeof input === "object" && !Array.isArray(input);
}

function parseException(input: unknown, label: string): PolicyException {
  const object = requireObject(input, label);
  return {
    rule_id: requireNonEmptyString(object.rule_id, `${label}.rule_id`),
    owner: requireNonEmptyString(object.owner, `${label}.owner`),
    expires_at: requireNonEmptyString(object.expires_at, `${label}.expires_at`),
    reason: requireNonEmptyString(object.reason, `${label}.reason`),
  };
}

function requireObject(input: unknown, label: string): Record<string, unknown> {
  if (input === null || typeof input !== "object" || Array.isArray(input)) {
    throw new Error(`${label} must be a JSON object`);
  }
  return input as Record<string, unknown>;
}

function requireArray(input: unknown, label: string): unknown[] {
  if (!Array.isArray(input)) throw new Error(`${label} must be an array`);
  return input;
}

function requireNonEmptyString(input: unknown, label: string): string {
  if (typeof input !== "string" || !input.trim()) {
    throw new Error(`${label} must be a non-empty string`);
  }
  return input;
}

function requireEnum<T extends string>(
  input: unknown,
  values: readonly T[],
  label: string,
): T {
  if (typeof input !== "string" || !values.includes(input as T)) {
    throw new Error(`${label} must be one of ${values.join(", ")}`);
  }
  return input as T;
}

function requireDigest(input: unknown, label: string): string {
  const value = requireNonEmptyString(input, label);
  if (!/^[a-f0-9]{64}$/u.test(value)) {
    throw new Error(`${label} must be a lowercase SHA-256 digest`);
  }
  return value;
}
