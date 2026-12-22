"""Workspace repository registry and task baseline helpers."""

from __future__ import annotations

import hashlib
import json
import subprocess
from datetime import datetime, timedelta, timezone
from pathlib import Path


def _git(repo: Path, *args: str) -> str:
    result = subprocess.run(
        ["git", "--literal-pathspecs", "-C", str(repo), *args],
        capture_output=True,
        text=True,
        env={**__import__("os").environ, "GIT_OPTIONAL_LOCKS": "0"},
        check=False,
    )
    if result.returncode:
        raise ValueError(result.stderr.strip() or f"git failed in {repo}")
    return result.stdout.strip()


def _fingerprint(repo: Path) -> str:
    payload = {
        "head": _git(repo, "rev-parse", "HEAD"),
        "branch": _git(repo, "symbolic-ref", "--short", "-q", "HEAD") or "(detached)",
        "status": _git(repo, "status", "--porcelain=v1", "-z"),
        "diff": _git(repo, "diff", "--no-ext-diff", "--binary"),
        "cached": _git(repo, "diff", "--cached", "--no-ext-diff", "--binary"),
    }
    return hashlib.sha256(json.dumps(payload, sort_keys=True).encode()).hexdigest()


def _task_repositories(root: Path, task: dict) -> list[dict]:
    raw = task.get("repositories")
    if not isinstance(raw, list):
        return []
    result = []
    for item in raw:
        if not isinstance(item, dict) or not isinstance(item.get("id"), str) or not isinstance(item.get("path"), str):
            raise ValueError("task repositories require id and path")
        result.append(item)
    return result


def _active_lock_owner(workspace_root: Path, repo_id: str, task_id: str) -> str | None:
    tasks_dir = workspace_root / ".bscf" / "tasks"
    if not tasks_dir.is_dir():
        return None
    for candidate in tasks_dir.iterdir():
        if not candidate.is_dir() or candidate.name == "archive":
            continue
        task_file = candidate / "task.json"
        context_file = candidate / "context-state.json"
        if not task_file.is_file() or not context_file.is_file():
            continue
        try:
            task = json.loads(task_file.read_text(encoding="utf-8"))
            context_state = json.loads(context_file.read_text(encoding="utf-8"))
        except (OSError, ValueError, TypeError):
            continue
        if task.get("status") not in {"planning", "in_progress"} or task.get("id") == task_id:
            continue
        lock = context_state.get("repositories", {}).get(repo_id, {}).get("lock", {})
        owner = lock.get("owner") if isinstance(lock, dict) else None
        if isinstance(owner, str) and owner and owner != task_id:
            return owner
    return None


def initialize_task_repositories(task_dir: Path, workspace_root: Path) -> None:
    """Freeze one baseline per declared task repository on task start."""
    task_path = task_dir / "task.json"
    context_path = task_dir / "context-state.json"
    if not task_path.is_file() or not context_path.is_file():
        return
    task = json.loads(task_path.read_text(encoding="utf-8"))
    context_state = json.loads(context_path.read_text(encoding="utf-8"))
    task_id = str(task.get("id") or task_dir.name)
    repositories = context_state.setdefault("repositories", {})
    for item in _task_repositories(workspace_root, task):
        repo_id = item["id"]
        owner = _active_lock_owner(workspace_root, repo_id, task_id)
        if owner:
            raise ValueError(f"repository {repo_id} is locked by task {owner}")
        repo = (workspace_root / item["path"]).resolve()
        workspace = workspace_root.resolve()
        if not (repo == workspace or workspace in repo.parents):
            raise ValueError(f"Repository {repo_id} is outside the Workspace")
        git_root = Path(_git(repo, "rev-parse", "--show-toplevel")).resolve()
        if repo_id not in repositories:
            fingerprint = _fingerprint(git_root)
            repositories[repo_id] = {
                "path": str(git_root.relative_to(workspace)).replace("\\", "/"),
                "base": _git(git_root, "rev-parse", "HEAD"),
                "branch": _git(git_root, "symbolic-ref", "--short", "-q", "HEAD") or "(detached)",
                "baseline_dirty_fingerprint": fingerprint,
                "scope": item.get("scope", []) if isinstance(item.get("scope", []), list) else [],
                "fingerprint": fingerprint,
                "status": "planned",
            }
        repositories[repo_id]["lock"] = {
            "owner": task_id,
            "lease_until": (datetime.now(timezone.utc) + timedelta(hours=24)).isoformat(),
        }
    context_path.write_text(json.dumps(context_state, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
