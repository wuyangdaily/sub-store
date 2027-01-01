# 认证失败限流（Cloudflare WAF Rate Limiting）

本文只给出在 Cloudflare Dashboard 里手工创建规则的配置，仓库本身
不会、也不能替你改 Cloudflare。规则只对**已接入 Cloudflare 的
自定义域名**生效：`*.pages.dev` / `*.workers.dev` 不在你的 zone
里，WAF / Rate Limiting 规则管不到它们，所以要限流就必须走
自定义域名，并把下面表达式里的 `sub.example.com` 换成自己的域名。

限流是纵深防御，不是认证本身：两个 token 仍然必须是长随机值。
规则的作用是压低在线猜测与无意义重试的速率，并让异常来源在
Security Events 里可见。

## 哪些请求算认证失败

| 路径 | 凭据 | 失败状态码 |
| --- | --- | --- |
| `/api/*`（`OPTIONS` 预检、`GET /api/file/*` 除外） | 管理 token（`Authorization: Bearer …` 或 `X-Sub-Store-Token`） | `401` |
| `/download/*`、`/share/*`、`GET /api/file/*` | 下载 token / 分享 token | `403` |

两个例外，先知道再配规则：

- 开启「失效分享返回假节点」后，失效的分享链接返回 `200` +
  假节点，而不是 `403`，下面的 `403` 计数规则数不到它们。
  想让限流覆盖分享猜测，就不要指望这条规则数假节点响应。
- 分享 token 有效但资源已删除/停用时返回 `404`，也不计入
  `403` 计数。这是故意的：`404` 多半是自己删了资源后客户端
  还在拉，不是猜测。

## 先看套餐：能不能只数失败响应

「只数 `401`/`403`」靠的是自定义计数表达式
（custom counting expression，`counting_expression`），它在
响应返回后才决定是否计数。**Free 和 Pro 没有这个功能**，
只能数全部匹配请求（包括成功请求），所以低套餐的规则本质是
流量上限（flood cap），不是认证失败限流，阈值必须留足正常
流量的余量。套餐差异以 Cloudflare 官方文档为准，本文写作时
为：

| 套餐 | 规则数 | 计数周期上限 | 处置时长上限 | 自定义计数表达式 | 表达式可用字段（节选） |
| --- | --- | --- | --- | --- | --- |
| Free | 1 | 10 秒 | 10 秒 | 无 | Path、Verified Bot |
| Pro | 2 | 1 分钟 | 1 小时 | 无 | Host、URI、Path、Query、Verified Bot |
| Business | 5 | 10 分钟 | 1 天 | 有（含响应码） | 再加 Method、Source IP、User Agent |
| Enterprise | 更多 | 更长 | 1 天 | 有 | 请求字段与请求头 |

