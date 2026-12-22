"""Read-only Git fingerprints for task review evidence."""

from __future__ import annotations

import hashlib
import json
import os
import stat
import subprocess
from pathlib import Path


def git(repo: Path, *args: str) -> bytes:
    # Preserve NUL-separated path bytes and avoid refreshing the user's index.
    result = subprocess.run(
        ["git", "--literal-pathspecs", "-C", str(repo), *args],
        capture_output=True,
        env={**os.environ, "GIT_OPTIONAL_LOCKS": "0"},
        check=False,
    )
    if result.returncode:
        raise ValueError(f"{repo}: {result.stderr.decode('utf-8', 'replace').strip()}")
    return result.stdout


def repository_root(path: Path) -> Path:
    return Path(os.fsdecode(git(path, "rev-parse", "--show-toplevel")).rstrip("\r\n")).resolve()


def file_hash(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def names(data: bytes) -> set[str]:
    return {os.fsdecode(name) for name in data.split(b"\0") if name}


def entry(repo: Path, name: str) -> list[str | int]:
    path = repo / name
    if path.parent.resolve() != path.parent:
        raise ValueError(f"Changed path has a symbolic-link parent: {path}")
    try:
        info = path.lstat()
    except FileNotFoundError:
        return ["missing"]
    mode = stat.S_IMODE(info.st_mode)
    if stat.S_ISLNK(info.st_mode):
        return ["symlink", mode, os.readlink(path)]
    if stat.S_ISREG(info.st_mode):
        return ["file", mode, file_hash(path)]
    raise ValueError(f"Review submodule or special path separately: {path}")


def fingerprint(repo: Path, base: str, evidence_dir: Path) -> str:
    head = git(repo, "rev-parse", "--verify", "HEAD^{commit}").decode().strip()
    branch = git(repo, "rev-parse", "--symbolic-full-name", "HEAD").decode().strip()
    diff = (
        "diff", "--no-ext-diff", "--ignore-submodules=none", "--no-renames",
        "--name-only", "-z",
    )
    if git(repo, "ls-files", "--unmerged", "-z"):
        raise ValueError(f"Unresolved merge conflicts in {repo}")
    sources = {
        "committed": names(git(repo, *diff, base, head, "--")),
        "staged": names(git(repo, *diff, "--cached", head, "--")),
        "unstaged": names(git(repo, *diff, "--")),
        "untracked": names(git(repo, "ls-files", "--others", "--exclude-standard", "-z")),
    }
    entries = []
    task_dir = evidence_dir.parent.parent
    task_sidecars = {
        task_dir / "context-state.json",
        task_dir / "knowledge-receipts.json",
        task_dir / "evidence.json",
        task_dir / "acceptance.json",
    }
    cache_dir = task_dir / "knowledge-cache"
    for name in sorted(set().union(*sources.values())):
        changed_path = repo / name
        if changed_path.is_relative_to(evidence_dir) or changed_path in task_sidecars or changed_path.is_relative_to(cache_dir):
            continue
        index = git(repo, "ls-files", "--stage", "-z", "--", name)
        entries.append([
            name, [source for source, files in sources.items() if name in files],
            hashlib.sha256(index).hexdigest(), entry(repo, name),
        ])
    return hashlib.sha256(json.dumps([head, branch, entries], ensure_ascii=True).encode()).hexdigest()


def snapshot(repo: Path, base: str, evidence_dir: Path) -> dict[str, str]:
    """Bind the reviewed base and Git-visible changes to a stable checkout."""
    commit = git(repo, "rev-parse", "--verify", "--end-of-options", base + "^{commit}").decode().strip()
    first = fingerprint(repo, commit, evidence_dir)
    if first != fingerprint(repo, commit, evidence_dir):
        raise ValueError(f"Repository changed during capture: {repo}")
    return {"repo": str(repo), "base": commit, "fingerprint": first}
