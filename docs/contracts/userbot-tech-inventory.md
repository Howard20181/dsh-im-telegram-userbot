# 移植说明：tgmcfbot userbot → dsh-im Telegram daemon

来源：`C:\dev\repo\tgmcfbot`（Python + aiogram + Telethon）。
目标：`daemon/`（常驻 Telethon 进程）+ `src/`（Node 适配器）。
本文只记「搬了什么、怎么改、为什么改」，不重复代码。

## 1. 逐项对照

| tgmcfbot | 本项目的实现 | 改动原因 |
|---|---|---|
| `app/userbot.py:50-125` 幂等 `connect()`、`asyncio.Lock` 串行化、`get_me` 校验、失败只置 `_error` 不抛 | `daemon/userbot.py` `connect()` / `_client_or_raise()` / `close()` | 常驻进程里失败要**抛**给适配器（HTTP 503），而不是静默保留错误串 |
| `app/userbot.py:253-265` `TelegramClient(...)` + `flood_sleep_threshold = 0` | 同左，另加 `catch_up=True`、`connection_retries=None`、`retry_delay=5` | 断线由 Telethon 无限重连；`catch_up` 让重连后补收脱机期间的事件 |
| `app/userbot.py:127-143` 状态快照 + 30 秒缓存 + 5 秒超时 | `status()` 直接读当前连接，不做缓存 | 适配器只在启动时问一次，缓存没有收益 |
| `app/userbot.py:145-173` `can_delete()`：`is_creator or (is_admin and delete_messages)`，60 秒缓存 | 同左，`daemon/userbot.py` `can_delete()` | 原样保留；历史复核会按批询问同一群 |
| `app/userbot.py:189-229` 删除：`delete_messages(revoke=True)`、`DELETE_ATTEMPTS=4` | `delete()` + `_call()`，默认 3 次 | 适配器层还有内核的 3 次重试，重复重试只放大会话风险 |
| `app/rate_limiter.py:19-82` 每群 + 全局令牌桶、`mark_429` 冷却 ×2 | `daemon/rate_limiter.py` 原样移植，另加一档「读桶」 | 历史/成员读取不该和发言抢同一个桶 |
| `app/rate_limiter.py:84-117` aiogram 429 重试 | `_call()` 捕获 `FloodWaitError`，冷却后重试，最终映射成 `flood_wait` + `retryAfterMs` | HTTP 层把等待时间交回适配器，由内核按 `rate-limit` 处理 |
| `app/media.py:35-53` 只处理 photo、最大尺寸、`has_spoiler` | `_describe_media()` 覆盖 photo/sticker/animation/video_note/video/voice/audio/document | 适配器要如实描述所有媒体，让 `dsh-im` 决定展示 |
| `app/media.py:83-160` 通过 Bot API `getFile` 下载，20 MB 上限，本地模式直读磁盘 | `iter_media()` 用 `client.iter_download()` 流式产出，无临时文件、无 20 MB 上限 | 会话直接拿字节；HTTP 端点是流式响应，内核自己按 `media.maxBytes` 截断 |
| `app/media.py:64-80` 启动清理临时目录 | `Daemon.sweep_uploads()`，每小时清理 1 小时前的暂存 | 暂存文件要活过内核的重试 |
| `app/bot/scanner.py` 历史扫描（分页、断点、可取消） | `history()` 分页；断点交给 `dsh-im` 的 store 与会话记录 | 扫描是 tgmcfbot 的业务；这里只提供平台读取原语 |
| `scripts/login_session.py` `client.start()` 交互登录 | `scripts/login.py`：加 `--session` / `--env-file` / `--force`，复用同一份交互流程 | 会话文件与 `api_hash` 是凭据，路径必须可控 |
| aiogram 长轮询收消息 | `events.NewMessage(incoming=True)`、`MessageEdited`、`MessageDeleted`，事件写进有界环 | 用户会话的更新流是推送；环 + 游标给适配器断线补洞窗口 |

## 2. 没有照搬的部分

- **Bot API 与自建 Bot API 服务器**：本项目只用 MTProto，不再需要 `docker-compose.botapi.yml` 那一套。
- **删除通道路由（bot / userbot 回退）**：只有一条通道，回退逻辑消失。
- **NSFW 推理、复核队列、白名单业务**：属于 tgmcfbot 的业务域，不属于平台适配。
- **`Settings.load()` / `.env` 解析**：daemon 直接读 `DSH_TG_*` 环境变量，由适配器注入；
  解析失败在启动时抛 `ConfigError`（退出码 64），不进入半可用状态。

## 3. Telethon 1.44 → 1.46 的实测差异

- **会话文件兼容**：`tgmcfbot/data/user.session`（SQLite 会话，`auth_key` 256 B，DC5）用 1.46.0 直接打开并 `get_me`
  成功，无需重新登录。
- **`get_participants` 不再接受 `offset`**：1.46 的签名是
  `(entity, limit=None, *, search='', filter=None, aggressive=False)`，传 `offset` 会抛
  `TypeError: iter_participants() got an unexpected keyword argument 'offset'`。频道改用
  `channels.GetParticipantsRequest(channel, filter=ChannelParticipantsRecent(), offset=…, limit=…, hash=0)`，
  基本群仍用 `get_participants` 取到 `offset+limit` 后切片。
- **`Dialog` 不再是 `peer` 属性**：遍历对话时用 `dialog.is_user` / `is_group` / `is_channel`。
- 依赖：`telethon==1.46.0` + `cryptg`（可选加速，缺失也能跑）+ `aiohttp`（HTTP 服务）。

## 4. DSH 侧的两条既有约束

1. **子进程不能用管道 stdio**：沙箱下 `spawn` 用 pipe 会 `EPERM`（见 `~/.dsh/im/tg-presence/README.md`）。
   本项目的 daemon 以 `stdio: 'ignore'` 启动，日志写 `logs/daemon.log`，通信只走 127.0.0.1 HTTP。
2. **模块缓存不热更新**：profile 之外的插件改代码后 HMR 不会重新导入（ESM 按 URL 缓存）。
   改 `src/` 之后要**重启 DSH**；改 `daemon/` 则重启适配器（daemon 随 `connect()` 重新拉起）。

## 5. 能力 → Telethon API

| 能力 | API |
|---|---|
| 收全量群消息 | `events.NewMessage(incoming=True)`（含频道/群/私聊） |
| 编辑/删除事件 | `events.MessageEdited` / `events.MessageDeleted`（适配器暂不入库） |
| 以本人发言 | `client.send_message(entity, html, parse_mode='html', reply_to=…)` |
| 发言带媒体 | `client.send_file(entity, path, caption=…, force_document=…)` |
| 话题内发言 | `types.InputReplyToMessage(reply_to_msg_id=…, top_msg_id=<topic>)` |
| 删除 | `client.delete_messages(entity, ids, revoke=True)` |
| 权限 | `client.get_permissions(entity, me)` |
| 历史 | `client.iter_messages(entity, limit=, max_id=, min_id=, reverse=)` |
| 成员 | `channels.GetParticipantsRequest` / `client.get_participants` |
| 下载 | `client.iter_download(message.media)` |
| 上传 | `client.send_file(..., file=<本地路径>)`（先由 HTTP 端点暂存） |
| 断线补收 | `TelegramClient(catch_up=True)` |
