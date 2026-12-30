# BSCF 系统讲解

[返回项目首页](README.md) · [快速入门](QUICKSTART.md)

本文说明一次 BSCF 会话读取哪些资料、任务如何推进、检查结果如何复用，以及团队怎样维护这些配置。交互示例采用 Codex，同一套项目工作流和规范可以供其他已接入的客户端读取。

## 1. 项目、任务与会话

BSCF 将三类信息保存在不同位置。项目级规范解释团队长期怎样工作，任务目录解释这一次要交付什么，会话记录解释某个开发者刚做了什么。编码助手可以在新会话中沿着这些文件恢复工作。汇总 Workspace 可以包含多个独立 Git 仓库，执行检查时才确定仓库范围。

```text
项目根目录/
├── AGENTS.md                    项目入口
├── .agents/skills/              编码助手可调用的 BSCF 技能
├── .codex/                      Codex 的钩子、代理与项目配置
└── .bscf/
    ├── config.yaml              开发模式、包定义、生命周期钩子等配置
    ├── workflow.md              规划、执行、收尾流程
    ├── spec/                    项目规范和跨包协作约定
    ├── tasks/                   任务材料、检查记录与归档
    ├── workspace/               按开发者组织的会话日志与索引
    └── .runtime/sessions/       本地会话到活动任务的关联
```

首次初始化项目时，提供开发者身份会生成 `00-bootstrap-guidelines`，供项目维护者建立初始规范。已有 BSCF 项目在新成员首次接入时，可通过初始化生成 `00-join-<开发者标识>` 引导任务，帮助其了解已有规则。已接入的同一开发者再次配置客户端时，按初始化输出检查新增了哪些客户端文件。

开发者身份 `.bscf/.developer` 和会话指针是本地资料。团队共享哪些任务、规范和日志，由仓库的版本管理约定决定。新安装默认 `session_auto_commit: false`，会话记录与归档操作写入文件，由开发者自行审核和提交。旧配置如果省略这个字段，应先核对其实际行为；内置收尾命令在归档和记录日志时显式使用 `--no-commit`。

## 2. 一次任务如何推进

```mermaid
flowchart TD
    A["描述变更与验收方式"] --> B{"是否采用任务流程"}
    B -->|"直接处理"| C["读取适用规范并完成小改动"]
    B -->|"用户确认建任务"| D["规划<br/>task.json 状态为 planning"]
    D --> E["写 PRD<br/>复杂任务补设计与实施计划"]
    E --> F["按执行方式准备必要上下文"]
    F -->|"评审规划并确认开始"| G["task.py start<br/>状态变为 in_progress"]
    G --> H["实施、检查、审查"]
    H -->|"发现问题"| G
    H -->|"检查通过"| I["更新适用规范并交付"]
    I --> J["归档后状态为 completed<br/>记录开发者日志"]
```

简单咨询和小改动可以直接完成。采用任务流程时，确认建任务与确认开始实施是两个操作。规划阶段先把问题和验收标准写下来，确认后才进入实施。执行中要是发现需求遗漏，可回头确认并更新规划，再继续修改。

### 规划阶段写什么

| 文件 | 内容和用法 |
| --- | --- |
| `task.json` | 任务标识、状态、负责人、包、分支、父子关系等元数据。通过 `task.py` 管理。 |
| `prd.md` | 目标、纳入范围、排除范围、验收条件与必要背景。轻量任务通常有一份 PRD 即可。 |
| `design.md` | 复杂任务的边界、数据流、接口、失败处理和兼容性。 |
| `implement.md` | 复杂任务的实施顺序、逐步验证、回退条件以及依赖。 |
| `research/` | 规划时查明的项目现状、来源和需要跨会话复用的依据。 |
| `implement.jsonl`、`check.jsonl` | 分别给实施和检查子代理提供关联的规范与调研资料。 |

例如重构一个模块，PRD 可以写「调整内部职责划分」「保留对外接口、错误返回和原有数据兼容性」「现有回归测试通过」。设计文档再说明如何迁移调用链，实施计划写出先跑哪条回归测试、出现哪种差异时回退。

### 跨包任务拆分示例

