import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";

function git(cwd: string, args: string[]): Buffer {
  return execFileSync("git", args, {
    cwd,
    env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" },
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 64 * 1024 * 1024,
  });
}

export function repositoryHasChanges(cwd: string): boolean {
  return git(cwd, [
    "status",
    "--porcelain=v1",
    "--no-renames",
    "--untracked-files=all",
    "-z",
  ])
    .toString("utf8")
    .split("\0")
    .some((entry) => entry && !isManagedEvidenceStatus(entry));
}

/** Read-only Git snapshot that changes when tracked or untracked content changes. */
export function repositorySnapshot(cwd: string): string {
  const root = git(cwd, ["rev-parse", "--show-toplevel"])
    .toString("utf8")
    .trim();
  const head = git(root, ["rev-parse", "HEAD"]).toString("utf8").trim();
  const status = git(root, ["status", "--porcelain=v1", "-z"])
    .toString("utf8")
    .split("\0")
    .filter((entry) => entry && !isManagedEvidenceStatus(entry))
    .join("\0");
  const diff = git(root, [
    "diff",
    "--no-ext-diff",
    "--binary",
    "--",
    ".",
    ...MANAGED_EVIDENCE_EXCLUDES,
  ]).toString("base64");
  const cached = git(root, [
    "diff",
    "--cached",
    "--no-ext-diff",
    "--binary",
    "--",
    ".",
    ...MANAGED_EVIDENCE_EXCLUDES,
  ]).toString("base64");
  const untracked = git(root, [
    "ls-files",
    "--others",
    "--exclude-standard",
    "-z",
  ])
    .toString("utf8")
    .split("\0")
    .filter(Boolean)
    .filter((relative) => !isManagedEvidencePath(relative))
    .sort()
    .map((relative) => {
      const file = path.join(root, relative);
      const stat = fs.lstatSync(file);
      const value = stat.isSymbolicLink()
        ? fs.readlinkSync(file)
        : stat.isFile()
          ? createHash("sha256").update(fs.readFileSync(file)).digest("hex")
          : "";
      return [relative, value];
    });
  return createHash("sha256")
    .update(JSON.stringify({ head, status, diff, cached, untracked }))
    .digest("hex");
}

const MANAGED_EVIDENCE_EXCLUDES = [
  ":(exclude).bscf/cache/contextdb/**",
  ":(exclude).bscf/tasks/**/evidence.json",
  ":(exclude).bscf/tasks/**/context-state.json",
  ":(exclude).bscf/tasks/**/knowledge-receipts.json",
  ":(exclude).bscf/tasks/**/knowledge-cache/**",
  ":(exclude).bscf/tasks/**/validation/code-review/**",
];

function isManagedEvidenceStatus(entry: string): boolean {
  return isManagedEvidencePath(entry.slice(3).split("\0")[0] ?? "");
}

function isManagedEvidencePath(relative: string): boolean {
  const normalized = relative.replaceAll("\\", "/");
  if (normalized.startsWith(".bscf/cache/contextdb/")) return true;
  if (!normalized.startsWith(".bscf/tasks/")) return false;
  return (
    /^\.bscf\/tasks\/[^/]+\/acceptance\.json$/u.test(normalized) ||
    normalized.includes("/evidence.json") ||
    normalized.includes("/context-state.json") ||
    normalized.includes("/knowledge-receipts.json") ||
    normalized.includes("/knowledge-cache/") ||
    normalized.includes("/validation/code-review/")
  );
}
