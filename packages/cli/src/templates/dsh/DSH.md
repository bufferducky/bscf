# BSCF on DeepSeek Harness (dsh)

dsh is a **class-2 pull-based** BSCF host: no session-start hook auto-injects
workflow context, so the agent loads the BSCF skills on demand through its
skill-loader tool.

| Capability | Status |
| --- | --- |
| Skills (`.agents/skills/bscf-*/SKILL.md`) | Works — dsh discovers this shared root natively |
| Entry skills (`.dsh/skills/bscf-*/SKILL.md`) | Works — dsh's own project skill root (highest rank) |
| Context hooks | None — pull-based: skills read `.bscf/` files directly |
| Sub-agents | None shipped — implement/check/research run inline via the workflow skills |

## Quick start

```bash
bscf init --dsh -u your-name
dsh web        # or: dsh --profile headless "start a BSCF task for ..."
```

In dsh:

1. Open a session in the project root and describe the work in natural
   language. For a new task the agent should load the `bscf-start` skill,
   which reads the current task state from `.bscf/` and routes to
   `bscf-brainstorm` (unclear requirements), `bscf-before-dev` (about to
   write code), `bscf-check` (done coding), or `bscf-update-spec`
   (learned something worth capturing).
2. Entry skills are `bscf-start` / `bscf-continue` / `bscf-finish-work`
   in `.dsh/skills/`. You can also ask for them by name at any time.
3. Type `/bscf:finish-work` is a slash-command convention from other hosts —
   dsh has no slash palette, so say "finish the bscf task" instead, and the
   agent loads `bscf-finish-work`.

## File map

- `.agents/skills/` — auto-triggered workflow skills (`bscf-before-dev`,
  `bscf-brainstorm`, `bscf-check`, `bscf-break-loop`,
  `bscf-update-spec`) plus the bundled `bscf-meta` /
  `bscf-spec-bootstrap` / `bscf-session-insight` skills. Byte-identical
  to Codex / Gemini CLI / Pi / Kimi writes into the same shared root.
- `.dsh/skills/` — dsh-private entry skills (`bscf-start` /
  `bscf-continue` / `bscf-finish-work`).
- `.bscf/` — specs, tasks, workspace memory, and the shared scripts the
  skills invoke (`get_context.py`, `task.py`, ...).

## Notes

- Skill scripts pass `--platform dsh` to `get_context.py`; the value is used
  as a platform-scoped context key.
- The shipped `minimal` agent preset composes only `bash` +
  `str_replace_editor`; the default presets include `web_search` and the
  filesystem/terminal tools the skills assume.
- dsh has no project-level sub-agent definition surface, so BSCF ships no
  `bscf-implement` / `bscf-check` / `bscf-research` agent prompts
  here — the workflow skills run those phases inline in the main session.
