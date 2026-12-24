import { describe, expect, it } from "vitest";

import {
  evaluatePolicy,
  type EvidencePlugin,
  type EvidenceTest,
  type PolicyBundle,
} from "../../src/contextdb/index.js";

const digest = "a".repeat(64);

function policy(
  rules: PolicyBundle["rules"],
  exceptions: PolicyBundle["exceptions"] = [],
): PolicyBundle {
  return {
    schema_version: 1,
    bundle_id: "team-backend",
    digest,
    rules,
    exceptions,
  };
}

const passedTest: EvidenceTest = {
  name: "unit",
  command: "pnpm test",
  status: "passed",
  duration_ms: 10,
};

const noPlugins: EvidencePlugin[] = [];

describe("ContextDB policy evaluation", () => {
  it("reuses passed check evidence for check rules", () => {
    const result = evaluatePolicy({
      policy: policy([
        {
          id: "tests",
          enforcement: "required",
          digest,
          verifier: "check",
        },
      ]),
      check_status: "passed",
      tests: [passedTest],
      plugins: noPlugins,
      diff_digest: digest,
      check_input_digest: digest,
    });

    expect(result.status).toBe("passed");
    expect(result.records[0]).toMatchObject({
      rule_id: "tests",
      verifier: "check",
      status: "passed",
      policy_digest: digest,
      diff_digest: digest,
      check_input_digest: digest,
    });
  });

  it("blocks required rules that have no enabled verifier", () => {
    const result = evaluatePolicy({
      policy: policy([
        { id: "backend-comments", enforcement: "required", digest },
      ]),
      check_status: "passed",
      tests: [passedTest],
      plugins: noPlugins,
      diff_digest: digest,
      check_input_digest: digest,
    });

    expect(result.status).toBe("blocked");
    expect(result.blocking_rules).toEqual(["backend-comments"]);
    expect(result.records[0]?.status).toBe("unknown");
  });

  it("keeps optional unknown rules as warnings", () => {
    const result = evaluatePolicy({
      policy: policy([
        { id: "tests", enforcement: "required", digest, verifier: "check" },
        { id: "future-rule", enforcement: "optional", digest },
      ]),
      check_status: "passed",
      tests: [passedTest],
      plugins: noPlugins,
      diff_digest: digest,
      check_input_digest: digest,
    });

    expect(result.status).toBe("passed");
    expect(result.warning_rules).toEqual(["future-rule"]);
  });

  it("allows a required unknown rule only when policy explicitly warns", () => {
    const result = evaluatePolicy({
      policy: policy([
        {
          id: "reviewer-confirmation",
          enforcement: "required",
          digest,
          on_unknown: "warn",
        },
      ]),
      check_status: "passed",
      tests: [passedTest],
      plugins: noPlugins,
      diff_digest: digest,
      check_input_digest: digest,
    });

    expect(result.status).toBe("passed");
    expect(result.warning_rules).toEqual(["reviewer-confirmation"]);
    expect(result.records[0]?.on_unknown).toBe("warn");
  });

  it("skips an active exception without making it a warning", () => {
    const result = evaluatePolicy({
      policy: policy(
        [{ id: "backend-comments", enforcement: "required", digest }],
        [
          {
            rule_id: "backend-comments",
            owner: "ys",
            expires_at: "2099-12-31T00:00:00Z",
            reason: "migration window",
          },
        ],
      ),
      check_status: "pending",
      tests: [],
      plugins: noPlugins,
      diff_digest: null,
      check_input_digest: null,
    });

    expect(result.status).toBe("passed");
    expect(result.records[0]).toMatchObject({ status: "skipped" });
    expect(result.warning_rules).toEqual([]);
  });

  it("uses supplied AI results for semantic rules", () => {
    const result = evaluatePolicy({
      policy: policy([
        { id: "backend-comments", enforcement: "required", digest },
      ]),
      check_status: "passed",
      tests: [passedTest],
      plugins: noPlugins,
      diff_digest: digest,
      check_input_digest: digest,
      ai_results: {
        "backend-comments": {
          status: "passed",
          findings: ["method summary is present"],
        },
      },
    });

    expect(result.status).toBe("passed");
    expect(result.records[0]).toMatchObject({
      verifier: "ai",
      status: "passed",
      findings: ["method summary is present"],
    });
  });

  it.each([
    ["passed", "failed", "failed"],
    ["failed", "passed", "failed"],
    ["failed", "failed", "failed"],
    ["passed", "passed", "passed"],
    ["passed", undefined, "unknown"],
    ["passed", "skipped", "unknown"],
    ["skipped", "passed", "unknown"],
    ["failed", "skipped", "failed"],
    ["failed", undefined, "failed"],
    [undefined, "passed", "unknown"],
    [undefined, "failed", "failed"],
    ["passed", "unknown", "unknown"],
    ["failed", "unknown", "failed"],
  ] as const)("combines scanner %s and AI %s into %s", (scanner, ai, expected) => {
    const id = "backend-logging-secrets";
    const summary = evaluatePolicy({
      policy: policy([{ id, enforcement: "required", digest }]),
      check_status: "passed",
      tests: [passedTest],
      plugins: noPlugins,
      diff_digest: digest,
      check_input_digest: digest,
      builtin_results: scanner && {
        [id]: { status: scanner, findings: scanner === "failed" ? ["literal"] : [] },
      },
      ai_results: ai && {
        [id]: { status: ai, findings: ai === "failed" ? ["raw request body"] : [] },
      },
    });
    expect(summary.records[0]?.status).toBe(expected);
    expect(summary.blocking_rules).toEqual(expected === "passed" ? [] : [id]);
    if (scanner === "failed") expect(summary.records[0]?.findings).toContain("literal");
    if (ai === "failed") {
      expect(summary.records[0]?.findings).toContain("raw request body");
      expect(summary.records[0]?.reason).toContain("AI");
    }
  });

  it("requires a trusted registry entry before consuming plugin evidence", () => {
    const plugin: EvidencePlugin = {
      id: "authorization-tests",
      version: "1.0.0",
      digest,
      status: "passed",
      findings: [],
    };
    const base = {
      policy: policy([
        {
          id: "backend-authorization-contract",
          enforcement: "required" as const,
          digest,
          verifier: "plugin" as const,
          plugin_id: "authorization-tests",
        },
      ]),
      check_status: "passed" as const,
      tests: [passedTest],
      plugins: [plugin],
      diff_digest: digest,
      check_input_digest: digest,
    };
    expect(evaluatePolicy(base).status).toBe("blocked");
    expect(
      evaluatePolicy({ ...base, trusted_plugin_ids: ["authorization-tests"] }).status,
    ).toBe("passed");
    expect(
      evaluatePolicy({
        ...base,
        trusted_plugin_ids: ["authorization-tests"],
        trusted_plugin_digests: { "authorization-tests": "b".repeat(64) },
      }).status,
    ).toBe("blocked");
  });

  it("allows unchanged sensitive assignments only with per-finding review", () => {
    const id = "backend-logging-secrets";
    const finding = {
      id: "finding-1",
      path: "Service.java",
      current_line: 2,
      baseline_line: 1,
      classification: "historical" as const,
      exposure_expanded: false,
    };
    const result = evaluatePolicy({
      policy: policy([{ id, enforcement: "required", digest }]),
      check_status: "passed",
      tests: [passedTest],
      plugins: noPlugins,
      diff_digest: digest,
      check_input_digest: digest,
      builtin_results: {
        [id]: {
          status: "failed",
          findings: ["Service.java:2 contains a sensitive value (finding finding-1, historical)"],
          sensitive_findings: [finding],
        },
      },
      ai_results: {
        [id]: {
          status: "passed",
          reason: "Compared the assignment with the task baseline and checked exposure paths.",
          sensitive_reviews: [
            {
              finding_id: "finding-1",
              exposure_expanded: false,
              reason: "The assignment is unchanged and no new exposure path was added.",
            },
          ],
        },
      },
    });

    expect(result.status).toBe("passed");
    expect(result.records[0]?.status).toBe("passed");
  });
});
