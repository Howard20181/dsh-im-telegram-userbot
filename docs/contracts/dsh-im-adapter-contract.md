# dsh-im 适配器契约笔记（Telegram userbot 实现用）

本文回答一个问题：**一个 IM 平台适配器要满足 `@deepseek-ai/dsh-im` 的哪些契约**。

- 引用基准：`C:\dev\repo\deepseek-harness`（下称 DSH 仓库）。所有 `路径:行号` 都相对该仓库根，行号取自 2026-11-29 的 checkout；DSH 是 pre-stable 项目，升级后需重新核对。
- 术语：**core** = `@deepseek-ai/cordis-plugin-im-core`（`vendor/im/core`，Satori 内核，提供 `Bot`/`Adapter`/元素树/流水线）；**host** = `@deepseek-ai/dsh-im`（`packages/experimental/im`，提供入库、`im/message` 瀑布、会话托管、`im_*` 工具）。
- 本项目的形态（见 `README.md`）：`node/` 是 Cordis 插件、`TelegramBot extends Adapter`、与 dsh-im 同进程；`daemon/` 是 Python Telethon 常驻进程，两侧走 127.0.0.1 HTTP。凡涉及跨进程的结论都单独标了「对 daemon 的影响」。
- 本文只写契约与结论，不复述实现细节；需要看样板时对照 `vendor/im/adapter-qq`（无编辑、有被动回复）和 `vendor/im/adapter-lark`（有编辑、有线程、有卡片）。

---

## 0. 十条硬约束（先看这个）

1. **ACK 在入库之后**：适配器必须 `await bot.receive(session)` 再向平台/daemon 确认收到；`receive` 会等所有 `satori/receive` 监听器（host 就是在这里把消息写进 store）成功才 resolve（`vendor/im/core/src/bot.ts:992-995`）。reject 时必须不 ACK，让平台重投（`vendor/im/adapter-lark/src/ws.ts:20-22`）。
2. **`message.id` 是全局主键**：`ImMessageKey = ${bot.id}|${message.id}`（`packages/experimental/im/src/api.ts:23-24`、`api.ts:47`），store 用它做唯一索引（`packages/experimental/im/src/store.ts:53-56`、`store.ts:315-320`）。Telegram 的 message id 只在单个 chat 内唯一，必须自行加命名空间。
3. **出站 `SentPart.id` 必须与入站 `message.id` 同命名空间**：host 用 `ImMessageKey(bot.id, part.id)` 保存自己发出的消息（`packages/experimental/im/src/intake.ts:213`、`intake.ts:270`），而 `im_reply` 的 quote 正是靠这个 key 找到消息（`packages/experimental/im/src/send.ts:636-646`）。
4. **`InboundMessage.content` 必须是 `normalize()` 过的 `<message>` 根**，且非空（`vendor/im/core/src/protocol.ts:100-101`；`vendor/im/element/src/normalize.ts:33-42`）。`toText()` 与媒体引用扫描都按 `content.children` 遍历（`packages/experimental/im/src/media.ts:102-110`）。
5. **`mentions` 三个字段必须填**；群聊里 `addressed = chat.type === 'direct' || mentions.self`（`packages/experimental/im/src/intake.ts:651`）。`type: 'topic'` 不会被当成 addressed。
6. **`selfId` 必须在第一条入站消息之前就绪**：它决定 `satori:` 资源 URL 能否路由（`packages/experimental/im/src/media-source.ts:204-209`）、自发消息能否被丢弃（`packages/experimental/im/src/intake.ts:155`）、自身消息的 sender id（`packages/experimental/im/src/intake.ts:273`）。
7. **`SessionEvent.id` 用平台消息 id**（或交给它缺省退化为 `message.id`），不要用会随编辑变化的 update id（`packages/experimental/im/src/intake.ts:156`）。
8. **`sources[].bot` 匹配的是 `bot.id`，不是 `platform`**（`packages/experimental/im/src/intake.ts:706-708`）。Telegram 适配器的 `bot.id` 若写成 `telegram:<id>`，配置里就必须逐字写这个值。
9. **出站必须实现 5 个抽象成员 + 至少一个 mode**（`vendor/im/core/src/bot.ts:1063-1082`）；`SendContext.quote` 只在第 0 片出现（`vendor/im/core/src/bot.ts:673-679`）。
10. **`classify()` 的 `published` 决定回执状态**：`'no'` → `failed`（可重发），否则 → `uncertain`（`packages/experimental/im/src/send.ts:504-507`）。

---

## 1. 入站：`satori/receive` → `ImMessageEvent`

### 1.1 时序（谁等谁）

```
平台/daemon ──update──▶ 适配器 decode ──▶ bot.receive(session)
                                            ├─ ctx.parallel('satori/receive', session)   ← host 在这里入库（可 reject）
                                            └─ bot.dispatch(session)                     ← 纯观察者事件
                                        适配器拿到 resolve ──▶ ACK 平台/daemon
```

- `bot.receive` 的两段语义：`vendor/im/core/src/bot.ts:992-995`。
- host 的 intake 在 store 打开之前就把 `satori/receive` 挂上，并先 `await receiveReady`，所以适配器在启动竞态期提前投递的帧会**等**着入库，而不是被静默 ACK（`packages/experimental/im/src/index.ts:151-154`）。
- 入库失败 = `receive` reject = 不 ACK；平台重投。重投由去重键兜住（见 1.5）。
- **对 daemon 的影响**：HTTP 202/200 只能代表「host 已落盘」，不能代表「消息已被处理」——后者是 `im/message` 瀑布的事，与 ACK 无关（`packages/experimental/im/src/intake.ts:100-104`）。

### 1.2 intake 到底读了哪些字段