假设管理端列表新增状态筛选，前端和接口分别在两个包里。父任务的验收可以写「选择状态后，界面只显示匹配项；清空筛选后恢复完整列表」。接口子任务确认参数、空值默认行为和接口测试。前端子任务确认请求参数、筛选重置和界面交互。接口约定确认后再联调，由父任务检查完整用户路径。

先用 `get_context.py --mode packages` 查包名。已经有父任务时，可以用以下命令添加接口子任务。示例假设项目用 `api` 标识接口包，运行前把第一行换成实际父任务路径。

```sh
parent_task=".bscf/tasks/实际父任务目录"
python3 ./.bscf/scripts/task.py create "实现列表状态筛选接口" \
  --description "定义状态筛选参数与默认行为，并验证匹配和清空场景" \
  --package api --parent "$parent_task" --no-start
```

建完后用 `task.py list` 核对层级。父子关系用于呈现交付范围和进度，接口确认、前端接入、联合验收等顺序写进父任务的实施计划。

### 用脚本查看、创建与切换

在项目根目录运行 `python3 ./.bscf/scripts/task.py --help` 查看可用命令。以下列出日常会用到的入口。示例中的 `"$task_dir"` 表示从列表或创建命令得到的实际任务路径。

| 操作 | 命令 |
| --- | --- |
| 查看自己的任务 | `python3 ./.bscf/scripts/task.py list --mine` |
| 查看当前会话绑定的任务及来源 | `python3 ./.bscf/scripts/task.py current --source` |
| 评审规划后激活任务，或重新关联已有实施任务 | `python3 ./.bscf/scripts/task.py start "$task_dir"` |
| 清除当前会话关联，保留任务状态和文件 | `python3 ./.bscf/scripts/task.py finish` |
| 归档已交付的任务并跳过自动提交 | `python3 ./.bscf/scripts/task.py archive "$task_dir" --no-commit` |
| 查看哪几个月有归档及任务数量 | `python3 ./.bscf/scripts/task.py list-archive` |
| 查看某月归档的具体任务名 | `python3 ./.bscf/scripts/task.py list-archive 2026-12` |

创建任务时填写简短中文标题和交付描述。脚本自动生成 `MM-DD-中文任务名`。如果标题中有云效工作项编号，例如 `DEMO-123 补充项目测试说明`，目录名为 `MM-DD-DEMO-123-补充项目测试说明`。使用 `--no-start` 可先创建规划任务，再在需要的会话中激活。

```sh
python3 ./.bscf/scripts/task.py create "补充项目测试说明" \
  --description "在 README 写明测试执行目录和命令，并核对运行结果" \
  --no-start
```

普通终端可能缺少会话身份。这时 `task.py start` 可更新任务状态，同时提示未保存活动任务指针。需要在无宿主的脚本测试中模拟会话时，可以给几条相关命令传入相同的 `BSCF_CONTEXT_ID`。常规操作建议在实际 Codex 会话中指定任务并使用 `$bscf-continue`。

任务激活到归档期间通常保持 `in_progress`。例如换会话时，助手还要查看是否已有实施差异、是否已审查以及结果是否仍有效。归档将状态写为 `completed`，移动整个任务目录到 `.bscf/tasks/archive/<年-月>/`，并清理关联到该任务的会话指针。

## 3. Codex 如何取得上下文

```mermaid
sequenceDiagram
    actor U as 开发者
    participant M as Codex 主会话
    participant H as 项目钩子
    participant F as 项目文件
    participant A as 实施或检查子代理
    U->>M: 打开项目并发送请求
    M->>F: 读取 AGENTS.md 与适用技能
    M->>H: UserPromptSubmit
    H->>F: 查会话关联、任务状态和 workflow.md
    H-->>M: 返回当前阶段提示
    opt 使用子代理
        M->>A: 派发角色并指定任务路径
        A->>H: SubagentStart
        H->>F: 读取任务产物和对应 JSONL 引用
        H-->>A: 注入该角色所需上下文
    end
```

