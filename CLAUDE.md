# proxy-modules 维护约定

## 仓库结构

按客户端分目录，客户端无关的 JS 与图标放 `shared/`：

```
proxy-modules/
├── README.md                仅枚举模块与订阅地址，不写技术细节
├── CLAUDE.md                本文件：维护约定与技术细节
├── shared/<模块>/           JS 脚本、图标（Stash 与 Surge 共用同一份）
├── stash/<模块>/            <模块>.stoverride
└── surge/<模块>/            <模块>.sgmodule
```

新增模块：双端都支持的建 `shared/` + `stash/` + `surge/` 三处；只支持 Stash 的建 `shared/` + `stash/` 两处。README 表格加一行。
**模块文件不写注释**：`.sgmodule` 与 `.stoverride` 里只保留 `#!` 元信息与 `#SUBSCRIBED`，
结论、原因与实测数据一律记在本文件。
脚本只写 `$request` / `$response` / `$done` 这套通用 API，两端才能共用。
**每个模块必须有图标**：图标放 `shared/<模块>/`，Stash 用 `icon: '<raw URL>'`
（不是 `#!icon`），Surge 用 `#!icon=`，两端指向同一个文件
（512×512、透明底，优先产品官方 logo）。
图标必须清晰、居中：SVG 转 PNG 要 `-density 2400` + `-trim` + `-extent`，
直接 `-resize` 会糊且偏心，完整命令见 skill `proxy-config-authoring`。
换图片内容必须换文件名，Stash 按 URL 缓存图标。
第三方脚本用远程 URL，不复制进仓库。

## 发布方式

`.stoverride` 首行写自身 raw 地址：

```yaml
#SUBSCRIBED https://raw.githubusercontent.com/MaxMaoSu/proxy-modules/main/stash/<模块>/<文件名>.stoverride
```

客户端会把它当订阅源自动更新。**改文件名或路径必须同步改这一行**，
否则客户端仍指向旧地址。改完 push，客户端在菜单栏 Stash 图标 →「重新加载配置」后生效。
`⌘R`、重启 App、`stash://reload`、控制器 API 都不触发重载（实测）。

Stash 的「更新」按钮有时拉不到新内容（本地文件 mtime 不变），且可能在文件里
重复追加 `#SUBSCRIBED` 行。此时直接改 iCloud 目录下的同名文件、只保留一行
`#SUBSCRIBED`，再在菜单栏点「重新加载配置」。

## Surge 模块

`surge/<模块>/<模块>.sgmodule` 与 Stash 覆写是同一套策略，只是语法不同：

| 能力 | Stash | Surge |
|---|---|---|
| 元信息 | `#!name =` / `#!desc =` / `icon:` / `author` 等 | `#!name=` / `#!desc=`；`#!category=` / `#!author=` / `#!icon=` / `#!homepage=` / `#!openUrl=` 官方手册未列，但会被解析进 `list_modules` 的 header，`#!category` 决定模块列表分组（不写即「未分类」）；是否在 App 内展示需目视确认 |
| 规则 | `rules:` 数组 | `[Rule]` 段，一行一条 |
| 改写请求头 | `header-rewrite` 的 `request-del X` | `[Header Rewrite]`：`http-request <正则> header-del X`；**`request-del` 在 Surge 里是不报错的空操作** |
| MITM | `http.mitm` 数组 | `[MITM]` 的 `hostname = %APPEND% a, b` |
| 脚本 | `http.script` 的 `match/name/type/timeout` | `[Script]`：`NAME = type=http-request|http-response, pattern="…", …` |
| 响应体 | `require-body: true` | `requires-body=1` |
| 二进制 | `binary-mode: true` | `binary-body-mode=1` |
| 体积上限 | `max-size`（字节；实测 `0` 为不限） | `max-size=-1`（不限）；默认 iOS 1MB / macOS 10MB |
| 引擎 | `engine: auto\|webkit\|jsc` | `engine=auto\|jsc\|webview`；用 WebAPI 的显式写 webview |

脚本直接用 `shared/` 的同一份文件（只依赖 `$request` / `$response` / `$done`），
不需要复制。新增或修改脚本后两端同时生效。

