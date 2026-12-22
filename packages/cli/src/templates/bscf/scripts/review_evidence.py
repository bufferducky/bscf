#!/usr/bin/env python3
"""Capture, record, and verify task-local review evidence."""

from __future__ import annotations

import argparse
import hashlib
import json
import re
import subprocess
import sys
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from common.io import read_json_checked, write_json
from common.paths import get_repo_root
from common.review_snapshot import file_hash, repository_root, snapshot
from common.task_store import has_context_binding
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


def evidence_digest(value: object) -> str:
    payload = json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=True).encode()
    return hashlib.sha256(payload).hexdigest()


def cli_managed(root: Path, task: Path) -> bool:
    """The CLI owns its evidence. Python only owns captures and reports."""
    if has_context_binding(root):
        return True
    path = local_path(task / "evidence.json")
    if not path.is_file():
        return False
    current, reason = read_json_checked(path)
    if current is None:
        raise StaleEvidence(f"Invalid evidence.json: {reason}")
    return str(current.get("current_run")).startswith("check-") or bool(current.get("evaluations"))


def publish_evidence(task: Path, run: str, status: str, capture: dict[str, Any], result: dict[str, Any] | None) -> None:
    """Aggregate review evidence without executing checks a second time."""
    path = local_path(task / "evidence.json")
    if cli_managed(get_repo_root(), task):
        return
    current, _ = read_json_checked(path)
    current = current or {}
    metadata, _ = read_json_checked(task / "task.json")
    task_id = (metadata or {}).get("id") or task.name
    snapshot_digest = evidence_digest(capture.get("repositories", []))
    input_digest = evidence_digest({
        "inputs": capture.get("inputs", {}),
        "repositories": capture.get("repositories", []),
    })
    review_status = "passed" if status == "passed" else ("pending" if status == "pending" else "blocked")
    blocking = result.get("blocking_issues", 0) if isinstance(result, dict) else 0
    gaps = result.get("validation_gaps", 0) if isinstance(result, dict) else 0
    review = {
        "status": review_status,
        "scope": result.get("scope", "full") if isinstance(result, dict) else "full",
        "blocking_issues": blocking,
        "validation_gaps": gaps,
        "report_sha256": result.get("report_sha256") if isinstance(result, dict) else None,
        "input_digest": input_digest,
        "recorded_at": datetime.now(timezone.utc).isoformat(),
    }
    evidence = {
        **current,
        "schema_version": 1,
        "task_id": task_id,
        "status": review_status,
        "current_run": run,
        "input_digest": input_digest,
        "contextdb": current.get("contextdb", {"receipts_digest": None, "policy_digest": None, "cache_digests": {}}),
        "snapshot": snapshot_digest,
        "tests": current.get("tests", []),
        "plugins": current.get("plugins", []),
        "warnings": current.get("warnings", []),
        "review": review,
        "verification": None,
    }
    save(path, evidence)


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
    if isinstance(task_json, dict) and isinstance(task_json.get("repositories"), list):
        result = []
        for item in task_json["repositories"]:
            if not isinstance(item, dict) or not isinstance(item.get("path"), str):
                raise ValueError("task repositories must contain path")
            path = (root / item["path"]).resolve()
            result.append((str(path), "HEAD"))
        return result

    config = root / ".bscf" / "config.yaml"
    if config.is_file():
        lines = config.read_text(encoding="utf-8").splitlines()
        section = False
        current: str | None = None
        result: list[tuple[str, str]] = []
        for line in lines:
            stripped = line.strip()
            indent = len(line) - len(line.lstrip())
            if not stripped or stripped.startswith("#"):
                continue
            if indent == 0:
                section = stripped in {"repositories:", "packages:"}
                current = None
                continue
            if not section:
                continue
            if indent == 2 and stripped.endswith(":"):
                current = stripped[:-1]
                continue
            if indent >= 4 and current and stripped.startswith("path:"):
                value = stripped.split(":", 1)[1].strip().strip("'\"")
                result.append((str((root / value).resolve()), "HEAD"))
        if result:
            return result

    try:
        return [(str(repository_root(root)), "HEAD")]
    except ValueError as exc:
        raise ValueError(
            "Workspace has no Git root. Declare task.repositories or .bscf/config.yaml repositories."
        ) from exc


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
    run.mkdir(exist_ok=False)
    save(run / "capture.json", {
        "schema_version": VERSION, "project": str(root), "task": str(task),
        "gates": args.gate, "inputs": inputs, "repositories": states,
    })
    capture_data = load(run / "capture.json")
    publish_evidence(task, args.run, "pending", capture_data, None)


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


