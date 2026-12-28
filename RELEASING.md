# 发布 BSCF 到公网 npm

BSCF 0.3.0 包含 `@baisui/bscf-core` 和 `@baisui/bscf`。CLI 依赖同版本的 Core。发布脚本使用公网 npm 的 `latest` 标签，先发布 Core，确认公网可见后再发布 CLI。发布前确认 npm 账号有权在 `@baisui` scope 下创建 Core 包，并有权更新已有的 CLI 包。

## 1. 准备发布包

可直接使用已验收的两份 `.tgz`。从源码重建时，进入团队 BSCF 仓库根目录，确认两个包的版本号均为 `0.3.0`，再执行以下命令。历史 Git 标签 `v0.3.0` 来自上游，不能用于构建这次团队版本。

```sh
pnpm install --frozen-lockfile
pnpm release:check
npm_config_registry=https://registry.npmjs.org/ node packages/cli/scripts/check-manifest-continuity.js
pnpm build
pnpm test

package_dir="$PWD/dist/npm/v0.3.0"
mkdir -p "$package_dir"
pnpm --filter @baisui/bscf-core pack --pack-destination "$package_dir"
pnpm --filter @baisui/bscf pack --pack-destination "$package_dir"
```

维护者可在临时 npm 前缀里安装同一对归档，确认实际交付的 CLI 输出 `0.3.0`。

```sh
smoke_dir="$(mktemp -d)"
npm install --prefix "$smoke_dir" "$package_dir/baisui-bscf-core-0.3.0.tgz" "$package_dir/baisui-bscf-0.3.0.tgz"
"$smoke_dir/node_modules/.bin/bscf" --version
```

## 2. 预演并发布

在 BSCF 仓库根目录运行。已有安装包时，将参数换成两份归档所在的目录。预演检查包名、版本与 CLI 依赖，并运行 `npm publish --dry-run`。正式发布需要登录，并按 npm 提示完成账号验证。

```sh
node packages/cli/scripts/publish-npm.mjs ./dist/npm/v0.3.0
npm login --registry=https://registry.npmjs.org/
npm whoami --registry=https://registry.npmjs.org/
node packages/cli/scripts/publish-npm.mjs ./dist/npm/v0.3.0 --publish
```

本地交互发布使用 `--no-provenance`。若公网已有同版本，脚本先比较归档的 SHA-512，只跳过内容完全一致的版本。Core 发布成功后 CLI 若失败，处理 npm 报错后用原来的两份归档重跑。若已发布的同版本内容不同，停下来核对包来源，再决定下一版本。

## 3. 验证并交给同事

在一个新的 npm 前缀中从公网仅安装 CLI，验证 npm 能自动解析 Core。

```sh
smoke_dir="$(mktemp -d)"
npm install --prefix "$smoke_dir" @baisui/bscf@0.3.0 --registry=https://registry.npmjs.org/ --@baisui:registry=https://registry.npmjs.org/
npm ls --prefix "$smoke_dir" @baisui/bscf @baisui/bscf-core
"$smoke_dir/node_modules/.bin/bscf" --version
```

确认 CLI 与 Core 都为 `0.3.0` 后，可把[快速入门](QUICKSTART.md#1-安装命令行工具)发给同事。新项目使用 `bscf init`，已有项目安装新版 CLI 后先运行 `bscf update --dry-run`，核对项目模板变更后再同步。