`UserPromptSubmit` 读取 `task.json` 的当前状态，再从 `workflow.md` 找对应的 `[workflow-state:...]` 段落。它给主会话提供下一步提示。子代理启动时，`SubagentStart` 按角色读取对应的上下文清单，再附上 PRD、设计和实施计划等已有产物。原生注入不可用时，可以让助手从明确的任务路径自行读取。

Codex 的执行方式由 `.bscf/config.yaml` 控制。默认 `auto` 模式按照项目和宿主允许的能力使用子代理。`inline` 模式由主会话修改和检查，适用于想在单一会话处理的小改动。

```yaml
codex:
  dispatch_mode: inline
```

### 给子代理准备什么

实施清单放实施会遵循的规范，检查清单放审查范围和实际检查入口。用相对项目根目录的路径和一句理由说明作用。涉及源码时，实施或检查代理可按任务自行查阅相应目录。

```jsonl
{"file":".bscf/spec/backend/index.md","reason":"后端规范入口，先确认适用的接口和错误处理约定"}
{"file":".bscf/spec/backend/testing.md","reason":"记录该包的回归检查命令和执行目录"}
```

以上是示例结构，引用前先确认项目有这些文件。可以直接编辑 JSONL，也可以使用 `task.py add-context <任务> implement|check <文件> <理由>` 添加条目。用 `task.py validate <任务>` 检查引用，再用 `task.py list-context <任务>` 复核清单。实际启用子代理时，已生成的实施和检查清单各应有真实条目。只剩示例占位时，任务启动检查会提示补充内容。内联模式下由主会话直接加载相关规范。

需要定位当前状态时，可以运行以下命令。

```sh
python3 ./.bscf/scripts/get_context.py
python3 ./.bscf/scripts/get_context.py --mode packages
python3 ./.bscf/scripts/get_context.py --mode phase --step 2.2 --platform codex
```

## 4. 写一份能用于审查的项目规范

从实际代码和现有检查脚本提取规则。每条规范写清适用范围、做法、项目中的例子，以及能核对结果的检查。跨任务重复出现的意见可以整理成规则，一次性决策或排查过程继续保存在任务材料里。

例如，为快速入门里的 Node.js 练习仓库写测试规范时，可以用以下内容。

> 在仓库根目录运行 `npm test`，该脚本通过 `node --test test/title.test.cjs` 执行标题测试。新增标题规范化场景时，在同一文件按现有的输入与预期输出方式补用例。修改说明中的测试命令后，从仓库根目录按文档实际执行一次。

单包项目通常在 `.bscf/spec/<技术层>/index.md` 放入口。多包项目可用 `.bscf/config.yaml` 的 `packages` 声明包，再在 `.bscf/spec/<包名>/<技术层>/index.md` 定位对应层的规范。例如后端包新增接口时加载自己的接口、错误处理和测试规则，前后端都受某个字段约束时再查看 `.bscf/spec/guides/` 下的共同说明。

审查第一版规范时，逐条核对命令是否能跑、路径是否存在、示例能否代表当前做法。缺少依据的条目可以留待有实际案例时补充。修复重复故障后，用 `$bscf-update-spec` 将已经验证的预防措施写回适用规则。

### 把重复出现的审查意见写成规范

假设团队多次在审查中发现分页接口漏写排序约定。修复本次问题后，可以按下面的方式记录，方便下一次实施与审查复用。

| 放在哪里 | 这个例子记录什么 |
| --- | --- |
| 本次任务的 PRD 与审查报告 | 哪个接口出现了顺序不一致、怎么复现、这次补了哪个回归用例和实际结果。 |
| 对应包的接口规范 | 哪类列表接口需要固定排序，排序字段相同时采用哪个字段作为次序，项目里已有哪个接口可参照。 |
| 对应包的检查清单 | 分页改动后核对同序数据跨页时是否出现重复或遗漏，并从规范指定的目录运行相关用例。 |

如果排序规则只适用于一个接口，就写明这个边界。之后相关任务引用这条规范时，检查者也能知道应核对哪一种行为。

## 5. 检查、审查与验收

