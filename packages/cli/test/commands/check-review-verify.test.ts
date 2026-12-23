import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { afterEach, describe, expect, it } from "vitest";
import { parseCommands, runCheck } from "../../src/commands/check.js";
import { runEvaluate } from "../../src/commands/evaluate.js";
import { syncContext } from "../../src/commands/context.js";
import { runVerify } from "../../src/commands/verify.js";
import { loadContextState } from "../../src/utils/context-state.js";
import { loadEvidenceFile } from "../../src/utils/evidence.js";

describe("check repository scope", () => {
  const originalCwd = process.cwd();
  const task = ".bscf/tasks/repository-scope";
  const command = [JSON.stringify([process.execPath, "-e", "process.exit(0)"])];
  let root: string;
  let taskDir: string;

  function git(repo: string, ...args: string[]): string {
    return execFileSync("git", args, { cwd: repo, encoding: "utf8" }).trim();
  }

  function writeTask(overrides: Record<string, unknown> = {}): void {
    fs.writeFileSync(path.join(taskDir, "task.json"), JSON.stringify({
      id: "repository-scope",
      status: "in_progress",
      ...overrides,
    }));
  }

  function createRepo(name: string): string {
    const repo = path.join(root, name);
    fs.mkdirSync(repo, { recursive: true });
    git(repo, "init", "-q");
    git(repo, "config", "user.name", "BSCF tests");
    git(repo, "config", "user.email", "test@example.com");
    fs.writeFileSync(path.join(repo, "pom.xml"), "<project/>\n");
    git(repo, "add", "pom.xml");
    git(repo, "commit", "-qm", "Fixture");
    return repo;
  }

  function setupWorkspace(): void {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "bscf-check-scope-")));
    taskDir = path.join(root, task);
    fs.mkdirSync(taskDir, { recursive: true });
    writeTask();
    fs.writeFileSync(path.join(taskDir, "prd.md"), "# Repository scope\n");
    process.chdir(root);
  }

  afterEach(() => {
    process.chdir(originalCwd);
    fs.rmSync(root, { recursive: true, force: true });
  });

  it("checks only changed development repositories and retains the same scope and bases after a commit", async () => {
    setupWorkspace();
    const operator = createRepo("operator");
    const merchant = createRepo("merchant");
    const knowledge = createRepo("knowledge");
    const knowledgeSite = createRepo("knowledge_base/site");
    createRepo("clean");
    fs.writeFileSync(path.join(root, ".bscf", "config.yaml"), "repositories:\n  operator:\n  merchant:\n  knowledge:\n    role: knowledge\n  knowledge-site:\n    path: knowledge_base/site\n    type: backend\n  clean:\n");
    fs.writeFileSync(path.join(merchant, "Query.sql"), "select 1;\n");
    fs.writeFileSync(path.join(knowledge, "guide.md"), "Changed notes\n");
    fs.writeFileSync(path.join(knowledgeSite, "guide.md"), "Changed notes with a build manifest\n");
    fs.appendFileSync(path.join(operator, "pom.xml"), "\n");
    git(operator, "add", "pom.xml");
    const checked = await runCheck({ task, command, json: true });
    expect(checked.repositories.map(({ id }) => id)).toEqual(["operator", "merchant"]);
    expect(checked.tests.map(({ name }) => name)).toEqual([
      expect.stringMatching(/^operator:/), expect.stringMatching(/^merchant:/),
    ]);
    expect(loadEvidenceFile(taskDir).repositories).toEqual(checked.repositories);
    expect(JSON.parse(fs.readFileSync(path.join(taskDir, "task.json"), "utf8"))).not.toHaveProperty("repositories");

    git(merchant, "add", "Query.sql");
    git(merchant, "commit", "-qm", "Task change");
    expect(git(merchant, "status", "--porcelain")).toBe("");
    expect((await runCheck({ task, command, json: true })).repositories).toEqual(checked.repositories);

    writeTask({ repositories: [{ id: "operator", path: "operator" }, { id: "clean", path: "clean" }] });
    const scoped = await runCheck({ task, command, json: true });
    expect(scoped.repositories).toEqual([
      checked.repositories[0],
      expect.objectContaining({ id: "clean" }),
    ]);
  });

  it("uses the current Git worktree or a trusted session directory and keeps a clean workspace unresolved", async () => {
    setupWorkspace();
    const api = createRepo("api");
    createRepo("other");
    await expect(runCheck({ task, command, json: true })).rejects.toThrow("repository scope is unknown");
    expect(fs.existsSync(path.join(taskDir, "evidence.json"))).toBe(false);

    const originalSessionDir = process.env.BSCF_SESSION_CWD;
    try {
      process.env.BSCF_SESSION_CWD = api;
      expect((await runCheck({ task, command, json: true })).repositories).toEqual([
        expect.objectContaining({ path: "api" }),
      ]);
    } finally {
      if (originalSessionDir === undefined) delete process.env.BSCF_SESSION_CWD;
      else process.env.BSCF_SESSION_CWD = originalSessionDir;
    }

    fs.unlinkSync(path.join(taskDir, "evidence.json"));
    const subdir = path.join(api, "src");
    fs.mkdirSync(subdir);
    process.chdir(subdir);
    expect((await runCheck({ task, command, json: true })).repositories).toEqual([
      expect.objectContaining({ path: "api" }),
    ]);
  });

  it("keeps build evidence for an unconfirmed base and verifies only after the original commit is supplied", async () => {
    setupWorkspace();
    const api = createRepo("api");
    const original = git(api, "rev-parse", "HEAD");
    fs.writeFileSync(path.join(api, "Query.sql"), `select '${"x".repeat(141)}';\n`);
    git(api, "add", "Query.sql");
    git(api, "commit", "-qm", "Task change");
    writeTask({ repositories: [{ id: "api", path: "api" }] });
    const acceptance = path.join(root, "acceptance.json");
    fs.writeFileSync(acceptance, JSON.stringify({ items: [{ id: "R1", status: "passed", evidence: "check run" }] }));
    const verify = { task, acceptance };
    const checked = await runCheck({ task, command, json: true });
    expect(checked.status).toBe("passed");
    expect(checked.repositories[0].baseline_confirmed).toBe(false);
    expect((await runVerify(verify)).errors).toEqual([
      expect.stringContaining("Task Git base is unconfirmed for api"),
    ]);

    writeTask({ repositories: [{ id: "api", path: "api", base: original }] });
    const repaired = await runCheck({ task, command, json: true });
    expect(repaired.repositories).toEqual([{ id: "api", path: "api", base: original, baseline_confirmed: true }]);
    expect(await runVerify(verify)).toMatchObject({ status: "passed" });

    const policy = path.join(root, "format-policy.json");
    const digest = "a".repeat(64);
    fs.writeFileSync(policy, JSON.stringify({
      schema_version: 1, bundle_id: "format", digest,
      rules: [{ id: "format-sql", enforcement: "required", digest, verifier: "builtin" }],
      exceptions: [],
    }));
    expect(runEvaluate({ task, policy })).toMatchObject({
      status: "blocked",
      records: [{ rule_id: "format-sql", status: "failed", findings: ["Query.sql:1 exceeds 140 columns"] }],
    });
  });
});

