# BSCF

BSCF 为项目提供需求规划、实施、审查和跨会话续办流程。首版团队试用使用 Codex。

[English](README.md)

## 构建并安装试用版

准备 Node.js、pnpm 和 Python 3.9 或更新版本，将 Core 和 CLI 打包到同一目录。

```sh
pnpm install --frozen-lockfile
pnpm build
pnpm --filter @baisui/bscf-core pack --pack-destination /path/to/packages
pnpm --filter @baisui/bscf pack --pack-destination /path/to/packages
```

如果当前的 `bscf` 指向 `bs-code-flow`，先升级配套工具，释放短命令。原工具继续使用全名 `bs-code-flow`。

```sh
npm install -g /path/to/packages/baisui-bs-code-flow-0.14.1.tgz
npm install -g /path/to/packages/baisui-bscf-core-0.1.0.tgz /path/to/packages/baisui-bscf-0.1.0.tgz
bscf --version
```

npm 会使用其当前配置的仓库或缓存获取第三方依赖，两份 BSCF 包从本地安装。

## 在项目中启用 BSCF

```sh
cd /path/to/new-project
bscf init --codex
```

在项目目录打开一个新的 Codex 会话。各阶段入口见 `.bscf/workflow.md`，项目规范放在 `.bscf/spec/`。BSCF 将 `bscf-*` Skill 写入 `.agents/skills/`，将项目 Hook 写入 `.codex/`。新任务可以从 `$bscf-brainstorm` 开始，已有任务使用 `$bscf-continue` 续办。若 Codex 提示审核项目 Hook，确认后继续。

试用包内置 `native` 工作流及空白规范骨架。需要额外模板时，显式指定可信来源。

```sh
bscf init --codex --registry gh:your-org/templates --template project-spec
bscf workflow --list --workflow-source gh:your-org/templates
```

其他平台的安装参数见 `bscf init --help`。首版真实会话验收使用 Codex。

## 更新与卸载

安装下一版的两份 `.tgz` 后，在已有 BSCF 项目执行 `bscf update --dry-run` 预览，然后执行 `bscf update`。从旧工具切换时按全新安装处理，请先保存需要保留的项目数据。

卸载前执行 `bscf uninstall --dry-run` 预览。正式卸载会删除整个 `.bscf/`，包括任务、规范和日志，请先保存要保留的内容。

## 许可与来源

BSCF 基于 Mindfold 的 [Trellis](https://github.com/mindfold-ai/Trellis) 二次开发。详见 [COPYRIGHT](COPYRIGHT)、[LICENSE](LICENSE) 和[上游归档](archive/README.md)。
