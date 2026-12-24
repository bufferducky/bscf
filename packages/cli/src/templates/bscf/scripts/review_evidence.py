#!/usr/bin/env python3
"""Capture, record, and verify task-local review evidence."""

from __future__ import annotations

import argparse
import re
import sys
from pathlib import Path
from typing import Any

from common.io import read_json_checked, write_json
from common.paths import get_repo_root
from common.review_snapshot import file_hash, repository_root, snapshot
from common.task_utils import resolve_task_dir


VERSION = 2
TASK_INPUTS = ("task.json", "prd.md", "design.md", "implement.md", "implement.jsonl", "check.jsonl")


class StaleEvidence(ValueError):
    """A known review result cannot be reused."""


def local_path(path: Path) -> Path:
    """Keep evidence files owned by the requested task and run."""
    if path.resolve() != path:
        raise ValueError(f"Evidence path must not use a symbolic link: {path}")
    return path


def review_directory(root: Path, task_arg: str) -> tuple[Path, Path]:
    task = resolve_task_dir(task_arg, root)
    if task is None or not (task / "task.json").is_file():
        raise ValueError("Pass an existing task within this project's task directory.")
    # The shared resolver validates the task and returns its lexical spelling.
    # Anchor the evidence under the resolved task before checking its children.
    task = task.resolve()
    return task, local_path(task / "validation" / "code-review")


def run_directory(directory: Path, run: object) -> Path:
    if not isinstance(run, str) or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_-]{0,79}", run):
        raise ValueError("Use a unique run ID of up to 80 letters, digits, hyphens, and underscores.")
    return local_path(directory / run)


def load(path: Path) -> dict[str, Any]:
    data, reason = read_json_checked(local_path(path))
    if data is None:
        raise StaleEvidence(f"{path.name}: {reason}. Run a fresh review.")
    if data.get("schema_version") != VERSION:
        raise StaleEvidence(f"{path.name}: unsupported review version. Run a fresh review.")
    return data


def save(path: Path, value: dict[str, Any]) -> None:
    if not write_json(local_path(path), value):
        raise OSError(f"Could not write {path}")


def input_hashes(root: Path, task: Path, gates: list[str]) -> dict[str, str | None]:
    """Bind the task artifacts, including optional files that may appear later."""
    inputs: dict[str, str | None] = {}
    for name in TASK_INPUTS:
        path = local_path(task / name)
        inputs[f"task/{name}"] = file_hash(path) if path.is_file() else None
    if inputs["task/prd.md"] is None:
        raise ValueError("The reviewed task must have a PRD.")
    workflow_root = (root / ".bscf").resolve()
    for name in sorted({".bscf/workflow.md", ".bscf/config.yaml", *gates}):
        relative = Path(name)
        if relative.is_absolute() or ".." in relative.parts:
            raise ValueError(f"Use project-relative rule paths: {name}")
        path = (root / relative).resolve()
        in_project = path.is_relative_to(root) or path.is_relative_to(workflow_root)
        if not in_project or not path.is_file():
            raise StaleEvidence(f"Review input is missing or outside the project: {name}")
        inputs[f"project/{relative.as_posix()}"] = file_hash(path)
    return inputs


