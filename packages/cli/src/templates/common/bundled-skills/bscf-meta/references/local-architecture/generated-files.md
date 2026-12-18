# Local Files Generated After Init

`bscf init` writes the BSCF runtime into the user project. Later, `bscf update` tries to update BSCF-managed template files, but it uses `.bscf/.template-hashes.json` to determine which files have already been modified by the user.

This page only describes files that are visible and editable inside the user project.

## `.bscf/`

```text
.bscf/
├── workflow.md
├── config.yaml
├── .developer
├── .version
├── .template-hashes.json
├── .runtime/
├── scripts/
├── spec/
├── tasks/
└── workspace/
```

| Path | Usually editable? | Notes |
| --- | --- | --- |
| `.bscf/workflow.md` | Yes | Local workflow documentation and AI routing rules. |
| `.bscf/config.yaml` | Yes | Project configuration, hooks, packages, journal line limits, and related settings. |
| `.bscf/spec/` | Yes | Project specs, intended to be updated regularly by users and AI. |
| `.bscf/tasks/` | Yes | Task material and research artifacts, maintained by the task workflow. |
| `.bscf/workspace/` | Yes | Session records, usually written by `add_session.py`. |
| `.bscf/scripts/` | Carefully | Local runtime. It can be customized, but only after understanding the call chain. |
| `.bscf/.runtime/` | No | Runtime state, usually written automatically by hooks/scripts. |
| `.bscf/.developer` | Carefully | Current developer identity. |
| `.bscf/.version` | No | BSCF version record used by update/migration logic. |
| `.bscf/.template-hashes.json` | No | Template hash record. Do not hand-write business rules here. |

## Platform Directories

Different platforms generate different directories. Common categories:

| Category | Example paths | Purpose |
| --- | --- | --- |
| hooks | `.claude/hooks/`, `.codex/hooks/`, `.cursor/hooks/` | Inject session context, workflow-state, and sub-agent context. |
| settings | `.claude/settings.json`, `.codex/hooks.json`, `.qoder/settings.json`, `.trae/hooks.json` | Tell the platform when to run hooks or plugins. |
| agents | `.claude/agents/`, `.codex/agents/`, `.kiro/agents/`, `.zcode/agents/` | Define agents such as `bscf-research`, `bscf-implement`, and `bscf-check`. |
| skills | `.claude/skills/`, `.agents/skills/`, `.qoder/skills/`, `.zcode/skills/` | Skills that auto-trigger or can be read by AI. |
| commands/prompts/workflows | `.cursor/commands/`, `.github/prompts/`, `.devin/workflows/`, `.zcode/commands/` | Explicit user-invoked command or workflow entry points. |

When modifying a platform directory, also confirm whether `.bscf/workflow.md` still describes the same flow.

## Meaning Of Template Hashes

`.bscf/.template-hashes.json` records the content hash from the last time BSCF wrote a template file. `bscf update` uses it to distinguish three cases:

| Case | Update behavior |
| --- | --- |
| File was not modified by the user | It can be updated automatically. |
| File was modified by the user | Prompt the user to overwrite, keep, or generate `.new`. |
| File is no longer a current template | It may be deleted, renamed, or preserved according to migration rules. |

When an AI customizes local BSCF files, it does not need to maintain hashes manually. It is normal for BSCF update to recognize the result as "modified by the user."

## Local Customization Boundaries

Editable by default:

- `.bscf/workflow.md`
- `.bscf/config.yaml`
- `.bscf/spec/**`
- `.bscf/scripts/**`
- Platform hooks, settings, agents, skills, commands, prompts, and workflows

Do not edit by default:

- Global npm install directory
- `node_modules/@baisui/bscf`
- BSCF GitHub repository source code
- Concrete state files under `.bscf/.runtime/**`
- Hash contents inside `.bscf/.template-hashes.json`

Switch to the BSCF CLI source-code perspective only when the user explicitly wants to contribute upstream.
