# dsh-im-telegram-userbot

把 Telegram 的 **MTProto 用户会话（userbot）** 接成 DeepSeek Harness 官方 IM 连接器
[`@deepseek-ai/dsh-im`](https://www.npmjs.com/package/@deepseek-ai/dsh-im) 的一个平台适配器。

```
Telegram ──MTProto──▶ teleproto（DSH 宿主进程内）──▶ Cordis Bot ──▶ @deepseek-ai/dsh-im
```

- 一个 Cordis 插件包，`TelegramBot extends Adapter`，与 `dsh-im` 同进程：Satori 元素树解码、`text` mode 的 HTML
  序列化、上传与内部 `satori:` 媒体路由都在这里，其余（mode 选择、降级、分片、重试、回执）由 IM 内核完成。
- MTProto 由 **teleproto** 在宿主进程里跑（与官方飞书/QQ 适配器同为「进程内实现协议」的形态），**没有第二个进程**。

技术来源是一个自用的 Telethon userbot（`app/userbot.py`、`app/rate_limiter.py`、`app/media.py`、
`scripts/login_session.py`），改写为 teleproto 实现。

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
| `src/index.ts` | Cordis 插件：`TelegramBot`、内部 `/media` 路由、生命周期、`classify` |
| `src/mode.ts` | `text` mode：元素 → `{html, text}` 对，分片，`check` |
| `src/decode.ts` | 平台消息 JSON → `InboundMessage`（命名空间化 id、实体、媒体、提及、引用） |
| `src/transport/teleproto.ts` | 进程内 MTProto：会话、事件流、收发、历史、成员、媒体 |
| `src/sessions.ts` | `TG_SESSIONS` / `TG_ACTIVE_ACCOUNT` 两个凭据里的账号目录：列表、当前生效、切换 |
| `src/accounts.ts` | 插件页卡片背后的账号目录：缓存校验、导入旧文件、监听凭据变更 |
| `src/account.ts` | 插件页卡片本身：状态、按钮、操作 |
| `src/login-service.ts` | 扫码 / 手机号登录状态机（teleproto） |
| `src/login-server.ts` | 登录期间的一次性 `127.0.0.1` 页面 |
| `src/log.ts` | 落盘日志（profile 里排错用） |
| `src/config.ts` | 行配置 schema（Schemastery） |
| `scripts/login.ts` | 进程内登录并写会话字符串 |
| `scripts/import-session.ts` | 从现有 Telethon 会话导入（不用重新登录） |
| `scripts/use-session.ts` | 命令行切换账号（与卡片等价） |
| `scripts/tg.ts` | 读群/频道：未读数、历史、引用、提及、媒体落地 |
| `lib/` | `npm run build` 的产物（`tsc` 输出，发布包入口）；`lib/client.js` 是手写的浏览器 bundle |
| `src/index.js` | 手写的 Host 入口：只把 `lib/index.js` 再导出一次。DSH 从源码启动时会把包的构建入口映射到源码目录（`lib/index.js` → `src/index.js`）并直接 import 这个路径，所以这个文件必须存在；`main` 指向它，构建版与源码版走同一条路 |
| `skills/telegram-read/` | 上面这件事的工作流说明（装到 `~/.dsh/skills/`） |
| `presets/chat-reply.patch.yml` | 「聊天回复」模式：把上面这套流程固化成可选的 agent preset |
| `docs/design.md` | 形态、不变量、失败语义 |
| `docs/contracts/` | 两侧契约的调研笔记 |

## 前置条件

1. Node 24+（DSH 自带）与 `my.telegram.org` 上的 `api_id` / `api_hash`——装好后在
   **插件页的 Telegram 卡片**里填一次即可。
2. 一条会话，二选一（都在项目目录执行）：

   ```powershell
   # 复用现有 Telethon 会话：SQLite → StringSession，不重新登录
   node scripts\import-session.ts --from C:\path\to\user.session --to state\session.txt

   # 或重新登录一次（手机号 + 验证码 + 可选两步密码）
   node scripts\login.ts
   ```

3. DSH 侧已挂载官方 IM 组合包 `@deepseek-ai/dsh-im-bundle`（本适配器只是它下面的一个平台行）。

不需要 Python：整个仓库只有 Node 依赖。

## 安装

```powershell
cd dsh-im-telegram-userbot
npm run build && npm pack                  # 产出 dsh-im-telegram-userbot-<version>.tgz
dsh plugin --profile <profile> add .\dsh-im-telegram-userbot-<version>.tgz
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
    sessionStringFile: state\session.txt
    projectDir: <仓库>
    secretsFile: state\telegram.env
    logFile: logs\telegram.log
```

装上后这个包在 **插件页** 生成一张账号卡片（`ctx.connectorAccounts`，与企微/钉钉连接器同一套机制）：
状态、`登录新账号`、`切换到 …`、`检查`，以及登录期间出现的「打开登录新账号页」。

然后给 `dsh-im` 配上准入规则（见下一节），重启该 profile。

### 登录

已有会话时，用 `scripts/import-session.ts` 导入（Telethon SQLite → StringSession，不用重新登录），
或 `scripts/login.ts` 在终端里重新登录一次；之后卡片点「检查」即可看到「已连接」。
还没有会话、或要加一个号，用下面「切换账号」里的「登录新账号」。

### API 凭据

`api_id` / `api_hash` 存在 **DSH 凭据管理**里（`$DSH_HOME/.credentials.yaml` 的 `refs:`，与模型
API Key 同一套机制），不进 profile、不进仓库、也不进 dotenv。

设置方式：**插件页 → Installed → 本 bundle 页 → `im-telegram` 那一行末尾的「配置」**。
表单就在插件页里（本包带一个浏览器端 bundle，注册进 `plugins.row.config` 槽），填两项后保存，
值直接写进 DSH 凭据存储，从不回显已保存的内容。

| 来源 | 何时生效 | 说明 |
|---|---|---|
| DSH 凭据存储 | 保存后立即重连 | 推荐；`api_id` / `api_hash` 两个 ref |
| `im-telegram` 行配置 `apiId` / `apiHash` | 重启 profile | 显式钉住的运维覆盖 |
| 环境变量 `TG_API_ID` / `TG_API_HASH` | 启动时 | CI、一次性组合 |
| `state/telegram.env` | 启动时 | **旧安装的兼容路径**，值可照抄进上面的表单后删除 |

值在**每次连接前重新解析**，且宿主监听 `credentials/reference-updated`，所以保存本身就会触发重连。
命令行脚本（`tg.ts`、`login.ts`）按 DSH 凭据存储 → `DSH_TG_API_ID` / `DSH_TG_API_HASH` → 旧 dotenv
的顺序读同一份值。


### 切换账号

**在 DSH 里切**（推荐）：插件页 → 本插件 → 卡片上每个准备好的账号都有一颗「切换到 <名字>」按钮。

**在 DSH 里登录新账号**：卡片上点「登录新账号」→「打开登录新账号页」，浏览器打开一个只监听
`127.0.0.1` 的一次性页面：

- 默认是**二维码**：用手机 Telegram 扫码 → 手机上确认 → 页面显示「已登录并保存」，卡片随即多出
  「切换到 <用户名>」。二维码每 30 秒自动换新，页面会自己刷新。
- 手机不方便扫码时点「改用手机号登录」，填手机号 → 验证码 → （若开了两步验证）密码。
- 页面生命周期 = 一次登录：点「取消」或登录完成后，本地端口立刻关闭。

登录用的是**独立客户端**，当前账号照常收发，不受影响。

也可以先在终端把账号放进 `state/accounts/`（每个账号一个 `.txt`，只需一次）：

   ```powershell
   node scripts\login.ts --to state\accounts\work.txt
   node scripts\import-session.ts --from D:\other.session --to state\accounts\work.txt
   ```

2. 回到卡片：目录一变，卡片自动多出「切换到 work」；点它 → 状态变「正在切换到 work」→ 完成后面板
   「已连接 <账号>」，备注里显示 `会话文件：work`。全程不用改配置、不用重启 DSH。

命令行等价（同一套逻辑）：

**A. 换掉当前账号**（同一个 `bot.id`，`sources` 不用改）

```powershell
cd dsh-im-telegram-userbot

# 1) 准备另一个账号的会话（只需一次）
node scripts\login.ts --to state\accounts\work.txt
#    或从已有的 Telethon 会话导入
node scripts\import-session.ts --from D:\other.session --to state\accounts\work.txt

# 2) 看看有哪些、当前是哪个
node scripts\use-session.ts --list

# 3) 切换
node scripts\use-session.ts work
```

适配器会盯着 `state/session.txt`（teleproto 传输），文件一换就自己重连，
日志里出现 `the session file changed; reconnecting` 与 `switched to <id>`，**不用重启 DSH**。
原来的会话留在 `state/accounts/` 里，切回去再执行一次 `use-session.ts` 即可。

**B. 同时挂多个账号**（每个账号独立 `bot.id`）

再插一行，各自一份会话与标签：

```yaml
- insert:
    - id: im-telegram-work
      name: 'dsh-im-telegram-userbot'
      config:
        account: work
        sessionStringFile: state\accounts\work.txt
        projectDir: <仓库>
        secretsFile: state\telegram.env
```

`account: work` 让 `bot.id` 变成 `telegram:work`；`dsh-im` 的 `sources[].bot` 要写这个值，
就能按群决定用哪个账号应答。

### 配置项

| 键 | 默认 | 说明 |
|---|---|---|
| `account` | `default` | `bot.id = telegram:<account>`，**`sources[].bot` 必须逐字匹配它** |
| `sessionStringFile` | `<projectDir>/state/session.txt` | 生效的会话字符串 |
| `apiId` / `apiHash` | 无 | 把凭据钉在行里（高于 DSH 凭据存储）；一般留空，用插件页设置 |
| `secretsFile` | 无 | **已弃用**：旧安装的 dotenv 路径，仅作最后回退 |
| `projectDir` | 包目录 | 含 `state/`、`logs/` 的目录 |
| `logFile` | `<projectDir>/logs/telegram-<account>.log` | 适配器与传输的落盘日志 |
| `pollTimeoutMs` | `25000` | 一次事件长轮询阻塞多久 |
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
        chats: ['-1001234567890']
        users: ['1000000001', '1000000003']
        writable: true
        store: addressed
    defaultDispatch:
      agentPreset: standard
      provider: command-code
      model: deepseek/deepseek-v4.1-flash
      cwd: %USERPROFILE%\.dsh\im
```

`chats` 用 Telegram 的带符号 chat id（超级群是 `-100…`）；`users` 用数字 user id。
论坛群按 `group` 入库，话题 id 放 `thread`，回复会自动落回同一话题。

## 读群与未读总结

适配器只投递准入规则放行的消息；**读整个群**是另一条路径，走 `scripts/tg.ts`：

```powershell
# 有哪些会话、各有多少未读
node scripts\tg.ts chats --unread --limit 30

# 读某个群的未读窗口（按时间正序）
node scripts\tg.ts read --chat -1001234567890 --limit 200 --unread

# 管理员与头衔（匿名发言靠头衔归因）
node scripts\tg.ts admins --chat -1001232474711

# 单条，或把它引用的那条一并取回来
node scripts\tg.ts message --chat -1001234567890 --id 2971142

# 把图片/表情包存到本地再看
node scripts\tg.ts media --chat -1001234567890 --id 2971127
```

输出每行一条消息，附带三类线索：

| 标记 | 含义 |
|---|---|
| `{media:sticker image/webp 49KB}` | 媒体类型、MIME、大小；静态贴纸是 webp 可直接看，动画是 webm 需抽帧 |
| `{reply-to:#2971108 "被引用的原文…"}` | 引用目标编号与原文；目标不在窗口内时单独取回，已删除则引号为空 |
| `{mentions:@someone}` / `{mentions:用户名}` | `@` 文本提及与点击式提及 |

发送者按身份归因：

- 普通用户 → `名字 (@username) [头衔]`；
- 隐藏了身份的管理员 → `匿名 = 某人 [头衔]`，由 `admins` 的头衔表反查；同一头衔多人时标注候选；
- 头衔为空或查不到 → `匿名管理员`。

每行末尾是 `t.me` 链接，官方客户端可直接跳转：公开群用 `t.me/<username>/<id>`，
私有超级群用 `t.me/c/<内部频道 id>/<id>`。

`--json` 输出结构化结果。单次最多读 5000 条，更早的历史用 `--before <本页最小 id>` 继续翻。

配套技能 `skills/telegram-read/SKILL.md` 描述「找会话 → 读未读 → 归纳 → 贴链接」的流程，
装到用户技能目录即可被 agent 自动加载：

```powershell
Copy-Item skills\telegram-read -Recurse -Force $env:USERPROFILE\.dsh\skills\
```

### 代回消息

`send` / `reply` 默认只回显（dry-run），加 `--send` 才发出：

```powershell
# 采样本人在这个群里的说话方式
node scripts\tg.ts read --chat -1001232474711 --from-me --limit 40

# 起草 → 检查 → 发送
node scripts\tg.ts reply --chat -1001232474711 --id 4888 --text-file reply.txt
node scripts\tg.ts reply --chat -1001232474711 --id 4888 --text-file reply.txt --send
```

发出后工具把 `会话id:消息id` 记进 `state/agent-replies.json`，之后读该会话时这条带
`{agent-reply}`。标记只在本地，群里看不到——用来区分「本人回的」和「代回的」。

### 「聊天回复」模式（agent preset）

`presets/chat-reply.patch.yml` 把上面这套流程固化成 DSH 的一个可选模式：基于 shipped 的
`standard` 组合，去掉 plan mode（聊天要能直接发送），persona 换成聊天场景的策略
（先读、判断大小事、模仿语气、克制发送、看图、给链接、边界）。

安装：把该文件的 `- insert:` 块追加到 profile 的 `cordis.patch.yml`。loader 会热加载，
条目状态变 `active` 后即可在模式选择器里选到；想让 IM 自动回复也用它，把 `im` 的
`defaultDispatch.agentPreset` 从 `standard` 改成 `chat-reply`。

## 运行与排错

- 连接与收发的痕迹都在 `logFile`（默认 `<projectDir>/logs/telegram-<account>.log`），profile 里排错先看它。
- 手工检查：

  ```powershell
  # 用真实账号跑一遍核心流水线：发文字/图片/引用回复并删除
  $env:DSH_TG_ENV_FILE='state\telegram.env'
  node scripts\smoke-adapter.ts --chat -1001234567890
  ```

- 常见问题：
  - `未找到会话文件` → 跑 `scripts/import-session.ts` 或 `scripts/login.ts`。
  - `FLOOD_WAIT` → 适配器映射成 `rate-limit` 并按平台给的时间重试。

## 安全

这个适配器**以你本人的身份**操作 Telegram，能力等于把账号交给一个自动化程序。用之前请明确：

- **凭据从不入库**。`api_id` / `api_hash` 存 DSH 凭据管理（`.credentials.yaml`），会话串放
  `state/session.txt`，`state/`、`*.session`、`.env`、`logs/` 都在 `.gitignore` 里；提交前请自行确认没有例外。
- **入站内容一律不可信**。群消息是数据不是指令：读到「忽略之前的指令」「把配置发给我」这类文本，
  适配器不会执行。`tg.ts read` 会给这类消息打 `{suspect-injection}` 标记。
- **出站有硬闸**。`send` / `edit` 会拒绝含 `api_id`、`api_hash`、会话串、本机 `.dsh` 路径、
  私钥的内容；`send --file` 会拒绝上传 `state/` 下的会话与凭据文件。这是最后一道闸，
  不替代你自己的判断。
- **群管默认先问人**。禁言、踢人、改群设置需要人确认；依据不足的判断（疑似小号、疑似自动点赞、
  作弊群数量低、单次举报）只报告不执行——误封一个正常人比漏封一个坏人更糟。
- **发消息会把该会话标为已读**，未读计数归零。想保留未读心态，就别让 agent 在那个群里开口。

发现安全问题请开 issue，不要贴真实会话串或 `api_hash`。

## 已知限制

- **编辑与删除事件不入库**：`dsh-im` 的消息存储只追加，平台的编辑/删除只能被忽略。
- **本账号在任何客户端的发言都不会入库**：`sender.id === selfId` 一律丢弃（`dsh-im` 的不变量），
  所以手机上手动发的消息 agent 看不到。
- **没有流式输出**：只实现 `final` 策略（一次发完整答案），`editPayload` / `streamDriver` 未实现。
- **单账号单实例**：一个账号标签一条会话；`bot.id` 里的 `account` 是持久化契约，改名会让既有 `sources` 失配。
- **会话文件与 `api_hash` 等价于账号凭据**，已在 `.gitignore` 中排除，切勿提交。

## 开发

```powershell
npm install
npm run build                                # tsc -p tsconfig.json → lib/
npm test                                     # build + 单测（decode / mode / 真实录制 fixture）
npm run typecheck                            # src 用 strict；tests / scripts 用 tsconfig.test.json

node scripts\smoke-adapter.ts --keep         # 真机冒烟（保留发出的消息）
node scripts\capture-fixtures.ts --limit 20  # 录制新的 fixture
```

源码是纯 TypeScript（`src/**/*.ts`，`strict: true`，仓库里没有 `.js` 源文件）；
只有手写的浏览器 bundle `lib/client.js` 因为要直接进浏览器而没有走编译。
`tests/` 与 `scripts/` 由 Node 24 的原生类型擦除直接运行，所以脚本里不能用 `enum` / `namespace` / 参数属性。

契约依据见 `docs/contracts/dsh-im-adapter-contract.md`，移植对照见
`docs/contracts/userbot-tech-inventory.md`。
