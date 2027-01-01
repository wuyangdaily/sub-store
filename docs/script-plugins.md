# 构建时 JavaScript 脚本

Sub-Store Cloudflare 支持两种 JavaScript Filter / Operator：随 Worker 一起编译的构建时脚本，以及在编辑页填写的任意用户脚本（远程链接或本地代码，官方 Script Filter / Script Operator 形态）。

Cloudflare Workers（及 Pages Functions）禁止从字符串生成代码：`eval()` / `new Function()` 运行时直接抛 `EvalError`，本部署也没有 Dynamic Workers / Worker Loader 绑定。因此用户脚本由 Worker 内置的沙箱解释器（`cloudflare/src/lib/user-script.ts`）真实执行：值是真正的 JS 原始值/数组/普通对象，字符串与数组的原生方法（`map`/`filter`/`replace`/`sort` 等）可直接使用；超出支持子集的语法会明确报错并指出构造，不会静默跳过或伪造结果。

## 内置脚本

当前内置两个经过 Cloudflare 免费版发布检查的脚本：

- `tls-fingerprint`：为所有节点设置 `tls-fingerprint`。
- `name-regex-filter`：按节点名正则保留或排除节点。

在订阅源或组合订阅编辑页的「节点操作」中直接选择脚本，然后填写参数。一个订阅源或组合订阅最多使用八个脚本操作。

内置脚本属于 `free` 兼容级别：不执行外部请求、不睡眠、不增加节点数量，并进入 Worker/D1 集成测试和发布包体检查。

## 个人脚本

个人脚本是部署者信任的应用代码，随构建一起打包，修改后需重新部署；它与编辑页填写、由沙箱解释器执行的任意用户脚本是两回事。

复制清单：

```bash
cp config/script-plugins.local.example.json config/script-plugins.local.json
mkdir -p config/scripts.local
```

创建 `config/scripts.local/my-operator.js`：

```js
function operator(proxies, targetPlatform, context) {
  const { prefix = "Private" } = $arguments;
  return proxies.map((proxy) => ({
    ...proxy,
    name: `${prefix} ${proxy.name}`,
  }));
}
```

生成注册表并检查：

```bash
pnpm run scripts:generate
pnpm run check
pnpm run build:main   # 或 Workers 部署前 pnpm run build
```

`config/script-plugins.local.json`、`config/scripts.local/` 和生成的 `cloudflare/src/generated/` 都被 Git 忽略。结束前仍应运行 `git status --short`，确认个人代码和订阅数据没有进入提交。

修改个人脚本后必须重新构建并部署；Pages Git 集成构建只包含仓库内的公开内置脚本，读不到本机个人脚本。

## 兼容合同

第一版兼容原版 Sub-Store 的两个主要函数形态：

```js
function filter(proxies, targetPlatform, context) {
  return proxies.map((proxy) => proxy.name.includes("HK"));
}
```

```js
function operator(proxies, targetPlatform, context) {
  return proxies.map((proxy) => ({ ...proxy, udp: true }));
}
```

可以使用：

- `$arguments`：脚本参数。
- `$options`：当前受控请求选项。
- `targetPlatform`：输出目标。
- `context`：当前 source / collection 和 script ID。
- `ProxyUtils.isIP`、`isIPv4`、`isIPv6`、`removeFlag`、`Base64.encode/decode`。

Filter 必须返回与输入节点等长的布尔数组。Operator 必须返回有效节点数组，第一版不能增加节点数量。返回值不合法时，预览或下载会明确报出脚本 ID，不会静默跳过处理。

## 修改响应（Response Transformer）

节点操作「修改响应」在下载响应发送前执行，即时预览不执行（与官方一致，预览只做校验）。Cloudflare 不能 `eval`，本项目也不执行 D1/远程 URL 中的脚本代码，因此只支持官方快捷写法的声明式子集，保存时解析校验、下载时按顺序应用到最终状态码/响应头/响应体：

```js
$res.status = 201
$res.header['X-Custom'] = 'new'
$res.header['X-Powered-By'] = undefined // 删除响应头
$res.body = '# prefix\n' + $res.body
```

