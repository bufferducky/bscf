import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  execFileSync,
  spawnSync,
  type SpawnSyncReturns,
} from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { createWorkflowStructure } from "../../src/configurators/workflow.js";

const task = ".bscf/tasks/01-01-review";
const reviewDir = `${task}/validation/code-review`;
const python = process.platform === "win32" ? "python" : "python3";

describe("task review evidence", () => {
  let tmp: string;
  let project: string;
  let sibling: string;

  function git(repo: string, ...args: string[]): string {
    return execFileSync(
      "git",
      ["-c", `core.excludesFile=${path.join(tmp, "empty-excludes")}`, ...args],
      { cwd: repo, encoding: "utf8" },
    ).trim();
  }

  function createRepository(repo: string): void {
    fs.mkdirSync(repo);
    git(repo, "init", "-q");
    git(repo, "config", "user.email", "test@example.com");
    git(repo, "config", "user.name", "BSCF tests");
    fs.writeFileSync(path.join(repo, "code.txt"), "base\n");
    git(repo, "add", "code.txt");
    git(repo, "commit", "-qm", "Fixture");
  }

  function makeTask(relative: string): void {
    fs.mkdirSync(path.join(project, relative), { recursive: true });
    fs.writeFileSync(
      path.join(project, relative, "task.json"),
      JSON.stringify({
        title: "Fixture review",
        description: "Review evidence integration",
        status: "in_progress",
      }),
    );
    fs.writeFileSync(
      path.join(project, relative, "prd.md"),
      "Check the change\n",
    );
  }

  function run(command: string, ...args: string[]): SpawnSyncReturns<string> {
    return spawnSync(
      python,
      [".bscf/scripts/review_evidence.py", command, "--task", task, ...args],
      { cwd: project, encoding: "utf8" },
    );
  }

  function checkExit(result: SpawnSyncReturns<string>, code: number): void {
    expect(result.status, result.stderr || result.stdout).toBe(code);
  }

  function capture(id: string, ...extra: string[]): void {
    checkExit(
      run("capture", "--run", id, "--repo", project, "HEAD", ...extra),
      0,
    );
  }

  function writeReport(id: string): string {
    const dir = path.join(project, reviewDir, id);
    fs.mkdirSync(dir, { recursive: true });
    const report = path.join(dir, "report.md");
    fs.writeFileSync(
      report,
      "Inspected the diff and ran the fixture checks.\n",
    );
    return report;
  }

  function record(
    id: string,
    status = "passed",
    scope = "full",
  ): SpawnSyncReturns<string> {
    return run(
      "record",
      "--run",
      id,
      "--status",
      status,
      "--scope",
      scope,
      "--blocking-issues",
      "0",
      "--validation-gaps",
      "0",
    );
  }

  beforeEach(async () => {
    tmp = fs.realpathSync(
      fs.mkdtempSync(path.join(os.tmpdir(), "bscf-review-")),
    );
    fs.writeFileSync(path.join(tmp, "empty-excludes"), "");
    project = path.join(tmp, "primary");
    sibling = path.join(tmp, "sibling");
    createRepository(project);
    await createWorkflowStructure(project);
    makeTask(task);
  });

  afterEach(() => {
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it("preserves CLI evidence and delegates ContextDB verification even after a Python pass", () => {
    const metadata = path.join(project, task, "task.json");
    fs.writeFileSync(
      metadata,
      JSON.stringify({
        id: "bound-project",
        repositories: [{ id: "backend", path: "." }],
      }),
    );
    fs.writeFileSync(
      path.join(project, ".bscf", "config.yaml"),
      "contextdb:\n  knowledge_base: team-specs\n",
    );
    const file = path.join(project, task, "evidence.json");
    const evidence = JSON.stringify({
      current_run: "check-old",
      evaluation_status: "blocked",
      evaluations: [{ rule_id: "backend-comments", status: "failed" }],
      gate: { status: "blocked" },
    });
    fs.writeFileSync(file, evidence);
    capture("supplement");
    writeReport("supplement");
    checkExit(record("supplement"), 0);
    expect(fs.readFileSync(file, "utf8")).toBe(evidence);
    fs.writeFileSync(path.join(tmp, "bscf"), '#!/bin/sh\necho "$@"\nexit 2\n', {
      mode: 0o755,
    });
    const result = spawnSync(
      python,
      [".bscf/scripts/review_evidence.py", "verify", "--task", task],
      {
        cwd: project,
        encoding: "utf8",
        env: { ...process.env, PATH: tmp + path.delimiter + process.env.PATH },
      },
    );
    checkExit(result, 1);
    expect(result.stdout).toContain("verify --task");
    expect(result.stdout).toContain("acceptance.json");
    expect(result.stderr).toContain("CLI verification blocked");
  }, 30_000);

  it("verifies a full review of two repositories and detects new files and scope changes", () => {
    createRepository(sibling);
    const base = git(sibling, "rev-parse", "HEAD");
    fs.appendFileSync(path.join(sibling, "code.txt"), "committed change\n");
    git(sibling, "commit", "-qam", "Task change");
    capture("full", "--repo", sibling, base);
    const report = writeReport("full");
    const staged = git(project, "diff", "--cached");
    checkExit(record("full"), 0);

    const verified = run("verify", "--repo", project, "--repo", sibling);
    checkExit(verified, 0);
    expect(verified.stdout).toContain(report);
    expect(git(project, "diff", "--cached")).toBe(staged);
    checkExit(run("verify", "--repo", project), 1);

    fs.writeFileSync(path.join(sibling, "new test.txt"), "test addition\n");
    const stale = run("verify", "--repo", project, "--repo", sibling);
    checkExit(stale, 1);
    expect(stale.stderr).toContain("Reviewed code or Git index changed");
  }, 30_000);

  it("refuses to record a pass if the index changes during the checks", () => {
    capture("index");
    const code = path.join(project, "code.txt");
    fs.writeFileSync(code, "staged only\n");
    git(project, "add", "code.txt");
    fs.writeFileSync(code, "base\n");
    writeReport("index");
    const stale = record("index");
    checkExit(stale, 1);
    expect(stale.stderr).toContain("Git index changed");
    expect(fs.existsSync(path.join(project, reviewDir, "latest.json"))).toBe(
      false,
    );
  });

  it("invalidates a pass when rules or the report change", () => {
    const rule = path.join(project, ".bscf/spec/team-rule.md");
    fs.writeFileSync(rule, "Existing quality rule\n");
    capture("rules", "--gate", ".bscf/spec/team-rule.md");
    const report = writeReport("rules");
    checkExit(record("rules"), 0);
    fs.appendFileSync(rule, "New required scenario\n");
    const changedRule = run("verify", "--repo", project);
    checkExit(changedRule, 1);
    expect(changedRule.stderr).toContain("Review inputs changed");
    fs.writeFileSync(rule, "Existing quality rule\n");
    fs.appendFileSync(report, "Edited after recording\n");
    expect(run("verify", "--repo", project).stderr).toContain("report.md");
  });

  it("rejects incremental, read-only, blocked, and older-format review records", () => {
    capture("incremental");
    writeReport("incremental");
    checkExit(record("incremental", "passed", "incremental"), 0);
    checkExit(run("verify", "--repo", project), 1);

    for (const outcome of ["read_only", "blocked"]) {
      writeReport(outcome);
      checkExit(record(outcome, outcome), 0);
      checkExit(run("verify", "--repo", project), 1);
    }

    fs.writeFileSync(
      path.join(project, reviewDir, "latest.json"),
      '{"schema_version":1}',
    );
    expect(run("verify", "--repo", project).stderr).toContain(
      "unsupported review version",
    );
  });

  it("refuses to reuse copied evidence in another task", () => {
    const other = ".bscf/tasks/01-01-other";
    makeTask(other);
    capture("full");
    writeReport("full");
    checkExit(record("full"), 0);
    fs.cpSync(
      path.join(project, reviewDir),
      path.join(project, other, "validation/code-review"),
      {
        recursive: true,
      },
    );
    const copied = run("verify", "--repo", project, "--task", other);
    checkExit(copied, 1);
    expect(copied.stderr).toContain("different task or checkout");
  });

  it("rejects run IDs that escape the requested task", () => {
    const invalid = run(
      "capture",
      "--run",
      "../outside",
      "--repo",
      project,
      "HEAD",
    );
    checkExit(invalid, 2);
    expect(invalid.stderr).toContain("unique run ID");
    expect(fs.existsSync(path.join(project, task, "validation/outside"))).toBe(
      false,
    );
  });

  it.skipIf(process.platform === "win32")(
    "supports a shared BSCF directory",
    () => {
      const workflow = path.join(project, ".bscf");
      const shared = path.join(tmp, "shared-workflow");
      fs.renameSync(workflow, shared);
      fs.symlinkSync(shared, workflow, "dir");

      capture("shared");
      writeReport("shared");
      checkExit(record("shared"), 0);
      checkExit(run("verify", "--repo", project), 0);
    },
  );

  it("archives and records the journal without touching Git by default", () => {
    const head = git(project, "rev-parse", "HEAD");
    fs.appendFileSync(path.join(project, "code.txt"), "already staged\n");
    git(project, "add", "code.txt");
    const index = git(project, "ls-files", "--stage");
    const options = { cwd: project, encoding: "utf8" as const };

    checkExit(
      spawnSync(
        python,
        [".bscf/scripts/init_developer.py", "fixture"],
        options,
      ),
      0,
    );
    checkExit(
      spawnSync(python, [".bscf/scripts/task.py", "archive", task], options),
      0,
    );
    checkExit(
      spawnSync(
        python,
        [".bscf/scripts/add_session.py", "--title", "Reviewed"],
        options,
      ),
      0,
    );

    expect(fs.existsSync(path.join(project, task))).toBe(false);
    expect(
      fs.readFileSync(
        path.join(project, ".bscf/workspace/fixture/journal-1.md"),
        "utf8",
      ),
    ).toContain("Reviewed");
    expect(git(project, "rev-parse", "HEAD")).toBe(head);
    expect(git(project, "ls-files", "--stage")).toBe(index);
  });
});