Surge 的 `auto-quic-block` 默认开启（iOS 5.8+ / Mac 5.4+），命中 MITM 列表的 QUIC 连接会被自动阻断，
所以 Surge 模块不写 QUIC 规则：手写 `DOMAIN-SUFFIX,<注册域>` 会把非 MITM 主机的 QUIC 一并拦，粒度太粗。
Stash 没有这个能力，必须按 MITM 主机逐条写 `AND,((PROTOCOL,QUIC),(DOMAIN 或 DOMAIN-WILDCARD,<主机>)),REJECT`。
手写策略见「拦截策略选择」。

`[MITM]` 的 `hostname` 用 `%APPEND%`，只追加本模块的主机。`h2` / `block-quic` 这类键作用于整份配置，
会连带影响其它模块的域名，本模块不写。

Surge 6.12（Mac）已实机验证：模块启用、MITM 生效、脚本与 `[Map Local]` 均命中。
Map Local 可用 `curl -x http://127.0.0.1:6152` 直接验证：被映射的 URL 返回 200 与配置的 body，
未映射的照常透传（如 `quicksilver/v2/messages` 回 401）。
iOS 6.0.1 已验证修复后行为（Spotify 9.2.2）：`nebula/v1/configuration/attributes` 与
`casita/v1/home` 不再带 `if-none-match`，响应由 304 变 200，`spotify-proto` 输出
`body: true`（改写过）；`ad-logic/prefetch` 经 `spotify-adclean` 由 141226 字节压到 1628 字节。
新增的 pendragon / dac / ad-on-app-open 拦截在 iPhone 上尚未遇到实际请求。

`[Map Local]` 优先于 `[Script]`：同一 URL 命中 Map Local 后不再执行脚本（实测请求备注只有
`Matched map local rule`）。Map Local 与脚本 pattern 有意重叠时，以 Map Local 的结果为准。

## 跨端同步

Mac 与 iPhone 共用 iCloud 目录
`~/Library/Mobile Documents/iCloud~ws~stash~icloud/Documents/override/`。
在 Mac 上更新覆写文件后，iCloud 会自动同步到手机，**手机端不需要任何手动操作**
（不用重新订阅、不用重装），只会弹一次「配置已更新」提示。
新建的覆写首次仍需在 App 里启用，之后内容更新即自动生效。

## 拦截策略选择

- **Surge 与 Stash 的 `REJECT` 语义不同**：Surge 对 UDP 回 ICMP Administratively Prohibited，HTTP 可配错误页；Stash 文档只写「立即返回错误」，同一目标高频命中会自动升级为静默丢弃，包级回包未抓包验证。
- **QUIC 拦截用 `REJECT`，不用 `REJECT-DROP`**：`REJECT` 立即失败，客户端马上回落 TCP；`REJECT-DROP` 静默丢包，要等 QUIC 握手超时。Surge 可用 `REJECT-NO-DROP` 禁止自动升级，代价是失去抑制重试风暴的保护，只在确有需要时用。
- **`REJECT-TINYGIF` 只适合网页图片广告**：返回 1×1 透明 GIF，避免页面破图。API/JSON 接口不适用（客户端期待自己的数据格式）；未 MITM 的 HTTPS 连接注入不了 GIF，实际只会断连。与 `pre-matching` 组合时在 DNS/TCP SYN 阶段就结束，GIF 发不出去，等同 `REJECT`。
- **广告、统计类域名优先加 `pre-matching`**：DNS 阶段回 No Record，连接不建立，比 TINYGIF 少一次 TLS/HTTP 往返。
- **mihomo/Clash 的 `REJECT` 对 QUIC 不是立即拒绝**：`adapter/outbound/reject.go` 中 UDP 走 `nopPacketConn` 静默吞包、不发 ICMP，与 `REJECT-DROP` 相同（issue #3211，2026-09-14 创建，仍未关闭）；mihomo 没有 `REJECT-NO-DROP` 与 `REJECT-TINYGIF`。

## 脚本缓存

Stash 按 URL 路径缓存脚本，`interval` 未到期不会重新下载。
改脚本内容时改文件名（如 `xxx-v2.js`）能强制刷新；给 URL 加 `?v=2` **无效**，
会被规范化掉。

## Stash 覆写的实际能力边界（5.0.0 实测，2026-11-17）

