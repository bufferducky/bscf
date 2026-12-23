#!/usr/bin/env python3
"""
Package discovery and context output.

Provides:
    get_packages_info           - Get structured package info
    get_packages_section        - Build PACKAGES text section
    get_context_packages_text   - Full packages text output (--mode packages)
    get_context_packages_json   - Full packages JSON output (--mode packages --json)
"""

from __future__ import annotations

import json
from pathlib import Path

from .bscf_config import get_contextdb_binding
from .config import _is_true_config_value, get_default_package, get_packages, get_repositories, get_spec_scope
from .paths import (
    DIR_KNOWLEDGE_CACHE,
    FILE_KNOWLEDGE_CACHE_PINS,
    DIR_SPEC,
    DIR_WORKFLOW,
    get_current_task,
    get_repo_root,
)
from .tasks import load_task


# =============================================================================
# Internal Helpers
# =============================================================================


def _read_json(path: Path) -> dict | None:
    """Read a small BSCF metadata file without making package discovery fail."""
    try:
        value = json.loads(path.read_text(encoding="utf-8"))
    except (FileNotFoundError, OSError, UnicodeDecodeError, json.JSONDecodeError):
        return None
    return value if isinstance(value, dict) else None


def _contextdb_summary(repo_root: Path) -> dict | None:
    """Describe the configured ContextDB source and task cache availability.

    Package discovery only reports cache metadata. ContextDB's CLI remains the
    authority for digest validation and policy binding.
    """
    try:
        binding = get_contextdb_binding(repo_root)
    except ValueError as error:
        return {"status": "invalid", "error": str(error)}
    if not binding:
        return None

    summary: dict = {
        "knowledgeBase": binding["knowledge_base"],
        "policyBundle": binding.get("policy_bundle") or None,
        "status": "bound",
        "pinnedDocuments": 0,
    }
    task_ref = get_current_task(repo_root)
    if not task_ref:
        return summary

    task_dir = Path(task_ref)
    if not task_dir.is_absolute():
        task_dir = repo_root / task_dir
    pins_path = task_dir / DIR_KNOWLEDGE_CACHE / FILE_KNOWLEDGE_CACHE_PINS
    pins = _read_json(pins_path)
    if not pins or not isinstance(pins.get("pins"), dict):
        summary["status"] = "missing"
        return summary

    pin_items = pins["pins"]
    summary["pinnedDocuments"] = len(pin_items)
    index = _read_json(
        repo_root / DIR_WORKFLOW / "cache" / "contextdb" / "index.json"
    )
    documents = index.get("documents", {}) if index else {}
    missing = 0
    for key in pin_items:
        document = documents.get(key)
        if not isinstance(document, dict) or not document.get("file"):
            missing += 1
            continue
        cache_file = Path(str(document["file"]))
        if not cache_file.is_absolute():
            cache_file = repo_root / cache_file
        if not cache_file.is_file():
            missing += 1
    summary["status"] = "available" if missing == 0 else "missing"
    if missing:
        summary["missingDocuments"] = missing
    return summary


def _append_contextdb_summary(lines: list[str], summary: dict | None) -> None:
    """Render the project guideline source without loading document bodies."""
    if not summary:
        return
    if summary.get("status") == "invalid":
        lines.append("Guideline source: ContextDB (invalid configuration)")
        lines.append(f"ContextDB error: {summary.get('error', 'unknown error')}")
        return
    policy = summary.get("policyBundle")
    policy_text = f" / {policy}" if policy else ""
    lines.append(
        f"Guideline source: ContextDB ({summary.get('knowledgeBase', 'unknown')}{policy_text})"
    )
    lines.append(
        f"ContextDB cache: {summary.get('status', 'unknown')}"
        f" ({summary.get('pinnedDocuments', 0)} pinned documents)"
    )
    if summary.get("missingDocuments"):
        lines.append(f"Missing cache documents: {summary['missingDocuments']}")
    lines.append("Use bscf context check to validate digests and read applicable entries[].file documents.")

def _scan_spec_layers(spec_dir: Path, package: str | None = None) -> list[str]:
    """Scan spec directory for available layers (subdirectories).

    For monorepo: scans spec/<package>/
    For single-repo: scans spec/
    """
    target = spec_dir / package if package else spec_dir
    if not target.is_dir():
        return []
    return sorted(
        d.name for d in target.iterdir() if d.is_dir() and d.name != "guides"
    )


