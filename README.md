# Sub-Store Cloudflare

把机场订阅、自建节点、节点处理和分流模板放到你自己的 Cloudflare Pages + D1 中，最终只给客户端一个订阅链接。无需自建服务器，也不需要 KV、R2、Durable Objects、Queues 或 Cron。

前端使用官方 [Sub-Store-Front-End](https://github.com/sub-store-org/Sub-Store-Front-End) v2.35.0 界面，后端为本仓库的 Cloudflare 原生实现（Hono + D1），前后端同域部署。

## 功能

- 底部五栏：订阅 / 文件 / 分享 / 归档 / 设置。
- 单条订阅卡片眼睛开关：禁用后不参与组合订阅生成，流量信息仍更新。
- 卡片式节点预览：保留 / 被过滤分组展示，支持包含不支持的节点、美化 YAML、不返回流量信息、网页中预览。
- 规则模板：内置模板（含 Daily）+ 自定义模板导入 / 新建 / 编辑 / 删除，组合订阅可选模板。
- 文件管理：文件存 D1，Token 下载，mihomo 文件可从订阅添加节点。
- 分享管理：次数限制、到期、启用 / 禁用、age 加密分享、文件分享；无效分享可返回假节点（默认关）。
- 已归档 / 回收站：删除归档与彻底删除，拖动排序，恢复。
- 标签管理：批量改名 / 合并 / 删除 / 排序。
- age 加密：X25519 与 MLKEM768-X25519，编辑页内置密钥生成助手。
- 节点处理：过滤、重命名、去重、排序等操作，含任意脚本（沙箱解释器执行）与修改响应。
- 多后端设置、新版本红点提示、配置备份 / 恢复。

## 部署

同一份代码两种部署方式，任选其一；共用同一个 D1 时数据互通。

### Cloudflare Pages

Git 集成，生产分支 `main`，推送即自动部署。项目配置（导入时需手动填写，不会自动带入）：

- 构建命令：`pnpm run build:pages`
- 构建输出目录：`frontend/dist`
- 构建环境变量：`NODE_VERSION=22`
- D1 绑定：变量名 `DB`，绑定自己的 D1 数据库
- 环境变量：`SUB_STORE_ADMIN_TOKEN`（管理 Token）、`SUB_STORE_PUBLIC_DOWNLOAD_TOKEN`（下载 Token），两个不同的随机值
- 兼容性标志：`nodejs_compat`
- 预览部署：建议关闭（Cloudflare 项目设置，不在仓库内）

### Cloudflare Workers

```bash
pnpm install
pnpm run build
pnpm --dir cloudflare exec wrangler deploy --config ../wrangler.jsonc
```

- 部署时弹出必填：`SUB_STORE_ADMIN_TOKEN`、`SUB_STORE_PUBLIC_DOWNLOAD_TOKEN`（`wrangler.jsonc` 的 `secrets.required`）
- D1 绑定 `DB` 已在配置中，但 `database_id` 是全零占位符，部署前换成自己的 D1 数据库 ID（不要提交真实 ID 到公开仓库）
- 兼容性标志 `nodejs_compat` 已在配置中

注意：

- D1 迁移在 `cloudflare/migrations/`，后端启动时自动迁移（幂等，已应用的不会重跑），无需手动应用。
- 单次请求子请求预算默认 45（免费版安全值），可在设置 `subrequestLimit` 或环境变量 `SUB_STORE_SUBREQUEST_LIMIT` 中调高（付费版）或设为 `0` 关闭；设置优先于环境变量。
- 首次打开页面会弹出管理 Token 输入框，填入 `SUB_STORE_ADMIN_TOKEN` 即可。

## 本地开发

需要 Node.js 22+ 和 pnpm：

```bash
pnpm install
pnpm run build:pages
cd cloudflare && pnpm run test
```

## 隐私与安全

- 不要把订阅 URL、节点 URI、Token、D1 数据库 ID 提交到仓库。
- 管理端和 `/api/*` 使用管理 Token；`/download/*` 使用下载 Token。

## 致谢与许可

- 后端基于 [realchendahuang/sub-store-cloudflare](https://github.com/realchendahuang/sub-store-cloudflare)。
- 前端基于官方 [sub-store-org/Sub-Store-Front-End](https://github.com/sub-store-org/Sub-Store-Front-End)，功能参考 [sub-store-org/Sub-Store](https://github.com/sub-store-org/Sub-Store)。

见 [LICENSE](LICENSE) 和 [NOTICE](NOTICE)。