| 键 | 可用 | 说明 |
|---|---|---|
| `rules` | ✅ | 数组默认 prepend，覆写规则优先 |
| `http.mitm` | ✅ | 中缀通配可用，`*spclient.a.com` 能匹配 `guc3-spclient.a.com` |
| `http.script` | ✅ | 支持 `require-body` / `binary-mode` / `max-size` / `timeout` |
| `script-providers` | ✅ | 4.3.5 只认 https `url:`；`path:` / `payload` 待复测 |
| `url-rewrite` | ✅ | `reject` / `reject-200` / `reject-img` / `reject-dict` 均生效 |
| `header-rewrite` | ✅ | `request-add` 生效 |
| `body-rewrite` | ✅ | `response-json-add` 生效 |
| `mock` | ✅ | `status-code` 与 `text` 生效 |

**4.3.5 时这些 rewrite 段全部静默无效，5.0 已修复**，不必再为改请求头、伪造状态码写脚本。
改完 iCloud 覆写文件约 8 秒内自动生效，不需要点「重新加载配置」。

5.0 新增：`#!append`（覆写追加到配置末尾）、
`pre-matching`（REJECT 规则提前到连接建立前，只允许域名/GEOSITE/IP/GEOIP/DST-PORT/SRC-*/NETWORK/RULE-SET
及其组合，目标只能是 REJECT 族）、安装覆写前填参数、事件脚本、合并结果校验。
广告类域名优先加 `pre-matching`，iOS 下省内存和 CPU 最直接；
已在 `DOMAIN,aet.spotify.com,REJECT,pre-matching`（Stash 与 Surge 两版）落地并实机确认。
官方 wiki 落后于版本，新特性看 `https://releases.stash.ws/appcast.xml`。

## 排查顺序

1. **配置是否解析成功**：引用不存在的 provider 会让整份配置失效
   （App 弹「配置文件无效」），之后所有规则静默不生效。
2. **MITM 是否生效**：`openssl s_client -proxy 127.0.0.1:7890 -connect <host>:443`
   看 issuer 是否为 `Stash Generated CA`。
3. **规则/rewrite 是否命中**：先取直连基准——很多端点在没有干预时就是 `200` 空响应，
   拿它当"生效"的证据会得出完全相反的结论。只有直连返回非 200 的端点才能区分。
4. **脚本是否执行**：`~/Library/Application Support/Stash/Core/script-logs/<脚本名>.log`
   记录脚本自己的 `console.log`；`Core/logs/*.log` 记录引擎级错误（超时、pipeline 失败）。
5. **效果**：找免费状态下恒定存在的 UI 标志消失，而不是"等一会儿没广告"。

手机端排查用 CLI 直连控制器：`stash-iphone status` / `stash-iphone conn ls`；
Mac 的 Stash Dashboard「远程控制器 → 已保存的设备 → 连接」看的是同一套连接。
API 密钥在 `~/.claude/secrets/stash-iphone-controller`（600），
地址由 mDNS 发现（`MaoSutekiiPhone.local:9090`）。iOS 的 `/configs` 只回极简配置，
判断覆写是否生效要看 App 里的覆写内容或实际连接；`provider ls` 里的脚本缓存
存在不代表仍挂载。移除脚本后 toggle 覆写开关不一定会停掉已加载的脚本 VM，
必须退出 Stash 再重开，并用 Mac 的 `script-logs/*.log` 行数增量确认。

## Spotify 专项

- **遥测端点用 `REJECT` 而非 `REJECT-DROP`**：`REJECT-DROP` 直接断连会让客户端反复重试，
  `DOMAIN,aet.spotify.com,REJECT,pre-matching` 在 DNS 阶段就返回空应答，连接不发起。
- **MITM 只放开 spclient 系主机**：`spclient.wg.spotify.com`、`*spclient.spotify.com`、
  `*-spclient.wg.spotify.com`。用 `*.spotify.com` 会连带解密 `api` / `login5` / `apresolve`
  等无关域名，增加开销且可能影响其它功能；三个模式都要留，`*.wg` 与 `*-spclient.wg` 是不同标签深度。