| 读取点 | 字段 | 用途 | 必需 |
| --- | --- | --- | --- |
| `packages/experimental/im/src/intake.ts:151` | `session.type === 'message'`、`session.message` | 只有 message 会话入库；`interaction/*`/`reaction-*` 走 `outputs.ts` 另一条路 | 是 |
| `packages/experimental/im/src/intake.ts:155` | `message.sender.id` | 与 `bot.selfId` 相等则**直接 return**（不记事件、不入库） | 是 |
| `packages/experimental/im/src/intake.ts:156` | `session.event.id ?? message.id` | 去重键 `${bot.id}\|${…}` | 否（缺省用 message.id） |
| `packages/experimental/im/src/intake.ts:157`、`intake.ts:721-723` | 整个 `InboundMessage`（canonical JSON，含 `raw`/`referrer`） | 重投递摘要；漂移只告警一次，仍按重复处理 | — |
| `packages/experimental/im/src/intake.ts:175`、`intake.ts:695-697` | `message.chat.id` | `ImChatKey(bot.id, chat.id)`；同一 chat 的读顺序队列也用它 | 是 |
| `packages/experimental/im/src/intake.ts:642` | `message.id` | `ImMessageKey` | 是 |
| `packages/experimental/im/src/intake.ts:643` | `message.aliases` | 别名索引（quote/读回查找） | 否 |
| `packages/experimental/im/src/intake.ts:645` | `message.thread` | 存储；`event.reply` 默认带 `thread` | 否 |
| `packages/experimental/im/src/intake.ts:646` | `message.sender`（整体 spread） | 存 `UserRef` 并补 `self: id === bot.selfId` | 是 |
| `packages/experimental/im/src/intake.ts:647-648` | `message.content` | 原样存 + `toText()` 得 `text` | 是 |
| `packages/experimental/im/src/intake.ts:634-638` | `message.quote.{id,sender,content}` | `key = botId\|quote.id`，`text = toText(content)` | 否 |
| `packages/experimental/im/src/intake.ts:650` | `message.mentions` | 原样存 + 参与 addressed | 是 |
| `packages/experimental/im/src/intake.ts:651` | `message.chat.type` | addressed 判定 | 是 |
| `packages/experimental/im/src/intake.ts:653` | `message.time` | 存储时间（transcript 显示） | 是 |
| `packages/experimental/im/src/intake.ts:640`、`intake.ts:656` | `message.referrer` | 原样存，出站回填成 `Target.referrer` | 否（被动回复/线程必需） |
| — | `message.raw` | 无独立消费点，只进 digest | 否 |

补充：`session.event.timestamp` 对 message 会话**不被读取**（时间取 `message.time`）；它只对 reaction 事件用作 `ImReactionEvent.time`（`packages/experimental/im/src/outputs.ts:248`）。

### 1.3 `SessionEvent` 字段语义

`vendor/im/core/src/session.ts:15-41` 定义；`bot.session(event)` 是唯一构造入口（`vendor/im/core/src/bot.ts:983-985`），`type` 缺省 `''`，`timestamp` 缺省 `Date.now()`（`session.ts:52-53`）。

| 字段 | 语义 | message 会话是否用 |
| --- | --- | --- |
| `type` | 事件名：`message`、`interaction/button|select|check`、`reaction-added|removed`、`message-deleted`、`login-*`、`internal` | 必须 `'message'` |
| `id` | 平台事件 id，intake 去重键（`session.ts:18-19`） | 建议 = 平台消息 id |
| `timestamp` | 事件时间（ms） | 不读，但仍建议填 `message.time` |
| `message` | `InboundMessage` | 必须 |
| `reaction` | `{ message: { id, chat? }, emoji, user? }`（`session.ts:31-32`） | 仅 reaction 事件；`chat` 缺省时 host 从 store 找（`outputs.ts:231-233`） |
| `referrer` | 被动回复上下文（`session.ts:35-36`） | 可省；`Session.referrer` 会回退到 `message.referrer`（`session.ts:96-99`），但 host 只读 `message.referrer`（`intake.ts:640`） |
| `internal` | `{ type, data }`，由 `bot.dispatch` 再触发 `ctx.emit(type, data, bot)`（`session.ts:37-38`、`bot.ts:999-1003`） | 可选，用于「机器人被拉群」这类观察事件 |
| `raw` | 原始平台负载（`session.ts:39-40`） | 不被 host 读 |

### 1.4 `InboundMessage` 各字段怎么填

| 字段 | 契约（`vendor/im/core/src/protocol.ts:92-108`） | 填法建议（Telegram） |
| --- | --- | --- |
| `id` | 平台消息 id | **必须加命名空间**：`<chatKey>:<msgId>`（含 topic 时再加 thread），保证 bot 内唯一 |
| `aliases` | 同一消息的别名（QQ `msg_idx`） | 别名同样进 `bot\|alias` 索引（`store.ts:361-365`），所以必须和 `id` 一样全局唯一——建议直接复用「命名空间化」的那一份，或换一种同样唯一的写法 |
| `chat.id` | 平台 chat id，出站原样回传 | `String(peer.id)`（`-100…`）。`\|` 出现在 id 里不影响解析（`splitKey` 只切第一个 `\|`，`api.ts:54-57`），但必须与 `sources.chats` 字面一致 |
| `chat.type` | `direct \| group \| topic`（`protocol.ts:55`） | 私聊 `direct`；普通群/超级群 `group`；论坛 topic 会话 **仍建议 `group`**，把 topic 放进 `thread`（`topic` 只影响展示与 `Target.chat.type`，不参与 addressed） |
| `chat.name` | 可选展示名 | 建议填（`sources` 行里人肉排查时有用） |
| `thread` | `{ id, root? }` | Telegram 论坛：`topicId` 作 `id`；普通回复串不需要 |
| `sender` | `UserRef`：`id` 必填，`name/isBot/role` 可选（`protocol.ts:74-79`） | userbot 下 `isBot: false`；`id` 用发送者 user id |
| `content` | 元素树，**永不展平、永不为空** | 见第 2 节；空消息用 `<raw>` 兜底（对照 `vendor/im/adapter-qq/src/decode.ts:296-301`） |
| `quote` | `{ id, sender?, content? }`（`protocol.ts:102`） | Telegram 的 `reply_to_msg_id` → `id`（同样命名空间）；能拿到被回复消息时填 `sender`/`content` |
| `mentions` | `{ self, all, users }`（`protocol.ts:103`） | 由实体解析：`user_id === selfId` → `self`；`mention`/`text_mention` 收进 `users`；`@all` 类语义按平台填 `all` |
| `time` | epoch ms | Telegram `date`（秒）→ ×1000 |
| `referrer` | 适配器私有的「回这封消息所需的上下文」，出站时原样回到 `Target.referrer`（`protocol.ts:105`） | 建议放 `{ receivedAt, chatType, chatId, msgId, accessHash? }`，对照 `protocol.ts:105` 与 QQ 的 `vendor/im/adapter-qq/src/decode.ts:62-75` |
| `raw` | 调试/漂移检测用 | 只用**稳定**字段；MTProto 的 `pts`/`seq`/`update_id` 会变，放进去会触发虚假「重投递漂移」告警（`intake.ts:157`、`intake.ts:163-165`） |