**采用基础工作流时**，按项目规范运行 lint、类型检查和测试，核对变更是否覆盖 PRD 的验收条件。内置 `.bscf/scripts/review_evidence.py` 只用于保存可选的报告文件。常规顺序是用 `capture` 捕获输入，在任务的 `validation/code-review/<检查编号>/report.md` 记录实际范围与结果，再用 `record` 保存报告元数据。它不写入交付证据，也不替代 `bscf verify`。

**需要显式 CLI 证据时**，运行 `bscf check`、`bscf evaluate` 和 `bscf verify`。这组命令在任务中读写 `evidence.json`，使用的输入包含 Git 状态、任务产物和上下文。普通终端有多个任务时显式传入 `--task`，可以直接用任务目录名，也可以传 `.bscf/tasks/...` 形式的路径。

`bscf check` 优先使用任务显式填写的 `repositories[]`，其次使用上一次检查的范围。首次检查可以直接从有初始提交的 Git 工作树运行。从多仓库工作区根目录运行时，BSCF 自动选择有未提交改动的研发仓库。`knowledge_base` 下的仓库自动排除，其他知识库可以在登记项中设置 `role: knowledge`。跨仓范围内存在已经提交且工作树干净的仓库时，请在 `repositories[]` 中显式列出任务涉及的仓库，并通过 `base` 提供各仓库原始基线的完整提交 SHA。如果确认任务改动均未提交，可以用 `bscf check --worktree-only` 确认当前 HEAD 可作为基线。

| 命令 | 作用和应检查的结果 |
| --- | --- |
| `bscf check` | 运行配置的 lint、类型检查、测试或插件，并保存命令与结果。`--command` 在每个选中仓库执行，`--repo-command` 只在指定仓库执行。 |
| `bscf evaluate` | 对存在策略规则的任务，根据检查证据和策略记录逐规则评估结果。可以使用同步到任务的策略，也支持显式提供 JSON 策略包或 Markdown 策略文档。 |
| `bscf verify` | 核对当前输入、检查结果、策略评估、验收映射和警告处理，并写入唯一最终门禁结论。 |

多仓任务可以把通用检查与各仓库专属命令放在同一次检查中。例如，任务涉及 `api` 和 `web` 两个仓库时，下面的命令会在两个仓库分别运行 Git 检查，在各自根目录运行对应的测试。

```sh
bscf check --task "$task_dir" --json \
  --command '["git","diff","--check"]' \
  --repo-command '{"repo":"api","argv":["mvn","-pl","service","-am","test"]}' \
  --repo-command '{"repo":"web","argv":["npm","test"]}'
```

- 两种参数都可重复，先执行通用命令，再按传入顺序执行该仓库的专属命令。`repo` 必须匹配已选中的仓库 ID，不能用它缩小任务范围。
- 提供任一命令参数都会替代本轮配置的常规命令。插件与跨仓检查仍按原规则执行。固定命令可以写入 `.bscf/checks.json` 的全局 `commands`，或按仓库配置为 `{"repositories":{"api":{"commands":[["mvn","test"]]},"web":{"commands":[["npm","test"]]}}}`。采用按仓库配置时，每个选中仓库都要有命令，漏配会在执行前报错。
- `check --json` 返回 `baseline_warnings` 时，请先核对原始提交。即使命令全部通过，未确认基线仍会阻断 `verify`。
- 旧脚本生成的同一任务空白 `pending` 记录会在重新检查时升级。带历史结果的旧格式需先核实任务、基线和已有证据。检查后若输入变化，按提示核查仓库快照、任务材料或上下文，再重新检查、按需评估并验证。

以快速入门的测试说明任务为例，可将下列结构保存为 `acceptance.json`。实际执行后填写观察到的结果，`id` 对应 PRD 中的验收条目。

```json
{
  "items": [
    {
      "id": "AC-1",
      "status": "passed",
      "evidence": "已核对 README 的执行目录，从仓库根目录运行 npm test，1 条测试通过"
    }
  ]
}
```

先把仓库内的验收映射、审查报告等证据文件准备好，再捕获检查快照。以下命令假设项目当前没有需要评估的结构化策略，并且全量审查已经确认没有阻塞与验证缺口。将第一行替换成实际任务路径。