def _get_active_task_package(repo_root: Path) -> str | None:
    """Get the package field from the active task's task.json."""
    current = get_current_task(repo_root)
    if not current:
        return None
    ct = load_task(repo_root / current)
    return ct.package if ct and ct.package else None


def _resolve_scope_set(
    packages: dict,
    spec_scope,
    task_pkg: str | None,
    default_pkg: str | None,
) -> set | None:
    """Resolve spec_scope to a set of allowed package names, or None for full scan."""
    if not packages:
        return None

    if spec_scope is None:
        return None

    if isinstance(spec_scope, str) and spec_scope == "active_task":
        if task_pkg and task_pkg in packages:
            return {task_pkg}
        if default_pkg and default_pkg in packages:
            return {default_pkg}
        return None

    if isinstance(spec_scope, list):
        valid = {e for e in spec_scope if e in packages}
        if valid:
            return valid
        # All invalid: fallback
        if task_pkg and task_pkg in packages:
            return {task_pkg}
        if default_pkg and default_pkg in packages:
            return {default_pkg}
        return None

    return None


# =============================================================================
# Public Functions
# =============================================================================

def get_packages_info(repo_root: Path) -> list[dict]:
    """Get structured package info for monorepo projects.

    Returns list of dicts with keys: name, path, type, default, specLayers,
    isSubmodule, isGitRepo.
    Returns empty list for single-repo projects.
    """
    packages = get_packages(repo_root)
    if not packages:
        return []

    default_pkg = get_default_package(repo_root)
    spec_dir = repo_root / DIR_WORKFLOW / DIR_SPEC
    result = []

    for pkg_name, pkg_config in packages.items():
        pkg_path = pkg_config.get("path", pkg_name) if isinstance(pkg_config, dict) else str(pkg_config)
        pkg_type = pkg_config.get("type", "local") if isinstance(pkg_config, dict) else "local"
        pkg_git = pkg_config.get("git", False) if isinstance(pkg_config, dict) else False
        layers = _scan_spec_layers(spec_dir, pkg_name)

        result.append({
            "name": pkg_name,
            "path": pkg_path,
            "type": pkg_type,
            "default": pkg_name == default_pkg,
            "specLayers": layers,
            "isSubmodule": pkg_type == "submodule",
            "isGitRepo": _is_true_config_value(pkg_git),
        })

    return result


def get_packages_section(repo_root: Path) -> str:
    """Build the PACKAGES section for text output."""
    spec_dir = repo_root / DIR_WORKFLOW / DIR_SPEC
    pkg_info = get_packages_info(repo_root)

    lines: list[str] = []
    lines.append("## PACKAGES")
    repositories = get_repositories(repo_root)
    _append_contextdb_summary(lines, _contextdb_summary(repo_root))

    if not pkg_info and repositories:
        lines.append("(polyrepo Workspace)")
        for repo_id, repo in repositories.items():
            lines.append(f"- {repo_id:<16} {repo.get('path', repo_id):<20}  (git repo)")
        return "\n".join(lines)

    if not pkg_info:
        lines.append("(single-repo mode)")
        layers = _scan_spec_layers(spec_dir)
        if layers:
            lines.append(f"Spec layers: {', '.join(layers)}")
        return "\n".join(lines)

    default_pkg = get_default_package(repo_root)

    for pkg in pkg_info:
        layers_str = f"  [{', '.join(pkg['specLayers'])}]" if pkg["specLayers"] else ""
        submodule_tag = "  (submodule)" if pkg["isSubmodule"] else ""
        git_repo_tag = "  (git repo)" if pkg["isGitRepo"] else ""
        default_tag = "  *" if pkg["default"] else ""
        lines.append(
            f"- {pkg['name']:<16} {pkg['path']:<20}{layers_str}{submodule_tag}{git_repo_tag}{default_tag}"
        )

    if default_pkg:
        lines.append(f"Default package: {default_pkg}")

    return "\n".join(lines)