`$res.headers`、点号写法、数字响应头值、字符串字面量拼接（`$res.body` 最多出现一次）均可。API/导入也可直接使用结构化字段 `{ type: "response", status, headers, body, bodyPrefix, bodySuffix }`（`headers` 中 `null` 表示删除）。远程链接脚本、`transformFunction`、`$arguments` 和任意 JavaScript 会在保存/预览时明确报错，不会静默丢弃。组合订阅下载只应用组合订阅自身的修改响应操作，不叠加成员订阅的。

## 不兼容范围

- 「修改响应」的远程链接脚本与任意 JavaScript（仅上述声明式子集）。
## 任意用户脚本（远程链接 / 本地代码）

在订阅源或组合订阅编辑页添加「脚本过滤」或「脚本操作」后，可选：

- **远程链接**：填写脚本 URL，可带官方参数片段 `https://example.com/s.js#key=value&flag#noCache`（参数进入 `$arguments`，`noCache` 时拉取带 `cache-control: no-cache`；`insecure` 无法在 Workers 上关闭 TLS 校验，会被忽略）。仅 http/https，10 秒超时，脚本上限 512KB。
- **本地代码**：直接粘贴 JS，保存在该操作的 `content` 中（上限 512KB）。

两种官方形态都支持：

```js
// 1. 快捷脚本：逐节点执行，$server 为当前节点
$server.name = 'prefix-' + $server.name
// 过滤器快捷形态则 return 布尔值：return /HK/.test($server.name)

// 2. 函数形态
async function operator(proxies, targetPlatform, context) {
  return proxies.map((proxy) => ({ ...proxy, udp: true }));
}
async function filter(proxies, targetPlatform, context) {
  return proxies.map((proxy) => proxy.name.includes('HK'));
}
```

可用全局：`$arguments`、`$options`、`$substore`（`{ env: 'Cloudflare' }`）、`ProxyUtils`（`isIP`/`isIPv4`/`isIPv6`/`removeFlag`/`Base64`/`yaml`）、`console`（空操作）、`Math`/`JSON`/`RegExp`/`Date`/`Map`/`Set`/`URL` 等白名单内置对象。`async` 函数按同步执行，`await` 普通值即其本身。函数形态的第三个参数 `context` 只包含 `sourceId`/`collectionId`（如有），不暴露任何宿主函数（如请求的子请求预算或 `waitUntil`）；`$arguments`/`$options` 只传纯数据。

解释器支持的语法子集：`const/let/var` 与解构（默认值、rest、展开）、箭头/普通/async 函数与闭包、模板字符串、正则字面量、`if/for/for-of/for-in/while/do/switch/try-catch-finally`、三元与逻辑/空值合并、可选链、复合赋值与 `++/--`、对象方法与计算键等。执行有 100 万步预算与调用深度上限，死循环会被明确中止；Operator 返回节点上限 10000（可增加节点）。原生操作另有大小上限（步数预算看不见单次原生调用）：字符串上限 100 万字符（`repeat`/`padStart`/`concat`/`join`/`replace` 等预检，含解构与 `.call` 形式）、数组上限 10 万元素、正则模式上限 2000 字符且拒绝灾难性回溯形状（如 `(a+)+`、`(a|aa)+`、`.*.*`，同步解释器无法给原生正则设超时，只能事前拒绝；个别安全但形似的模式也会被明确报错）、正则输入上限 10 万字符。Operator 返回的节点字段上限 65536 字符、单节点序列化上限 262144 字符、总输出上限 8MiB，超限明确报错。

## 不兼容范围

- `class`、生成器/`yield`、标签、getter/setter、标签模板、BigInt、`import`/`export`。
- `eval()`、`new Function()`、`fetch()`、定时器、`require`、动态 import，以及访问 `constructor`/`__proto__`/`prototype`（沙箱逃逸防护）。
- `produceArtifact()`（本部署无 artifact 存储；请直接使用 `proxies` 参数）、等待宿主 Promise。
- Node.js 文件系统、持久化存储、文件、同步、分享、归档或 artifact API。
- 任意配置文件脚本。
- 脚本市场。

个人脚本作为原生 Worker 代码可以接触 Worker 全局 API，因此不是安全沙箱。只部署自己审查并信任的脚本。项目对个人脚本不作免费版 CPU、包体或子请求承诺。