### 1.5 去重与 ACK

- 去重键 `${bot.id}|${event.id ?? message.id}`，命中已知事件时只 `pump()` 后返回，不入库、不发事件（`intake.ts:158-168`）；payload 漂移只 `warn` 一次（`intake.ts:163-165`）。
- 超限消息（`maxInputBytes`，默认 256 KiB：`packages/experimental/im/src/config.ts:46`）仍然**记录事件并 ACK**，只是不入库——否则平台会无限重投（`intake.ts:511-521`，常量 `DELIVERY_ENVELOPE_BYTES` 在 `intake.ts:38`）。
- 平台回声（自己发的消息）在入库前就被 `sender.id === bot.selfId` 挡掉（`intake.ts:155`）；自己的出站消息另走 `send` 事件入库（`intake.ts:208-286`）。userbot 会真的收到自己的消息回声，这条规则正好把回声丢掉。

---

## 2. 元素树：`content` 该用哪些标签

### 2.1 硬性要求

- 根必须是 `<message>`：`vendor/im/core/src/protocol.ts:100-101` 的类型就是 `Element<'message'>`，`normalize()` 也以此为准（`vendor/im/element/src/normalize.ts:33-42`）。
- `normalize()` 的额外约束：块级容器（`message`/`li`/`td`/`th`/`blockquote`/`details`）里只放块，裸行内会被包进 `<p>`；信封元素 `<quote>`/`<title>` 只允许出现在根层，且最多各一个；未知标签一律抛错（`vendor/im/element/src/normalize.ts:1-16`）。
- 标签全集：`vendor/im/element/src/vocabulary.ts:140-251`（`ElementMap`）。入站额外可用 `<forward>`、`<raw>`（`vocabulary.ts:248-250`）。

### 2.2 host 真正消费的两处（决定哪些标签有用）

1. `toText(content)` → 存成 `ImMessage.text`，也就是模型看到的正文（`intake.ts:648`、`packages/experimental/im/src/format.ts:95-106`）。投影规则：行内标签递归取文本，`<at>` → `@name`，`<img|audio|video|file>` → `[image]` 之类标签（`vendor/im/element/src/text.ts:135-160`）。
2. **媒体引用扫描**：`mediaRefs()` 只认 `img`/`file`/`audio`/`video` 四类，按文档顺序编号成 `#<seq>.<n>`（`packages/experimental/im/src/media.ts:59-61`、`media.ts:102-111`）。只有这四类能被 `im_read_image`/`im_read_file` 取回（`media.ts:158-162`、`media.ts:264-294`）。

另有两处结构判断依赖具体标签：卡片检测看 `<raw type="interactive">`（`intake.ts:64-66`），合并转发检测看 `<forward>` 是否为空（`intake.ts:74-81`）。

### 2.3 最小可用集合

| 标签 | 为什么最小必需 | 例 |
| --- | --- | --- |
| `text` | 唯一的文本载体（`attrs.content`） | 正文 |
| `p` | 块边界；`normalize` 会把裸行内包成 `p` | 段落 |
| `br` | 块内换行 | 段内折行 |
| `at` | 唯一能被识别为「@了谁」的行内标签；`type='user'` 带 `id`，`type='all'` 无 id（`vocabulary.ts:152`） | `<at type="user" id="123" name="张三"/>` |
| `img` / `file` / `audio` / `video` | 唯一四类媒体；缺 `src` 等于没内容（`media.ts:140`） | `<img src="satori:…"/>` |
| `raw` | 无法表达的消息类型的兜底（保证 content 非空） | `<raw platform="telegram" type="poll">[投票]</raw>` |

### 2.4 推荐集合（含 Telegram → 元素映射）

| Telegram | 元素 | 备注 |
| --- | --- | --- |
| `messageEntityBold` | `<b>` | 出站 mode 决定能不能渲染，不能渲染会走 core fallback 并记进 `RenderReport.degraded`（`vendor/im/core/src/fallback.ts:43-54`） |
| `Italic` / `Underline` / `Strike` | `<i>` `<u>` `<s>` | |
| `Code` / `Pre` | `<code>` / `<pre lang>` | |
| `TextUrl` / `Url` | `<a href>` | |
| `Mention` / `TextMention` | `<at type="user" id>` | 与 `mentions.users` 保持一致 |
| `Blockquote` | `<blockquote>` | |
| `Spoiler` | `<spoiler>` | |
| 有序/无序列表 | `<ul>/<ol>/<li>` | |
| 表（HTML 化后的消息） | `<table>/<tr>/<td>` | 平台不支持时降级即可 |
| 引用回复 | **`InboundMessage.quote` 字段**，不是元素 | 见 2.5 |
| 合并转发 | `<forward id>`（拿不到条目就留空 children） | `intake.ts:74-81` 会据此触发一次平台重读 |
| 频道消息 / 卡片 / 投票 | `<raw platform="telegram" type="…">` | `data` 放原始 JSON |

入站 content 里的 `<button>`/`<select>`/`<input>`/`<form>` 没有意义：host 只在 `interaction/button|select|check` 事件里处理交互（`packages/experimental/im/src/outputs.ts:79-97`），这些元素出现在消息正文里只会被投影成文本（`vendor/im/element/src/text.ts:65-84`、`text.ts:154`）。

### 2.5 易错点：入站 quote 是字段，出站 quote 是元素

- **入站**：引用回复填 `InboundMessage.quote`（`protocol.ts:102`）；host 直接用（`intake.ts:634-638`），并会尝试补全被引消息的文本（`intake.ts:401-406`、`intake.ts:415-427`）。
- **出站**：`SendOptions.quote`/`ImSendOptions.quote` 被 host 包成根层 `<quote id>`（`packages/experimental/im/src/send.ts:766-771`），由 `transform` 提到 `TransformResult.quote` 后从内容里摘掉，不会渲染（`vendor/im/core/src/transform.ts:57-67`）。
- 所以在 decode 里「把 reply 写成 `<quote>` 元素」是错的：`toText` 会直接吞掉它（`vendor/im/element/src/text.ts:98`、`text.ts:156`），模型再也看不到引用关系。

---

## 3. 准入：`sources` 的完整字段与判定层

字段（schema：`packages/experimental/im/src/config.ts:14-21`；类型：`packages/experimental/im/src/api.ts:295-308`）：

