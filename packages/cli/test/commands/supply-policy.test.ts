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
import {
  gcContextDbCache,
  loadCacheIndex,
} from "../../src/utils/contextdb-cache.js";
import { loadContextState } from "../../src/utils/context-state.js";
import { loadEvidenceFile } from "../../src/utils/evidence.js";

const task = ".bscf/tasks/stores";
const repo = "supply_mall_server";
const frontendRepo = "baisui-supply-ams";
const frontendDocuments = [
  "df7bd22d-1734-46c6-aefe-8ac9fcd42f6f",
  "52e29546-f580-4a8b-be20-983ec48c486c",
  "18038c20-a7bc-4187-848b-a36a18590d56",
  "d4a57bbc-0967-4cd4-8f99-1ee1550e6a12",
  "33d14126-a9f5-4a2e-a91a-2cd37e0d1caf",
  "5b1b5abd-f935-4666-9162-dddaea29fa5e",
  "f86a17e4-9600-45b1-b2f2-83cdc0ba093c",
];
const catalogBase = ".bscf/cache/contextdb/";
function catalogPath(file: string): string {
  return file
    .slice(catalogBase.length)
    .split("/")
    .map(encodeURIComponent)
    .join("/");
}
const check = {
  task,
  command: [JSON.stringify([process.execPath, "--version"])],
};
const originalCwd = process.cwd();
const header = [
  "---",
  "bscf:",
  "  kind: policy",
  "  bundle_id: supply-backend",
  "  rules:",
  "    - id: backend-comments",
  "      enforcement: required",
  "---",
  "# 供应链后端注释规范",
].join("\n");

