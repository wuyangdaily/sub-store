# Sub-Store Cloudflare

把机场订阅、自建节点、节点处理和分流模板放到你自己的 Cloudflare Pages + D1 中，最终只给客户端一个订阅链接。无需自建服务器，也不需要 KV、R2、Durable Objects、Queues 或 Cron。

前端使用官方 [Sub-Store-Front-End](https://github.com/sub-store-org/Sub-Store-Front-End) v2.35.1 界面，后端为本仓库的 Cloudflare 原生实现（Hono + D1），前后端同域部署。

## 功能

- 底部五栏：订阅 / 文件 / 分享 / 归档 / 设置 没有工具箱和 Gist 同步；备份 / 恢复走手动导出导入。
- 单条订阅卡片眼睛开关：禁用后不参与组合订阅生成，流量信息仍更新。
- 卡片式节点预览：保留 / 被过滤分组展示，支持包含不支持的节点、美化 YAML、不返回流量信息、网页中预览。
- 规则模板：内置模板（含 Daily）+ 自定义模板导入 / 新建 / 编辑 / 删除，组合订阅可选模板。
- 文件管理：文件存 D1，Token 下载，mihomo 文件可从订阅添加节点。
- 分享管理：次数限制、到期、启用 / 禁用、age 加密分享、文件分享；无效分享可返回假节点（默认关）。
- 已归档：删除归档与彻底删除，拖动排序，恢复。
- 标签管理：批量改名 / 合并 / 删除 / 排序。
- age 加密：X25519 与 MLKEM768-X25519，编辑页内置密钥生成助手。
- 节点处理：过滤、重命名、去重、排序等操作，含任意脚本（沙箱解释器执行）与修改响应。
- 多后端设置、新版本红点提示、配置备份 / 恢复。

### 备份 / 恢复语义

备份（`GET /api/storage`，version 2）包含设置、订阅、组合、自定义模板、文件和分享（含分享 Token，恢复后链接继续有效），备份文件本身即是凭据，请妥善保管。恢复（`POST /api/storage`）默认 `mode: "merge"`：同 id 记录被导入内容覆盖，响应中 `overwritten` 会逐项列出被覆盖的 id；传 `mode: "add-only"`（或 `overwrite: false`）则任一同 id 记录都会让整次导入被拒绝、不写入任何数据。设置在两种模式下都是深度合并，不会整行替换。格式错误、重复 id、引用不存在的订阅 / 模板 / 文件 / 分享目标都会被拒绝并给出原因，不会静默跳过。version 1 备份（不含分享）仍可导入。


## 部署

同一份代码两种部署方式，任选其一；共用同一个 D1 时数据互通。

### Cloudflare Pages

Git 集成，推送即自动部署。以下配置都在 Cloudflare 项目设置里，不在仓库内，导入时需手动填写、不会自动带入：

1. 先建 D1 数据库：Dashboard → 存储和数据库 → D1 SQL 数据库 → 创建数据库（名称随意，如 `sub-store`）。Pages 不会自动新建，必须先建好。
2. Dashboard → Workers 和 Pages → 创建 → Pages → 连接到 Git，选择本仓库，生产分支 `main`，构建设置：
   - 构建命令：`pnpm run build:main`
   - 构建输出目录：`frontend/dist`
3. 导入后进项目 → 设置 → 函数，补齐绑定与变量：
   - D1 数据库绑定：变量名 `DB`，选第 1 步建好的数据库
   - 环境变量：`ADMIN_TOKEN`（管理 Token）、`DOWNLOAD_TOKEN`（下载 Token），两个不同的随机值
   - 兼容性标志：`nodejs_compat`
4. 项目 → 设置 → 构建，建议关闭预览部署。
5. 重新部署一次（部署 → 重新部署，或向 `main` 推送一次），打开 Pages 域名即可。

### Cloudflare Workers

Git 部署，推送即自动部署。Cloudflare Dashboard → Workers → 创建 → 连接 GitHub 仓库，生产分支 `main`，项目配置：

- 构建命令：`pnpm run build`
- 部署命令：`pnpm --dir cloudflare exec wrangler deploy --config ../wrangler.jsonc`
- 部署时弹出必填：`ADMIN_TOKEN`、`DOWNLOAD_TOKEN`（`wrangler.jsonc` 的 `secrets.required`）
- D1 绑定 `DB` 已在配置中，只写数据库名 `sub-store`、不写 ID：部署时自动新建同名 D1 并绑定，已有同名库则直接绑定现有的，无需手动建库或填 ID
- 兼容性标志 `nodejs_compat` 已在配置中

注意：

- D1 迁移在 `cloudflare/migrations/`，后端启动时自动迁移（幂等，已应用的不会重跑），无需手动应用。
- 单次请求子请求预算默认 45（免费版安全值），可在设置 `subrequestLimit` 或环境变量 `SUB_STORE_SUBREQUEST_LIMIT` 中调高（付费版）或设为 `0` 关闭；设置优先于环境变量。
- 首次打开页面会弹出管理 Token 输入框，填入 `ADMIN_TOKEN` 即可。

## 本地开发

需要 Node.js 22+ 和 pnpm 11.7.0（`packageManager` 已锁定）。技术栈：Vue 3 + Vite 7 + Pinia 3 + vue-i18n 11（前端），Hono + D1（后端）。

```bash
pnpm install
pnpm run build:main
cd cloudflare && pnpm run test
```

测试：前端 160 个、后端 308 个。CI（GitHub Actions）在推送和 PR 时跑类型检查、lint / 格式、依赖审计、测试与构建；Dependabot 每周检查依赖更新，minor / patch 更新在 CI 通过后自动合并，major 更新需人工合并。

## 隐私与安全

- 不要把订阅 URL、节点 URI、Token、D1 数据库 ID 提交到仓库。
- 管理端和 `/api/*` 使用管理 Token；`/download/*` 使用下载 Token。两个 Token 应为互不相同的强随机值（建议至少 32 字符，如 `openssl rand -hex 32` 生成）；若相同、过短或未设置，后端只会在日志和管理员可见的 `/api/env`（`security.mainTokenWarnings`）中警告，不会阻断现有部署，但应尽快轮换——两 Token 相同时，拿到下载链接的人同时拥有管理权限。

## 致谢与许可

- 后端基于 [realchendahuang/sub-store-cloudflare](https://github.com/realchendahuang/sub-store-cloudflare)。
- 前端基于官方 [sub-store-org/Sub-Store-Front-End](https://github.com/sub-store-org/Sub-Store-Front-End)，功能参考 [sub-store-org/Sub-Store](https://github.com/sub-store-org/Sub-Store)。

见 [LICENSE](LICENSE) 和 [NOTICE](NOTICE)。
