# 设计：Telegram userbot 适配器

本文说明这个项目的形态、哪些不变量必须由适配器保证，以及出问题时 `dsh-im` 会看到什么。

## 1. 形态

```
Telegram  ──MTProto──▶  src/transport/teleproto.ts  ──▶  Cordis Bot  ──▶  @deepseek-ai/dsh-im
                        （teleproto，DSH 宿主进程内）
```

- **一个进程**。MTProto 由 teleproto 在本机宿主进程内实现，与 `dsh-im` 同 `ctx`；没有子进程、没有本地
  HTTP 桥、没有单实例锁。
- 适配器只实现平台 hook（`sendPayload`、`upload`、`deletePart`、`classify`、`getMessage`、`members`、
  mode），mode 选择、降级评分、分片、重试、回执持久化都在 IM 内核里。
- 传输层是 `src/transport/`：`teleproto.ts` 实现 `start/stop/status/events/send/upload/delete/messages/
  message/members/media`，产出与 `decode.ts` 约定一致的平台 JSON。凭据的监听见 `index.ts`：
  `credentials/reference-updated` 一触发（`TG_API_ID`、`TG_API_HASH`、`TG_SESSIONS`、`TG_ACTIVE_ACCOUNT`
  任一）就重连，账号切换对上层透明。

### 会话与凭据

- 会话是 teleproto 的 `StringSession`，存在 DSH 凭据存储的 `TG_SESSIONS` 里（JSON：
  `{ "<账号标签>": "<StringSession>" }`），当前标签在 `TG_ACTIVE_ACCOUNT`。运行时只读这两处，没有文件回退。
- 旧的 `state/session.txt` 与 `state/accounts/*.txt` 只用于一次性迁移：插件启动后第一次读账号列表时导入
  `TG_SESSIONS`（已有标签跳过），之后这些文件可以删掉。`scripts/import-session.mjs` 把 Telethon 会话写成
  这种文件（解码器兼容 Telethon 的 352 字节布局，无需重新登录）。
- `api_id` / `api_hash` 在 DSH 凭据存储的 `TG_API_ID` / `TG_API_HASH`，不进 profile patch；行配置里的
  `apiId` / `apiHash` 是显式钉住的覆盖。
- 切换账号就是改 `TG_ACTIVE_ACCOUNT`（插件页卡片上的按钮），不是换文件；传输层收到凭据变更事件后重连，
  适配器换掉 `selfId`。

### 登录页

插件页卡片没有文本输入，所以「登录新账号」会起一个**只在本次登录期间存在**的 `127.0.0.1` HTTP 服务器：

- 页面默认显示二维码（`auth.exportLoginToken` → `tg://login?token=…`），手机扫码确认即可；
- 备选手机号 → 验证码 →（两步验证）密码；
- 登录用独立客户端，当前账号不受影响；成功后把会话写进 `TG_SESSIONS`（标签取 `@username`）并把
  `TG_ACTIVE_ACCOUNT` 指过去，服务器立刻关闭。没有凭据服务的 profile 退化为写
  `state/accounts/<名字>.txt`，由下次启动的导入收走。

## 2. 不变量

### 2.1 消息 id 必须全局唯一

平台 id 只在单个会话内唯一。`decode.ts` 一律输出 `<chatId>:<messageId>`，因为 `dsh-im` 用
`bot.id | message.id` 作存储键，两个群里的 `1` 会撞车。

### 2.2 本账号的发言不入库

`sender.id === selfId` 的消息直接丢弃：`dsh-im` 的存储假设「入库的都是别人说的」，而 agent 自己的回复
已经以 `via: 'self'` 入库。否则手机上的手动发言会和 agent 的回复混在一起。

### 2.3 只有新消息进入流水线

编辑、删除、已读、在线状态都不产生 `Session`：`dsh-im` 的消息存储只追加，没有重写事件。

## 3. 收发路径

### 3.1 入站

```
teleproto NewMessage ──event.message──▶ describe() ──▶ 事件环 ──长轮询──▶ decode ──▶ bot.receive(session)
```

- ACK 即游标前移：适配器只在 `await bot.receive(session)` 返回后才推进自己的游标，`receive` 会等所有
  `satori/receive` 监听器（host 在这里把消息写进 store）成功才 resolve。被拒的消息不 ACK。
- 事件环（`eventBuffer`，默认 2000）覆盖长轮询间隙；溢出时报告 `gap` 并记警告。
- 媒体字段逐项容错读取：某些文档属性会让 teleproto 的 `file.width` 抛错，不能让一条贴纸拖垮整条消息。

### 3.2 出站

`sendPayload` 把 draft 交给 `mode.ts` 序列化成 HTML + 纯文本：

- HTML 被 Telegram 拒绝时降级为纯文本（内核对 `invalid` 会重试一次纯文本）；
- 超过长度上限的 draft 由内核分片，适配器逐片发送并回传各自的平台 id；
- 上传走 `upload`（暂存 token，1 小时有效），发送时由 `sendPayload` 换成 `CustomFile`。

### 3.3 失败语义

`classify()` 把 `TransportError` 映射到内核的错误分类，关键是 `published`：

- 平台**明确拒绝**（`FORBIDDEN`、`MESSAGE_ID_INVALID`、`CHAT_WRITE_FORBIDDEN`）→ `published: 'no'`，
  内核可安全重发；
- 连接中断、超时、`FloodWait` 之外的未知失败 → `published: 'unknown'`，内核报 `uncertain`，不重发；
- `FLOOD_WAIT_<n>` → `rate-limit` + `retryAfterMs`，由内核按平台给的时间退避。

## 4. 媒体

- 入站：`/media?chat=&message=` 内部路由把 teleproto 的下载流原样转成 HTTP 响应，`dsh-im` 按
  `media.maxBytes` 自行截断；不落临时文件。
- 出站：`upload` 把字节暂存成 token（1 小时），`sendPayload` 发送时再取出；暂存不随发送删除，
  因为内核重试同一 payload 时 token 仍需有效。

## 5. 已知限制

- **编辑与删除事件不入库**：存储只追加。
- **本账号在任何客户端的发言都不会入库**（见 2.2）。
- **没有流式输出**：只实现 `final` 策略，`editPayload` / `streamDriver` 未实现。
- **断线补洞**：teleproto 没有 Telethon 的 `catch_up`，长时间断线期间的消息不会补收。
- **会话串与 `api_hash` 等价于账号凭据**：会话串在 DSH 凭据存储（`TG_SESSIONS`）里，`api_hash` 也交给
  凭据管理，切勿提交或贴进任何文件。
