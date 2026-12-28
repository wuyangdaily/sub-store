# Pages 部署

`main` 分支同一份代码既可部署 Cloudflare Pages，也可部署 Workers。
Pages 部署前后端同域，打开 Pages 域名就能直接用，不用再填后端地址。

## 原理

- 前端照常构建到 `frontend/dist`（`VITE_API_URL=/`）。
- 后端（`cloudflare/src/index.ts`，Hono 应用）用 esbuild 打包成
  `frontend/dist/_worker.js`，Pages 的 Advanced Mode 会用它处理
  所有请求；静态文件由 worker 经 `env.ASSETS` 回源（`index.ts`
  的 `notFound` 处理器本来就是这么写的，SPA 路由不受影响）。
- D1、变量和密钥不在仓库里，全部在 Pages 项目设置里绑定。

## 分支

只有 `main` 一个分支。Pages 用 Git 集成自动部署（`build:pages`
脚本把后端打包成 `frontend/dist/_worker.js`）；Workers 用 wrangler
部署根目录 `wrangler.jsonc`。

## 一次性设置

1. 在 Cloudflare Dashboard 创建 Pages 项目并连接本仓库。
2. Pages 项目 → Settings → Builds & deployments → 连接 GitHub 仓库，
   选本仓库，生产分支选 `main`：
   - 构建命令：`pnpm run build:pages`
   - 构建输出目录：`frontend/dist`
   - 构建环境变量：`NODE_VERSION=22`
   （这三项不会自动填入，需要手动填写）
3. Pages 项目 → Settings → Functions → Bindings：
   - D1 数据库：变量名 `DB`，选自己的数据库
   - 环境变量：`SUB_STORE_ADMIN_TOKEN`、
     `SUB_STORE_PUBLIC_DOWNLOAD_TOKEN`（两个不同的强随机值）
4. 同一页兼容性标志加上 `nodejs_compat`，并关闭预览部署。
5. 推送到 `main` 分支即自动部署。D1 迁移由后端启动时自动应用
   （幂等），无需手动执行。

以上绑定与变量都在 Pages 项目设置里，不在仓库内；删除重建项目时
不会自动带入，需要按上面重新填写。

## 本地验证

```bash
pnpm install
pnpm run build:pages   # 生成 frontend/dist（含 _worker.js）
pnpm --dir cloudflare exec wrangler pages dev ../frontend/dist
```
