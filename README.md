# dsh-im-telegram-userbot

把 Telegram 的 **MTProto 用户会话（userbot）** 接成 DeepSeek Harness 官方 IM 连接器
[`@deepseek-ai/dsh-im`](https://www.npmjs.com/package/@deepseek-ai/dsh-im) 的一个平台适配器。

```
Telegram ──MTProto──▶ Python daemon (Telethon, 常驻) ──127.0.0.1 HTTP──▶ Node 适配器 (Cordis Bot) ──▶ @deepseek-ai/dsh-im
```

- **Node 侧**：一个 Cordis 插件包，`TelegramBot extends Adapter`，与 `dsh-im` 同进程。它负责 Satori 元素树解码、
  `text` mode 的 HTML 序列化、上传与内部 `satori:` 媒体路由，其余（mode 选择、降级、分片、重试、回执）由 IM 内核完成。
- **Python 侧**：一个常驻 daemon，持有一条 Telethon 用户会话，负责收发、历史、成员、媒体、限速与 FloodWait 退避。

技术来源是 `C:\dev\repo\tgmcfbot` 的 userbot（`app/userbot.py`、`app/rate_limiter.py`、`app/media.py`、
`scripts/login_session.py`），移植到 Telethon 1.46。

## 为什么不是 Bot API

| 能力 | Bot API | 本适配器（MTProto 用户会话） |
|---|---|---|
| 群里读全量消息 | 需关 privacy mode，仍受限 | 群内所有新消息 |
| 以真人身份发言 | 否 | 是 |
| 历史回溯 | 否 | `iter_messages` 分页 |
| 在线状态等账号级接口 | 否 | 会话内可取 |
| 限速与 FloodWait | 429 重试 | 每群 + 全局令牌桶，`FloodWait` 显式退避 |
| 单文件 | 下载 20 MB / 上传 50 MB | 会话上限（2 GB） |
| 删除他人消息 | 仅自己的 | 管理员可 `deleteMessages(revoke=True)` |

## 目录

| 路径 | 作用 |
|---|---|
| `src/index.js` | Cordis 插件：`TelegramBot`、内部 `/media` 路由、生命周期、`classify` |
| `src/mode.js` | `text` mode：元素 → `{html, text}` 对，分片，`check` |
| `src/decode.js` | daemon 消息 JSON → `InboundMessage`（命名空间化 id、实体、媒体、提及、引用） |
| `src/daemon.js` | daemon 进程管理与带令牌的 HTTP 客户端 |
| `src/config.js` | 行配置 schema（Schemastery） |
| `daemon/` | Telethon daemon：会话、事件环、发送/删除/历史/成员/媒体、限速 |
| `scripts/login.py` | 交互式登录用户会话 |
| `docs/design.md` | 架构与协议、失败语义、取舍 |
| `docs/contracts/` | 两侧契约的调研笔记 |

## 前置条件

1. Python 3.11+（本机 3.15 已验证）与 `my.telegram.org` 上的 `api_id` / `api_hash`。
2. 项目 venv 与依赖：

   ```powershell
   py -3.15 -m venv .venv
   .\.venv\Scripts\python.exe -m pip install -r daemon\requirements.txt
   ```

3. 一条已授权的会话（复用现有 Telethon session 也行，1.44 的 SQLite 文件 1.46 可直接打开）：

   ```powershell
   $env:DSH_TG_API_ID  = '<api_id>'
   $env:DSH_TG_API_HASH = '<api_hash>'
   .\.venv\Scripts\python.exe scripts\login.py --session C:\path\to\user.session
   ```

   也可以不跑脚本：装上之后在 DSH 里登录（见下一节「在 DSH 里登录」）。

4. DSH 侧已挂载官方 IM 组合包 `@deepseek-ai/dsh-im-bundle`（本适配器只是它下面的一个平台行）。

## 安装

```powershell
cd C:\dev\repo\dsh-im-telegram-userbot
npm pack                                  # 产出 dsh-im-telegram-userbot-0.1.0.tgz
dsh plugin --profile <profile> add .\dsh-im-telegram-userbot-0.1.0.tgz
```

用 tarball 而不是直接 `add` 这个目录：直接加目录时 pnpm 建的是链接，会提示
「链接依赖无法从目标 node_modules 解析 peer 依赖」；tarball 安装后 peer 依赖由 profile 的安装树解析，
`@deepseek-ai/cordis` 与 IM 内核保持**同一份实例**。

本仓自己的 `node_modules` 只服务于单测（`npm install` 装 devDependencies），不参与 profile 运行时。

包内 `cordis.patch.yml` 插入一行 **默认禁用** 的 `im-telegram`：凭据与会话路径属于运维配置，
请在 profile 自己的 `cordis.patch.yml` 里启用并填写：

```yaml
- id: im-telegram
  name: 'dsh-im-telegram-userbot'
  disabled: false
  config:
    account: default
    sessionFile: C:\path\to\user.session
    apiId: !!js Number(process.env.DSH_TG_API_ID)
    apiHash: !!js process.env.DSH_TG_API_HASH
    python: C:\dev\repo\dsh-im-telegram-userbot\.venv\Scripts\python.exe
```

装上后这个包在 **插件页** 生成一张账号卡片（`ctx.connectorAccounts`，与企微/钉钉连接器同一套机制）：
状态、`登录`、`检查`、`取消`，以及登录期间出现的「打开登录页」。

然后给 `dsh-im` 配上准入规则（见下一节），重启该 profile。

### 在 DSH 里登录

卡片上的状态来自 daemon，登录不再是终端里的一次性脚本：

1. 插件页 → 本插件 → `登录`；
2. 卡片出现「打开登录页」，点它在浏览器打开 daemon 的本地授权页
   （`http://127.0.0.1:<port>/login?token=…`，token 就是 daemon 的 Bearer，等价于一次性授权）；
3. 页面上填手机号（国际格式）→ 收到 Telegram 验证码 → 填验证码 →（若开了两步验证再填密码）；
4. 授权成功后卡片变「已连接」，适配器自动上线并开始收消息。

登录页由本机 daemon 提供，仅监听 `127.0.0.1`；凭据（`api_id` / `api_hash`）不在 profile 里，
放在 `state/telegram.env`（适配器的 `secretsFile`，默认读取 `TG_API_ID` / `TG_API_HASH`）。

### 配置项

| 键 | 默认 | 说明 |
|---|---|---|
| `account` | `default` | `bot.id = telegram:<account>`，**`sources[].bot` 必须逐字匹配它** |
| `sessionFile` | 必填 | Telethon SQLite 会话文件 |
| `secretsFile` | `<包目录>/state/telegram.env` | 存 `TG_API_ID` / `TG_API_HASH` 的 dotenv；凭据不进 profile patch |
| `apiId` / `apiHash` | 无 | 可选覆盖 `secretsFile` 的值 |
| `python` | 必填 | 能 `import telethon` 的解释器 |
| `projectDir` | 包目录 | 含 `daemon/` 的目录 |
| `logFile` | `<projectDir>/logs/daemon.log` | daemon 日志 |
| `mediaDir` | 会话同目录 `media/` | 上传暂存与下载缓存 |
| `host` / `port` | `127.0.0.1` / `0` | daemon 绑定地址；`0` 表示自选端口并经端口文件告知适配器 |
| `token` | 自动生成 | daemon 的 Bearer 令牌 |
| `autostart` | `true` | 随适配器拉起 daemon；`false` 时连接已运行的实例 |
| `requestTimeoutMs` / `pollTimeoutMs` | `30000` / `25000` | 单请求超时 / 长轮询时长 |
| `perChatRate` / `globalRate` | `1` / `5` | 每秒令牌数（每群 / 全账号） |
| `eventBuffer` | `2000` | 事件环大小，断线重连的补洞窗口 |
| `debug` | `false` | 打印每条入站事件 |

### 准入（`@deepseek-ai/dsh-im` 的 `sources`）

userbot 在群里能看到**所有**消息，而 `dsh-im` 只把「私聊」或「@了机器人」的消息算作 addressed。
生产配置务必同时收紧 `store` 与发送者白名单：

```yaml
- id: im
  name: '@deepseek-ai/dsh-im'
  config:
    sources:
      - id: telegram-main
        bot: telegram:default
        chats: ['-1004449790609']
        users: ['1496385201', '685455793']
        writable: true
        store: addressed
    defaultDispatch:
      agentPreset: standard
      provider: command-code
      model: deepseek/deepseek-v4.1-flash
      cwd: C:\Users\WuHao\.dsh\im
```

`chats` 用 Telegram 的带符号 chat id（超级群是 `-100…`）；`users` 用数字 user id。
论坛群按 `group` 入库，话题 id 放 `thread`，回复会自动落回同一话题。

## 运行与排错

- 适配器 `connect()` 会拉起 daemon 并等它 `GET /v1/health` 通过；失败时错误信息里带 daemon 日志尾部。
- 手工检查：

  ```powershell
  # 用真实账号跑一遍核心流水线：发文字/图片/引用回复并删除
  $env:DSH_TG_ENV_FILE='C:\dev\repo\tgmcfbot\.env'
  $env:DSH_TG_SESSION=(Resolve-Path .dev-session\user.session).Path
  node scripts\smoke-adapter.mjs --chat -1004449790609
  ```

- 常见问题：
  - `会话未登录` → 跑 `scripts/login.py`，或换一条有效会话。
  - `FloodWait` → daemon 自动退避并返回 `retryAfterMs`，适配器映射为 `rate-limit`；连续触发说明 `perChatRate` 太高。
  - 消息发出但显示 `&lt;b&gt;` → Telegram 拒绝了 HTML，daemon 已自动改发纯文本（这是设计好的降级）。

## 已知限制

- **编辑与删除事件不入库**：`dsh-im` 的消息存储只追加，平台的编辑/删除只能被忽略。
- **本账号在任何客户端的发言都不会入库**：`sender.id === selfId` 一律丢弃（`dsh-im` 的不变量），
  所以手机上手动发的消息 agent 看不到。
- **没有流式输出**：只实现 `final` 策略（一次发完整答案），`editPayload` / `streamDriver` 未实现。
- **单账号单实例**：一个 daemon 进程一条会话；`bot.id` 里的 `account` 是持久化契约，改名会让既有 `sources` 失配。
- **会话文件与 `api_hash` 等价于账号凭据**，已在 `.gitignore` 中排除，切勿提交。

## 开发

```powershell
node --test "tests/*.test.js"                 # 单测（decode / mode / 真实录制 fixture）
node scripts\smoke-adapter.mjs --keep         # 真机冒烟（保留发出的消息）
node scripts\capture-fixtures.mjs --limit 20  # 录制新的 fixture
```

契约依据见 `docs/contracts/dsh-im-adapter-contract.md`，移植对照见
`docs/contracts/userbot-tech-inventory.md`。