| 字段 | 类型 | 语义 |
| --- | --- | --- |
| `id` | string（必填、唯一） | 运维侧 id；入库时成为 `ImChat.source`（`intake.ts:696`），也是 `dispatch` 回查规则的键（`intake.ts:546`） |
| `bot` | string（必填） | 与 **`bot.id`** 比对，`'*'` 匹配任意 bot（`intake.ts:706-708`） |
| `chats` | string[]? | 与 `chat.id` 精确比对；缺省/空 = 任意 chat（`intake.ts:716-718`） |
| `users` | string[]? | 与 `message.sender.id` 精确比对；缺省/空 = 任意发送者（`intake.ts:622`、`intake.ts:716-718`） |
| `writable` | boolean（默认 false） | **不参与准入**，只决定会话能否往这个 chat 发（`packages/experimental/im/src/send.ts:566-576`） |
| `store` | `'all' \| 'addressed'`（默认 all） | `'addressed'` 时非 addressed 消息只记事件、不入库（`intake.ts:490`） |

匹配语义：

- **首条命中生效**：`sources.find(admitsChat && allows)`（`intake.ts:621-623`），按配置顺序，不做「最具体者优先」。
- **「必须 @机器人」没有独立字段**：等价于 `store: 'addressed'`，而 addressed 由适配器给的 `mentions.self` 与 `chat.type` 决定（`intake.ts:651`）。
- **判定发生在 host 的 intake，不在 core、不在适配器**：`inspect()` 返回 `undefined` 时，`accept()` 只 `remember(key, …)`（去重记忆），既不 `put` 也不 `emit`（`intake.ts:486-491`、`intake.ts:501-510`）。适配器层没有「过滤」这个旋钮，它能做的只是让 `chat`/`sender`/`mentions` 正确。
- 规则在运行中被删：已入库的 pending 消息会 settle 成 `ignored`，原因写 `source … removed`（`intake.ts:546-552`）；出站则直接 `ImError('access')`（`send.ts:331-335`）。
- 交互与 reaction 走另一条准入：`outputs.ts` 用同一套 `admitsChat`/`allows`，且要求目标消息已在 store 里（`outputs.ts:231-239`）。

---

## 4. 出站：一次回复最终调到适配器的什么

### 4.1 调用链

```
ctx.im.send(chat, content, opts)                     packages/experimental/im/src/index.ts:286-288
  └─ ImSender.send                                    packages/experimental/im/src/send.ts:178-180
       ├─ grant()       会话写权限（有 session 时）     send.ts:566-602
       ├─ target()      解析 Target（含 referrer）      send.ts:329-344
       ├─ quoteId()     ImMessageKey → 平台 id         send.ts:636-646
       ├─ prepared()    im/before-send 瀑布            send.ts:211-220
       └─ dispatch()    ──▶ bot.send(target, content, options)   send.ts:437-457
                             └─ core 流水线：normalize → transform → prepare → serialize → sendPayload × n
ctx.im.stream(...)  ──▶ bot.stream(target, options)   send.ts:230-280（内部再走 streamDriver 或 final）
```

结论：**适配器不会被直接调用 `bot.send`/`bot.stream`；它只实现 `sendPayload`（以及可选的 `editPayload`/`deletePart`/`streamDriver`）**，其余由 core 流水线完成（`packages/experimental/im/src/send.ts:444` → `vendor/im/core/src/bot.ts:291-299`、`bot.ts:659-696`）。

### 4.2 `Target.chat` 的字段要求

- 由 host 从已入库的 chat 记录复制而来：`{ ...known.ref }`（`packages/experimental/im/src/send.ts:339-343`）。**即入站时你给的 `ChatRef` 会被原样送回来**，不要指望出站时还能改。
- `id`：没有格式约定，但必须能作为 `ImChatKey` 的第二段在工具/配置里回传（`api.ts:39`、`api.ts:54-57`），且要与 `sources[].chats` 字面一致。
- `type`：只有 `direct`/`group`/`topic`（`protocol.ts:55`）。QQ 用它选流式驱动（`vendor/im/adapter-qq/src/bot.ts:213-217`），Lark 用它填 referrer 的 `chatType`（`vendor/im/adapter-lark/src/send.ts:314-322`）。
- `thread`：`string` = 指定线程；`true` = 「跟着 referrer 的线程」（`protocol.ts:63-69`）。
- `referrer`：宿主把被引消息/线程里存的 `referrer` 填进来（`send.ts:338`、`send.ts:355-373`）；调用方也可显式覆盖（`api.ts:584-589`）。

### 4.3 `quote` 从哪来、适配器怎么把它变成平台回复

1. 来源：`ImSendOptions.quote`（`api.ts:572-577`），被校验必须是**同一 bot、同一 chat 里已入库**的消息（`send.ts:636-646`），平台 id 取 `stored.aliases?.[0] ?? splitKey(quote).id`。
2. 形态：host 在内容根插入 `<quote id>`（`send.ts:766-771`）。
3. 到 core：`transform` 把根层 `<quote>` 提升为 `TransformResult.quote`（`vendor/im/core/src/transform.ts:57-67`）。
4. 到适配器：`SerializeContext.quote` 每一片都有（`vendor/im/core/src/bot.ts:506-514`），`SendContext.quote` **只有第 0 片**（`vendor/im/core/src/bot.ts:673-679`）；需要每片都带回复时由适配器自己重复。
5. 平台化：两个参考实现走两条路——QQ 把 quote 写进 `message_reference.message_id`（`vendor/im/adapter-qq/src/send.ts:185-188`）；Lark 据此改走 reply 路由（`vendor/im/adapter-lark/src/send.ts:293-306`）。Telegram 对应 `reply_to_msg_id`（论坛话题里再叠 `reply_to_top_id`/`message_thread_id`）。

### 4.4 分片、重试、回执（适配器需要配合的部分）

