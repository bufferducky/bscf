import { afterEach, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  aggregateRepositorySnapshot,
  captureRepositorySnapshots,
  resolveTaskRepositories,
} from "../../src/utils/workspace-repositories.js";

function git(cwd: string, ...args: string[]): void {
  execFileSync("git", args, { cwd, stdio: "ignore" });
}

function createRepo(root: string, name: string): string {
  const repo = path.join(root, name);
  fs.mkdirSync(repo, { recursive: true });
  git(repo, "init", "-q");
  git(repo, "config", "user.email", "test@example.com");
  git(repo, "config", "user.name", "BSCF tests");
  fs.writeFileSync(path.join(repo, "code.txt"), `${name}\n`);
  git(repo, "add", "code.txt");
  git(repo, "commit", "-qm", "base");
  return repo;
}

describe("Workspace repository registry", () => {
  const roots: string[] = [];
  afterEach(() => {
    for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
  });

  it("resolves task repositories from a non-Git Workspace and aggregates independent snapshots", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "bscf-polyrepo-"));
    roots.push(root);
    createRepo(root, "api");
    createRepo(root, "web");
    fs.mkdirSync(path.join(root, ".bscf", "tasks", "task"), { recursive: true });
    fs.writeFileSync(
      path.join(root, ".bscf", "tasks", "task", "task.json"),
      JSON.stringify({
        id: "task",
        repositories: [
          { id: "api", path: "api", scope: ["code.txt"] },
          { id: "web", path: "web", required: true },
        ],
      }),
    );
    fs.writeFileSync(path.join(root, ".bscf", "config.yaml"), "session_auto_commit: false\n");

    const repositories = resolveTaskRepositories(root, path.join(root, ".bscf/tasks/task"));
    expect(repositories.map((repo) => repo.id)).toEqual(["api", "web"]);
    const snapshots = captureRepositorySnapshots(root, path.join(root, ".bscf/tasks/task"));
    expect(snapshots).toHaveLength(2);
    expect(snapshots.every((snapshot) => snapshot.base.length === 40)).toBe(true);
    expect(aggregateRepositorySnapshot(snapshots)).toHaveLength(64);
  });

  it("does not treat the Workspace root as a repository when it has no Git", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "bscf-nogit-"));
    roots.push(root);
    fs.mkdirSync(path.join(root, ".bscf", "tasks", "task"), { recursive: true });
    fs.writeFileSync(
      path.join(root, ".bscf", "tasks", "task", "task.json"),
      JSON.stringify({ id: "task" }),
    );
    expect(resolveTaskRepositories(root, path.join(root, ".bscf/tasks/task"))).toEqual([]);
  });
});
