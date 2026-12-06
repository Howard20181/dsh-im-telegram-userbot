# 设计：Telegram userbot 适配器

本文说明这个项目的形态、哪些不变量必须由适配器保证，以及出问题时 `dsh-im` 会看到什么。

## 1. 形态

```
Telegram  ──MTProto──▶  @deepseek-ai/cordis-plugin-im-adapter-telegram  ──satori──▶  @deepseek-ai/dsh-im
                                   ▲
                     本包（子插件挂载 + 账号选择 + 扫码登录 + 卡片）
```

- **一个进程，两个插件**。MTProto 由官方适配器在宿主进程内实现；本包不碰协议，只把「这一行跑哪个账号」
  变成适配器能吃的配置，并把它作为子插件挂在同一个 `ctx` 上。
- 适配器承担平台 hook 与收发（`sendPayload`、`editPayload`、`stream`、`upload`、`deletePart`、
  `classify`、mode、媒体路由），mode 选择、降级评分、分片、重试、回执持久化在 IM 内核里。
- 本包承担五件事：
  1. `apply` 里选账号（行配置 `account` → `TG_ACTIVE_ACCOUNT` → 唯一一条 grant 记录）；
  2. 把该账号的 grant 离线转成 mtcute 会话串（`session-string.ts`），适配器用它命名账号并建连；
  3. 扫码登录（`login-service.ts`）与设置页面板（`login-route.ts`）；
  4. 插件页账号卡片（`account.ts` / `accounts.ts`）与「检查」用的一次性客户端（`probe.ts`）；
  5. 向 `dsh-im` 提供这个账号的准入规则（`sources`）。宿主不认账号，插件不 `provide` 就一条消息
     也不准入，见 README「准入」一节。

### 账号与凭据

- 账号就是一条 grant 记录：凭据存储里 `im-telegram-store/user-<id>`，`kind: 'grant'`，内容是官方适配器
  的 `{ v: 1, keys, kv }`（各数据中心授权密钥 + `dc_main` / `current_user`）。这个 key 由
  `@deepseek-ai/dsh-im-telegram-store` 定义，本包按同一约定读，不另存一份。
- 账号目录 = 这些记录的 list（`credentials.listRecords()`）。没有第二份目录，也没有文件回退。
- `TG_ACTIVE_ACCOUNT` 存的是**数字 user id**（如 `1000000001`），不是标签；行配置 `account` 更高优先。
- 适配器启动时读一次配置。切换账号（卡片按钮）只写 `TG_ACTIVE_ACCOUNT`，**重启 profile 才生效**：
  正在跑的适配器持有它挂载时的会话，不中途换人。
- `api_id` / `api_hash` 在 DSH 凭据存储的 `TG_API_ID` / `TG_API_HASH`，不进 profile patch；行配置里的
  `apiId` / `apiHash` 是显式钉住的覆盖。

### 扫码登录

插件页卡片没有文本输入，所以「登录新账号」的入口在本行的「配置」页：它调用
`/telegram-userbot/login`（挂在 DSH 自己的 webServer 上，没有单独端口）：

- 页面默认显示二维码（`tg://login?token=…`），手机扫码确认即可；
- 备选手机号 → 验证码 →（两步验证）密码；
- 登录用独立客户端，当前账号不受影响；成功后把 grant 从 `im-telegram-store/pending` 移到
  `im-telegram-store/user-<id>`，卡片随即列出这个账号。

## 2. 不变量

### 2.1 消息 id 必须全局唯一

平台 id 只在单个会话内唯一。适配器一律输出 `<chatId>:<messageId>`（`dsh-im` 用 `bot.id | message.id`
作存储键），本包不再自己拼 id。

### 2.2 本账号的发言默认不入库

适配器的 `receiveOutgoing` 默认为关：`dsh-im` 的存储假设「入库的都是别人说的」，而 agent 自己的回复
已经以 `via: 'self'` 入库。否则手机上的手动发言会和 agent 的回复混在一起。

### 2.3 只有新消息进入流水线

编辑、删除、已读、在线状态都不产生 `Session`：`dsh-im` 的消息存储只追加，没有重写事件。

## 3. 收发路径

### 3.1 入站

```
mtcute onNewMessage ──▶ 适配器 decode ──▶ bot.receive(session) ──▶ satori 监听器（host 写 store）
```

- ACK 即游标前移：适配器只在 `await bot.receive(session)` 返回后才推进游标，被拒的消息不 ACK。
- 更新游标、peer 缓存、按钮回调表由 `telegram-store` 服务持久化，丢了平台会重建。

### 3.2 出站

`sendPayload` / `editPayload` / `stream` 由适配器的 `text` 与 `rich` 两个 mode 序列化：

- `rich` 模式发页面块（标题、列表、表格、折叠区、按钮行）；用户账号要在行配置写 `richMessages: on`，
  `auto` 只对机器人账号开启；
- 流式：机器人私聊走草稿预览，群里和用户账号走编辑同一条消息（`stream.draft` / `*IntervalMs`）；
- 上传走适配器的 `upload`（`file_id` 按账号作用域），媒体由适配器的 `/file/:fileId` 内部路由取回。

### 3.3 失败语义

适配器把平台错误映射到内核分类，关键是 `published`：

- 平台**明确拒绝**（`FORBIDDEN`、`MESSAGE_ID_INVALID`）→ `published: 'no'`，内核可安全重发；
- 连接中断、超时 → `published: 'unknown'`，内核报 `uncertain`，不重发；
- `FLOOD_WAIT_<n>` → `rate-limit` + `retryAfterMs`，由内核按平台给的时间退避。

本包自己的失败只有一个可见点：卡片上的「检查」。它用一个一次性客户端授权 grant 并 `getMe()`，
把拒绝的理由（例如 grant 没有可用的主数据中心）原样写在卡片上。

## 4. 媒体

- 入站：适配器的 `/file/:fileId` 内部路由按 `chat` / `message` 重新解析过期的文件引用，直接转成
  HTTP 响应；`dsh-im` 按 `media.maxBytes` 自行截断，不落临时文件。
- 出站：适配器持有账号级 `file_id`，一次上传服务所有会话。

## 5. 已知限制

- **编辑与删除事件不入库**：存储只追加。
- **改账号要重启 profile**：卡片上的切换只写 `TG_ACTIVE_ACCOUNT`。
- **一个账号一条会话**：`bot.id` 是 `telegram:user:<id>`，由 grant 记录决定。
- **grant 与 `api_hash` 等价于账号凭据**：grant 在 DSH 凭据记录（`im-telegram-store/user-<id>`）里，
  `api_hash` 也交给凭据管理，切勿提交或贴进任何文件。