- 分片数由 `mode.assemble` 决定（`vendor/im/core/src/mode.ts:99-100`）；每片顺序 `sendPayload`，第 0 片失败原样抛，第 k>0 片失败抛 `PartialSendError`（`vendor/im/core/src/bot.ts:659-696`）。
- 重试：`retryable`/`rate-limit` 最多 3 次（`bot.ts:153-154`、`bot.ts:815-847`），但**只有 `published === 'no'` 或 `idempotentSend()` 为真**才重试（`bot.ts:836-838`）。
- 幂等键：host 把 `operationId` 也当 `idempotencyKey` 传下去（`packages/experimental/im/src/send.ts:443-446`）；`SendContext.index` 可用来派生每片的 key（`vendor/im/core/src/bot.ts:134-142`）。
- 超时/取消：host 给每次发布一个 `send.operationTimeoutMs` 的 deadline（默认 30 s），并以 `signal` 传给 `bot.send`（`packages/experimental/im/src/send.ts:543-557`）。是否被判成「可安全重发」取决于 core 是否已经发出过请求：流水线阶段失败 = `published: 'no'`（`failed`），已发出后失败 = `unknown`（`uncertain`）（`vendor/im/core/src/bot.ts:301-320`、`packages/experimental/im/src/send.ts:504-507`）。
- **对 daemon 的影响**：HTTP 调用的超时/连接中断无法区分「没发」和「发了但没回包」，必须报 `published: 'unknown'`，否则 host 会把它当 `failed` 并允许重发（`packages/experimental/im/src/send.ts:504-507`）。

---

## 5. 资源：出站上传与入站媒体

### 5.1 出站：`Adapter.upload(ref, scope, ctx)` 的精确契约

| 项 | 内容 | 依据 |
| --- | --- | --- |
| 抽象签名 | `upload(ref: ResourceRef, scope: string, ctx: PrepareContext): Promise<ResolvedResource>` | `vendor/im/core/src/bot.ts:1071` |
| `ResourceRef` | `{ kind: 'image'\|'audio'\|'video'\|'file', src: string, meta: ResourceMeta }`；`meta` 有 `name/mime/duration/width/height` | `resource.ts:18`、`resource.ts:20-30` |
| `ResourceKind` | 上述四类；mode handler 通过 `ctx.resource(kind, src, meta)` 生产（纯函数，不做 I/O） | `resource.ts:18`、`registry.ts:61-62` |
| `scope` | `adapter.resourceScope(target, kind)` 的返回值，语义由适配器定义：QQ = chat id（上传 key 只在该 chat 有效），Lark = appId（key 属于应用） | `bot.ts:1072`、`vendor/im/adapter-qq/src/bot.ts:237-239`、`vendor/im/adapter-lark/src/bot.ts:286-288` |
| `PrepareContext` | `{ target: Target, signal: AbortSignal, fetch(src, signal): Promise<{data, mime?, name?}>, cache: ResourceCache }` | `resource.ts:51-57`、`resource.ts:45-49` |
| 返回 | `{ key: string, expiresAt?: number, extra?: unknown }`；`key` 非 string 会 `TypeError` | `resource.ts:32-36`、`resource.ts:302-305` |
| 缓存键 | `${adapter.id}\|${scope}\|${kind}\|sha256(src, meta)}` | `resource.ts:74-94` |
| 缓存语义 | 命中即不再上传；`expiresAt` 过期即失效；`file:` 源永不跨调用缓存（同一次调用内仍去重） | `resource.ts:285-295`、`resource.ts:133-144`、`resource.ts:306`、`resource.ts:102-109` |
| 并发/取消 | 一次 `prepare` 内最多 3 个并发；任一失败即 abort 兄弟任务 | `resource.ts:225-226`、`resource.ts:313-335` |
| `extra` | upload → `serialize` 的唯一信息通道（例如「这段音视频被降级成文件」） | `vendor/im/adapter-qq/src/prepare.ts:19-21`、`prepare.ts:166-167` |
| 失败语义 | prepare 抛错 = 一条平台请求都没发，host 记为 `failed`（可安全重发） | `vendor/im/core/src/bot.ts:301-320` |

`PrepareContext.fetch` 支持的源：`data:`、`base64:`（内联解码）、`http(s)`、`satori:`（走 core 的 http 钩子）、`file:`（`resource.ts:423-459`）。所以想「让平台自己拉 URL」就传原始 http 地址（QQ 的做法：`vendor/im/adapter-qq/src/prepare.ts:156-165`），否则 `ctx.fetch` 取字节自己上传。

### 5.2 入站媒体：host 不调用 `bot.getResource`

- **`Bot.getResource` 在 core 与 host 中都没有调用点**：只有声明（`vendor/im/core/src/bot.ts:896`）和 Lark `decode.ts` 里的一句过时注释（`vendor/im/adapter-lark/src/decode.ts:18`）。不要照那句注释实现。
- 真正路径：元素 `attrs.src` → `ImMediaStore.fetch()` 先 `admitMediaSource()` 再 `createResourceFetcher()`（`packages/experimental/im/src/media.ts:418-432`）。
- 允许的 src（`packages/experimental/im/src/media-source.ts:152-181`）：
  - `data:` / `base64:`：直接放行（字节在 src 里）；
  - `file:`：只有 `media.source.file: true`（默认关）；
  - `http(s):`：只有 `media.source.internal: true` 或主机解析到**公网**地址（默认拒内网/回环）；
  - `satori:`：必须落在**接收该消息的 bot** 的路由下，形如 `satori:<platform>/<selfId>/…`（`media-source.ts:204-209`）；否则一律拒。
- 其他 scheme 一律拒（`media-source.ts:176-180`）。抓取本身：不跟随 3xx、`media.timeoutMs` 截止、超 `media.maxBytes` 直接中止（`media.ts:426-431`）。

### 5.3 `satori:` 内部 URL 的构造与解析

- 构造：`bot.getInternalUrl(path, query)` → `satori:${platform}/${selfId}${path}?${query}`（`vendor/im/core/src/bot.ts:905-909`）。
- 解析：`ctx.http` 的 `http/fetch` 钩子识别 `satori:` → `Satori.handleInternalRoute`（`vendor/im/core/src/index.ts:146-198`、`index.ts:256-267`），用正则 `/^([^/]+)\/([^/]+)(\/.+)$/` 切出 `platform`/`selfId`/`path`，按 `${platform}:${selfId}` 在 `ctx.bots` 里找 bot（`index.ts:233-250`），先走 bot 自己的路由表，再走全局路由表。
- 适配器注册：`bot.defineInternalRoute('/messages/:id/resources/:key', cb)`（`vendor/im/core/src/bot.ts:911-913`），回调拿到的 `Request` 有 `params`/`query`/`signal`（Lark 的用法：`vendor/im/adapter-lark/src/bot.ts:118-128`）。
- 内置路由可直接用：`/_tmp/:id`（临时对象）和 `/_api/:name`（把 `bot.internal` 上的方法暴露成 JSON-RPC 风格）（`vendor/im/core/src/index.ts:202-230`）。
- **对 daemon 的影响**：路由处理函数必须把 daemon 的响应**以流式 `Response` 返回**（不要先读成全量再包），否则 core 的 `readBounded` 看不到 `content-length`，也无法在超限时取消（`vendor/im/core/src/resource.ts:490-530`、`vendor/im/README.md:37`）。

