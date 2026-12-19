import {
  CONTEXTDB_SCHEMA_VERSION,
  type PolicyException,
  type Schema,
} from "./schema.js";

export interface PolicyRule {
  id: string;
  enforcement: "required" | "optional";
  digest: string;
}

export interface PolicyBundle {
  schema_version: typeof CONTEXTDB_SCHEMA_VERSION;
  bundle_id: string;
  digest: string;
  rules: PolicyRule[];
  exceptions: PolicyException[];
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