def _task_repository_args(root: Path, task: Path) -> list[tuple[str, str]]:
    """Resolve task repositories without treating a non-Git Workspace as a repo."""
    task_json, _ = read_json_checked(task / "task.json")
    if not isinstance(task_json, dict):
        raise ValueError("Task metadata is missing or invalid.")
    declared = task_json.get("repositories") or []
    evidence, _ = read_json_checked(task / "evidence.json")
    checked = evidence.get("repositories") if isinstance(evidence, dict) else None

    def scope(entries: Any) -> list[tuple[str, str]]:
        if not isinstance(entries, list):
            raise ValueError("Task repositories must be an array.")
        result = []
        for item in entries:
            if not isinstance(item, dict) or not isinstance(item.get("path"), str):
                raise ValueError("Task repositories must contain path.")
            repo = repository_root((root / item["path"]).resolve())
            if not repo.is_relative_to(root):
                raise ValueError(f"Repository is outside the Workspace: {repo}")
            base = item.get("base", "HEAD")
            if not isinstance(base, str) or not base:
                raise ValueError(f"Repository base is invalid: {repo}")
            result.append((str(repo), base))
        return result

    if checked:
        if not isinstance(evidence, dict) or evidence.get("task_id") != task_json.get("id", task.name):
            raise ValueError("Check evidence belongs to a different task.")
        resolved = scope(checked)
        recorded = dict(resolved)
        declared_scope = dict(scope(declared))
        if declared_scope and declared_scope.keys() != recorded.keys():
            raise ValueError("Task repository scope changed. Run bscf check again.")
        if any(base != "HEAD" and recorded[repo] != base for repo, base in declared_scope.items()):
            raise ValueError("Task repository base changed. Run bscf check again.")
        if any(not item.get("baseline_confirmed") for item in checked):
            raise ValueError("Check evidence has an unconfirmed Git base. Run bscf check with a confirmed base.")
        return resolved
    if declared:
        return scope(declared)
    try:
        repo = repository_root(root)
    except ValueError as exc:
        raise ValueError(
            "Repository scope is unknown. Run bscf check, declare task.json.repositories, or pass --repo."
        ) from exc
    return [(str(repo), "HEAD")]


def _resolved_repository_args(root: Path, task: Path, explicit: list[tuple[str, str]] | None) -> list[tuple[str, str]]:
    return explicit if explicit else _task_repository_args(root, task)

def capture(root: Path, task: Path, directory: Path, args: argparse.Namespace) -> None:
    """Freeze inputs before final checks so subsequent edits invalidate a pass."""
    run = run_directory(directory, args.run)
    requested = _resolved_repository_args(root, task, args.repo)
    repositories = [(repository_root(Path(path)), base) for path, base in requested]
    if len({repo for repo, _ in repositories}) != len(repositories):
        raise ValueError("List each repository once.")
    inputs = input_hashes(root, task, args.gate)
    states = [snapshot(repo, base, directory) for repo, base in repositories]
    directory.mkdir(parents=True, exist_ok=True)
    try:
        run.mkdir(exist_ok=False)
    except FileExistsError as exc:
        raise ValueError(
            f"Review run already exists: {run}. Keep the existing capture and use a new --run ID."
        ) from exc
    save(run / "capture.json", {
        "schema_version": VERSION, "project": str(root), "task": str(task),
        "gates": args.gate, "inputs": inputs, "repositories": states,
    })


def check_capture(
    root: Path, task: Path, directory: Path, data: dict[str, Any], expected: list[str] | None = None,
) -> None:
    """Recompute the recorded review scope and reject stale or incomplete evidence."""
    if data.get("project") != str(root) or data.get("task") != str(task):
        raise StaleEvidence("The review belongs to a different task or checkout.")
    gates = data.get("gates")
    states = data.get("repositories")
    if not isinstance(gates, list) or not all(isinstance(gate, str) for gate in gates):
        raise StaleEvidence("Review rules are missing. Run a fresh review.")
    if not isinstance(states, list) or not states:
        raise StaleEvidence("Repository scope is missing. Run a fresh review.")
    repos = set()
    for state in states:
        if not isinstance(state, dict) or not all(
            isinstance(state.get(field), str) for field in ("repo", "base", "fingerprint")
        ):
            raise StaleEvidence("Repository snapshot is invalid. Run a fresh review.")
        repo = Path(state["repo"])
        if not repo.is_absolute() or repo in repos:
            raise StaleEvidence("Repository scope is invalid. Run a fresh review.")
        repos.add(repo)
    if expected is not None and repos != {repository_root(Path(repo)) for repo in expected}:
        raise StaleEvidence("Review repository scope changed. Run a fresh review.")
    if data.get("inputs") != input_hashes(root, task, gates):
        raise StaleEvidence("Review inputs changed. Run a fresh review.")
    for state in states:
        repo = Path(state["repo"])
        if not repo.is_dir() or repository_root(repo) != repo:
            raise StaleEvidence(f"Reviewed repository moved or is unavailable: {repo}")
        if snapshot(repo, state["base"], directory) != state:
            raise StaleEvidence(f"Reviewed code or Git index changed: {repo}")