### 5.4 `im_read_image` / `im_read_file` 走哪条路

- 都是「先定位、后下载」，**定位只查本地 store**：`#<seq>.<n>` → 该 chat 第 seq 条消息的第 n 个媒体元素（`packages/experimental/im/src/media.ts:296-321`、`media.ts:164-177`）。
- `im_read_image`：只接受 `image` 类；下载后按字节嗅探 PNG/JPEG/GIF/WebP，存为可复用附件（`media.ts:264-274`、`media.ts:375-389`）。
- `im_read_file`：任何类都按原字节存成文件，再写进调用者工作目录 `<tools.fileDir>/<chatKey 的 8 位 sha256>/<seq>.<n>-<name>`（默认 `.dsh/im/…`）（`packages/experimental/im/src/tools.ts:199-231`、`tools.ts:532-545`、`packages/experimental/im/src/config.ts:70`）。
- 也就是说：**入站媒体的可达性完全取决于你在 decode 时写进 `attrs.src` 的东西**。写 `satori:` 就要求 5.2 的路由与 5.3 的实现同时正确。

---

## 6. host 与 core 实际调用了哪些可选 Bot 方法

「调用点」一列同时标出调用方：`packages/experimental/im/src/…` 是 host，`vendor/im/core/src/…` 是 core（host 通过 `bot.send`/`bot.stream` 间接用到）。

| 方法 | 调用点 | 缺失/失败时的降级 |
| --- | --- | --- |
| `getMessage(chat, id)` | `packages/experimental/im/src/intake.ts:418-420`（补引用文本）、`intake.ts:467-477`（重读卡片/合并转发）、`packages/experimental/im/src/index.ts:353-354`（`readMessage` 的平台读）、`index.ts:394-410`（转发展开） | 引用只剩 id；卡片/转发保留占位；`im_read` 对未入库消息报 `unavailable`（`index.ts:353`） |
| `getMessageList` | **无调用点** | 不必实现 |
| `members(chat, cursor, limit)` | `packages/experimental/im/src/index.ts:377-383`（`im_members` 经 `ctx.im.members`） | `ImError('unavailable')` |
| `createReaction` / `deleteReaction` | **无调用点**（core 与 host 都不发 reaction，只收；`outputs.ts:211-253`） | 不必实现 |
| `getResource` | **无调用点**（见 5.2） | 不必实现 |
| `editPayload` | core：`vendor/im/core/src/bot.ts:699-707`（`edit` 的 in-place 分支）、`stream.ts:208-238`（`edit` 流式驱动） | 不能原地改：`edit` 的 `in-place` 策略直接 `PlatformError('invalid')`（`bot.ts:719`），`auto` 退化为删旧发新 |
| `deletePart` | core：`bot.ts:745-752`（删除/召回）、`bot.ts:274-278`（窗口判定） | `delete()` 变成只记日志的 no-op（`bot.ts:372-379`）；`replace` 策略报 `invalid`（`bot.ts:365-367`） |
| `streamDriver` | core：`bot.ts:1048-1055`、`bot.ts:392-395`、`bot.ts:633-635` | 退回内置 `final` 策略：所有中间态不发布，`close()` 时发一版 |
| `idempotentSend` | core：`bot.ts:683`、`bot.ts:415` | 视作 `false`：只有 `published === 'no'` 才重试 |
| `classify(error)` | core：`bot.ts:804-812`、`bot.ts:1081`（抽象，必须实现） | 缺了就没有平台错误分类，dsh-im 的回执只能靠 `unknown` |

补充：`im_history` 完全不碰 Bot（只查 store：`packages/experimental/im/src/tools.ts:132-142`）；`im_send`/`im_reply`/`im_send_file` 最终都汇到 `ctx.im.send`（`tools.ts:244-249`、`tools.ts:264-270`、`tools.ts:295-300`）。

---

## 7. 适配器身份：`BotInit`、`sid`、`selfId`

### 7.1 `BotInit.id` / `platform` / `adapter`

- `id`：稳定配置 id，写法 `<前缀>:<账号标识>`。参考实现：`lark:<appId>`（`vendor/im/adapter-lark/src/bot.ts:92`）、`qq:<appId>`（`vendor/im/adapter-qq/src/bot.ts:97`）。契约见 `vendor/im/core/src/bot.ts:144-151`。
- `platform`：用户可见平台名，**同时是 `satori:` URL 的第一段**（`bot.ts:147`、`bot.ts:905-909`）。Telegram 用 `telegram`。
- `adapter`：适配器名，缺省等于 `platform`（`bot.ts:217`），出现在 `Login.adapter`（`bot.ts:1007-1018`）。
- 三者各自独立的用处：`id` 进 `sources[].bot` 匹配与 `ImChatKey`；`platform` 进 `satori:` URL 与 `sid`；`adapter` 只做展示/诊断。

### 7.2 `sid`、内部路由、`bots` 代理

- `bot.sid = platform + ':' + selfId`（`vendor/im/core/src/bot.ts:901-903`）。
- `ctx.bots` 是 Proxy：既可按 `id`（`lark:cli_x`）也可按 `sid`（`lark:ou_x`）取（`vendor/im/core/src/index.ts:233-250`）。
- 内部路由按 `${platform}:${selfId}` 反查 bot（`index.ts:258-262`）。

### 7.3 `selfId` / `user` / `online()` 何时必须就绪

| 时机 | 为什么 | 依据 |
| --- | --- | --- |
| **第一条入站消息 decode 之前** | 媒体 `satori:` URL 里嵌 `selfId`；空 selfId 会生成 `satori:telegram//…`，路由匹配失败、媒体全部被拒 | `bot.ts:905-909`、`media-source.ts:204-209` |
| 同上 | 平台回声（自己发的消息）靠 `sender.id === bot.selfId` 丢弃；空 selfId 时丢不掉 | `intake.ts:155` |
| 同上 | 自己发出的消息在 store 里的 sender id 取 `bot.selfId` | `intake.ts:273` |
| 连接可用之后尽快 | `online()` 把状态推到 `ONLINE`，否则一直停在 `start()` 设的 `CONNECT`，`isActive`/`im.status()` 都受影响 | `bot.ts:946-949`、`bot.ts:959-968`、`bot.ts:942-944` |
| `user`（可选） | 只用于 `Login.user` 与自己消息的显示名 | `bot.ts:1007-1018`、`intake.ts:273` |

