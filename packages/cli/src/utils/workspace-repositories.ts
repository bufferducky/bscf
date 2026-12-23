import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import {
  digestJson,
  type ContextState,
  type EvidenceRepository,
} from "@baisui/bscf-core/contextdb";
import { detectProjectType } from "./project-detector.js";
import {
  repositoryHasChanges,
  repositorySnapshot,
} from "./repository-snapshot.js";

export interface RepositorySpec {
  id: string;
  path: string;
  type?: string;
  role?: string;
  required?: boolean;
  scope?: string[];
  base?: string;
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
  baseline_confirmed?: boolean;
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
  return resolveRepositorySpecs(
    root,
    specs.length > 0 ? specs : discoverGitRepositories(root),
  );
}

function resolveRepositorySpecs(
  root: string,
  specs: RepositorySpec[],
): ResolvedRepository[] {
  const workspace = fs.realpathSync(root);
  const ids = new Set<string>();
  const roots = new Set<string>();
  return specs.map((spec) => {
    const absolutePath = path.resolve(workspace, spec.path);
    if (!insideWorkspace(workspace, absolutePath)) {
      throw new Error(
        `Repository ${spec.id} is outside the Workspace: ${spec.path}`,
      );
    }
    const gitRoot = fs.realpathSync(
      git(absolutePath, ["rev-parse", "--show-toplevel"]),
    );
    if (!insideWorkspace(workspace, gitRoot)) {
      throw new Error(
        `Repository ${spec.id} is outside the Workspace: ${spec.path}`,
      );
    }
    if (ids.has(spec.id) || roots.has(gitRoot)) {
      throw new Error(
        `Duplicate repository in BSCF scope: ${spec.id} (${spec.path})`,
      );
    }
    ids.add(spec.id);
    roots.add(gitRoot);
    return {
      ...spec,
      path: relativeRepoPath(workspace, gitRoot),
      absolutePath,
      gitRoot,
    };
  });
}

function insideWorkspace(root: string, directory: string): boolean {
  const relative = path.relative(root, directory);
  return (
    !path.isAbsolute(relative) &&
    relative !== ".." &&
    !relative.startsWith(`..${path.sep}`)
  );
}

function relativeRepoPath(root: string, gitRoot: string): string {
  return path.relative(root, gitRoot).split(path.sep).join("/") || ".";
}

function declaredRepositories(task: Record<string, unknown>): RepositorySpec[] {
  const raw = task.repositories;
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw))
    throw new Error("task repositories must be an array");
  return raw.map((value) => {
    const item = value as Record<string, unknown> | null;
    if (
      !item ||
      typeof item.id !== "string" ||
      !item.id.trim() ||
      typeof item.path !== "string" ||
      !item.path.trim()
    ) {
      throw new Error("task repository requires id and path");
    }
    if (
      item.base !== undefined &&
      (typeof item.base !== "string" ||
        !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/iu.test(item.base))
    ) {
      throw new Error(
        `Task repository ${item.id} requires a full Git commit SHA as its base`,
      );
    }
    return {
      id: item.id,
      path: item.path,
      base: typeof item.base === "string" ? item.base : undefined,
      role: typeof item.role === "string" ? item.role : undefined,
      required: item.required !== false,
      scope: Array.isArray(item.scope)
        ? item.scope.filter((v): v is string => typeof v === "string")
        : undefined,
    };
  });
}

function currentRepository(
  root: string,
  directory: string | undefined,
): ResolvedRepository[] {
  if (!directory || !path.isAbsolute(directory)) return [];
  let gitRoot: string;
  try {
    gitRoot = fs.realpathSync(git(directory, ["rev-parse", "--show-toplevel"]));
  } catch {
    return [];
  }
  const workspace = fs.realpathSync(root);
  if (!insideWorkspace(workspace, gitRoot)) return [];
  const relative = relativeRepoPath(workspace, gitRoot);
  const registered = readWorkspaceRepositorySpecs(root).find(
    (spec) => path.resolve(workspace, spec.path) === gitRoot,
  );
  const id =
    relative === "." ? path.basename(gitRoot) : relative.split("/").join("_");
  return resolveRepositorySpecs(root, [registered ?? { id, path: relative }]);
}

function isDevelopmentRepository(repo: ResolvedRepository): boolean {
  const excluded = ["knowledge", "knowledge-base", "docs", "documentation"];
  if (
    repo.path.split("/")[0] === "knowledge_base" ||
    excluded.includes(repo.role ?? "") ||
    excluded.includes(repo.type ?? "")
  )
    return false;
  return ["backend", "frontend", "fullstack"].includes(
    repo.type ?? detectProjectType(repo.gitRoot),
  );
}