- **Surge 不写 QUIC 规则**：`auto-quic-block` 已阻断 MITM 主机的 QUIC，手写 `DOMAIN-SUFFIX,spotify.com` 粒度太粗。
- **Stash 的 QUIC 规则按 MITM 主机逐条写**：`AND,((PROTOCOL,QUIC),(DOMAIN,spclient.wg.spotify.com)),REJECT`，
  另加 `DOMAIN-WILDCARD` 版 `*spclient.spotify.com`、`*-spclient.wg.spotify.com`，与 `[MITM]` 三项一一对应。
  不用 `DOMAIN-SUFFIX,spotify.com`，它会把 `api` / `login5` / `apresolve` 等所有 Spotify 主机的 QUIC 一起拦。
  `DOMAIN-SUFFIX,spclient.spotify.com` 也不能用：标签边界（`-` 不是 `.`）匹配不到 `guc3-spclient.spotify.com`。
  音频 CDN（`scdn.co` / `akamaized.net` / `spotifycdn.com`）不在 MITM 范围，也不在这三条规则内。
- **接口**：9.1.98 起不走 `bootstrap`/`customize`，账号属性在
  `nebula/v1/configuration/attributes`。桌面版同样请求这个接口，因此同一份覆写两端通用。
- **proto 脚本 timeout 给 30 秒**：406KB 内嵌 protobuf schema，默认 10 秒跑不完，
  只在引擎日志报 `script execution timed out`。
- **`remote-config-resolver` 不要交给 proto**：桌面版该接口返回 JSON，
  protobuf 解码抛 `invalid wire type`，异常会重置 WebKit 引擎，
  连带让同期 nebula 的脚本跑不掉。
- **304 无 body**：服务器命中 ETag 返回 304 时脚本拿不到数据，要删
  `If-None-Match` / `If-Modified-Since`。Stash 用 `request-del`，Surge 用
  `http-request <正则> header-del <头名>`。**Surge 里写 `request-del` 不会报错，只是永不命中**：
  实测 iPhone 上 `nebula/v1/configuration/attributes` 的请求仍带 `if-none-match`，
  响应 304、`spotify-proto` 拿到空 body 直接放行，账号属性改不掉。
- **广告位都在 `ads/v3/ads?slots=…`**：`hpto` = 首页顶部全宽卡，
  `marquee` = 播放页歌词下方那张（实测 iPhone「广告 / Chase」卡片），`preroll` = 播前。
  响应形如 `{"pod":{"<slot>":[{id, clickthrough, ...}]}}`。
  `spotify-adclean-v1.js` 清空 `pod` 下各数组 slot、保留结构。
- **客户端会缓存广告素材**：iPhone 上 `ads/v3/ads?slots=marquee` 已返回
  `{"pod":{"marquee":[]}}`，界面仍显示上一张卡片；判断是否生效前先**强制退出 App**
  （上滑关闭）再重开，别把缓存当成过滤失效。
- **`casita/v1/home` 只有 iPhone 请求**：桌面版全量探测从未请求；
  iPhone 首页走 `casita/v1/home/default`，响应 87–93KB protobuf，
  section 标识形如 `spotify:section:<id>|<kind>`（实测 31 个 section，
  kind 有 `shortcuts`、`musicfeed-*` 等）。首页与其他信息流统一交给
  `spotify-feed-v3.js`：按标记而非单一 `|brand-ad` 后缀删 section，JSON 形态退化为按节点删。
  `casita/v1/feeds`（扁平 tab 列表）跳过不处理。
  脚本是否生效看 `spotify-feed-home` 的 console 输出：`no markers, skip` 表示没有广告标记、
  正常放行；`dropped=` 大于 0 表示命中并改写；Stash 日志在
  `~/Library/Application Support/Stash/Core/script-logs/spotify-feed-home.log`。
- **iPhone 端脚本缓存**：`provider update` 对手机控制器返回 404 且不刷新；
  改脚本内容要**换文件名**（`xxx-v2.js`）并同步 iCloud，再让手机重载覆写。
- **广告拦截分两层**：response 阶段（`spotify-adclean-v1.js`，仍需脚本）清空
  `ads/vN/ads`、`ad-logic/prefetch`、`pendragon` 的数组，保留 JSON 结构；
  请求阶段改用 `url-rewrite` 的 `reject-200` / `reject-dict` 由引擎直接合成响应，
  不跑脚本：`sponsoredplaylist`、`ad-logic/vN/config` 是 protobuf 回 0 字节，
  `gabo-receiver-service`、`pam-view-service` 是 JSON 回 `{}`。
  **`ads/vN/config` 不能拦**：实测回 `{}` 后桌面版首页直接报「出错了」，首页依赖它渲染。
  protobuf 给 `{}` 会让客户端解码抛异常。两层 match 尽量不重叠；有意重叠时以 Map Local 为准。
  adclean 保留脚本是因为它要按 `pod` 下任意键名清数组、还要兼容根数组与 `messages`，
  jq 写起来更脆。