```sh
task_dir=".bscf/tasks/实际任务目录名"
bscf check --task "$task_dir" --command '["npm","test"]'
bscf evaluate --task "$task_dir"
bscf verify --task "$task_dir" --acceptance acceptance.json
```

如果检查后又修改了代码、暂存区或任务输入，重新执行相关检查和评估，再执行验证。运行成功的测试、策略结果和最终交付证据分别由命令记录。

例如测试已经通过，随后修正了 README 里的执行目录，旧检查所记录的快照就与当前版本不同。先按新说明核对命令，再为当前版本重新检查、评估和验证。若卡在验收映射缺项，先按 PRD 补齐该条的真实证据。

## 6. 接入 ContextDB 交付门禁

ContextDB 可为已经运转的项目提供团队知识和结构化规则。在线检索需要本机可用的 `ctxdb` 及对应知识库配置。本地演练可以通过 `--manifest` 提供 JSON 清单。清单包含 `snapshot_id` 和 `documents`，每份文档可提供 `kb_id`、`doc_id`、`text`、`required`。项目中常规的规范文件和任务流程可独立运行。

```mermaid
flowchart LR
    A["ContextDB 知识库"] -->|"context search"| R["任务引用回执<br/>knowledge-receipts.json"]
    A -->|"context sync"| B["项目文档缓存<br/>.bscf/cache/contextdb/"]
    M["本地 JSON 清单"] -->|"context sync"| B
    B --> C["任务缓存引用<br/>knowledge-cache/pins.json"]
    P["同步到任务的策略<br/>context-state.json"] --> E["检查、评估、验证记录<br/>evidence.json"]
    R --> E
    C --> G["bscf verify<br/>检查 freshness 并完成门禁"]
    E --> G
```

1. **检索。** 使用 `bscf context search "测试规范" --kb <知识库名> --task <任务路径>` 查找资料。任务回执保存查询和来源摘要，便于后续辨认引用依据。
2. 开始或恢复任务时运行 `bscf context sync --ensure --task <任务路径> --json`。联网时按文档 ID 比对云端清单和本地摘要，只下载有变化或损坏的正文。使用本地清单时显式指定 `--manifest <文件>`。
3. 用 `bscf context check --task <任务路径> --json` 检查本地绑定，打开 `entries[].file` 查阅当前任务适用的文档。项目缓存按知识库保存一份最新正文，Markdown 使用中文标题，同名冲突时加文档标识。首次同步会迁移旧路径并清理已确认归属的历史文件。回执保留当时的文档 ID、摘要和时间。
4. `bscf verify --task <任务路径> --acceptance <验收映射>` 在放行前再次核对版本。适用的规则或共享指南发生变化时，重新读取变更内容，执行 `check`、`evaluate` 和 `verify`。只更新其他规则包的正文时可沿用当前任务证据。
5. 断网时，已绑定且本地校验完整的任务可以继续开发，`offline_reuse` 表示复用了本地版本。联网后再执行最终验证。日常同步自动清理旧版，手动执行 `bscf context cache gc --json` 可回收历史文件和无任务引用的缓存。

| 返回或提示 | 处理方式 |
| --- | --- |
| `current` | 缓存与任务引用一致，可继续验证当前任务证据。 |
| `stale` | 门禁会尝试同步一次。若输入发生变化，按变化后的资料重新检查、评估和审查。 |
| `missing` 或 `unknown` | 核对是否已经同步、任务路径是否正确，并检查缓存和引用记录。 |
| 证据已过期或缺验收记录 | 查看 `--json` 的验证结果，补齐真实记录或复跑失效步骤后再验证。 |

### 按仓库选择必检规则

单端项目可直接设置 `contextdb.policy_bundle`。在同一工作区管理多个仓库时，可在 `.bscf/config.yaml` 顶层增加 `policy_routes`。键为仓库相对工作区根目录的路径，值为知识库中发布的规则包 ID。

```yaml
contextdb:
  knowledge_base: gyl-specs
  policy_bundle: supply-backend

policy_routes:
  web: supply-frontend
  mini-app: supply-frontend
  api: supply-backend
```

