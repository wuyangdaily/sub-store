# AGENTS.md

Sub-Store 的 Cloudflare 原生实现：官方 Sub-Store-Front-End v2.35.1 前端
（`frontend/`）+ Hono Worker 后端（`cloudflare/src/`）+ D1，前后端同域。
单 `main` 分支，同一份代码两种部署方式，任选其一；共用同一个 D1 时数据互通。

## 部署现状

- **Cloudflare Pages（生产）**：Git 集成，生产分支 `main`，推送自动部署。
  构建命令 `pnpm run build:main`，输出目录 `frontend/dist`，
  Node 版本由根目录 `.node-version` 指定。D1 绑定变量名 `DB`，环境变量
  `ADMIN_TOKEN`、`DOWNLOAD_TOKEN`（两个不同的
  随机值），兼容性标志 `nodejs_compat`，预览部署关闭。这些都在 Pages
  项目设置里，不在仓库内；重建项目时不会自动带入，需手动重填。
- **Cloudflare Workers**：Git 部署（Dashboard 连接 GitHub 仓库，生产分支
  `main`），构建命令 `pnpm run build`，部署命令
  `pnpm --dir cloudflare exec wrangler deploy --config ../wrangler.jsonc`
  （根目录 `wrangler.jsonc`）。
  两个 Token 在 `secrets.required` 中，部署时必填；D1 绑定只写
  `database_name: "sub-store"`、不写 `database_id`，wrangler deploy 时
  自动新建同名 D1 并绑定（已有同名库则绑定现有的）。Pages 不走这套，
  仍需手动选已有数据库。不要把真实 ID 提交回仓库。
- D1 迁移在 `cloudflare/migrations/`，后端启动时自动迁移（幂等），
  无需手动应用。
- 没有 installer / seed 导入流程：订阅、组合、模板等都在管理端 UI 里配置，
  数据只存 D1。

## 功能边界（现状，不要按旧上游文档删减）

- 底部五栏：订阅 / 文件 / 分享 / 归档 / 设置。
- 文件存 D1、Token 下载；分享管理（次数/到期/启停、age 加密、文件分享）；
  归档、标签管理。
- age 加密：X25519 与 MLKEM768-X25519。
- 节点处理含任意脚本：编辑页填写的用户脚本由 Worker 内置沙箱解释器执行
  （`cloudflare/src/lib/user-script.ts`，见 `docs/script-plugins.md`）；
  构建时脚本注册表由 `scripts/generate-script-registry.mjs` 从
  `config/script-plugins.json` 生成到 `cloudflare/src/generated/`（已忽略）。

## 常用命令

```bash
pnpm install
pnpm run build:main   # 前端 + 后端打包为 frontend/dist/_worker.js
pnpm run check         # Worker 类型/lint + 前端检查与构建
pnpm --dir cloudflare run test
pnpm run check:docs
```

需要 Node.js 22+ 和 pnpm。

## 隐私规则

- 永不提交订阅 URL、节点 URI、管理/下载 Token、真实 D1 数据库 ID、
  个人域名或任何部署专属标识；仓库里只留占位符。
- 本地密钥放 `.dev.vars`（已忽略），不要写进代码、文档或提交信息。
- 提交前跑 `git status --short`，确认没有本地私有文件被跟踪。