def get_context_packages_text(repo_root: Path | None = None) -> str:
    """Get packages context as formatted text (for --mode packages)."""
    if repo_root is None:
        repo_root = get_repo_root()

    pkg_info = get_packages_info(repo_root)
    repositories = get_repositories(repo_root)
    lines: list[str] = []
    contextdb = _contextdb_summary(repo_root)

    if not pkg_info and repositories:
        lines.append("Polyrepo Workspace (independent Git repositories)")
        lines.append("")
        _append_contextdb_summary(lines, contextdb)
        if contextdb:
            lines.append("")
        for repo_id, repo in repositories.items():
            lines.append(f"### {repo_id}")
            lines.append(f"Path: {repo.get('path', repo_id)}")
            lines.append("Git: independent repository")
            lines.append("")
        return "\n".join(lines)

    if not pkg_info:
        spec_dir = repo_root / DIR_WORKFLOW / DIR_SPEC
        lines.append("Single-repo project (no packages configured)")
        lines.append("")
        _append_contextdb_summary(lines, contextdb)
        if contextdb:
            lines.append("")
        layers = _scan_spec_layers(spec_dir)
        if layers:
            lines.append(f"Spec layers: {', '.join(layers)}")
        return "\n".join(lines)

    # Resolve scope for annotations
    packages_dict = get_packages(repo_root) or {}
    default_pkg = get_default_package(repo_root)
    spec_scope = get_spec_scope(repo_root)
    task_pkg = _get_active_task_package(repo_root)
    scope_set = _resolve_scope_set(packages_dict, spec_scope, task_pkg, default_pkg)

    lines.append("## PACKAGES")
    lines.append("")
    _append_contextdb_summary(lines, contextdb)
    if contextdb:
        lines.append("")
    for pkg in pkg_info:
        default_tag = " (default)" if pkg["default"] else ""
        type_tag = f" [{pkg['type']}]" if pkg["type"] != "local" else ""
        git_tag = " [git repo]" if pkg["isGitRepo"] else ""

        # Scope annotation
        scope_tag = ""
        if scope_set is not None and pkg["name"] not in scope_set:
            scope_tag = " (out of scope)"

        lines.append(f"### {pkg['name']}{default_tag}{type_tag}{git_tag}{scope_tag}")
        lines.append(f"Path: {pkg['path']}")
        if pkg["specLayers"]:
            lines.append(f"Spec layers: {', '.join(pkg['specLayers'])}")
            for layer in pkg["specLayers"]:
                lines.append(f"  - .bscf/spec/{pkg['name']}/{layer}/index.md")
        elif contextdb:
            lines.append("Spec: provided by the project ContextDB binding")
        else:
            lines.append("Spec: not configured")
        lines.append("")

    # Also show shared guides
    guides_dir = repo_root / DIR_WORKFLOW / DIR_SPEC / "guides"
    if guides_dir.is_dir():
        lines.append("### Shared Guides (always included)")
        lines.append("Path: .bscf/spec/guides/index.md")
        lines.append("")

    return "\n".join(lines)


def get_context_packages_json(repo_root: Path | None = None) -> dict:
    """Get packages context as a dictionary (for --mode packages --json)."""
    if repo_root is None:
        repo_root = get_repo_root()

    pkg_info = get_packages_info(repo_root)
    repositories = get_repositories(repo_root)
    contextdb = _contextdb_summary(repo_root)

    if not pkg_info and repositories:
        result = {
            "mode": "polyrepo",
            "repositories": [
                {"id": name, "path": value.get("path", name), "type": value.get("type", "backend")}
                for name, value in repositories.items()
            ],
        }
        if contextdb:
            result["guidelineSource"] = "contextdb"
            result["contextdb"] = contextdb
        return result

    if not pkg_info:
        spec_dir = repo_root / DIR_WORKFLOW / DIR_SPEC
        layers = _scan_spec_layers(spec_dir)
        result = {
            "mode": "single-repo",
            "specLayers": layers,
        }
        if contextdb:
            result["guidelineSource"] = "contextdb"
            result["contextdb"] = contextdb
        return result

    default_pkg = get_default_package(repo_root)
    spec_scope = get_spec_scope(repo_root)
    task_pkg = _get_active_task_package(repo_root)
    result = {
        "mode": "monorepo",
        "packages": pkg_info,
        "defaultPackage": default_pkg,
        "specScope": spec_scope,
        "activeTaskPackage": task_pkg,
    }
    if contextdb:
        result["guidelineSource"] = "contextdb"
        result["contextdb"] = contextdb
    return result
