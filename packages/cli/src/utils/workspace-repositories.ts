import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { digestJson } from "@baisui/bscf-core/contextdb";

export interface RepositorySpec {
  id: string;
  path: string;
  type?: string;
  role?: string;
  required?: boolean;
  scope?: string[];
}

export interface ResolvedRepository extends RepositorySpec {
  absolutePath: string;
  gitRoot: string;
}

export interface RepositorySnapshot {
  id: string;
  path: string;
  base: string;
  branch: string;
  fingerprint: string;
}

function git(cwd: string, args: string[]): string {
  return execFileSync("git", ["--literal-pathspecs", "-C", cwd, ...args], {
    encoding: "utf8",
    env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" },
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

function parseScalar(value: string): string | boolean {
  const trimmed = value.trim().replace(/^['"]|['"]$/g, "");
  if (trimmed === "true") return true;
  if (trimmed === "false") return false;
  return trimmed;
}

/** Parse the small mapping subset used by repositories/packages in config.yaml. */
function parseRepositorySection(
  text: string,
  section: "repositories" | "packages",
): RepositorySpec[] {
  const lines = text.split(/\r?\n/);
  const result: RepositorySpec[] = [];
  let inSection = false;
  let current: RepositorySpec | null = null;
  for (const line of lines) {
    if (!line.trim() || line.trimStart().startsWith("#")) continue;
    const indent = line.length - line.trimStart().length;
    const trimmed = line.trim();
    if (indent === 0) {
      inSection = trimmed === `${section}:`;
      current = null;
      continue;
    }
    if (!inSection) continue;
    const entry = /^([A-Za-z0-9_.-]+):\s*$/.exec(trimmed);
    if (indent === 2 && entry) {
      current = { id: entry[1], path: entry[1] };
      result.push(current);
      continue;
    }
    if (indent >= 4 && current) {
      const field = /^([A-Za-z0-9_-]+):\s*(.*?)\s*$/.exec(trimmed);
      if (!field) continue;
      const [, key, raw] = field;
      const value = parseScalar(raw);
      if (key === "path" && typeof value === "string") current.path = value;
      else if (key === "type" && typeof value === "string")
        current.type = value;
      else if (key === "role" && typeof value === "string")
        current.role = value;
      else if (key === "required_by_default" && typeof value === "boolean")
        current.required = value;
      else if (key === "git" && value === true)
        current.required = current.required ?? true;
    }
  }
  return result;
}

export function readWorkspaceRepositorySpecs(root: string): RepositorySpec[] {
  const file = path.join(root, ".bscf", "config.yaml");
  if (!fs.existsSync(file)) return [];
  const text = fs.readFileSync(file, "utf8");
  const explicit = parseRepositorySection(text, "repositories");
  if (explicit.length > 0) return explicit;
  return parseRepositorySection(text, "packages").filter(
    (item) => item.required,
  );
}

function discoverGitRepositories(root: string): RepositorySpec[] {
  const found: RepositorySpec[] = [];
  const visit = (directory: string, depth: number): void => {
    if (depth > 2 || found.length >= 64) return;
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
      const child = path.join(directory, entry.name);
      try {
        const gitRoot = git(child, ["rev-parse", "--show-toplevel"]);
        if (path.resolve(gitRoot) === path.resolve(child)) {
          found.push({
            id: path.relative(root, child).split(path.sep).join("_"),
            path: path.relative(root, child).split(path.sep).join("/"),
          });
          continue;
        }
      } catch {
        // The directory is not a Git repository. Continue bounded discovery.
      }
      visit(child, depth + 1);
    }
  };
  visit(root, 0);
  return found;
}

export function resolveWorkspaceRepositories(
  root: string,
  specs = readWorkspaceRepositorySpecs(root),
): ResolvedRepository[] {
  const candidates = specs.length > 0 ? specs : discoverGitRepositories(root);
  const result: ResolvedRepository[] = [];
  const workspace = path.resolve(root);
  for (const spec of candidates) {
    const absolutePath = path.resolve(root, spec.path);
    if (
      absolutePath !== workspace &&
      !absolutePath.startsWith(`${workspace}${path.sep}`)
    ) {
      throw new Error(
        `Repository ${spec.id} is outside the Workspace: ${spec.path}`,
      );
    }
    const gitRoot = path.resolve(
      git(absolutePath, ["rev-parse", "--show-toplevel"]),
    );
    result.push({ ...spec, absolutePath, gitRoot });
  }
  return result;
}

function taskRepositorySpecs(root: string, taskDir: string): RepositorySpec[] {
  const task = JSON.parse(
    fs.readFileSync(path.join(taskDir, "task.json"), "utf8"),
  ) as Record<string, unknown>;
  const raw = task.repositories;
  if (Array.isArray(raw)) {
    return raw.map((value) => {
      if (!value || typeof value !== "object" || Array.isArray(value))
        throw new Error("task repositories must be objects");
      const item = value as Record<string, unknown>;
      if (typeof item.id !== "string" || typeof item.path !== "string")
        throw new Error("task repository requires id and path");
      return {
        id: item.id,
        path: item.path,
        role: typeof item.role === "string" ? item.role : undefined,
        required: item.required !== false,
        scope: Array.isArray(item.scope)
          ? item.scope.filter((v): v is string => typeof v === "string")
          : undefined,
      };
    });
  }
  const registry = resolveWorkspaceRepositories(root);
  if (registry.length === 0) {
    try {
      const currentGitRoot = path.resolve(
        git(root, ["rev-parse", "--show-toplevel"]),
      );
      return [
        {
          id: path.basename(currentGitRoot),
          path: path.relative(root, currentGitRoot) || ".",
        },
      ];
    } catch {
      return [];
    }
  }
  if (registry.length === 1) return registry;
  try {
    const currentGitRoot = path.resolve(
      git(root, ["rev-parse", "--show-toplevel"]),
    );
    return registry.filter((repo) => repo.gitRoot === currentGitRoot);
  } catch {
    return [];
  }
}

export function resolveTaskRepositories(
  root: string,
  taskDir: string,
): ResolvedRepository[] {
  return resolveWorkspaceRepositories(root, taskRepositorySpecs(root, taskDir));
}

export function repositoryHead(repo: string): string {
  return git(repo, ["rev-parse", "HEAD"]);
}

export function repositoryBranch(repo: string): string {
  return git(repo, ["symbolic-ref", "--short", "-q", "HEAD"]) || "(detached)";
}

export function repositoryFingerprint(repo: string): string {
  const head = repositoryHead(repo);
  const branch = repositoryBranch(repo);
  const status = git(repo, ["status", "--porcelain=v1", "-z"]);
  const diff = git(repo, ["diff", "--no-ext-diff", "--binary"]);
  const cached = git(repo, ["diff", "--cached", "--no-ext-diff", "--binary"]);
  return digestJson({ head, branch, status, diff, cached });
}

export function captureRepositorySnapshots(
  root: string,
  taskDir: string,
): RepositorySnapshot[] {
  return resolveTaskRepositories(root, taskDir)
    .map((repo) => {
      const base = (() => {
        try {
          const state = JSON.parse(
            fs.readFileSync(path.join(taskDir, "flow-state.json"), "utf8"),
          ) as Record<string, unknown>;
          const repositories = state.repositories as
            | Record<string, Record<string, unknown>>
            | undefined;
          const value = repositories?.[repo.id]?.base;
          if (typeof value === "string" && value)
            return git(repo.gitRoot, ["rev-parse", value]);
        } catch {
          // Fall back to the current HEAD for legacy tasks without repository state.
        }
        return git(repo.gitRoot, ["rev-parse", "HEAD"]);
      })();
      return {
        id: repo.id,
        path: path.relative(root, repo.gitRoot).split(path.sep).join("/"),
        base,
        branch: repositoryBranch(repo.gitRoot),
        fingerprint: repositoryFingerprint(repo.gitRoot),
      };
    })
    .sort((left, right) => left.id.localeCompare(right.id));
}

export function aggregateRepositorySnapshot(
  snapshots: RepositorySnapshot[],
): string {
  return digestJson(snapshots);
}
