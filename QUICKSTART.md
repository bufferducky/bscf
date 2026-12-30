# BSCF 快速入门

[返回项目首页](README.md) · [系统讲解](GUIDE.md)

本教程以 Codex 为例。你会安装 BSCF，初始化一个可以运行测试的 Git 仓库，先记录项目的测试规范，再完成一项给 README 补测试说明的任务。练习结束时，你可以在任务归档中查到需求与审查记录，在开发者日志中查到本次会话摘要。

## 1. 安装命令行工具

在终端检查工具版本。BSCF CLI 要求 Node.js 18.17 或更新版本，项目脚本要求 Python 3.9 或更新版本。源码开发使用当前 Node.js LTS 与仓库指定的 pnpm 10.32.1。macOS、Linux 可直接使用本文的 Shell 示例。Windows 用户可在 Git Bash 或 WSL 中执行，Python 命令以初始化输出为准。

```sh
git --version
node --version
npm --version
python3 --version
bscf --version
```

如果最后一行已输出 `0.3.0`，可直接进入下一节。已有 BSCF 的项目，安装新版 CLI 后还要[更新项目接入](GUIDE.md#7-维护项目接入)。

### 从公网 npm 安装

等维护者确认 CLI 和 Core 的 0.3.0 都已发布，再执行以下命令。Registry 配置了 `@baisui:registry` 的机器也会为本次安装明确使用公网 npm。

```sh
npm install -g @baisui/bscf@0.3.0 --registry=https://registry.npmjs.org/ --@baisui:registry=https://registry.npmjs.org/
bscf --version
```

### 已收到本地安装包

确认 CLI 与 Core 为同一版本。把下面两个路径替换成实际收到的文件。

```sh
npm install -g /path/to/baisui-bscf-core-0.3.0.tgz /path/to/baisui-bscf-0.3.0.tgz
bscf --version
```

npm 从本地安装这两个包，并从已配置的 npm 仓库或缓存解析第三方依赖。完全离线时，所需第三方依赖也需已在缓存或可访问的镜像中。

### 从源码构建安装包

使用两个包的版本号均为 `0.3.0` 的 BSCF 源码，进入仓库根目录执行。其他版本以打包输出为准。

```sh
pnpm install --frozen-lockfile
pnpm build

package_dir="$(mktemp -d)"
pnpm --filter @baisui/bscf-core pack --pack-destination "$package_dir"
pnpm --filter @baisui/bscf pack --pack-destination "$package_dir"
npm install -g "$package_dir/baisui-bscf-core-0.3.0.tgz" "$package_dir/baisui-bscf-0.3.0.tgz"
bscf --version
```

本版应输出 `0.3.0`。如果命令不可用或显示旧版本，用 `command -v bscf` 和 `npm ls -g --depth=0` 核对安装位置。BSCF 的检查、策略评估和最终门禁统一使用 `bscf check`、`bscf evaluate` 和 `bscf verify`。

## 2. 准备目标 Git 仓库

已有可运行测试的项目时，进入该项目根目录，使用项目实际的测试命令替换本教程中的 `npm test`。请先确认要练习的改动范围，避免与本地正在进行的变更混在一起。

如果想从空仓库开始，下面的命令会在临时目录创建一个无第三方依赖的 Node.js 小项目，包含一条真实的单元测试。

```sh
demo_dir="$(mktemp -d)"
cd "$demo_dir"
git init
mkdir src test

cat > package.json <<'JSON'
{
  "name": "bscf-quickstart-demo",
  "private": true,
  "scripts": {
    "test": "node --test test/title.test.cjs"
  }
}
JSON

cat > src/title.cjs <<'JS'
module.exports = (title) => title.trim();
JS

cat > test/title.test.cjs <<'JS'
const test = require("node:test");
const assert = require("node:assert/strict");
const normalizeTitle = require("../src/title.cjs");

test("去掉标题两端的空格", () => {
  assert.equal(normalizeTitle("  BSCF  "), "BSCF");
});
JS

printf '# BSCF 入门练习\n' > README.md
npm test
```

确认输出有一条通过的测试。如果使用临时练习仓库，先将 `README.md`、`package.json`、`src/` 和 `test/` 提交为起始版本，审查时就有可比较的 Git 基线。若从旧工具切换，先保存要保留的规范、任务和日志，再在目标仓库接入这版 BSCF。

## 3. 初始化并连接 Codex

以下命令在**目标项目**运行，构建 BSCF 时所在的源码目录可以关掉。将 `your-name` 换成自己的开发者名。

```sh
bscf init --codex --user your-name --yes
python3 ./.bscf/scripts/get_context.py
python3 ./.bscf/scripts/task.py list
git status --short
```

- `--codex` 只为本次指定的平台生成接入文件。
- `--user` 初始化开发者身份，用于个人工作区和任务归属。非交互模式下显式传入，可避开本机未设置 Git 用户名的情况。
- `--yes` 跳过询问，遇到已有同名文件时保留原文件。仓库已有 `AGENTS.md` 时，可在其中补一句「开始修改前阅读 `.bscf/workflow.md` 和相关的 `.bscf/spec/`」。

全新接入时，`get_context.py` 应显示你的开发者名。以下入口适用于本教程中使用本地规范的练习项目。

| 看哪里 | 看到什么 |
| --- | --- |
| `.bscf/workflow.md` 和 `.bscf/spec/` | 内置工作流与规范骨架。 |
| `.bscf/tasks/00-bootstrap-guidelines/` | 首次填充规范的引导任务，打开其中的 `prd.md` 查看清单。 |
| `.agents/skills/` | `bscf-spec-bootstrap`、`bscf-brainstorm`、`bscf-continue` 等可调用技能。 |
| `.codex/hooks.json` | BSCF 注册的项目钩子，启用后可自动提供流程提示与子代理上下文。 |

首次交互运行 `bscf init` 时，BSCF 会询问项目规范来源。选择 ContextDB 后，知识库和策略包输入框预填 `gyl-specs` 与 `supply-backend`，确认后写入目标项目的 `.bscf/config.yaml`。已有配置和已有本地规范的项目沿用现状。

```yaml
contextdb:
  knowledge_base: gyl-specs
  policy_bundle: supply-backend
```

使用 `--yes` 时不会弹出规范来源选择，默认继续使用本地 `.bscf/spec`。需要在非交互初始化中选择 ContextDB 时，显式传入：

```sh
bscf init --codex --user your-name --yes \
  --knowledge-base gyl-specs --policy-bundle supply-backend
```

初始化会安装 BSCF 工作流和技能。ContextDB 项目的任务列表可以为空。新成员可以使用 `$bscf-spec-bootstrap` 查看配置，并在第一个开发任务开始时从项目根目录运行以下命令。

```sh
bscf context sync --ensure --task "<任务路径>" --json
bscf context check --task "<任务路径>" --json
```

打开 `entries[].file` 中与任务相关的规范。同步会比对远端版本并更新项目内的单份正文。若提示 `offline_reuse`，可先用本地缓存开发，联网后执行最终验收。已使用 ContextDB 的团队可以直接进入第 5 步。

### 让 Codex 加载项目上下文

在目标项目根目录开一个新的 Codex 会话。使用 Codex CLI 0.129 或更新版本时，在用户级 `~/.codex/config.toml` 的现有 `[features]` 表中加入 `hooks = true`。文件中没有该表时才新增表头。

```toml
[features]
hooks = true
```

较旧版本使用 `codex_hooks = true`。重开会话，信任目标项目后，在支持该命令的 Codex 界面运行 `/hooks` 查看并批准 BSCF 项目钩子。也可以显式调用 `$bscf-start`，让助手手动读取工作流与规范，再按这份教程继续。

练习中如果希望由 Codex 主会话完成实施和检查，在目标项目的 `.bscf/config.yaml` 中设置 `codex.dispatch_mode: inline`。默认的 `auto` 模式会尝试按角色调用子代理，实际使用还受宿主能力和项目约定影响。 [Codex 上下文与执行模式](GUIDE.md#3-codex-如何取得上下文)

### 加入已有 BSCF 项目

如果克隆下来的仓库已经有 `.bscf/` 和团队规范，仍在仓库根目录运行本节的初始化命令，将 `--user` 换成你自己的名字。团队已有任务或归档、且当前检出首次设置开发者身份时，列表中通常会出现 `00-join-<开发者标识>`。

1. 打开该任务目录下的 `prd.md`，请 Codex 按其中的入组指引带你熟悉项目。
2. 找到你要修改的包和它的规范入口，确认该包的检查命令及执行目录。有条件时先跑一次团队现有的检查，确认本地环境可用。
3. 入组后可直接去第 5 步做新任务，或去第 6 步续办同事交接给你的任务。第 4 步是首次接入项目时建立规范的练习。

## 4. 建立第一条项目规范

在 Codex 中发送下面的消息。存量项目可以把测试入口和目录替换成实际文件。

> 使用 $bscf-spec-bootstrap 处理 00-bootstrap-guidelines。请检查 package.json 的测试脚本和 test/ 下的现有测试，找出实际执行目录、命令、测试组织方式和预期结果。先给我看规范草稿，确认后写入适用的 .bscf/spec/ 页面并更新索引。

对于练习仓库，规范可以写成「从仓库根目录执行 `npm test`，由 `package.json` 调用 `node --test test/title.test.cjs`。成功时会报告一条通过的测试」。审查时打开引用文件确认命令确实存在。只填充当前项目已有依据的规则，然后按 `00-bootstrap-guidelines/prd.md` 的指引归档这项引导工作。

## 5. 规划并完成第一个任务

### 确认需求和实施范围

在 Codex 里发起下面的请求。

> 使用 $bscf-brainstorm，为这个项目的 README 增加运行测试的说明。范围限于 README。请确认创建任务，先写清验收条件，等我确认规划后再实施。验收时要能从仓库根目录照着说明运行测试，并看到实际通过结果。

如果助手询问是否创建任务，确认创建。打开任务目录的 `prd.md`，核对它写清楚了目标、改动范围和验收条件。这个练习的 PRD 可以像下面这样写。复杂任务才需要再补设计与实施计划。

```markdown
# 补充项目测试说明

## 目标

第一次打开仓库的人能照着 README 运行测试。

## 改动范围

只调整 README 的测试说明。现有测试和测试脚本继续作为验收基线。

## 验收条件

- AC-1：README 指明在仓库根目录运行 `npm test`。
- AC-2：按 README 操作，终端报告 1 条测试通过。
```

### 开始实施，核对证据

确认规划后，在激活任务前按项目约定切换到工作分支。临时练习仓库可以在原分支上创建完任务，再执行 `git switch -c docs/first-bscf-task`。这样任务基线分支与实施分支分开，归档时能通过分支检查。随后请助手开始实施，读取第 4 步的规范并修改 README。用终端查看任务状态和实际差异。

```sh
python3 ./.bscf/scripts/task.py list --status in_progress
git diff -- README.md
npm test
```

若 README 是新建的未跟踪文件，直接打开文件或通过 `git status --short` 定位。核对实际差异只包含约定的文档改动，并让助手报告审查范围、执行命令、执行结果和剩余问题。检查失败后，先修复差异再重新运行相关检查。

对照示例 PRD，AC-1 的依据是 README 中的执行目录和命令，AC-2 的依据是实际运行输出。把两条结果分别写清，下一次接手的人就能看出哪条已经验证、哪条还需要跑。项目需要通过 CLI 留证时，可以沿用这两个验收编号。 [检查、审查与验收](GUIDE.md#5-检查审查与验收)

### 交付并归档

复核结果后，按项目的 Git 约定自行提交已交付的变更。若项目把初始化生成的规范与配置也纳入版本管理，请先明确它们与本任务的归属。完成工作提交后，在 Codex 调用 `$bscf-finish-work`，归档已完成任务并记录本次会话。

```sh
python3 ./.bscf/scripts/task.py list-archive "$(date +%Y-%m)"
python3 ./.bscf/scripts/get_context.py --mode record
```

带月份的命令会列出该月的任务目录名。归档任务可在 `.bscf/tasks/archive/<年-月>/` 中打开。开发者日志在 `.bscf/workspace/<开发者名>/`。新项目默认由开发者决定是否将这些文件纳入后续提交。

## 6. 暂停后继续

如果在第 5 步中途暂停，先从 `python3 ./.bscf/scripts/task.py list` 确认任务目录。进入相同仓库的新 Codex 会话，发送下面的消息。

> 请使用 $bscf-continue 续办任务 <实际任务目录>。先读 PRD、检查当前差异和已有审查记录，再告诉我下一步。如果目前仍在规划阶段，等我确认后再开始实施。

已有的 PRD、计划和验证记录随仓库保留。活动任务的关联按会话保存，新会话可能需要根据给定的任务目录重新关联。若工作已经交付并归档，可直接从归档目录查阅历史。

如果是同事交接，除了任务目录，还应确认工作分支，以及上一会话提到的变更或审查报告在本地是否可见。常见的接续方式如下。

| 接手时看到的情况 | 下一步 |
| --- | --- |
| 任务仍是 `planning`，只有需求草稿 | 对照用户要求补齐范围和验收条件，确认规划后再实施。 |
| 任务是 `in_progress`，已有代码差异且尚未检查 | 先浏览差异和剩余事项，再对照 PRD 完成实施或检查。 |
| 已有通过的审查记录 | 核对报告针对的分支和代码版本。证据仍适用时继续交付，输入变化时重跑受影响的检查。 |

## 常见问题

| 现象 | 如何定位 |
| --- | --- |
| `bscf --version` 找不到命令或显示旧版本 | 用 `command -v bscf` 检查路径，核对 npm 全局安装位置和旧别名。若刚修改终端环境，重开终端后再试。 |
| 初始化提示缺少 Python | 确认当前终端能调用 Python 3.9 或更新版本，再重试初始化。 |
| 找不到开发者身份 | 在项目根目录运行 `python3 ./.bscf/scripts/init_developer.py your-name` 后，用 `get_context.py` 核对。 |
| Codex 看不到 BSCF 的技能和阶段提示 | 确认从目标项目根目录开启了新会话，检查 `.agents/skills/`、用户级钩子开关和审核状态。可先显式调用 `$bscf-start`。 |
| 终端查询当前任务返回空 | 运行 `task.py list` 找到任务，在 Codex 会话中指定它继续。普通终端可能没有对应的 Codex 会话身份。 |
| 收尾提示还有本任务的未提交文件 | 核对本任务差异与审查结果，按项目约定处理工作提交，再调用 `$bscf-finish-work`。 |
| 归档提示任务分支与基线分支相同 | 核对 `task.json` 中的 `branch` 和 `base_branch`。若实际已在工作分支，用 `task.py set-branch <任务> <实际工作分支>` 修正后重试。 |