describe("supply ContextDB lifecycle", () => {
  let root: string;
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "bscf-supply-"));
    process.chdir(root);
    fs.mkdirSync(task, { recursive: true });
    fs.writeFileSync(
      path.join(task, "task.json"),
      JSON.stringify({
        id: "stores",
        repositories: [{ id: "operator", path: repo }],
      }),
    );
    fs.writeFileSync(
      "docs.json",
      JSON.stringify({ guide: "# 普通指南", comments: header }),
    );
    fs.writeFileSync(
      "ctxdb",
      `#!/usr/bin/env node
const fs = require("node:fs");
const {createHash} = require("node:crypto");
const docs = JSON.parse(fs.readFileSync("docs.json", "utf8"));
const args = process.argv.slice(2);
if (!args.includes("--kb-name=gyl-specs")) process.exit(1);
const id = args[3];
if (args[1] === "documents-list") {
  const names = JSON.parse(fs.readFileSync("names.json", "utf8"));
  console.log(JSON.stringify({documents: Object.entries(docs).map(([id, text]) =>
    ({id, name: names[id], content_hash: createHash("sha256").update(text).digest("hex")}))}));
} else if (args[1] === "document-chunks") {
  fs.appendFileSync("downloads", id + "\\n");
  console.log(JSON.stringify({total: 1, chunks: [{index: 0, content: docs[id]}]}));
} else process.exit(2);
`,
      { mode: 0o755 },
    );
    fs.writeFileSync(
      "names.json",
      JSON.stringify({
        guide: "普通指南.md",
        comments: "供应链后端注释规范.md",
      }),
    );
    vi.stubEnv("PATH", root + path.delimiter + process.env.PATH);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    process.chdir(originalCwd);
    fs.rmSync(root, { recursive: true, force: true });
  });

  it("uses frontend specs as required rules and preserves backend-only and mixed scopes", async () => {
    const taskJson = path.join(task, "task.json");
    const select = (...repositories: string[]): void => {
      fs.writeFileSync(
        taskJson,
        JSON.stringify({
          id: "stores",
          repositories: repositories.map((repoPath) => ({
            id: repoPath,
            path: repoPath,
          })),
        }),
      );
    };
    select(frontendRepo);
    await expect(runCheck(check)).rejects.toThrow(/supply-frontend/);
    await expect(syncContext({ task })).rejects.toThrow(
      /required supply frontend document/,
    );
    const docs = {
      comments: header,
      ...Object.fromEntries(
        frontendDocuments.map((id) => [id, "# 前端规范\n核对实际行为。"]),
      ),
    };
    fs.writeFileSync("docs.json", JSON.stringify(docs));
    fs.mkdirSync(frontendRepo);
    execFileSync("git", ["init", "-q", frontendRepo]);
    execFileSync("git", [
      "-C",
      frontendRepo,
      "-c",
      "user.name=Fixture",
      "-c",
      "user.email=test@example.com",
      "commit",
      "--allow-empty",
      "-qm",
      "fixture",
    ]);
    fs.writeFileSync(
      path.join(task, "prd.md"),
      "## Acceptance Criteria\n- AC01 Portal behavior\n",
    );
    fs.writeFileSync(
      "acceptance.json",
      JSON.stringify({
        items: [{ id: "AC01", status: "passed", evidence: "checked" }],
      }),
    );
    const frontend = await syncContext({ task, ensure: true });
    const rules = [
      "frontend-layout",
      "frontend-components",
      "frontend-hooks",
      "frontend-state",
      "frontend-type-safety",
      "frontend-code-quality",
    ];
    expect(frontend.rules).toEqual(rules);
    const { binding } = await runCheck(check);
    expect(runEvaluate({ task }).blocking_rules).toEqual(rules);
    expect(() =>
      recordReview({ task, status: "passed", scope: "full" }),
    ).toThrow(/frontend-layout/);
    const aiResult = "frontend-review.json";
    const results = Object.fromEntries(
      rules.map((id) => [
        id,
        { status: "passed", reason: "Reviewed the bound spec" },
      ]),
    );
    fs.writeFileSync(
      aiResult,
      JSON.stringify({
        binding,
        results: { ...results, "frontend-hooks": { status: "skipped" } },
      }),
    );
    expect(runEvaluate({ task, aiResult }).blocking_rules).toEqual([
      "frontend-hooks",
    ]);
    fs.writeFileSync(aiResult, JSON.stringify({ binding, results }));
    expect(runEvaluate({ task, aiResult }).status).toBe("passed");
    recordReview({ task, status: "passed", scope: "full" });
    expect(runVerify({ task, acceptance: "acceptance.json" }).status).toBe(
      "passed",
    );

    select(repo, frontendRepo);
    const mixed = await syncContext({ task, ensure: true });
    expect(mixed.rules).toEqual(["backend-comments", ...rules]);
    expect(mixed.policy_digest).not.toBe(frontend.policy_digest);
    select(repo);
    expect((await syncContext({ task, ensure: true })).rules).toEqual([
      "backend-comments",
    ]);
  }, 30_000);

  it("binds Markdown, reuses offline pins and only downloads changed or corrupt documents", async () => {
    const first = await syncContext({ task, ensure: true });
    expect(first.rules).toEqual(["backend-comments"]);
    const catalog = ".bscf/cache/contextdb/目录.md";
    const initialEntry = loadCacheIndex(root).documents["gyl-specs/comments"];
    expect(initialEntry.file).toBe(
      `${catalogBase}gyl-specs/供应链后端注释规范--${initialEntry.digest.slice(0, 12)}.md`,
    );
    expect(fs.readFileSync(catalog, "utf8")).toContain(
      `[供应链后端注释规范.md](./${catalogPath(initialEntry.file)})`,
    );
    const receipt = path.join(task, "knowledge-receipts.json");
    const before = fs.readFileSync(receipt, "utf8");
    fs.renameSync("docs.json", "offline");
    await expect(syncContext({ task, ensure: true })).resolves.toMatchObject({
      status: "current",
    });
    expect(fs.readFileSync(receipt, "utf8")).toBe(before);
    fs.renameSync("offline", "docs.json");
    fs.writeFileSync(
      "names.json",
      JSON.stringify({
        guide: "普通指南.md",
        comments: "供应链模型注释规范.md",
      }),
    );
    const renamed = await syncContext({ task });
    expect(renamed.policy_digest).toBe(first.policy_digest);
    expect(loadCacheIndex(root).documents["gyl-specs/comments"]).toEqual({
      ...initialEntry,
      name: "供应链模型注释规范.md",
    });
    expect(fs.readFileSync("downloads", "utf8").trim().split("\n")).toEqual([
      "guide",
      "comments",
    ]);
    expect(fs.readFileSync(catalog, "utf8")).toContain(
      `[供应链模型注释规范.md](./${catalogPath(initialEntry.file)})`,
    );
    fs.writeFileSync(
      "docs.json",
      JSON.stringify({ guide: "# 普通指南", comments: header + "\n更新" }),
    );
    const second = await syncContext({ task });
    expect(second.policy_digest).not.toBe(first.policy_digest);
    const updated = loadCacheIndex(root).documents["gyl-specs/comments"];
    expect(updated.digest).not.toBe(initialEntry.digest);
    expect(updated.file).toBe(
      `${catalogBase}gyl-specs/供应链模型注释规范--${updated.digest.slice(0, 12)}.md`,
    );
    const catalogText = fs.readFileSync(catalog, "utf8");
    expect(catalogText).toContain(
      `[供应链模型注释规范.md](./${catalogPath(updated.file)})`,
    );
    expect(catalogText).toContain(
      `[供应链模型注释规范.md（${initialEntry.digest.slice(0, 12)}）](./${catalogPath(initialEntry.file)})`,
    );
    const sources = JSON.parse(before).receipts[0].sources as {
      cache_file: string;
    }[];
    fs.writeFileSync(sources[0].cache_file, "corrupt");
    await syncContext({ task, ensure: true });
    expect(fs.readFileSync("downloads", "utf8").trim().split("\n")).toEqual([
      "guide",
      "comments",
      "comments",
      "guide",
    ]);
    expect(gcContextDbCache(root).retained).toContain(initialEntry.digest);
    expect(fs.existsSync(initialEntry.file)).toBe(true);
    fs.unlinkSync(receipt);
    expect(gcContextDbCache(root).removed).toContain(initialEntry.digest);
    expect(fs.existsSync(initialEntry.file)).toBe(false);
    expect(fs.existsSync(updated.file)).toBe(true);
  });

  it("rejects missing and duplicate policy before overwriting the last good binding", async () => {
    await expect(runCheck(check)).rejects.toThrow(/supply-backend/);
    await syncContext({ task });
    const contextStatePath = path.join(task, "context-state.json");
    const before = fs.readFileSync(contextStatePath, "utf8");
    fs.writeFileSync("docs.json", JSON.stringify({ guide: "# ordinary" }));
    await expect(syncContext({ task })).rejects.toThrow(/backend-comments/);
    fs.writeFileSync("docs.json", JSON.stringify({ one: header, two: header }));
    await expect(syncContext({ task })).rejects.toThrow(/duplicate rule/);
    expect(fs.readFileSync(contextStatePath, "utf8")).toBe(before);
  });

  it("blocks empty, unknown and failing rules and invalidates edits to an untracked DTO", async () => {
    fs.mkdirSync(repo);
    const git = (...args: string[]): void => {
      execFileSync("git", args, { cwd: repo, stdio: "ignore" });
    };
    git("init", "-q");
    git(
      "-c",
      "user.name=Fixture",
      "-c",
      "user.email=test@example.com",
      "commit",
      "--allow-empty",
      "-qm",
      "fixture",
    );
    const model = path.join(repo, "StoreDTO.java");
    fs.writeFileSync(
      path.join(task, "prd.md"),
      [
        "## 验收标准",
        "| ID | 预期 |",
        "| --- | --- |",
        "| AC01 | 字段 |",
        "- [ ] AC02 方法",
        "## 其他",
        "- AC03 超出任务范围",
      ].join("\n"),
    );
    fs.writeFileSync(model, "class StoreDTO { private Long storeId; }");
    const accept = (...ids: string[]) =>
      fs.writeFileSync(
        "acceptance.json",
        JSON.stringify(
          ids.map((id) => ({ id, status: "passed", evidence: "field review" })),
        ),
      );
    accept("AC01", "AC02");
    const verify = { task, acceptance: "acceptance.json" };
    await syncContext({ task });
    const first = await runCheck(check);
    expect(runEvaluate({ task }).status).toBe("blocked");
    expect(() =>
      recordReview({ task, status: "passed", scope: "incremental" }),
    ).toThrow(/backend-comments/);
    const aiResult = "ai.json";
    const failed = {
      "backend-comments": { status: "failed", findings: ["storeId 缺注释"] },
    };
    fs.writeFileSync(aiResult, JSON.stringify(failed));
    expect(() => runEvaluate({ task, aiResult })).toThrow(/binding/);
    fs.writeFileSync(
      aiResult,
      JSON.stringify({ binding: first.binding, results: failed }),
    );
    expect(runEvaluate({ task, aiResult }).blocking_rules).toEqual([
      "backend-comments",
    ]);
    fs.writeFileSync(
      model,
      "class StoreDTO {\n    /**\n     * 商家网点编号。\n     */\n    private Long storeId;\n}",
    );
    expect(() => runEvaluate({ task, aiResult })).toThrow(/Stale/);
    const second = await runCheck(check);
    const { binding } = await runCheck(check);
    expect(binding?.current_run).not.toEqual(second.binding?.current_run);
    const results = {
      "backend-comments": { status: "passed", reason: "已复核网点编号说明" },
    };
    for (const key of Object.keys(binding!)) {
      fs.writeFileSync(
        aiResult,
        JSON.stringify({ binding: { ...binding, [key]: "stale" }, results }),
      );
      expect(() => runEvaluate({ task, aiResult })).toThrow(/binding/);
    }
    fs.writeFileSync(
      aiResult,
      JSON.stringify({
        binding,
        results: { "backend-comments": { status: "skipped" } },
      }),
    );
    expect(runEvaluate({ task, aiResult }).status).toBe("blocked");
    fs.writeFileSync(aiResult, JSON.stringify({ binding, results }));
    runEvaluate({ task, aiResult });
    recordReview({ task, status: "passed", scope: "full" });
    expect(runVerify(verify).status).toBe("passed");
    accept("AC01", "AC01", "AC99");
    expect(runVerify(verify).errors).toEqual([
      "duplicate acceptance ID: AC01",
      "unknown acceptance ID: AC99",
      "missing acceptance ID: AC02",
    ]);
    accept("AC01", "AC02");
    expect(runVerify(verify).status).toBe("passed");
    runEvaluate({ task, aiResult });
    expect(loadContextState(path.join(task, "context-state.json"))).not.toHaveProperty(
      "verify",
    );
    expect(loadEvidenceFile(task)).toMatchObject({
      review: null,
      verification: null,
      gate: null,
    });
    expect(runVerify(verify).status).toBe("blocked");
    runEvaluate({ task, aiResult });
    recordReview({ task, status: "passed", scope: "full" });
    expect(runVerify(verify).status).toBe("passed");
    fs.appendFileSync(model, "\n// changed\n");
    expect(runVerify(verify).errors).toContain(
      "check evidence is stale, run bscf check again",
    );
    const contextStatePath = path.join(task, "context-state.json");
    const state = JSON.parse(fs.readFileSync(contextStatePath, "utf8"));
    state.policy.rules = {};
    fs.writeFileSync(contextStatePath, JSON.stringify(state));
    expect(runVerify(verify).errors).toContainEqual(
      expect.stringContaining("supply-backend"),
    );
    expect(loadEvidenceFile(task).verification?.status).toBe("blocked");
  }, 30_000);
});