- **屏幕广告与信息流广告按 EeveeSpotify 补齐**（2026-11-29）：参考实现是
  `SideloadLabs/EeveeSpotifyReincarnated` 的 `Premium/Helpers/SpotifyResponsePatcher.swift`
  与 `BrowsitaSectionStripper.swift`。
  - 请求阶段：spclient 上除已有的 `dac/view/v1/`、`ads/vN/ads`、`ad-logic/*` 外，
    新增 `/esperanto/`（路径含 `ad` 或 `slot`）、`/ad-slot/`、`/ad-inventory/`、`/ad-card/`、
    `/native-ad/`、`/display-ad/`、`/search-ad/`、`/home-ad/`、`/home-ads/`、`/search-ads/`、
    `/marquee/`、`/leavebehind`、`/leave-behind`、`/sponsored/`、`/sponsored-content/`、
    `/sponsored-ad/`、`/sponsored-shelf/`、`/sponsored-row/`、`/sponsored-item/`、`/promoted/`、`/upsell/`、
    `/upsell-banner`、`/upsell-card`、
    `/premium-upsell`、`/billboard/`、`/banner/`、`/marketing/`、`/campaign/`、`/interstitial/`、
    `/overlay/`、`/popup/`、`/fullbleed/`、`/leaderboard/`、`/merchandising/`、`/ad-item/`、
    `/ad-row/`、`/ad-shelf/`，一律回 0 字节；`adeventtracker.spotify.com` 与 `aet.spotify.com`
    同样 `REJECT,pre-matching`。
  - 响应阶段：`shared/spotify/spotify-feed-v3.js` 按 wire 格式遍历 `scrollsita` / `browsita` /
    `casita` 响应，命中广告标记（`aet.spotify.com`、`brand-ad`、`sponsored`、`marquee`、`advertisement`、
    `leavebehind`、`spotify:ad:`、`premium-upsell` 等）的 section 整段删除，其余字节原样保留；
    同一字段号出现多次时按兄弟节点单独删，单例字段递归下探。它替代 Reukix 的
    Spotify-search / Spotify-scroll——原脚本只改第一个广告字段的 tag 号且只扫前 666 字节，
    位置一变就失效。判据看 `spotify-feed` 的 console 输出：`no markers, skip` 为正常放行，
    `dropped=` 大于 0 为命中改写。
    与上游刻意的三处差异（审查后修正）：强标记单独命中即删，`advertisement` / `sponsored` /
    `promoted` / `marquee` 这类普通词要同段出现两个不同词；启发式里的「表面标记」只保留
    banner / card / popup / sheet / interstitial，去掉与意图词重合的 promo；顶层字段不做
    整段删除，容器解析失败时保持响应原样，避免整页空白。
  - EeveeSpotify 对 `trials-facade/start-trial` 也做了拦截，本模块不跟随：拦截会破坏
    用户主动开始试用的正常流程。
  - **feed 脚本跑 jsc**：脚本自带 UTF-8 与 base64 编解码，不依赖
    `TextDecoder` / `TextEncoder` / `atob`，三条 feed 条目因此都写 `engine=jsc`、
    `max-size=4194304`。jsc 在扩展进程内执行，省掉 WebView 的进程间开销与三并发排队；
    4MB 是响应上限，超限时 Surge 跳过脚本、原样放行，不为异常大包做全量解析。
    脚本先用原生 `indexOf` 对整包做一次标记预判，没有广告标记就直接放行、不解析。
    2026-11-29 用真机抓到的 86KB 首页响应复算：JSC 关闭 JIT（近似设备环境）v3 约 8ms、
    v2 约 130ms。设备日志里首页「脚本耗时约 900ms」不是脚本本身：同一请求总耗时 1.8s，
    约一半在等服务器把 86KB 响应传完，Surge 把这段等待计入了脚本时长。
    Stash 的引擎枚举是 `auto|webkit|jsc`（`webview` 只存在于 Surge）：Stash 侧
    feed 条目写 `jsc`，依赖 WebAPI 的 `adclean` / `quicksilver` / `proto` 写 `webkit`。删除后若整包变空——空 body、空容器 `0a00`、
    JSON `[]` / `{}`——脚本按原样放行并记 `empty->passthrough`，避免把页面清空。