def record(root: Path, task: Path, directory: Path, args: argparse.Namespace) -> None:
    """Record report metadata only after the report and capture are ready."""
    run = run_directory(directory, args.run)
    report = local_path(run / "report.md")
    if not report.is_file() or not report.read_bytes().strip():
        raise ValueError(f"Write the review report before recording: {report}")
    capture_path = local_path(run / "capture.json")
    captured_hash = file_hash(capture_path) if capture_path.is_file() else None
    result_path = local_path(run / "result.json")
    latest = local_path(directory / "latest.json")
    if result_path.exists():
        raise ValueError("This run already has a result. Use a new run ID.")
    if args.status == "passed":
        if args.blocking_issues or args.validation_gaps:
            raise ValueError("A passed review requires zero blockers and validation gaps.")
        check_capture(root, task, directory, load(capture_path))

    lock = local_path(run / ".recording")
    lock.mkdir()
    try:
        if result_path.exists():
            raise ValueError("This run already has a result. Use a new run ID.")
        save(result_path, {
            "schema_version": VERSION, "status": args.status, "scope": args.scope,
            "blocking_issues": args.blocking_issues, "validation_gaps": args.validation_gaps,
            "report_sha256": file_hash(report), "capture_sha256": captured_hash,
        })
        save(latest, {"schema_version": VERSION, "run": args.run, "sha256": file_hash(result_path)})
    finally:
        lock.rmdir()


def verify(root: Path, task: Path, directory: Path, args: argparse.Namespace) -> None:
    """Confirm that the latest report still covers the current task and repositories."""
    latest = load(directory / "latest.json")
    run = run_directory(directory, latest.get("run"))
    result_path = local_path(run / "result.json")
    result = load(result_path)
    if latest.get("sha256") != file_hash(result_path):
        raise StaleEvidence("The review result changed. Run a fresh review.")
    if result.get("status") != "passed":
        raise StaleEvidence(
            "The latest review is blocked or read-only "
            f"(blocking_issues={result.get('blocking_issues')}, "
            f"validation_gaps={result.get('validation_gaps')}). "
            "Resolve the recorded issues, write a new report, and record a new run."
        )
    if (
        result.get("scope") != "full"
        or type(result.get("blocking_issues")) is not int or result["blocking_issues"] != 0
        or type(result.get("validation_gaps")) is not int or result["validation_gaps"] != 0
    ):
        raise StaleEvidence("The latest review did not pass all checks for the full task.")
    report = local_path(run / "report.md")
    capture_path = local_path(run / "capture.json")
    for path, key in [(report, "report_sha256"), (capture_path, "capture_sha256")]:
        if not path.is_file() or result.get(key) != file_hash(path):
            raise StaleEvidence(f"Review file is missing or changed: {path.name}")
    expected = args.repo or [path for path, _ in _task_repository_args(root, task)]
    check_capture(root, task, directory, load(capture_path), expected)
    print(f"Review is current: {report}")


def nonnegative(value: str) -> int:
    number = int(value)
    if number < 0:
        raise argparse.ArgumentTypeError("Expected a nonnegative count.")
    return number


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    for command in [capture, record, verify]:
        sub = commands.add_parser(command.__name__, help=command.__doc__)
        sub.add_argument("--task", required=True, help="Task path reported by task.py current --source")
        sub.set_defaults(handler=command)
        if command is verify:
            sub.add_argument("--repo", action="append", required=False, help="Repeat for every relevant repository; defaults to task repositories")
        else:
            sub.add_argument("--run", required=True, help="Unique run ID")
    commands.choices["capture"].add_argument("--repo", nargs=2, metavar=("PATH", "BASE"), action="append", required=False)
    commands.choices["capture"].add_argument("--gate", action="append", default=[], help="Project-relative quality rule")
    commands.choices["record"].add_argument("--status", choices=["passed", "blocked", "read_only"], required=True)
    commands.choices["record"].add_argument("--scope", choices=["full", "incremental"], required=True)
    commands.choices["record"].add_argument("--blocking-issues", type=nonnegative, required=True)
    commands.choices["record"].add_argument("--validation-gaps", type=nonnegative, required=True)
    args = parser.parse_args()
    try:
        root = get_repo_root()
        task, directory = review_directory(root, args.task)
        args.handler(root, task, directory, args)
        return 0
    except StaleEvidence as exc:
        print(str(exc), file=sys.stderr)
        return 1
    except (ValueError, OSError) as exc:
        print(f"Error: {exc}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main())
