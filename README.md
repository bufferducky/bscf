# BSCF

BSCF gives a project an AI-assisted workflow for planning, implementation, review, and resuming work in a new session. The team pilot uses Codex.

[简体中文](README_CN.md)

## Install the pilot

Build and pack the two packages with Node.js, pnpm, and Python 3.9 or newer available:

```sh
pnpm install --frozen-lockfile
pnpm build
pnpm --filter @baisui/bscf-core pack --pack-destination /path/to/packages
pnpm --filter @baisui/bscf pack --pack-destination /path/to/packages
```

If `bscf` still resolves to `bs-code-flow`, install the companion package that removes the short alias first. The companion tool still runs as `bs-code-flow`.

```sh
npm install -g /path/to/packages/baisui-bs-code-flow-0.14.1.tgz
npm install -g /path/to/packages/baisui-bscf-core-0.1.0.tgz /path/to/packages/baisui-bscf-0.1.0.tgz
bscf --version
```

npm downloads ordinary third-party dependencies from your configured registry or uses its cache. Both BSCF packages are provided by the local archives.

## Use BSCF in a project

```sh
cd /path/to/new-project
bscf init --codex
```

Open a new Codex session in that project. The generated `.bscf/workflow.md` describes each phase. Project guidance lives in `.bscf/spec/`. BSCF installs `bscf-*` skills under `.agents/skills/` and project hooks under `.codex/`. Start with `$bscf-brainstorm` or use `$bscf-continue` to resume a task. Approve the project hooks in Codex if prompted.

The `native` workflow and blank specification scaffolding are included in the package. To install other templates, provide a registry you control or trust:

```sh
bscf init --codex --registry gh:your-org/templates --template project-spec
bscf workflow --list --workflow-source gh:your-org/templates
```

See `bscf init --help` for the other available platform flags. Codex is the pilot's live-tested client.

## Update and uninstall

Install the next pair of archives, then run `bscf update --dry-run` and `bscf update` in an existing BSCF project. The pilot starts from a fresh install. Save any old project data you want to retain before switching environments.

Run `bscf uninstall --dry-run` before uninstalling. Uninstall removes the project's entire `.bscf/` directory, including tasks, specifications, and journals. Save those files before proceeding.

## License and origin

BSCF is based on [Trellis by Mindfold](https://github.com/mindfold-ai/Trellis). See [COPYRIGHT](COPYRIGHT), [LICENSE](LICENSE), and the [upstream archive](archive/README.md).
