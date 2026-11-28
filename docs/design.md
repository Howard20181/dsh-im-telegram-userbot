# 设计：Telegram userbot 适配器

本文说明这个项目为什么是两个进程、两侧各自负责什么、哪些不变量必须由适配器保证，
以及出问题时 `dsh-im` 会看到什么。

## 1. 形态

```
Telegram  ──MTProto──▶  daemon/ (Python, Telethon)  ──127.0.0.1 HTTP──▶  src/ (Node, Cordis)
                                                                                │
                                                              Satori 流水线 ◀───┘
                                                                     │
                                                              @deepseek-ai/dsh-im
```

- **Node 侧是 Cordis 插件**，与 `dsh-im` 同进程、同 `ctx`：它只实现平台 hook（`sendPayload`、`upload`、
  `deletePart`、`classify`、`getMessage`、`members`、mode），mode 选择、降级评分、分片、重试、回执持久化都在内核里。
- **Python 侧是常驻进程**：Telethon 只有 Python 实现，且既有可用会话都是 Telethon SQLite 会话
  （1.44 的会话文件 1.46 可直接打开，已实测），换成纯 JS 的 MTProto 实现意味着重新登录与重写全部平台逻辑。

### 为什么是 HTTP 而不是 stdio

DSH host 的沙箱拒绝父进程对子进程的管道 stdio（`EPERM`，见 `~/.dsh/im/tg-presence/README.md`）。
因此 daemon 以 `stdio: 'ignore'` 启动、日志写文件，双方只走 `127.0.0.1` 上的 HTTP，并带 Bearer 令牌：
同机其他进程不能驱动这个账号。

## 2. 不变量

### 2.1 消息 id 必须全局唯一

`ImMessageKey = ${bot.id}|${message.id}`（`@deepseek-ai/dsh-im` 的主键），而 Telegram 的 message id 只在单个 chat 内唯一。
适配器把平台 id 统一拼成 `<chatId>:<messageId>`：

- 入站 `InboundMessage.id`、去重用的 `SessionEvent.id`；
- 出站 `SentPart.id`（必须是同一命名空间，否则 `im_reply` 的 quote 找不到消息）；
- `quote.id`、`thread.id` 也使用同一拼法。

### 2.2 `selfId` 必须先就绪

入站媒体的 `src` 是 `satori:telegram/<selfId>/media?…`，路由按 `${platform}:${selfId}` 反查 bot；
`selfId` 为空会让 URL 变成 `satori:telegram//…` 而被 `dsh-im` 全部拒绝。同时 `sender.id === selfId` 是
「自己发的消息不入库」的判据。因此 `connect()` 先取 `get_me`、再 `online()`、最后才开始消费事件。

### 2.3 回复是字段，不是元素

入站引用写 `InboundMessage.quote`；出站引用由内核把 `<quote id>` 提升成 `TransformResult.quote`，
再以 `SendContext.quote` 交给 `sendPayload`，最终成为 Telegram 的 `reply_to_msg_id`
（话题里再叠 `InputReplyToMessage.top_msg_id`）。把入站 reply 写成 `<quote>` 元素会被 `toText` 吞掉。

## 3. 两侧协议

| 端点 | 方向 | 说明 |
|---|---|---|
| `GET /v1/health` | 适配器 → daemon | 连接状态与自身身份；启动时轮询到通过为止 |
| `GET /v1/events?after=&timeoutMs=` | 适配器 ← daemon | 长轮询事件环；返回 `{cursor, events, gap}` |
| `POST /v1/send` | 适配器 → daemon | `{chatId, html, text, replyTo?, threadId?, silent, mediaToken?, mediaKind?}` |
| `POST /v1/delete` | 适配器 → daemon | `{chatId, messageIds}`，`revoke=True` |
| `GET /v1/messages` | 适配器 ← daemon | 历史分页（`beforeId` / `afterId`） |
| `GET /v1/message` | 适配器 ← daemon | 单条消息（`getMessage` / `im_read` 对未入库消息） |
| `GET /v1/members` | 适配器 ← daemon | 成员分页（`im_members`） |
| `GET /v1/permissions` | 适配器 ← daemon | `canDelete`，60 秒缓存 |
| `GET /v1/media` | 适配器 ← daemon | 流式返回媒体字节；适配器的 `/media` 内部路由原样转发 |
| `POST /v1/upload` | 适配器 → daemon | multipart 暂存，返回一次性 token |
| `POST /v1/shutdown` | 适配器 → daemon | 优雅退出 |

错误体统一为 `{code, message, retryAfterMs?}`：`flood_wait` / `forbidden` / `not_found` / `bad_request` /
`unavailable` / `too_large` / `platform_error`。适配器把它们映射到 `PlatformError` 的 kind 与 `published`。

## 4. 回执语义（跨进程）

`dsh-im` 用 `PlatformError.published` 决定回执是 `failed`（可安全重发）还是 `uncertain`：

- daemon **给出了错误应答** → 请求没有产生消息 → `published: 'no'`；
- 网络中断或超时 → 无法判断 → `published: 'unknown'`（宁可标记不确定，也不重复发言）。

入站方向同理：适配器只在 `await bot.receive(session)` 返回后才推进自己的游标；daemon 的游标前移即「已入库」。
若 `receive` 拒绝（store 满等），适配器记录告警并继续消费——牺牲一次消息，换取整条流不停摆。

## 5. 媒体

- **入站**：元素 `attrs.src = satori:telegram/<selfId>/media?chat=…&message=…`；`dsh-im` 的媒体读取器识别
  `satori:` 前缀后走 `http/fetch` 钩子 → bot 的内部路由 → 适配器把 daemon 的流式响应原样返回
  （不缓冲，内核自己按 `media.maxBytes` 与超时取消）。
- **出站**：mode 产生 `ResourceRef`；`prepare` 调 `upload()`，适配器用 `ctx.fetch` 取字节（`data:`、`http(s)`、
  `satori:` 都支持）→ daemon 暂存 → 返回 token 作为 `ResolvedResource.key` → `sendPayload` 带上 `mediaToken`。
  暂存文件**不随发送删除**：内核重试同一 payload 时 token 仍有效，daemon 只在 1 小时后清扫。

## 6. 限速

daemon 内两个令牌桶（每群 / 全账号），发送、删除走写桶，历史/成员/读取走更宽松的读桶；
`flood_sleep_threshold = 0` 让 `FloodWaitError` 以异常形式浮出，由 `_call` 统一退避（最多 3 次）、
并把该群冷却设为平台要求的两倍，避免立刻再撞。移植自 `tgmcfbot/app/rate_limiter.py`。

## 7. 失败与重连

- daemon 断线：Telethon 自带重连与 catch-up；事件环保留最近 `eventBuffer` 条，适配器从游标续读。
- 事件环溢出：`gap: true`，适配器告警；此时不再假装完整，宁可让运维知道丢了消息。
- 适配器 `disconnect()`：先 `abort` 长轮询、再 `POST /v1/shutdown`、最后兜底 `kill`。

## 8. 未实现（有明确理由）

| 未做 | 原因 |
|---|---|
| `editPayload` / `streamDriver` | Telegram 可编辑自己的消息，但流式输出会让每条消息触发多次 API 调用与 FloodWait 风险；先保证一问一答可靠 |
| 编辑/删除事件入库 | `dsh-im` 的消息存储只追加，没有改写事件 |
| `createReaction` / `getResource` / `getMessageList` | 宿主没有调用点（见契约笔记第 6 节） |
| 多账号 | 一个 daemon 一条会话；需要多账号就多挂一行适配器 + 一份 daemon |