- **正在播放页底部卡片不一定走 `ads/v3/ads`**：iPhone 9.2.2 抓包复现时只看到
  `ad-logic/prefetch` 与 `guc3-dealer.g2.spotify.com`，没有 `slots=marquee`；
  EeveeSpotify 的注释说明这类卡片来自滚动流的 `spotify.scrollsita.v1.EmbeddedAd` /
  `ImageBrandAd`，所以过滤要落在 `scrollsita` 响应上。
- **dealer 域名不能整域封**：`*-dealer.g2.spotify.com`、`dealer.spotify.com`、
  `dealer-wg.spotify.com`、`gew1-dealer.spotify.com` 属同一族，但它是实时消息与 Connect
  通道；`spotify-adblock` 把它列在必须放行的 MITM 白名单（注释写明搜索依赖
  `gue1-dealer.g2`），`Stopify` 把它描述为 Connect 的状态推送通道。
  临时整域 `REJECT` 能让部分广告消失，但会波及 Connect 与搜索，已撤回，不要写进模块。
- **`ad-logic/prefetch` 固定超过 64KB 且不可解析**：实测 `len=65532~65536`，
  `max-size` 设到 16MB 也一样被截断，完整 JSON 永远拿不到；头部形如
  `{"pod":{"stream":[{"clickthrough":"https://adclick.g.doubleclick.net/..."}]}}`，
  即音频/视频广告 pod。脚本在解析失败时直接回 `{"pod":{"stream":[]}}`。
- **`max-size: 0` 不要当"不限"**：5.0 实测大响应仍被截断在 64KB，一律写显式字节数。
  需要解析大响应（`ads`、`prefetch`、`proto`）给 16MB；feed 三条与 `quicksilver`
  只处理百 KB 级响应，给 4MB 作上限。超限时 Surge 跳过脚本、原样放行，不做无界缓冲。
- **脚本 pattern 保留尾部可选路径与查询串**：结尾统一写 `[^?]*(?:\?.*)?$`，
  别把 `$` 卡死在 `/browse`、`/home` 这类路径前缀上。带子路径、冒号段或参数的请求
  匹配不到时，脚本不执行也不报错，只能从 logbook 无记录反推。
  实例：`scrollsita` 的路径是 `/scrollsita/v1/scroll/spotify:track:<id>`，
  `scroll/spotify(?:/[^?]*)?` 匹配不到（冒号不是斜杠），必须写 `scroll/spotify[^?]*`；
  2026-11-29 实测旧写法让播放页广告一直存在。
- **全屏推广弹窗有两个通道**：
  1. `pendragon/…/FetchMessage`：9.1.x 起 CMP（ClientMessagingPlatform）改用
     `com.spotify.pendragon.v1.ClientMessageService` 的 FetchMessage / FetchMessageList /
     FetchMessageForPreview 下发全屏接管页与首页 Premium 横幅（「只需 US$0，即可体验 3 个月」
     即此类）。空 body 等于「没有消息」，已用 Map Local 直接回 0 字节，不跑脚本。
  2. `quicksilver/vN/messages`：老通道，桌面版与部分 iOS 版本仍用（SpotX 里称
     in-app messaging modal）。`spotify-quicksilver-v1.js` 用 `TextDecoder` 解码 `Uint8Array`，
     Surge 侧必须写 `engine=webview`；脚本递归清空名为 `messages` 的数组，
     找不到则放行；副作用是公告类 in-app 消息也一并清掉。响应真实结构未证实。
     判断通道是否命中看 logbook：脚本命中会有 `spotify-quicksilver` 的
     「脚本开始执行」记录，没有记录说明该次弹窗不是这个通道下发的。
- **推广与展示广告端点**（均用 Map Local 直接合成，不跑脚本）：
  `premium-marketing/upsellOffer` 回 `{}`；`dac/view/v1/`（展示广告容器，
  搜索页与首页的 Cartier / Ross 一类卡片）与 `ad-on-app-open`（开屏）回 0 字节。
  `premium-marketing/upsellOffer` 是推广报价数据，回 `{}` 会连带隐藏 Premium 页的升级卡片；
  这是与 EeveeSpotify 基准一致的取舍：目标是消除推广面，需要订阅时走网页端。
  `trials-facade/start-trial` **不拦**：它只响应用户主动点「开始试用」，
  拦截会破坏正常订阅流程。
