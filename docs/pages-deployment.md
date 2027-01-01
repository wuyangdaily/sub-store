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

只有 `main` 一个分支。Pages 用 Git 集成自动部署（`build:main`
脚本把后端打包成 `frontend/dist/_worker.js`）；Workers 同样用 Git
部署（构建命令 `pnpm run build`，部署命令
`pnpm --dir cloudflare exec wrangler deploy --config ../wrangler.jsonc`）。

## 一次性设置

1. 先建 D1 数据库：Dashboard → 存储和数据库 → D1 SQL 数据库 →
   创建数据库（名称随意，如 `sub-store`）。Pages 不会自动新建。
2. Dashboard → Workers 和 Pages → 创建 → Pages → 连接到 Git，
   选本仓库，生产分支选 `main`：
   - 构建命令：`pnpm run build:main`
   - 构建输出目录：`frontend/dist`
   （这两项不会自动填入，需要手动填写；Node 版本由仓库根目录 `.node-version` 指定）
3. Pages 项目 → Settings → Functions → Bindings：
   - D1 数据库：变量名 `DB`，选自己的数据库（Pages 不会自动新建，需先在 Dashboard 建好；Workers 部署则按 `wrangler.jsonc` 的数据库名自动新建/绑定）
   - 环境变量：`ADMIN_TOKEN`、
     `DOWNLOAD_TOKEN`（两个不同的强随机值）
4. 同一页兼容性标志加上 `nodejs_compat`，并关闭预览部署。
5. 重新部署一次（部署 → 重新部署，或向 `main` 推送一次）使绑定生效；
   之后推送到 `main` 分支即自动部署。D1 迁移由后端启动时自动应用
   （幂等），无需手动执行。

以上绑定与变量都在 Pages 项目设置里，不在仓库内；删除重建项目时
不会自动带入，需要按上面重新填写。

## 本地验证

```bash
pnpm install
pnpm run build:main   # 生成 frontend/dist（含 _worker.js）
pnpm --dir cloudflare exec wrangler pages dev ../frontend/dist
```
