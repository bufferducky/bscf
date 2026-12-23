import { describe, expect, it } from "vitest";

import {
  mergePolicyBundles,
  parsePolicyDocument,
  policyBundleSchema,
  validatePolicyBundleForUse,
} from "../../src/contextdb/index.js";

const digest = "a".repeat(64);

describe("ContextDB policy bundle", () => {
  it("rejects an empty bundle and a bundle without required rules", () => {
    const empty = policyBundleSchema.parse({
      schema_version: 1,
      bundle_id: "empty",
      digest,
      rules: [],
      exceptions: [],
    });
    expect(() => validatePolicyBundleForUse(empty)).toThrow(/is empty/);

    const optionalOnly = policyBundleSchema.parse({
      schema_version: 1,
      bundle_id: "optional-only",
      digest,
      rules: [{ id: "optional-rule", enforcement: "optional", digest }],
      exceptions: [],
    });
    expect(() => validatePolicyBundleForUse(optionalOnly)).toThrow(
      /has no required rules/,
    );
  });

  it("accepts required and optional rules with an auditable exception", () => {
    const bundle = policyBundleSchema.parse({
      schema_version: 1,
      bundle_id: "team-backend",
      digest,
      rules: [
        { id: "required-rule", enforcement: "required", digest },
        { id: "optional-rule", enforcement: "optional", digest },
      ],
      exceptions: [
        {
          rule_id: "optional-rule",
          owner: "ys",
          expires_at: "2026-12-31T00:00:00Z",
          reason: "fixture",
        },
      ],
    });
    expect(bundle.rules).toHaveLength(2);
    expect(bundle.exceptions[0]?.owner).toBe("ys");
  });

  it("rejects duplicate rule identifiers", () => {
    expect(() =>
      policyBundleSchema.parse({
        schema_version: 1,
        bundle_id: "duplicate",
        digest,
        rules: [
          { id: "same", enforcement: "required", digest },
          { id: "same", enforcement: "optional", digest },
        ],
        exceptions: [],
      }),
    ).toThrow(/duplicate rule id/);
  });

  it("rejects expired or unknown-rule exceptions before policy use", () => {
    const base = {
      schema_version: 1,
      bundle_id: "policy",
      digest,
      rules: [{ id: "required-rule", enforcement: "required", digest }],
    };
    expect(() =>
      validatePolicyBundleForUse(
        policyBundleSchema.parse({
          ...base,
          exceptions: [
            {
              rule_id: "missing-rule",
              owner: "ys",
              expires_at: "2099-12-31T00:00:00Z",
              reason: "fixture",
            },
          ],
        }),
      ),
    ).toThrow(/unknown rule/);
    expect(() =>
      validatePolicyBundleForUse(
        policyBundleSchema.parse({
          ...base,
          exceptions: [
            {
              rule_id: "required-rule",
              owner: "ys",
              expires_at: "2020-01-01T00:00:00Z",
              reason: "fixture",
            },
          ],
        }),
      ),
    ).toThrow(/expired/);
  });

  it("normalizes policy front matter from a Markdown document", () => {
    const bundle = parsePolicyDocument({
      document_digest: "b".repeat(64),
      content: `---
bscf:
  kind: policy
  bundle_id: team-backend
  rules:
    - id: backend-comments
      enforcement: required
    - id: local-style
      enforcement: optional
---

# 供应链后端注释规范

正文规范内容。
`,
    });

    expect(bundle.bundle_id).toBe("team-backend");
    expect(bundle.rules).toEqual([
      expect.objectContaining({ id: "backend-comments", enforcement: "required" }),
      expect.objectContaining({ id: "local-style", enforcement: "optional" }),
    ]);
    expect(bundle.digest).toMatch(/^[a-f0-9]{64}$/u);
    expect(bundle.rules[0]?.digest).toMatch(/^[a-f0-9]{64}$/u);
  });

  it("normalizes policy metadata without requiring a second JSON document", () => {
    const bundle = parsePolicyDocument({
      document_digest: "c".repeat(64),
      content: "# 供应链后端注释规范\n正文规范内容。\n",
      metadata: {
        bscf: {
          kind: "policy",
          bundle_id: "team-backend",
          rules: [{ id: "backend-comments", enforcement: "required" }],
        },
      },
    });

    expect(bundle.bundle_id).toBe("team-backend");
    expect(bundle.rules[0]?.id).toBe("backend-comments");
  });

  it("preserves evaluator metadata from Markdown front matter", () => {
    const bundle = parsePolicyDocument({
      document_digest: "c".repeat(64),
      content: `---
bscf:
  kind: policy
  bundle_id: team-backend
  rules:
    - id: backend-authorization-contract
      enforcement: required
      verifier: plugin
      plugin_id: authorization-tests
      on_unknown: block
---
# 授权契约
`,
    });

    expect(bundle.rules[0]).toMatchObject({
      verifier: "plugin",
      plugin_id: "authorization-tests",
      on_unknown: "block",
    });
  });

  it("keeps ordinary Markdown out of the machine policy path", () => {
    expect(() =>
      parsePolicyDocument({
        document_digest: "d".repeat(64),
        content: "# 供应链后端注释规范\n自然语言规则。\n",
      }),
    ).toThrow(/bscf\.kind: policy/);
  });

  it("merges rules from multiple documents in one bundle", () => {
    const first = parsePolicyDocument({
      document_digest: "e".repeat(64),
      content: `---
bscf:
  kind: policy
  bundle_id: team-backend
  rules:
    - id: backend-comments
      enforcement: required
---
# 注释规范
`,
    });
    const second = parsePolicyDocument({
      document_digest: "f".repeat(64),
      content: `---
bscf:
  kind: policy
  bundle_id: team-backend
  rules:
    - id: backend-layout
      enforcement: required
---
# 目录规范
`,
    });

    const merged = mergePolicyBundles([first, second]);
    expect(merged.bundle_id).toBe("team-backend");
    expect(merged.rules.map((rule) => rule.id)).toEqual([
      "backend-comments",
      "backend-layout",
    ]);
    expect(merged.digest).toMatch(/^[a-f0-9]{64}$/u);
  });

  it("rejects duplicate rules and different bundle identities", () => {
    const first = policyBundleSchema.parse({
      schema_version: 1,
      bundle_id: "team-backend",
      digest,
      rules: [{ id: "same", enforcement: "required", digest }],
      exceptions: [],
    });
    const duplicate = policyBundleSchema.parse({
      schema_version: 1,
      bundle_id: "team-backend",
      digest: "b".repeat(64),
      rules: [{ id: "same", enforcement: "required", digest }],
      exceptions: [],
    });
    const other = policyBundleSchema.parse({
      schema_version: 1,
      bundle_id: "other",
      digest: "c".repeat(64),
      rules: [{ id: "other-rule", enforcement: "required", digest }],
      exceptions: [],
    });
    expect(() => mergePolicyBundles([first, duplicate])).toThrow(/duplicate rule id/);
    expect(() => mergePolicyBundles([first, other])).toThrow(/same bundle_id/);
  });
});