- **Spotify Connect 间歇失败与模块无关的证据**（2026-11-21 桌面版）：模块的
  `[Rule]`/`[Map Local]`/`[Script]` 没有任何 `connect-state` pattern；同一主机
  `connect-state/v1/devices` 的 PUT 成功耗时 0.3 秒；失败样本是 `connect-state/v1/cluster/wake-devices`
  与 `extended-metadata` 的 0 字节、约 10 秒结束，备注多为 `CANCEL`（客户端主动取消），
  属链路级或客户端行为，不能归因于模块。QUIC 规则是否加剧该现象**未证实**：
  实测 `dump recent` 里没有 Spotify 的 QUIC 记录，规则处于不触发状态。复现时按时间窗查
  `connect-state` 的 notes 再判断。
- **实现基准**：**每次**更新 Spotify 模块前都先拉取 `SpotX-Official/SpotX` 与
  `SideloadLabs/EeveeSpotifyReincarnated` 的**最新版本**（不是只看旧副本，也不只在加新功能时看），
  接口、路径、字段名以它们为准；参考实现拦截而本模块不做的，必须在本文件写明原因。
  拉取方式：`gh api repos/<repo>/commits?per_page=1` 取 HEAD，文件用 `contents/<path>?ref=<默认分支>`
  读取（EeveeSpotify 默认分支是 `Master`，不是 `main`）。
  2026-11-29 核对：EeveeSpotify HEAD `56043a4d`（`BrowsitaSectionStripper.swift` 2026-09-20、
  `SpotifyResponsePatcher.swift` 2026-11-25、`URL+Extension.swift` 2026-11-17）；
  SpotX HEAD `a0900819`（1.3.12），其 `block_slots` 是二进制补丁，代理方案无对应项。
- **pathfinder 方案不适用当前桌面版**：SpotX 靠拦截 `api-partner.spotify.com/pathfinder`
  删首页 ad-like section。实测本机桌面版点击首页不产生新的 pathfinder 请求
  （日志只有 `home=-1 content=-1` 的其它查询），该脚本永远不会命中，
  且给最繁忙的 GraphQL 主机加 MITM 无收益，已移除。
- **描述只写实际能力**：已处理屏幕广告位、`ad-logic/prefetch`、`pendragon`
  以及 gabo/pam/sponsored 等投递端点的拦截；`capping-api` 未处理。
  音频广告是否被 Premium 属性完全抑制**未实测**，不要当作已知结论。
  `#!desc` / `desc` 不得写「去广告」。
- **排障要点**：覆写是 `#SUBSCRIBED` 订阅源，改 GitHub main 后必须重载才生效；
  重启 App 不会重载，重载动作只在 App 内（菜单栏图标 → 重新加载配置）。
- **已知未解**：桌面版后续 nebula 请求在 proto 日志里不留记录（curl 触发正常），
  UI 表现为 premium 但无法从日志确认每次改写。
- **效果判据**：底部导航的 Premium 入口消失，或窗口标题显示 `Spotify Premium`。
  音质仍无法设为「超高」，这是规则方案的固有限制。

## 小红书专项

移植自 QingRex/LoonKissSurge 的「小红书去广告」模块。伪造响应与搜索页改写已回归到
`url-rewrite` / `body-rewrite`，不再需要自写脚本（Stash 5.0 起覆写内生效）。

- **伪造响应走 `url-rewrite`**：watermark 配置接口用 `reject-img` 回 1×1 GIF
  （`Content-Type: image/gif`），其余 4 组用 `reject-dict` 回 `{}` + `application/json`。
  都不跑脚本。Surge 侧对应 `[Map Local]` 的 `data-type=tiny-gif` / `data-type=text data="{}"`。
- **搜索页推广位走 `body-rewrite`**：banner_list 清 `data`、hot_list 清 `data.items`、
  hint 清 `data.hint_words`、trending 一次清 `data.queries` 与 `data.hint_word`。
  `response-json-replace` 只在当前值不是 false/null 时替换，路径缺失不动，与原脚本一致。
