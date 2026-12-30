import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { onTestFinished, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runCheck } from "../../src/commands/check.js";
import { syncContext } from "../../src/commands/context.js";
import { runEvaluate } from "../../src/commands/evaluate.js";
import { runVerify } from "../../src/commands/verify.js";
import {
  loadContextState,
  loadPins,
  writePins,
} from "../../src/utils/context-state.js";
import {
  cacheDocument,
  loadCacheIndex,
  readCachedDocument,
  writeCacheIndex,
} from "../../src/utils/contextdb-cache.js";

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
if (process.env.BSCF_TEST_CTXDB_FAIL === "1") process.exit(1);
const docs = JSON.parse(fs.readFileSync("docs.json", "utf8"));
const pending = process.env.BSCF_TEST_PENDING_DRAFT;
const args = process.argv.slice(2);
if (!args.includes("--kb-name=team-specs")) process.exit(1);
if (args[1] === "documents-list") {
  console.log(JSON.stringify({documents: Object.entries(docs).map(([id, text]) => ({id, name: id + ".md", ingest_status: id === pending ? "pending_review" : "succeeded", content_hash: createHash("sha256").update(text).digest("hex")}))}));
} else if (args[1] === "document-chunks") {
  if (args[3] === pending) process.exit(3);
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

  it("checks remote versions, migrates old paths and keeps only the latest title", async () => {
    const policy = policyDocument("team-backend", "backend-comments");
    fs.writeFileSync("docs.json", JSON.stringify({ policy, guide: "# first" }));
    await syncContext({ task });
    const index = loadCacheIndex(root);
    const active = index.documents["team-specs/policy"];
    const old = index.documents["team-specs/guide"];
    const original = path.join(root, active.file);
    const dated = active.file.replace(".md", "--" + active.digest.slice(0, 12) + ".md");
    fs.renameSync(original, dated);
    active.file = dated;
    const historical = { ...old, file: old.file.replace(".md", "--" + old.digest.slice(0, 12) + ".md") };
    fs.copyFileSync(old.file, historical.file);
    index.history = { [historical.file]: historical };
    writeCacheIndex(root, index);
    const receipt = path.join(task, "knowledge-receipts.json");
    const first = fs.readFileSync(receipt, "utf8");
    await syncContext({ task, ensure: true });
    expect(fs.readFileSync(receipt, "utf8")).toBe(first);
    expect(fs.existsSync(dated)).toBe(false);
    expect(fs.existsSync(historical.file)).toBe(false);
    expect(fs.readFileSync(original, "utf8")).toBe(policy);
    expect(loadCacheIndex(root).history).toBeUndefined();
    fs.writeFileSync("docs.json", JSON.stringify({ policy: policy + " changed" }));
    const result = await syncContext({ task, ensure: true });
    expect(result.receipts_after).toBe(2);
    expect(fs.readFileSync(original, "utf8")).toBe(policy + " changed");
    expect(fs.existsSync(old.file)).toBe(false);
    expect(fs.readdirSync(path.dirname(original))).toEqual(["policy.md"]);
  });

  it("serializes simultaneous syncs, deduplicates receipts and rolls back a failed publish", async () => {
    const policy = policyDocument("team-backend", "backend-comments");
    fs.writeFileSync("docs.json", JSON.stringify({ policy, guide: "# first" }));
    await Promise.all([syncContext({ task }), syncContext({ task, ensure: true })]);
    const receipt = fs.readFileSync(path.join(task, "knowledge-receipts.json"), "utf8");
    expect(JSON.parse(receipt).receipts).toHaveLength(1);
    const previous = loadCacheIndex(root);
    const doc = previous.documents["team-specs/policy"];
    const guide = previous.documents["team-specs/guide"];
    fs.writeFileSync("docs.json", JSON.stringify({ policy: policy + " revised", guide: "# second" }));
    const rename = fs.renameSync;
    const fail = vi.spyOn(fs, "renameSync").mockImplementation((src, dest) => {
      if (String(dest).endsWith("pins.json")) throw new Error("simulated pin failure");
      rename(src, dest);
    });
    try {
      await expect(syncContext({ task })).rejects.toThrow("simulated pin failure");
    } finally {
      fail.mockRestore();
    }
    expect(loadCacheIndex(root)).toEqual(previous);
    expect(readCachedDocument(root, doc)).toBeTruthy();
    expect(readCachedDocument(root, guide)).toBeTruthy();
    expect(fs.readFileSync(path.join(task, "knowledge-receipts.json"), "utf8")).toBe(receipt);
    await expect(syncContext({ task })).resolves.toMatchObject({ receipts_after: 2 });
  });

  it("rechecks online at verify and invalidates only the applicable policy", async () => {
    const backend = policyDocument("team-backend", "backend-comments");
    const web = policyDocument("team-frontend", "web-layout");
    fs.appendFileSync(".bscf/config.yaml", "  policy_bundle: team-backend\n");
    fs.writeFileSync(".gitignore", "docs.json\nreview.json\n");
    fs.writeFileSync("docs.json", JSON.stringify({ backend, web }));
    fs.writeFileSync("acceptance.json", JSON.stringify({ items: [{ id: "AC01", status: "passed", evidence: "review" }] }));
    await syncContext({ task });
    execFileSync("git", ["add", "."]);
    execFileSync("git", ["commit", "-qm", "fixture"]);
    const check = await runCheck({task, command: [JSON.stringify([process.execPath, "-e", "process.exit(0)"])]});
    fs.writeFileSync("review.json", JSON.stringify({
      binding: check.binding,
      results: { "backend-comments": { status: "passed", reason: "checked changes" } },
    }));
    expect(runEvaluate({task, aiResult:"review.json"}).status).toBe("passed");
    fs.writeFileSync("docs.json", JSON.stringify({ web: web + " update", backend }));
    const options = {task,acceptance:"acceptance.json"};
    const allowed = await runVerify(options);
    expect(allowed.errors).toEqual([]);
    expect(allowed.status).toBe("passed");
    expect(fs.readFileSync(".bscf/cache/contextdb/team-specs/web.md", "utf8")).toBe(web + " update");
    fs.writeFileSync("docs.json", JSON.stringify({ backend: backend + " update", web }));
    const changed = await runVerify(options);
    expect(changed.status).toBe("blocked");
    expect(changed.errors.join(" ")).toContain("policy changed");
  });

  it("excludes new review drafts and preserves the cache if a known document loses its published status", async () => {
    fs.writeFileSync("docs.json", JSON.stringify({
      backend: policyDocument("team-backend", "backend-comments"),
      draft: policyDocument("team-backend", "unapproved-rule"),
    }));
    vi.stubEnv("BSCF_TEST_PENDING_DRAFT", "draft");
    await expect(syncContext({task})).resolves.toMatchObject({rules: ["backend-comments"]});
    const previous = loadCacheIndex(root);
    expect(Object.keys(previous.documents)).toEqual(["team-specs/backend"]);
    vi.stubEnv("BSCF_TEST_PENDING_DRAFT", "backend");
    await expect(syncContext({task})).rejects.toThrow("ContextDB document is not ready: backend");
    expect(loadCacheIndex(root)).toEqual(previous);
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

  it("selects task repositories and invalidates cached rules on cross-stack edits", async () => {
    fs.writeFileSync(path.join(root, ".bscf", "config.yaml"), [
      "contextdb:", "  knowledge_base: team-specs", "  policy_bundle: team-backend",
      "policy_routes:", "  web: team-frontend", "  api: team-backend",
    ].join("\n"));
    fs.writeFileSync("docs.json", JSON.stringify({
      api: policyDocument("team-backend", "backend-comments"),
      web: policyDocument("team-frontend", "frontend-layout"),
    }));
    fs.mkdirSync("api");
    execFileSync("git", ["init", "-q", "api"]);
    fs.writeFileSync(path.join(task, "task.json"), JSON.stringify({
      id: "policy-task", repositories: [{ id: "web", path: "./web" }],
    }));
    expect((await syncContext({ task })).rules).toEqual(["frontend-layout"]);
    fs.writeFileSync("api/change.txt", "new");
    const mixed = await syncContext({ task, ensure: true });
    expect(mixed.rules).toEqual(["backend-comments", "frontend-layout"]);
    expect((await syncContext({ task, ensure: true })).status).toBe("current");
    fs.unlinkSync("api/change.txt");
    expect((await syncContext({ task, ensure: true })).rules).toEqual(["frontend-layout"]);
  });

  it("blocks incomplete cross-stack reviews and accepts both sets of evidence", async () => {
    fs.writeFileSync(".bscf/config.yaml", [
      "contextdb:", "  knowledge_base: team-specs", "  policy_bundle: team-backend",
      "policy_routes:", "  web: team-frontend", "  api: team-backend",
    ].join("\n"));
    fs.writeFileSync("docs.json", JSON.stringify({
      api: policyDocument("team-backend", "backend-comments"),
      web: policyDocument("team-frontend", "frontend-layout"),
    }));
    fs.writeFileSync("acceptance.json", JSON.stringify({
      items: [{ id: "AC01", status: "passed", evidence: "policy" }],
    }));
    fs.writeFileSync(path.join(task, "task.json"), JSON.stringify({
      id: "policy-task", package: "web", status: "in_progress",
      repositories: [{ id: "api", path: "." }],
    }));
    await syncContext({ task });
    execFileSync("git", ["add", "."]);
    execFileSync("git", ["commit", "-qm", "fixture"]);
    const checked = await runCheck({
      task,
      command: [JSON.stringify([process.execPath, "-e", "process.exit(0)"])],
    });
    expect(checked.binding?.policy_bundle).toBe("team-backend+team-frontend");
    const aiResult = path.join(os.tmpdir(), path.basename(root) + "-results.json");
    onTestFinished(() => fs.rmSync(aiResult, { force: true }));
    const passed = { status: "passed", reason: "Reviewed the changed behavior" };
    const results: Record<string, typeof passed> = { "backend-comments": passed };
    fs.writeFileSync(aiResult, JSON.stringify({ binding: checked.binding, results }));
    expect(runEvaluate({ task, aiResult }).status).not.toBe("passed");
    expect((await runVerify({ task, acceptance: "acceptance.json" })).status).toBe("blocked");
    results["frontend-layout"] = passed;
    fs.writeFileSync(aiResult, JSON.stringify({ binding: checked.binding, results }));
    expect(runEvaluate({ task, aiResult }).status).toBe("passed");
    expect((await runVerify({ task, acceptance: "acceptance.json" })).status).toBe("passed");
  });

  it("uses the same binding for check, evaluate, and verify", async () => {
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
      expect((await runVerify({ task, acceptance: "acceptance.json" })).status).toBe("passed");
    } finally {
      fs.rmSync(aiResult, { force: true });
    }
  });

  it("blocks an enabled project when the ContextDB binding is removed", async () => {
    fs.writeFileSync(
      path.join(root, "docs.json"),
      JSON.stringify({ policy: policyDocument("team-backend", "backend-comments") }),
    );
    fs.writeFileSync(
      path.join(root, "acceptance.json"),
      JSON.stringify({ items: [{ id: "AC01", status: "passed", evidence: "policy" }] }),
    );
    await syncContext({ task });
    execFileSync("git", ["add", "."]);
    execFileSync("git", ["commit", "-qm", "fixture"]);
    await runCheck({
      task,
      command: [JSON.stringify([process.execPath, "-e", "process.exit(0)"])],
    });

    fs.writeFileSync(path.join(root, ".bscf", "config.yaml"), "contextdb:\n");
    const result = await runVerify({ task, acceptance: "acceptance.json" });

    expect(result.status).toBe("blocked");
    expect(result.errors).toContain(
      "ContextDB policy binding is required for an enabled project",
    );
    expect(result.contextdb.binding).toBe("missing");
  });

  it("keeps a complete cache for offline work and blocks delivery without a version check", async () => {
    fs.writeFileSync(
      path.join(root, "docs.json"),
      JSON.stringify({ policy: policyDocument("team-backend", "backend-comments") }),
    );
    fs.writeFileSync(
      path.join(root, "acceptance.json"),
      JSON.stringify({ items: [{ id: "AC01", status: "passed", evidence: "policy" }] }),
    );
    await syncContext({ task });

    const extra = cacheDocument(root, {
      kb_id: "team-specs",
      doc_id: "unrelated",
      value: { text: "unrelated cache entry" },
      required: false,
    });
    const cacheIndex = loadCacheIndex(root);
    cacheIndex.documents["team-specs/unrelated"] = extra;
    writeCacheIndex(root, cacheIndex);
    const pinsPath = path.join(root, task, "knowledge-cache", "pins.json");
    const pins = loadPins(pinsPath);
    if (!pins) throw new Error("expected cache pins");
    pins.pins["team-specs/unrelated"] = {
      kb_id: "team-specs",
      doc_id: "unrelated",
      digest: "f".repeat(64),
      required: false,
      snapshot_id: null,
    };
    writePins(pinsPath, pins);

    execFileSync("git", ["add", "."]);
    execFileSync("git", ["commit", "-qm", "fixture"]);
    const checked = await runCheck({
      task,
      command: [JSON.stringify([process.execPath, "-e", "process.exit(0)"])],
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
      vi.stubEnv("BSCF_TEST_CTXDB_FAIL", "1");

      const result = await runVerify({ task, acceptance: "acceptance.json" });

      expect(result.status).toBe("blocked");
      expect(result.errors.join(" ")).toContain("Cannot verify the latest ContextDB policy");
      expect(result.contextdb.offline_reuse).toBe(true);
      expect(loadContextState(path.join(root, task, "context-state.json"))).toMatchObject({
        offline: { cache_only: true },
      });
      expect(JSON.parse(fs.readFileSync(path.join(root, task, "evidence.json"), "utf8"))).toMatchObject({
        verification: {
          contextdb: {
            cache_status: "complete",
            sync: "failed",
            offline_reuse: true,
          },
        },
      });

      const policyCache = loadCacheIndex(root).documents["team-specs/policy"];
      if (!policyCache) throw new Error("expected policy cache");
      fs.rmSync(path.join(root, policyCache.file), { force: true });
      const blocked = await runVerify({ task, acceptance: "acceptance.json" });
      expect(blocked.status).toBe("blocked");
      expect(blocked.contextdb.offline_reuse).toBe(false);
      expect(blocked.errors).toContain("ContextDB cache is missing");
    } finally {
      fs.rmSync(aiResult, { force: true });
    }
  });
});
