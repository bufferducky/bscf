<!-- BSCF:START -->
# BSCF Instructions

These instructions are for AI assistants working in this project.

This project is managed by BSCF. The working knowledge you need lives under `.bscf/`:

- `.bscf/workflow.md` — development phases, when to create tasks, skill routing
- Development guidelines — supply-chain frontend and backend tasks use the pinned ContextDB `gyl-specs` documents. Projects using local specs read `.bscf/spec/` before writing code.
- `.bscf/workspace/` — per-developer journals and session traces
- `.bscf/tasks/` — active and archived tasks (PRDs, research, jsonl context)

If a BSCF command is available on your platform (e.g. `/bscf:finish-work`, `/bscf:continue`), prefer it over manual steps. Not every platform exposes every command.

If you're using Codex or another agent-capable tool, additional project-scoped helpers may live in:
- `.agents/skills/` — reusable BSCF skills
- `.codex/agents/` — optional custom subagents

Managed by BSCF. Edits outside this block are preserved; edits inside may be overwritten by a future `bscf update`.

<!-- BSCF:END -->