- **参考基准**：模块来自 `QingRex/LoonKissSurge` 的 `Surge/小红书去广告.sgmodule`
  （2026-02-22 版），脚本镜像在 `Repcz/Tool`。每次改这个模块前先拉两个仓库的最新版本比对。
- **主脚本**：RedPaper_remove_ads.js，锁 commit SHA
  （2026-11-29 核对 `1602613567`，与旧 pin 的脚本内容逐字节相同）。
  匹配 12 组端点，覆盖信息流广告、开屏、详情页小部件、图片/视频/实况照片水印。
  脚本只用到 `$persistentStore`，没有 WebAPI，12 条匹配统一 `engine: jsc` 降低调用延迟；
  每条显式 `max-size: 4194304`，超限由 Stash 跳过脚本、原样放行。
  MITM 要放开 `ci` / `so` 两个非常用子域，否则 mock 与搜索脚本不触发。
- **QUIC 按 MITM 主机收窄，策略用 `REJECT`**：MITM 只有 `ci` / `edith` / `rec` / `so` / `www` 五个主机，
  QUIC 规则逐条写 `AND,((PROTOCOL,QUIC),(DOMAIN,<主机>)),REJECT`，与 MITM 清单对齐。
  不用 `DOMAIN-SUFFIX,xiaohongshu.com`，会把非 MITM 主机的 QUIC 一起拦。
  上游模块用整域写法；收窄只减少回落范围，脚本命中的端点都在这五个主机内。
- **效果判据**：搜索页无「猜你想搜」和 banner；开屏不出现广告图；保存图片无水印。
- **图标**：simpleicons 的 `xiaohongshu`（红色 #FF2442 字标）。

## Google 重定向专项

替代 blackmatrix7 的 Redirect 模块，只保留 Google 中国站点重定向。

- **只处理 6 个主机**：`g.cn`、`google.cn`、`www.g.cn`、`www.google.cn`、`ditu.google.cn`、`maps.google.cn`。
  原 Redirect 模块带 62 条重定向、122 个 MITM 主机，其中 `jd.com` / `taobao.com` / `mi.com` /
  `suning.com` / `yhd.com` / `you.163.com` 等整站域名被纳入 MITM，电商 App 做证书固定时会登录或支付异常，
  且所有明文对这些站可见。本模块只解密切实要改写的 6 个主机。
- **重定向保留路径与查询串**：`^https?://(www\.)?(g|google)\.cn([/?#].*)?$ → https://www.google.com$3 302`，
  其它两条同理。原模块直接跳到根路径会丢掉 `?q=` 搜索参数。
- **Surge 不写 QUIC 规则**，由 `auto-quic-block` 处理；Stash 按 6 个 MITM 主机逐条写 `AND,((PROTOCOL,QUIC),(DOMAIN,<主机>)),REJECT`。
- **跳转目标在墙外**：`google.com` / `maps.google.com` 需要代理策略承接，否则白屏。这是重定向本身的语义，不是模块缺陷。
- **图标**：官方 multicolor「G」，来源 Wikimedia 直接 SVG
  （`https://upload.wikimedia.org/wikipedia/commons/c/c1/Google_%22G%22_logo.svg`，非 thumb 地址），
  按 skill 的 `-density 2400` 流程转 512×512 透明 PNG。

## 第三方脚本

- Repcz/Tool 的 `RedPaper_remove_ads.js`（小红书，锁 SHA）
- Reukix/ukix 的 `Spotify-{proto,home,search,scroll}.js`
- app2smile/rules 的 `spotify-json.js`

一律锁定 commit SHA，避免上游改动导致行为漂移。升级时改 SHA、重载，
确认 `script-logs` 尾部时间戳更新且无 `passthrough` / `timed out`。

## 项目技能

`.claude/skills/proxy-config-authoring`（写/改 Stash 覆写与 Surge 模块，每次动手前先跑
`scripts/check-docs.sh` 核对官方文档）、`.claude/skills/stash-override-debug`（规则或脚本静默失效时排查）。
只在本仓库会话加载。

运行时取证用全局 skill `surge`（`surge-cli` 与同名 MCP 工具命令集一致）：`module show`、
`dump recent`、`logbook`、`script-log`、`capture-session`。本仓库技能不重复这套用法，
只写模块特有的判据。