推荐做法（两个参考实现一致）：在「建立连接、开始收事件」这一步先取自身身份再放行事件——Lark 在 `accept()` 里先 `initialize()`（`vendor/im/adapter-lark/src/ws.ts:324-325`、`vendor/im/adapter-lark/src/bot.ts:368-380`）；QQ 在 `READY` 帧里写 `selfId` 并 `online()`（`vendor/im/adapter-qq/src/ws.ts:300-309`、`ws.ts:336-340`）。

登录事件：`[Service.init]` 先发 `login-added` 再 `start()`（`vendor/im/core/src/bot.ts:240-244`）；`status` 变化时发 `login-updated`（`bot.ts:932-940`）。

### 7.4 `sourceId` 与平台名的对应关系定义在哪

- **没有「平台名 → sourceId」的映射**。`ImSourceId` 就是 `sources[].id` 这个运维字符串，入库时写进 `ImChat.source`（`api.ts:19-20`、`api.ts:31`、`intake.ts:696`）。
- 唯一与 bot 有关的匹配是 `source.bot === bot.id`（`intake.ts:706-708`），以及 `'*'` 通配。
- 因此：Telegram 适配器的 `bot.id` 一旦变更（改名、换账号序号），既有 `sources` 行立刻失配——已入库的 chat 出站会被 `ImError('access')` 拒（`send.ts:331-335`），pending 消息 settle 成 `ignored`（`intake.ts:546-552`）。**把 `bot.id` 当作持久化契约来设计**。

---

## 8. 最小可跑适配器清单

### 8.1 必须实现（缺一不可）

| 成员 | 一句话契约 | 依据 |
| --- | --- | --- |
| `modes` | 至少一个 `Mode`：`{ id, elements, limits, assemble(nodes, envelope, ctx), serialize(prepared, ctx) }` | `vendor/im/core/src/mode.ts:93-106`、`bot.ts:1064` |
| `modeOrder` | 声明所有 mode 的优先顺序；core 按内容降级代价选一个，适配器只能通过顺序影响选择 | `bot.ts:1070` |
| `sendPayload(payload, target, ctx)` | 把一片 mode 产物发到平台，返回 `SentPart { id, kind, time, thread?, referrer?, aliases?, raw? }` | `bot.ts:1073`、`bot.ts:93-104` |
| `upload(ref, scope, ctx)` | 上传一个资源，返回平台 key（+ 可选过期时间与 `extra`） | `bot.ts:1071` |
| `resourceScope(target, kind)` | 给出上传 key 的复用范围字符串 | `bot.ts:1072` |
| `classify(error)` | 把平台错误映射成 `PlatformError`，关键是 `kind` 与 `published` | `bot.ts:1081`、`errors.ts:11-41` |
| mode 的 `elements` 至少要注册 `text`/`p`/`br` | 编译期由 `defineMode` 的 `MissingBase` 强制 | `mode.ts:108-121` |
| **入站落地**（不是抽象成员，但是契约） | decode → `bot.session({ type:'message', id, timestamp, message })` → `await bot.receive(session)` → 才 ACK | `session.ts:15-41`、`bot.ts:992-995` |
| **身份就绪**（同上） | `selfId`/`user`/`online()` 见 7.3 | — |
| **transport** | 适配器自理；core 只给了可选的 `WsClientBase` 骨架（重连/退避/状态机） | `vendor/im/core/src/ws.ts:19-33` |

### 8.2 建议实现（按 host 的真实需求排序）

1. `getMessage` — 引用文本、卡片/转发重读、`im_read` 对未入库消息、转发展开（4 个调用点，见第 6 节）。**收益最大**。
2. `members` — 只有 `im_members` 用；没有它 `@` 人（`<at user_id>`）就得靠猜 id。
3. `editPayload` + `streamDriver` — 想看到流式输出（`ctx.im.stream`、output renderer）就必须有；只做「一问一答」可先只留 `final`。
4. `deletePart` — stream 的 recall-and-resend、`edit` 的 `replace` 策略（删旧发新）、以及任何显式删除都依赖它。
5. `idempotentSend` — 只要平台能去重（例如用户态发送带临时随机 id 的自查），就返回 `true`，可显著减少重复消息。
6. `createReaction` / `deleteReaction` — 目前**没有任何调用方**；留接口即可，不要为它花时间。
7. `getMessageList` / `getResource` — **不要实现**（无调用点）。

### 8.3 mode 侧的输入输出一句话契约

| 阶段 | 输入 → 输出 |
| --- | --- |
| `elements.<tag>` handler | `(el, ctx: RenderContext) → node \| node[]`；纯函数，媒体用 `ctx.resource(kind, src, meta)` 出占位符，绝不发请求（`registry.ts:49-73`、`mode.ts:45-47`） |
| `assemble(nodes, envelope, ctx)` | 把节点流切成「一条平台消息 = 一个 draft」，处理媒体拆分、按钮上提、限额降级，并把降级写进 `ctx.report`（`mode.ts:99-100`） |
| `serialize(prepared, ctx)` | draft → 平台请求体；资源 key 从 `prepared.resolved.get(ref).key` 取；回复引用从 `ctx.quote` 取（`mode.ts:80-91`、`resource.ts:38-43`） |
| `diff` / `check` | 可选：流式增量；以及平台硬限制的预检（violation 会在发请求前变成 `PlatformError('limit')`，`bot.ts:487-496`） |

### 8.4 自检工具

- `runConformance(adapter, mode)`：离线跑「注册过的标签必须原生渲染 + 文本必须守恒 + 报告必须完整」三项（`vendor/im/core/src/testing/conformance.ts:1-19`、`conformance.ts:68-72`）。
- `FakeAdapter` / corpus / pipeline：同一 `./testing` 子路径（`vendor/im/core/package.json:67-70`）。
- 建议把 conformance 当成 CI 门禁：它抓的正是「注册了标签但渲染成 fallback」这类静默降级。

---

