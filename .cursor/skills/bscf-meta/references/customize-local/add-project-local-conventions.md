# Add Project-Local Conventions

Often the user does not need to change BSCF mechanics; they need local AI to understand their team's conventions. In that case, prefer `.bscf/spec/` or a project-local skill instead of editing `bscf-meta`.

## Where To Put Things

| Content type | Location |
| --- | --- |
| Rules code must follow | `.bscf/spec/<layer>/` |
| Cross-layer thinking methods | `.bscf/spec/guides/` |
| AI capability for a project-specific flow | Platform-local skill |
| One-off task material | `.bscf/tasks/<task>/` |
| Session summary | `.bscf/workspace/<developer>/journal-N.md` |

## Create A Project-Local Skill

If the user wants AI to know "how this project customizes BSCF," create a local skill:

```text
.claude/skills/bscf-local/
└── SKILL.md
```

Example:

```md
---
name: bscf-local
description: "Project-local BSCF customizations for this repository. Use when changing this project's BSCF workflow, hooks, local agents, or team-specific conventions."
---

# BSCF Local

## Local Scope

This skill documents this repository's BSCF customizations only.

## Custom Workflow Rules

- ...

## Local Hook Changes

- ...

## Local Agent Changes

- ...
```

For multi-platform projects, place equivalent versions in other platform skill directories, or use `.agents/skills/` for platforms that support the shared layer.

## Write To `.bscf/spec/`

If the content is a coding convention, write it to spec. Examples:

```text
.bscf/spec/backend/error-handling.md
.bscf/spec/frontend/components.md
.bscf/spec/guides/cross-platform-thinking-guide.md
```

After writing it, update the corresponding `index.md` so AI can find the new rule from the entry point.

## Make The Current Task Use New Conventions

After writing a spec, add it to the current task context:

```bash
python3 ./.bscf/scripts/task.py add-context <task> implement ".bscf/spec/backend/error-handling.md" "Error handling conventions"
python3 ./.bscf/scripts/task.py add-context <task> check ".bscf/spec/backend/error-handling.md" "Review error handling"
```

## Do Not Store Project-Private Rules In `bscf-meta`

`bscf-meta` is a public skill for understanding BSCF architecture and local customization entry points. Put project-private content in:

- `.bscf/spec/`
- a project-local skill
- the current task
- workspace journal

This prevents future updates to BSCF's built-in `bscf-meta` from overwriting the team's own conventions.