export function resolveCheckWorkspace(directory: string): string {
  let root = fs.realpathSync(directory);
  while (!fs.existsSync(path.join(root, ".bscf"))) {
    const parent = path.dirname(root);
    if (parent === root) return directory;
    root = parent;
  }
  return root;
}

export function resolveTaskRepositories(
  root: string,
  taskDir: string,
  previous?: EvidenceRepository[],
  cwd = root,
): ResolvedRepository[] {
  const task = JSON.parse(
    fs.readFileSync(path.join(taskDir, "task.json"), "utf8"),
  ) as Record<string, unknown>;
  const declared = declaredRepositories(task);
  if (declared.length) return resolveRepositorySpecs(root, declared);
  if (previous?.length)
    return resolveRepositorySpecs(
      root,
      previous.map(({ id, path }) => ({ id, path })),
    );
  const current = currentRepository(root, cwd);
  if (current.length) return current;
  const changed = resolveWorkspaceRepositories(root).filter(
    (repo) =>
      isDevelopmentRepository(repo) && repositoryHasChanges(repo.gitRoot),
  );
  if (changed.length) return changed;
  return currentRepository(root, process.env.BSCF_SESSION_CWD);
}

export function resolveEvidenceRepositories(
  root: string,
  repositories: EvidenceRepository[],
): ResolvedRepository[] {
  return resolveRepositorySpecs(root, repositories);
}

export function planCheckRepositories(
  root: string,
  task: Record<string, unknown>,
  repositories: ResolvedRepository[],
  previous: EvidenceRepository[] | undefined,
  legacy: ContextState["repositories"] | undefined,
  worktreeOnly: boolean,
): EvidenceRepository[] {
  const declaredIds = new Set(declaredRepositories(task).map(({ id }) => id));
  return repositories.map((repo) => {
    const head = repositoryHead(repo.gitRoot);
    const earlier = previous?.find((item) => item.path === repo.path);
    const legacyEntry =
      legacy && Object.hasOwn(legacy, repo.id) ? legacy[repo.id] : undefined;
    const matchesLegacy = legacyEntry?.path
      ? path.resolve(root, legacyEntry.path) === repo.gitRoot
      : declaredIds.has(repo.id);
    const legacyBase = matchesLegacy ? legacyEntry?.base : undefined;
    const base = git(repo.gitRoot, [
      "rev-parse",
      "--verify",
      "--end-of-options",
      `${repo.base ?? earlier?.base ?? legacyBase ?? head}^{commit}`,
    ]);
    try {
      git(repo.gitRoot, ["merge-base", "--is-ancestor", base, head]);
    } catch {
      throw new Error(
        `Git base ${base} is not an ancestor of HEAD in ${repo.path}. Set task.json.repositories[].base to the task's original commit.`,
      );
    }
    const recordedBase =
      repo.base !== undefined ||
      earlier?.baseline_confirmed === true ||
      (!earlier && legacyBase !== undefined);
    return {
      id: repo.id,
      path: repo.path,
      base,
      baseline_confirmed:
        recordedBase ||
        (base === head &&
          (worktreeOnly || headPredatesTask(repo.gitRoot, task))),
    };
  });
}

function headPredatesTask(
  repo: string,
  task: Record<string, unknown>,
): boolean {
  const [commitTime, parents] = git(repo, [
    "show",
    "-s",
    "--format=%cI%n%P",
    "HEAD",
  ]).split("\n");
  if (typeof task.createdAt === "string") {
    const created = /^\d{4}-\d{2}-\d{2}$/u.test(task.createdAt)
      ? `${task.createdAt}T00:00:00`
      : task.createdAt;
    return Boolean(commitTime && Date.parse(commitTime) < Date.parse(created));
  }
  // Tasks without a creation timestamp retain the simple initial-commit case.
  return (
    !parents && git(repo, ["rev-parse", "--is-shallow-repository"]) === "false"
  );
}

export function repositoryHead(repo: string): string {
  return git(repo, ["rev-parse", "HEAD"]);
}

export function repositoryBranch(repo: string): string {
  return git(repo, ["symbolic-ref", "--short", "-q", "HEAD"]) || "(detached)";
}

export function repositoryFingerprint(repo: string): string {
  return digestJson({
    branch: repositoryBranch(repo),
    snapshot: repositorySnapshot(repo),
  });
}

export function captureRepositorySnapshots(
  root: string,
  taskDir: string,
  checked?: EvidenceRepository[],
): RepositorySnapshot[] {
  const repositories = checked
    ? resolveEvidenceRepositories(root, checked)
    : resolveTaskRepositories(root, taskDir);
  return repositories
    .map((repo, index) => {
      const evidence = checked?.[index];
      return {
        id: repo.id,
        path: repo.path,
        base: evidence?.base ?? repo.base ?? repositoryHead(repo.gitRoot),
        ...(evidence && { baseline_confirmed: evidence.baseline_confirmed }),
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