describe("check, evaluate, and verify chain", () => {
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

  it("runs checks once, verifies acceptance without review, and invalidates on code changes", async () => {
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
    const verify = { task, acceptance };
    const checked = await runCheck(check);
    expect(checked.status).toBe("passed");
    const initialEvidence = JSON.parse(
      fs.readFileSync(path.join(taskPath, "evidence.json"), "utf8"),
    ) as Record<string, unknown>;
    expect(initialEvidence).not.toHaveProperty("status");
    expect(initialEvidence).not.toHaveProperty("review");
    expect(initialEvidence).not.toHaveProperty("gate");
    expect(loadContextState(contextStatePath)).not.toHaveProperty("verify");
    expect(await runVerify(verify)).toMatchObject({
      status: "passed",
      input_digest: checked.input_digest,
    });
    expect(loadContextState(contextStatePath)).toMatchObject({ phase: "verify" });
    expect(loadContextState(contextStatePath)).not.toHaveProperty("verify");
    expect(await runVerify(verify)).toMatchObject({
      status: "passed",
      input_digest: checked.input_digest,
    });

    expect(loadContextState(contextStatePath)).not.toHaveProperty("verify");
    expect(await runVerify(verify)).toMatchObject({ status: "passed" });

    fs.appendFileSync(path.join(root, "code.txt"), "changed\n");
    expect((await runVerify(verify)).status).toBe("blocked");
    expect(loadContextState(contextStatePath)).not.toHaveProperty("verify");
    expect(loadEvidenceFile(taskPath).verification?.status).toBe("blocked");

    expect((await runCheck(check)).status).toBe("passed");
    expect(loadContextState(contextStatePath)).toMatchObject({ phase: "implementation" });
    expect(loadContextState(contextStatePath)).not.toHaveProperty("verify");
    expect(loadEvidenceFile(taskPath).verification).toBeNull();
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
        bundle_id: "team-backend",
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
    ) as { evaluation_status: string; evaluations: unknown[] };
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
          bundle_id: "team-backend",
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
    expect(runEvaluate({ task }).status).toBe("blocked");
    expect((await runVerify({ task, acceptance })).status).toBe("blocked");

    const aiResult = path.join(os.tmpdir(), `bscf-ai-result-${Date.now()}.json`);
    fs.writeFileSync(aiResult, JSON.stringify({ "backend-comments": { status: "passed" } }));
    expect(runEvaluate({ task, aiResult }).status).toBe("passed");
    const verifiedAfterPolicy = await runVerify({ task, acceptance });
    fs.rmSync(aiResult, { force: true });
    expect(verifiedAfterPolicy.status).toBe("passed");
  });
});