建任务时在 `task.json.repositories` 声明涉及的仓库，或用 `package` 指定项目。BSCF 同时检查映射仓库的 Git 工作区，已暂存、未暂存和未跟踪的文件都可能使任务额外加载一端的规则。其他任务遗留的改动也会计入。未匹配的项目使用默认包。跨端任务合并两端规则，缺少任一指定规则包或出现重复规则 ID 时会报错。独立工作区各自执行门禁。

开发前执行 `bscf context sync --ensure --task <任务路径> --json`，核对 `rules`。仓库范围变化后重新同步并运行 `bscf check --task <任务路径> --json`，按最新的 `binding` 提交逐条评估。缺少必检评估时，`evaluate` 和 `verify` 都会阻断。

## 7. 维护项目接入

### 更新版本与模板

`bscf --version` 显示当前 CLI 版本，`.bscf/.version` 记录项目模板版本。先按[安装说明](QUICKSTART.md#1-安装命令行工具)升级 CLI。使用本地包时要同时安装 Core。然后在每个已接入的项目根目录预览并同步。

```sh
bscf --version
bscf update --dry-run
bscf update
```

如果输出明确提示项目存在待迁移的文件，查看迁移提示和预览后按版本说明使用 `bscf update --migrate`。团队定制了工作流或客户端配置时，先核对这些文件的差异。外部规范模板可用 `bscf init --registry <来源> --template <模板名>` 指定；外部工作流可先用 `bscf workflow --list --workflow-source <来源>` 查看。默认工作流为包内的 `native`。

如果预览显示改过的托管文件会发生冲突，更新时可以选择保留当前文件，或将候选内容写成 `.new` 文件，再由你比对和合并。更新后先看新增文件和现有配置差异，然后确认项目还能读取流程和任务。

```sh
git status --short
git diff -- .bscf .agents .codex AGENTS.md
python3 ./.bscf/scripts/get_context.py --mode phase
python3 ./.bscf/scripts/task.py list
```

确认流程和任务列表能读取后，在目标项目重开 Codex 会话。若这次更新涉及项目钩子，检查 `/hooks` 中的状态，再用一个已有任务核对阶段提示。钩子暂时不可用时，可以用 `$bscf-start` 手动加载项目上下文。

### 交接与卸载

换会话交接时，记录任务路径、最后通过的检查以及下一步。团队成员使用自己的开发者身份，可共享规范或任务文件，并保留自己的会话指针。项目有自动化需求时可在 `.bscf/config.yaml` 配置 `after_create`、`after_start`、`after_finish`、`after_archive` 任务生命周期钩子。钩子命令可读 `TASK_JSON_PATH`，执行失败时报告警告。

正式卸载前，用 `bscf uninstall --dry-run` 核对计划删除的文件并备份 `.bscf/` 中仍需保留的任务、规范和日志。项目接入移除后，若本机其他项目仍需使用 BSCF，可以继续保留全局 CLI。

### 找到实现和上游资料

CLI 仓库包含命令、平台适配及模板，Core 仓库目录包含任务、频道、会话和 ContextDB 共享逻辑。用户项目运行的默认工作流来自内置模板。追查具体差异时，以当前 BSCF 的命令帮助、源码和生成的工作流为准。 [CLI 实现](packages/cli/) · [Core 实现](packages/core/) · [默认工作流](packages/cli/src/templates/bscf/workflow.md)

本文参考了 Trellis 分叉时锁定的文档站版本。 [首次任务](https://github.com/mindfold-ai/docs/blob/587a1c8d5c3f77d0c97f47c7882f598c5f4002cb/zh/start/install-and-first-task.mdx) · [日常使用](https://github.com/mindfold-ai/docs/blob/587a1c8d5c3f77d0c97f47c7882f598c5f4002cb/zh/start/everyday-use.mdx) · [工作原理](https://github.com/mindfold-ai/docs/blob/587a1c8d5c3f77d0c97f47c7882f598c5f4002cb/zh/start/how-it-works.mdx) · [真实场景](https://github.com/mindfold-ai/docs/blob/587a1c8d5c3f77d0c97f47c7882f598c5f4002cb/zh/start/real-world-scenarios.mdx)
