import { describe, expect, it } from "vitest";

import {
  policyBundleSchema,
  validatePolicyBundleForUse,
} from "../../src/contextdb/index.js";

const digest = "a".repeat(64);

describe("ContextDB policy bundle", () => {
  it("accepts required and optional rules with an auditable exception", () => {
    const bundle = policyBundleSchema.parse({
      schema_version: 1,
      bundle_id: "supply-backend",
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
});