def invalidate_prior_pass(root: Path, task: Path, report: Path, args: argparse.Namespace) -> None:
    """A newer negative report must supersede an earlier full CLI pass."""
    if args.status == "passed" or not cli_managed(root, task):
        return
    current, _ = read_json_checked(local_path(task / "evidence.json"))
    review = (current or {}).get("review")
    if not isinstance(review, dict) or review.get("status") != "passed":
        return
    # Only the CLI may update the review, verification and gate fields.
    outcome = subprocess.run(
        ["bscf", "review", "--task", str(task), "--status", "blocked", "--scope", args.scope,
         "--blocking-issues", str(args.blocking_issues), "--validation-gaps", str(args.validation_gaps),
         "--report", str(report), "--json"],
        cwd=root, capture_output=True, text=True, check=False,
    )
    # The CLI returns 2 for both a recorded block and a command failure.
    updated, _ = read_json_checked(local_path(task / "evidence.json"))
    latest = (updated or {}).get("review")
    if not isinstance(latest, dict) or latest.get("status") != "blocked":
        raise StaleEvidence(outcome.stderr.strip() or "Cannot invalidate prior CLI review.")


def record(root: Path, task: Path, directory: Path, args: argparse.Namespace) -> None:
    """Publish the review outcome only after the report and capture are ready."""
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
        invalidate_prior_pass(root, task, report, args)
        save(result_path, {
            "schema_version": VERSION, "status": args.status, "scope": args.scope,
            "blocking_issues": args.blocking_issues, "validation_gaps": args.validation_gaps,
            "report_sha256": file_hash(report), "capture_sha256": captured_hash,
        })
        save(latest, {"schema_version": VERSION, "run": args.run, "sha256": file_hash(result_path)})
        if capture_path.is_file():
            publish_evidence(task, args.run, args.status, load(capture_path), load(result_path))
    finally:
        lock.rmdir()


def verify(root: Path, task: Path, directory: Path, args: argparse.Namespace) -> None:
    """Confirm that the latest full pass still covers the current task and repositories."""
    if cli_managed(root, task):
        acceptance = args.acceptance or str(task / "acceptance.json")
        outcome = subprocess.run(
            ["bscf", "verify", "--task", str(task), "--acceptance", acceptance, "--json"],
            cwd=root, check=False,
        )
        if outcome.returncode:
            raise StaleEvidence("CLI verification blocked. Return to step 2.2.")
        return
    latest = load(directory / "latest.json")
    run = run_directory(directory, latest.get("run"))
    result_path = local_path(run / "result.json")
    result = load(result_path)
    if latest.get("sha256") != file_hash(result_path):
        raise StaleEvidence("The review result changed. Run a fresh review.")
    if (
        result.get("status") != "passed" or result.get("scope") != "full"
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
    evidence_path = local_path(task / "evidence.json")
    evidence = load_json_file(evidence_path)
    capture_digest = evidence_digest({
        "inputs": load(capture_path).get("inputs", {}),
        "repositories": load(capture_path).get("repositories", []),
    })
    if not isinstance(evidence, dict):
        raise StaleEvidence("evidence.json is invalid. Run a fresh review.")
    external = evidence.get("external_review")
    review_evidence = external if isinstance(external, dict) else evidence
    if review_evidence.get("recorded_at") is None and evidence.get("current_run") != latest.get("run"):
        raise StaleEvidence("evidence.json is not mapped to the latest review run. Run a fresh review.")
    if review_evidence.get("status") != "passed" or review_evidence.get("input_digest") != capture_digest:
        raise StaleEvidence("evidence.json is stale or blocked. Run a fresh review.")
    print(f"Review is current: {report}")


def load_json_file(path: Path) -> object:
    data, reason = read_json_checked(local_path(path))
    if data is None:
        raise StaleEvidence(f"{path.name}: {reason}. Run a fresh review.")
    return data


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
            sub.add_argument("--acceptance", help="CLI acceptance mapping, defaults to task/acceptance.json")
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
