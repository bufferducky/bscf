import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { afterEach, describe, expect, it } from "vitest";
import { parseCommands, runCheck } from "../../src/commands/check.js";
import { runEvaluate } from "../../src/commands/evaluate.js";
import { syncContext } from "../../src/commands/context.js";
import { recordReview } from "../../src/commands/review.js";
import { runVerify } from "../../src/commands/verify.js";
import { loadContextState } from "../../src/utils/context-state.js";
import { loadEvidenceFile } from "../../src/utils/evidence.js";

describe("P3 check, review, and verify chain", () => {
  let root: string;
  const originalCwd = process.cwd();

  afterEach(() => {
    process.chdir(originalCwd);
    if (root) fs.rmSync(root, { recursive: true, force: true });
  });

  it("parses one or more repeated command options as argv arrays", () => {
    expect(
      parseCommands([
        JSON.stringify([process.execPath, "-e", "process.exit(0)"]),
        JSON.stringify([process.execPath, "-e", "process.exit(0)"]),
      ]),
    ).toHaveLength(2);
  });

  it("records plugin WARN findings and blocks plugin ERROR findings", async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "bscf-plugin-results-"));
    process.chdir(root);
    execFileSync("git", ["init", "-q"]);
    execFileSync("git", ["config", "user.email", "test@example.com"]);
    execFileSync("git", ["config", "user.name", "BSCF tests"]);
    const task = ".bscf/tasks/12-19-plugin-results";
    const taskPath = path.join(root, task);
    fs.mkdirSync(taskPath, { recursive: true });
    fs.writeFileSync(
      path.join(taskPath, "task.json"),
      JSON.stringify({ id: "plugin-task", status: "in_progress" }),
    );
    fs.writeFileSync(path.join(taskPath, "prd.md"), "# Plugin results\n");
    fs.writeFileSync(path.join(root, "code.txt"), "base\n");
    execFileSync("git", ["add", "."]);
    execFileSync("git", ["commit", "-qm", "fixture"]);

    const warn = JSON.stringify({
      id: "warn-plugin",
      executable: process.execPath,
      args: [
        "-e",
        "console.log(JSON.stringify({status:'WARN',findings:['review this']}))",
      ],
    });
    const warned = await runCheck({ task, plugin: [warn] });
    expect(warned.status).toBe("passed");
    const warningEvidence = JSON.parse(
      fs.readFileSync(path.join(taskPath, "evidence.json"), "utf8"),
    ) as { warnings: { status: string; reason: string | null }[] };
    expect(warningEvidence.warnings).toEqual([
      { id: "plugin:warn-plugin", status: "open", reason: "review this" },
    ]);

    const error = JSON.stringify({
      id: "error-plugin",
      executable: process.execPath,
      args: [
        "-e",
        "console.log(JSON.stringify({status:'ERROR',findings:['stop build']}))",
      ],
    });
    const blocked = await runCheck({ task, plugin: [error] });
    expect(blocked.status).toBe("blocked");
  });

  it("runs checks once, records review, verifies acceptance, and invalidates on code changes", async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "bscf-p3-"));
    process.chdir(root);
    execFileSync("git", ["init", "-q"]);
    execFileSync("git", ["config", "user.email", "test@example.com"]);
    execFileSync("git", ["config", "user.name", "BSCF tests"]);
    const task = ".bscf/tasks/12-19-p3";
    const taskPath = path.join(root, task);
    fs.mkdirSync(taskPath, { recursive: true });
    fs.writeFileSync(path.join(taskPath, "task.json"), JSON.stringify({ id: "p3-task", status: "in_progress" }));
    fs.writeFileSync(path.join(taskPath, "prd.md"), "# P3\n");
    fs.writeFileSync(path.join(root, "code.txt"), "base\n");
    const acceptance = path.join(root, "acceptance.json");
    fs.writeFileSync(acceptance, JSON.stringify({ items: [{ id: "R1", status: "passed", evidence: "check run" }] }));
    execFileSync("git", ["add", "."]);
    execFileSync("git", ["commit", "-qm", "fixture"]);

    const contextStatePath = path.join(taskPath, "context-state.json");
    const check = {
      task,
      command: [JSON.stringify([process.execPath, "-e", "process.exit(0)"])],
    };
    const review = { task, status: "passed", scope: "full" } as const;
    const verify = { task, acceptance };
    const checked = await runCheck(check);
    expect(checked.status).toBe("passed");
    expect(loadContextState(contextStatePath)).not.toHaveProperty("verify");
    expect(recordReview(review).status).toBe("passed");
    expect(runVerify(verify)).toMatchObject({
      status: "passed",
      input_digest: checked.input_digest,
    });
    expect(loadContextState(contextStatePath)).toMatchObject({ phase: "verify" });
    expect(loadContextState(contextStatePath)).not.toHaveProperty("verify");
    expect(runVerify(verify)).toMatchObject({
      status: "passed",
      input_digest: checked.input_digest,
    });

    recordReview(review);
    expect(loadContextState(contextStatePath)).not.toHaveProperty("verify");
    expect(loadEvidenceFile(taskPath).verification).toBeNull();
    expect(runVerify(verify).status).toBe("passed");

    fs.appendFileSync(path.join(root, "code.txt"), "changed\n");
    expect(runVerify(verify).status).toBe("blocked");
    expect(loadContextState(contextStatePath)).not.toHaveProperty("verify");
    expect(loadEvidenceFile(taskPath).verification?.status).toBe("blocked");

    expect((await runCheck(check)).status).toBe("passed");
    expect(loadContextState(contextStatePath)).toMatchObject({ phase: "implementation" });
    expect(loadContextState(contextStatePath)).not.toHaveProperty("verify");
    expect(loadEvidenceFile(taskPath).verification).toBeNull();
  });

  it("does not run a review command when check evidence is missing", () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "bscf-p3-missing-"));
    process.chdir(root);
    const task = ".bscf/tasks/12-19-p3";
    const taskPath = path.join(root, task);
    fs.mkdirSync(taskPath, { recursive: true });
    fs.writeFileSync(path.join(taskPath, "task.json"), JSON.stringify({ id: "p3-task" }));
    fs.writeFileSync(path.join(taskPath, "prd.md"), "# P3\n");
    expect(() => recordReview({ task, status: "passed" })).toThrow(/evidence/);
  });

  it("evaluates policy rules from existing check evidence without rerunning checks", async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "bscf-evaluate-"));
    process.chdir(root);
    execFileSync("git", ["init", "-q"]);
    execFileSync("git", ["config", "user.email", "test@example.com"]);
    execFileSync("git", ["config", "user.name", "BSCF tests"]);
    const task = ".bscf/tasks/12-19-evaluate";
    const taskPath = path.join(root, task);
    fs.mkdirSync(taskPath, { recursive: true });
    fs.writeFileSync(path.join(taskPath, "task.json"), JSON.stringify({ id: "evaluate-task" }));
    fs.writeFileSync(path.join(taskPath, "prd.md"), "# Evaluation\n");
    fs.writeFileSync(path.join(root, "code.txt"), "base\n");
    const policy = path.join(root, "policy.json");
    const digest = "a".repeat(64);
    fs.writeFileSync(
      policy,
      JSON.stringify({
        schema_version: 1,
        bundle_id: "supply-backend",
        digest,
        rules: [
          { id: "tests", enforcement: "required", digest, verifier: "check" },
          { id: "backend-comments", enforcement: "required", digest },
        ],
        exceptions: [],
      }),
    );
    execFileSync("git", ["add", "."]);
    execFileSync("git", ["commit", "-qm", "fixture"]);

    await runCheck({
      task,
      command: [JSON.stringify([process.execPath, "-e", "process.exit(0)"])],
    });
    const evaluated = runEvaluate({ task, policy });
    expect(evaluated.status).toBe("blocked");
    expect(evaluated.records.map((record) => [record.rule_id, record.status])).toEqual([
      ["tests", "passed"],
      ["backend-comments", "unknown"],
    ]);
    const evidence = JSON.parse(
      fs.readFileSync(path.join(taskPath, "evidence.json"), "utf8"),
    ) as { status: string; evaluation_status: string; evaluations: unknown[] };
    expect(evidence.status).toBe("passed");
    expect(evidence.evaluation_status).toBe("blocked");
    expect(evidence.evaluations).toHaveLength(2);
  });

  it("lets verify consume passed unified policy evaluations", async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "bscf-evaluate-gate-"));
    process.chdir(root);
    execFileSync("git", ["init", "-q"]);
    execFileSync("git", ["config", "user.email", "test@example.com"]);
    execFileSync("git", ["config", "user.name", "BSCF tests"]);
    const task = ".bscf/tasks/12-19-evaluate-gate";
    const taskPath = path.join(root, task);
    fs.mkdirSync(taskPath, { recursive: true });
    fs.writeFileSync(path.join(taskPath, "task.json"), JSON.stringify({ id: "evaluate-gate-task" }));
    fs.writeFileSync(path.join(taskPath, "prd.md"), "# Evaluation gate\n");
    fs.writeFileSync(path.join(root, "code.txt"), "base\n");
    const acceptance = path.join(root, "acceptance.json");
    fs.writeFileSync(acceptance, JSON.stringify({ items: [{ id: "R1", status: "passed", evidence: "evaluation" }] }));
    const manifest = path.join(root, "manifest.json");
    fs.writeFileSync(
      manifest,
      JSON.stringify({
        documents: [],
        policy: {
          schema_version: 1,
          bundle_id: "supply-backend",
          digest: "b".repeat(64),
          rules: [{ id: "backend-comments", enforcement: "required", digest: "c".repeat(64) }],
          exceptions: [],
        },
      }),
    );
    execFileSync("git", ["add", "."]);
    execFileSync("git", ["commit", "-qm", "fixture"]);

    await syncContext({ task, manifest });
    await runCheck({
      task,
      command: [JSON.stringify([process.execPath, "-e", "process.exit(0)"])],
    });
    expect(recordReview({ task, status: "passed", scope: "full" }).status).toBe("passed");
    expect(runEvaluate({ task }).status).toBe("blocked");
    expect(runVerify({ task, acceptance }).status).toBe("blocked");

    const aiResult = path.join(os.tmpdir(), `bscf-ai-result-${Date.now()}.json`);
    fs.writeFileSync(aiResult, JSON.stringify({ "backend-comments": { status: "passed" } }));
    const verifiedAfterPolicy = (() => {
      try {
        expect(runEvaluate({ task, aiResult }).status).toBe("passed");
        return runVerify({ task, acceptance });
      } finally {
        fs.rmSync(aiResult, { force: true });
      }
    })();
    expect(verifiedAfterPolicy.status).toBe("passed");
  });
});

