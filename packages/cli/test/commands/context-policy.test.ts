import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runCheck } from "../../src/commands/check.js";
import { syncContext } from "../../src/commands/context.js";
import { runEvaluate } from "../../src/commands/evaluate.js";
import { recordReview } from "../../src/commands/review.js";
import { runVerify } from "../../src/commands/verify.js";
import { loadContextState } from "../../src/utils/context-state.js";

const originalCwd = process.cwd();

function policyDocument(bundle: string, rule: string): string {
  return [
    "---",
    "bscf:",
    "  kind: policy",
    `  bundle_id: ${bundle}`,
    "  rules:",
    `    - id: ${rule}`,
    "      enforcement: required",
    "      verifier: ai",
    "---",
    `# ${rule}`,
    "Review the changed behavior.",
  ].join("\n");
}

describe("generic ContextDB policy binding", () => {
  let root: string;
  let task: string;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "bscf-context-policy-"));
    process.chdir(root);
    execFileSync("git", ["init", "-q"]);
    execFileSync("git", ["config", "user.email", "test@example.com"]);
    execFileSync("git", ["config", "user.name", "BSCF tests"]);
    fs.mkdirSync(path.join(root, ".bscf", "tasks", "policy"), { recursive: true });
    task = ".bscf/tasks/policy";
    fs.writeFileSync(
      path.join(root, task, "task.json"),
      JSON.stringify({ id: "policy-task", status: "in_progress" }),
    );
    fs.writeFileSync(path.join(root, task, "prd.md"), "## Acceptance Criteria\n- AC01 policy\n");
    fs.writeFileSync(path.join(root, "code.txt"), "base\n");
    fs.writeFileSync(
      path.join(root, ".bscf", "config.yaml"),
      "contextdb:\n  knowledge_base: team-specs\n",
    );
    fs.writeFileSync(
      path.join(root, "ctxdb"),
      `#!/usr/bin/env node
const fs = require("node:fs");
const {createHash} = require("node:crypto");
const docs = JSON.parse(fs.readFileSync("docs.json", "utf8"));
const args = process.argv.slice(2);
if (!args.includes("--kb-name=team-specs")) process.exit(1);
if (args[1] === "documents-list") {
  console.log(JSON.stringify({documents: Object.entries(docs).map(([id, text]) => ({id, name: id + ".md", content_hash: createHash("sha256").update(text).digest("hex")}))}));
} else if (args[1] === "document-chunks") {
  console.log(JSON.stringify({total: 1, chunks: [{index: 0, content: docs[args[3]]}]}));
} else process.exit(2);
`,
      { mode: 0o755 },
    );
    vi.stubEnv("PATH", root + path.delimiter + process.env.PATH);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    process.chdir(originalCwd);
    fs.rmSync(root, { recursive: true, force: true });
  });

  it("selects the unique bundle from a complete remote sync and reuses the local cache", async () => {
    fs.writeFileSync(
      path.join(root, "docs.json"),
      JSON.stringify({ guide: "# ordinary guide", policy: policyDocument("team-backend", "backend-comments") }),
    );
    const first = await syncContext({ task });
    expect(first.rules).toEqual(["backend-comments"]);
    expect(loadContextState(path.join(root, task, "context-state.json"))).toMatchObject({
      policy: { binding: { knowledge_base: "team-specs", policy_bundle: "team-backend" } },
    });
    fs.renameSync(path.join(root, "docs.json"), path.join(root, "offline"));
    await expect(syncContext({ task, ensure: true })).resolves.toMatchObject({
      status: "current",
      policy_digest: first.policy_digest,
    });
  });

  it("requires an explicit bundle when a knowledge base contains multiple bundles", async () => {
    fs.writeFileSync(
      path.join(root, "docs.json"),
      JSON.stringify({
        one: policyDocument("team-backend", "backend-comments"),
        two: policyDocument("team-frontend", "frontend-layout"),
      }),
    );
    await expect(syncContext({ task })).rejects.toThrow(/Multiple ContextDB policy bundles/);
    fs.writeFileSync(
      path.join(root, ".bscf", "config.yaml"),
      "contextdb:\n  knowledge_base: team-specs\n  policy_bundle: team-backend\n",
    );
    await expect(syncContext({ task })).resolves.toMatchObject({
      rules: ["backend-comments"],
    });
  });

  it("uses the same binding for check, evaluate, review, and verify", async () => {
    fs.writeFileSync(
      path.join(root, "docs.json"),
      JSON.stringify({ policy: policyDocument("team-backend", "backend-comments") }),
    );
    fs.writeFileSync(path.join(root, "acceptance.json"), JSON.stringify({ items: [{ id: "AC01", status: "passed", evidence: "policy" }] }));
    await syncContext({ task });
    execFileSync("git", ["add", "."]);
    execFileSync("git", ["commit", "-qm", "fixture"]);
    const checked = await runCheck({
      task,
      command: [JSON.stringify([process.execPath, "-e", "process.exit(0)"])],
    });
    expect(checked.binding).toMatchObject({
      knowledge_base: "team-specs",
      policy_bundle: "team-backend",
    });
    const aiResult = path.join(os.tmpdir(), `bscf-context-policy-ai-${Date.now()}.json`);
    fs.writeFileSync(
      aiResult,
      JSON.stringify({
        binding: checked.binding,
        results: { "backend-comments": { status: "passed", reason: "Reviewed the changed behavior" } },
      }),
    );
    try {
      expect(runEvaluate({ task, aiResult }).status).toBe("passed");
      expect(recordReview({ task, status: "passed", scope: "full" }).status).toBe("passed");
      expect(runVerify({ task, acceptance: "acceptance.json" }).status).toBe("passed");
    } finally {
      fs.rmSync(aiResult, { force: true });
    }
  });
});