参考：[Rate limiting parameters](https://developers.cloudflare.com/waf/rate-limiting-rules/parameters)、
[How Cloudflare determines the request rate](https://developers.cloudflare.com/waf/rate-limiting-rules/request-rate)、
[Features by plan type](https://developers.cloudflare.com/learning-paths/application-security/rate-limiting/features/)。

创建入口：Dashboard → 域名 → Security → Security rules →
Create rule → Rate limiting rules。

## 推荐配置（Business 及以上）：只数 401 / 403

两条规则，管理面和下载面分开计数，互不连坐。计数特征都选
**IP**（API 里是 `ip.src`，且必须带上隐含的 `cf.colo.id`）。

### 规则 A：管理 token 失败

- Rule name：`sub-store admin auth failures`
- When incoming requests match（Edit expression）：

  ```
  (http.host eq "sub.example.com" and starts_with(http.request.uri.path, "/api/") and http.request.method ne "OPTIONS")
  ```

- Use custom counting expression，Increment counter when
  （计数表达式不继承匹配表达式，路径条件要重复写）：

  ```
  (http.host eq "sub.example.com" and starts_with(http.request.uri.path, "/api/") and http.request.method ne "OPTIONS" and http.response.code eq 401)
  ```

- With the same characteristics：`IP`
- When rate exceeds：`30` requests per `10 minutes`
- Then take action：`Block`，时长 `10 minutes`
  （`mitigation_timeout = 600`；默认返回 `429`，保持默认即可，
  这样前端/客户端能把限流和 `401` 区分开）

阈值为什么不是个位数：token 填错或过期时，前端一次打开页面
就会并发发出十几个 `/api/*` 请求，全部 `401`。阈值太低，
自己刷新一次就把自己封了，而且封禁期间**填对 token 也进不去**
（Block 对匹配路径的全部请求生效，不看凭据对不对）。`30 / 10 分钟`
对长随机 token 的在线猜测已经足够慢；如果你的使用方式是单人、
固定 IP、从不共用出口，可以收紧到 `10 / 1 分钟`、封 `10 分钟`。

### 规则 B：下载 / 分享 token 失败

- Rule name：`sub-store download auth failures`
- When incoming requests match：

  ```
  (http.host eq "sub.example.com" and (starts_with(http.request.uri.path, "/download/") or starts_with(http.request.uri.path, "/share/") or starts_with(http.request.uri.path, "/api/file/")))
  ```

- Increment counter when：

  ```
  (http.host eq "sub.example.com" and (starts_with(http.request.uri.path, "/download/") or starts_with(http.request.uri.path, "/share/") or starts_with(http.request.uri.path, "/api/file/")) and http.response.code eq 403)
  ```

- With the same characteristics：`IP`
- When rate exceeds：`60` requests per `10 minutes`
- Then take action：`Block`，时长 `10 minutes`

下载面阈值比管理面宽：代理客户端会定时拉订阅，分享被撤销、
token 轮换后，多个设备/客户端拿着旧链接重试是正常现象，
它们都会产生 `403`。`60 / 10 分钟` 容得下这种重试，又能压住
持续猜测。若你没有分享给别人、客户端也少，可收紧到
`30 / 10 分钟`。

### 等价的 Rulesets API 形式（仅供参考，本文不代为执行）

`http_ratelimit` 阶段的两条规则长这样；`zone_id`、域名都要
换成自己的，且不要把真实 token 写进任何规则或脚本：

```json
{
  "rules": [
    {
      "action": "block",
      "description": "sub-store admin auth failures",
      "enabled": true,
      "expression": "(http.host eq \"sub.example.com\" and starts_with(http.request.uri.path, \"/api/\") and http.request.method ne \"OPTIONS\")",
      "ratelimit": {
        "characteristics": ["ip.src", "cf.colo.id"],
        "period": 600,
        "requests_per_period": 30,
        "mitigation_timeout": 600,
        "counting_expression": "(http.host eq \"sub.example.com\" and starts_with(http.request.uri.path, \"/api/\") and http.request.method ne \"OPTIONS\" and http.response.code eq 401)"
      }
    },
    {
      "action": "block",
      "description": "sub-store download auth failures",
      "enabled": true,
      "expression": "(http.host eq \"sub.example.com\" and (starts_with(http.request.uri.path, \"/download/\") or starts_with(http.request.uri.path, \"/share/\") or starts_with(http.request.uri.path, \"/api/file/\")))",
      "ratelimit": {
        "characteristics": ["ip.src", "cf.colo.id"],
        "period": 600,
        "requests_per_period": 60,
        "mitigation_timeout": 600,
        "counting_expression": "(http.host eq \"sub.example.com\" and (starts_with(http.request.uri.path, \"/download/\") or starts_with(http.request.uri.path, \"/share/\") or starts_with(http.request.uri.path, \"/api/file/\")) and http.response.code eq 403)"
      }
    }
  ]
}
```

## Free / Pro 的退而求其次：流量上限，不是失败计数

数不了响应码，就只能给路径设总流量上限，成功请求也算数。
因此**不要**在低套餐上给 `/api/` 设低阈值——正常打开管理页
就是几十个请求，设低了先封自己。

Free 只有 1 条规则、周期和封禁都固定 10 秒、表达式只能用
Path，建议把这一条用在未认证面（下载/分享）做防洪：

- When incoming requests match：

  ```
  (starts_with(http.request.uri.path, "/download/") or starts_with(http.request.uri.path, "/share/"))
  ```

- Characteristics：`IP`；Rate：`30` requests per `10 seconds`；
  Action：`Block`（10 秒）
- 代价要清楚：它数的是全部请求，同一出口 IP 下很多人同时
  更新订阅也可能触发；管理面 `/api/*` 在 Free 上没有限流，
  靠 token 强度本身。

Pro 有 2 条、周期最长 1 分钟、表达式可用 Host，仍数不了
响应码，可这样分：

- 下载/分享面：匹配表达式同规则 B（去掉计数表达式），
  `120` requests per `1 minute`，`Block` `10 minutes`。
- 管理面防洪：

  ```
  (http.host eq "sub.example.com" and starts_with(http.request.uri.path, "/api/"))
  ```

  `300` requests per `1 minute`，`Block` `10 minutes`。
  这是防洪上限而非猜测防护：正常使用远达不到，持续高速
  猜测会被压到这个速率以内。注意 Pro 表达式不能匹配
  Method，`OPTIONS` 预检也会计数，阈值里已留了余量。

## 共用出口 IP：最容易误伤的地方

按 IP 计数意味着**同一出口 IP 后面的所有人共用一个计数器，
也共用一次封禁**，包括凭据完全正确的人。常见共用出口：

- 家庭/公司/学校 NAT、运营商 CGNAT（移动网络尤其常见）；
- VPN / 代理的出口节点——你自己开着代理访问管理页时，
  看到的就是代理出口 IP，别人也在用同一个；
- 订阅由服务端代拉时（某些客户端/面板在服务器上更新订阅），
  来源 IP 是那台服务器，可能与他人共用；
- 分享链接发给多人、且他们在同一网络下重试旧链接时。

缓解办法，按推荐顺序：

1. 封禁时长保持短（本文的 10 分钟），误伤自愈快，不要一上来
   就封 1 天。
2. 阈值按「这个出口后面有几个人/几台设备」放大，而不是按
   单人习惯设。
3. Business 及以上可把计数特征换成 **IP with NAT support**
   （`cf.unique_visitor_id`），它试图区分 NAT 后面的不同访客；
   但非浏览器客户端（代理软件拉订阅）未必能被稳定区分，
   换之前先小流量验证，不要假设它对下载面同样有效。
4. 自己有固定公网 IP 时，可加一条 WAF 自定义规则放行自己：
   Security rules → Create rule → Custom rules，表达式
   `(http.host eq "sub.example.com" and ip.src eq 203.0.113.10)`
   （换成自己的固定 IP），Action 选 `Skip` 并勾选跳过
   Rate limiting rules。动态 IP 不要这么做，更不要放行
   VPN/代理的共用出口——那等于给所有用同一出口的人开后门。

另外两个计数特性，知道即可：计数器按 Cloudflare 数据中心
（colo）分开维护，同一 IP 从不同 colo 进来是不同计数器，
实际放行量会高于阈值，规则不是精确配额；IPv6 下 `ip.src`
是单个地址，能轮换 `/64` 内地址的来源可以绕开按 IP 计数。
这两点都说明限流只能压速率，token 强度才是根本。

## 验证

用假 token 打管理面，应先看到一串 `401`，超过阈值后变成
`429`（计数在响应后发生，且按 colo 分开，可能要多打几次）：

```bash
for i in $(seq 1 40); do
  curl -s -o /dev/null -w "%{http_code}\n" \
    https://sub.example.com/api/utils/env \
    -H "Authorization: Bearer wrong-token"
done
```

下载面同理，把 URL 换成
`https://sub.example.com/download/source/<name>/mihomo/wrong-token`，
应先 `403` 后 `429`。验证完等封禁时长过去（或在
Security → Events 里确认触发记录后，临时停用规则），
再用正确 token 确认能正常访问。不要拿真实 token 做失败测试，
也不要把真实 token 写进 shell 历史之外的任何文件或规则。
