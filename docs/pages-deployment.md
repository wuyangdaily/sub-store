# Pages 部署（原仓库改造）

本仓库原来是 Workers Static Assets + Worker API + D1 的部署方式。
`Pages` 分支把它改成 Cloudflare Pages 部署，前后端同域，
打开 Pages 域名就能直接用，不用再填后端地址。
`Workers` 分支保持原版 Workers 部署不变。

## 原理

- 前端照常构建到 `frontend/dist`（`VITE_API_URL=/`）。
- 后端（`cloudflare/src/index.ts`，Hono 应用）用 esbuild 打包成
  `frontend/dist/_worker.js`，Pages 的 Advanced Mode 会用它处理
  所有请求；静态文件由 worker 经 `env.ASSETS` 回源（`index.ts`
  的 `notFound` 处理器本来就是这么写的，SPA 路由不受影响）。
- D1、变量和密钥不在仓库里，全部在 Pages 项目设置里绑定：
  沿用已有的 D1 数据库 `sub-store`，数据不用迁移。

## 分支结构

| 分支 | 部署目标 | 部署方式 |
| --- | --- | --- |
| `Workers` | Cloudflare Workers（默认） | 上游原版方式（Deploy to Cloudflare / CLI / 手动 Wrangler） |
| `Pages` | Cloudflare Pages | Git 集成自动部署，推送到 `Pages` 即部署 |

`Pages` 分支在 `Workers` 的基础上增加了 `scripts/bundle-pages-worker.mjs`
和根 `package.json` 的 `build:pages` 脚本；其余代码与 `main` 保持一致。

## 一次性设置

1. 在 Cloudflare Dashboard 创建一个名为 `sub-store` 的 Pages 项目。
2. Pages 项目 → Settings → Builds & deployments → 连接 GitHub 仓库，
   选本仓库，生产分支选 `Pages`：
   - 构建命令：`pnpm run build:pages`
   - 构建输出目录：`frontend/dist`
   - 构建环境变量：`NODE_VERSION=22`
   （这三项不会自动填入，需要手动填写）
3. Pages 项目 → Settings → Functions → Bindings：
   - D1 数据库：变量名 `DB`，选数据库 `sub-store`
   - 变量：`SUB_STORE_APP_NAME`、`SUB_STORE_PUBLIC_DOWNLOAD_HOSTS`
     （后者留空——之前它被设成 Worker 自己的域名，是旧部署
     打开就 404 的原因）
   - 密钥：`SUB_STORE_ADMIN_TOKEN`、
     `SUB_STORE_PUBLIC_DOWNLOAD_TOKEN`（两个不同的强随机值）
4. 同一页 Compatibility flags 加上 `nodejs_compat`。
5. 推送到 `Pages` 分支即自动部署。

## 本地验证

```bash
pnpm install
pnpm run build:pages   # 生成 frontend/dist（含 _worker.js）
pnpm --dir cloudflare exec wrangler pages dev ../frontend/dist
```