## 9. userbot 身份与契约的冲突点

| # | 冲突 | 具体机制 | 建议 |
| --- | --- | --- | --- |
| 1 | **`isBot` 语义** | host 保存自己发出的消息时硬编码 `isBot: true`（`packages/experimental/im/src/intake.ts:273`）；`Login.user.isBot` 由适配器给（`protocol.ts:23-28`）。userbot 的「自己」是一个人 | 适配器侧 `user.isBot = false`；**不要**让任何逻辑依赖 `isBot` 区分「agent 发言」与「人发言」，只依赖 `sender.self`（`intake.ts:646`）与 `via: 'self'`（`intake.ts:281`） |
| 2 | **`selfId` 是自然人账号** | 入站/出站/资源 URL 都靠它；但用户可能同时在别的客户端用同一账号发言 | 属于预期行为：`sender.id === selfId` 一律丢（`intake.ts:155`），所以「同一账号在手机上手动发的消息」不会被 agent 看到。若要看到，必须在 daemon 侧加标记并放宽这条规则——但那会破坏「自己发的消息不入库」的不变量，不建议 |
| 3 | **群聊里看得太多** | userbot 收到群内**所有**消息，而 `addressed` 只认 `direct` 或 `mentions.self`（`intake.ts:651`）；默认 `store: 'all'` 会把整群灌进 store 与模型 | 生产配置用 `store: 'addressed'`（`config.ts:20`）+ 严格的 `users` 白名单（`api.ts:303-304`）；私聊也必须配 `users`，否则任何私聊对象都能驱动 agent |
| 4 | **`im_reply` 的 quote 语义** | quote 要求「同 chat 已入库」，且平台 id 取 `aliases[0] ?? message.id`（`send.ts:636-646`）。userbot 的 `reply_to_msg_id` 需要 chat 作用域，而 `message.id` 已按第 2 条加了命名空间 | 把命名空间做成**可解析的**（例如 `<peerId>:<msgId>`），`sendPayload` 里拆回来；或把平台 id 放 `aliases[0]`，让 `quoteId` 优先取它 |
| 5 | **话题/线程** | `chat.type: 'topic'` 不参与 addressed；`Target.thread` 只在调用方显式给或 quote 带来时出现（`send.ts:338`、`api.ts:578-583`） | 论坛群统一 `chat.type = 'group'`，把 topic id 放 `thread`；`event.reply` 会默认带上 `thread`（`index.ts:441`），因此「在 topic 里答」是默认行为 |
| 6 | **回执与 FloodWait** | `rate-limit` 只在 `published === 'no'` 或幂等时重试（`bot.ts:836-838`）；FloodWait 必须落到 `PlatformError('rate-limit', …, { retryAfterMs })`（`errors.ts:11-19`） | daemon 把 FloodWait 的秒数映射成 `retryAfterMs`；普通限速按可重试处理 |
| 7 | **媒体与权限** | 入站 `satori:` 源必须落在「接收该消息的 bot」路由下（`media-source.ts:204-209`）；userbot 的下载需要会话凭证，正是这条设计的用意 | Node 侧路由 → daemon HTTP 流式转发；daemon 负责 `accessHash`、限速与 20 MB/更大上限 |
| 8 | **多进程一致性** | Node 与 daemon 是两个进程：ACK 语义（第 0 节第 1 条）与 `published` 语义（第 4.4 节）都跨了进程边界 | daemon 的 HTTP 应答分级：`accepted`（已入 Node store）/`retry`（Node 拒绝，请重投）/`sent`/`unknown`；不要把「HTTP 200」当「已处理」 |

---

## 10. 两个参考实现对照

| 关注点 | QQ（`vendor/im/adapter-qq`） | Lark（`vendor/im/adapter-lark`） |
| --- | --- | --- |
| bot id / platform | `qq:<appId>` / `qq`（`src/bot.ts:97`） | `lark:<appId>` / 配置的 `feishu`\|`lark`（`src/bot.ts:92`） |
| modes / 顺序 | `text`、`markdown`（`src/bot.ts:228-230`） | `card`、`post`（`src/bot.ts:284`） |
| 入站传输 | 自建 WebSocket 网关客户端（`src/ws.ts`） | 自建 protobuf 长连接（`src/ws.ts`） |
| ACK 时点 | `await bot.receive(session)` 之后再继续（`src/ws.ts:315-331`） | 同上（`src/ws.ts:416`） |
| 回复引用 | `message_reference`（`src/send.ts:185-188`） | 改走 reply 路由 + 线程（`src/send.ts:293-306`） |
| 编辑 | 不实现（平台没有更新） | `editPayload` + `createEditDriver`（`src/bot.ts:204-206`、`bot.ts:239-250`） |
| 删除 | 2 分钟窗口（`src/send.ts:53-54`、`send.ts:280-296`） | 直接 DELETE（`src/send.ts:378-380`） |
| 上传 scope | chat id（`src/bot.ts:237-239`） | appId（`src/bot.ts:286-288`） |
| 资源 URL | 用平台直链，不做内部路由 | `satori:` 内部路由（`src/bot.ts:118-128`、`bot.ts:306-318`） |
| 被动回复 | `referrer` 带 `msg_id`/`event_id`（`src/decode.ts:62-75`） | `referrer` 带 chat/thread/message（`src/api/events.ts`，用法见 `src/decode.ts:123-127`） |

**Telegram 更接近 Lark 的形状**（有编辑、有线程、需要内部路由取媒体），但**回复引用更像 QQ**（一个 `reply_to_msg_id` 字段），没有「被动回复窗口」这种限制。

---

## 11. 待验证 / 需要 DSH 侧确认

1. 升级到新 DSH 版本后，本文引用的行号与 `ImConfig` 默认值需重新核对（pre-stable 项目，`packages/experimental/im` 无兼容承诺）。
2. `getMessageList`/`getResource`/`createReaction` 目前无调用点，但属于 core 声明的可选能力（`vendor/im/core/src/bot.ts:886-896`）；若将来有插件补「平台历史回溯」，`getMessageList` 可能被启用。
3. `Topic` 语义在 host 里只有 `addressed` 一处区分 `direct`（`intake.ts:651`），是否存在「topic 也应算 addressed」的运营口径，需要产品确认。
4. userbot 的「已读/在线状态」（`tg_presence` 一类能力）在 dsh-im 里没有对应契约，若要暴露需另建插件，而不是塞进 `Adapter`。
