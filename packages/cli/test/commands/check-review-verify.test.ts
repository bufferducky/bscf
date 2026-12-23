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

  it("upgrades only an untouched Python pending placeholder on the next real check", async () => {
    setupWorkspace();
    createRepo("api");
    writeTask({ repositories: [{ id: "api", path: "api" }] });
    const file = path.join(taskDir, "evidence.json");
    const legacy = {
      schema_version: 1, task_id: "repository-scope", status: "pending",
      current_run: null, input_digest: null, snapshot: null,
      contextdb: { receipts_digest: null, policy_digest: null, cache_digests: {} },
      tests: [], plugins: [], warnings: [],
    };
    for (const override of [
      { status: "passed" }, { status: "blocked" }, { current_run: "check-old" },
      { tests: undefined }, { task_id: "another" }, { gate: null }, { repositories: [] },
    ]) {
      const raw = JSON.stringify({ ...legacy, ...override });
      fs.writeFileSync(file, raw);
      await expect(runCheck({ task, command })).rejects.toThrow(/legacy evidence/i);
      expect(fs.readFileSync(file, "utf8")).toBe(raw);
    }
    fs.writeFileSync(file, JSON.stringify(legacy));
    expect(() => loadEvidenceFile(taskDir)).toThrow(/status/);
    const checked = await runCheck({ task, command, json: true });
    expect(checked.tests).toHaveLength(1);
    expect(loadEvidenceFile(taskDir).current_run).toBe(checked.run);
    expect(JSON.parse(fs.readFileSync(file, "utf8"))).not.toHaveProperty("status");
  });

  it("routes repeated repository commands alongside global checks and blocks on failure", async () => {
    setupWorkspace();
    for (const id of ["api", "web"]) createRepo(id);
    writeTask({ repositories: ["api", "web"].map(id => ({ id, path: id })) });
    const scoped = (repo: string) => JSON.stringify({
      repo, argv: [process.execPath, "-e", `process.exit(require('path').basename(process.cwd()) === '${repo}' ? 0 : 1)`],
    });
    const repoCommand = [scoped("web"), scoped("api"), scoped("api")];
    const result = await runCheck({ task, command, repoCommand, json: true });
    expect(result.status).toBe("passed");
    expect(result.tests.map(t => t.name.split(":")[0])).toEqual(["api", "api", "api", "web", "web"]);
    const fail = JSON.stringify({ repo: "web", argv: [process.execPath, "-e", "process.exit(1)"] });
    const failed = await runCheck({ task, repoCommand: [scoped("api"), fail], json: true });
    expect(failed.status).toBe("blocked");
    expect(failed.tests.map(t => t.status)).toEqual(["passed", "blocked"]);
    const configured = { repositories: { api: { commands: [JSON.parse(command[0])] }, web: [JSON.parse(command[0])] } };
    fs.writeFileSync(path.join(root, ".bscf/checks.json"), JSON.stringify(configured));
    expect((await runCheck({ task, json: true })).tests).toHaveLength(2);
    configured.repositories.web = [];
    fs.writeFileSync(path.join(root, ".bscf/checks.json"), JSON.stringify(configured));
    await expect(runCheck({ task, json: true })).rejects.toThrow(/Missing check commands.*web/);
    expect((await runCheck({ task, command, json: true })).tests).toHaveLength(2);
  });

  it("rejects bad routing before running any commands or replacing evidence", async () => {
    setupWorkspace();
    for (const id of ["api", "web"]) createRepo(id);
    writeTask({ repositories: ["api", "web"].map(id => ({ id, path: id })) });
    const first = JSON.stringify({ repo: "api", argv: [process.execPath, "-e", "require('fs').writeFileSync('ran','1')"] });
    for (const extra of [[], ["{"], ['{"repo":"typo","argv":["git"]}'], ['{"repo":"web","argv":[]}']]) {
      await expect(runCheck({ task, repoCommand: [first, ...extra] })).rejects.toThrow(/web|repo-command|argv/);
      expect(fs.existsSync(path.join(root, "api/ran"))).toBe(false);
      expect(fs.existsSync(path.join(taskDir, "evidence.json"))).toBe(false);
    }
  });

  it("distinguishes stale task, repository and context inputs across evaluation and verification", async () => {
    setupWorkspace();
    const api = createRepo("api");
    writeTask({ repositories: [{ id: "api", path: "api" }] });
    const policy = path.join(root, "policy.json");
    const digest = "a".repeat(64);
    fs.writeFileSync(policy, JSON.stringify({
      schema_version: 1, bundle_id: "tests", digest,
      rules: [{ id: "tests", enforcement: "required", digest, verifier: "check" }], exceptions: [],
    }));
    await runCheck({ task, command, json: true });
    expect(runEvaluate({ task, policy }).status).toBe("passed");
    fs.appendFileSync(path.join(taskDir, "prd.md"), "edit");
    expect(() => runEvaluate({ task, policy })).toThrow(/task artifacts/);
    fs.appendFileSync(path.join(api, "pom.xml"), "edit");
    const stateFile = path.join(taskDir, "context-state.json");
    const state = JSON.parse(fs.readFileSync(stateFile, "utf8"));
    state.planning.artifact_digest = digest;
    fs.writeFileSync(stateFile, JSON.stringify(state));
    const stale = await runVerify({ task });
    expect(stale.errors.join(" ")).toMatch(/repository snapshot.*task artifacts.*ContextDB/);
    const file = path.join(taskDir, "evidence.json");
    const old = JSON.parse(fs.readFileSync(file, "utf8"));
    delete old.input_digests;
    fs.writeFileSync(file, JSON.stringify(old));
    expect(() => runEvaluate({ task, policy })).toThrow(/repository snapshot/);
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
    expect(checked.baseline_warnings).toEqual([expect.stringMatching(/api.*--worktree-only/)]);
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

