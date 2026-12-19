import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { afterEach, describe, expect, it } from "vitest";
import { parseCommands, runCheck } from "../../src/commands/check.js";
import { recordReview } from "../../src/commands/review.js";
import { runVerify } from "../../src/commands/verify.js";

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

    const checked = await runCheck({ task, command: [JSON.stringify([process.execPath, "-e", "process.exit(0)"])] });
    expect(checked.status).toBe("passed");
    expect(recordReview({ task, status: "passed", scope: "full" }).status).toBe("passed");
    expect(runVerify({ task, acceptance }).status).toBe("passed");

    fs.appendFileSync(path.join(root, "code.txt"), "changed\n");
    expect(runVerify({ task, acceptance }).status).toBe("blocked");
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
});

