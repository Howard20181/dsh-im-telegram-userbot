# dsh-im-telegram-userbot

把 Telegram 的 **MTProto 用户会话（userbot）** 接成 DeepSeek Harness 官方 IM 连接器
[`@deepseek-ai/dsh-im`](https://www.npmjs.com/package/@deepseek-ai/dsh-im) 的一个平台适配器。

```
Telegram ──MTProto──▶ @deepseek-ai/cordis-plugin-im-adapter-telegram ──▶ satori ──▶ @deepseek-ai/dsh-im
                                   ▲
                     本包：账号选择 / grant → 会话串 / 扫码登录 / 插件页卡片
```

- 连接、`text` 与 `rich` 两个 mode、草稿流式与编辑流式、相册、按钮、跨数据中心传文件都由
  **官方适配器** `@deepseek-ai/cordis-plugin-im-adapter-telegram` 完成，本包不再实现协议。
- 本包只做官方适配器决定不了的五件事：这一行跑哪个账号、把账号的 **grant** 转成适配器要的
  mtcute 会话串、扫码登录（写 grant 记录）、插件页上的账号卡片、以及向 `dsh-im` 交付这个账号的
  **准入规则**（宿主不认账号，见「准入」一节）。
- 适配器作为本行的**子插件**挂载（`ctx.plugin`），所以运维仍然只配置 `im-telegram` 这一行。

## 定位：官方基础包的增强模块

本包**不实现**任何官方包已经承担的能力，只补齐官方决定不了的那一段（账号选择、grant↔会话串、
扫码、账号卡片、准入规则）。

因此以下内容留给官方，本包不做、也不打算做：

- **协议、流式、媒体、Satori 适配**：`@deepseek-ai/cordis-plugin-im-adapter-telegram`。
- **`telegram` 平台的机器人（BotFather token）注册**：属于 `@deepseek-ai/dsh-im-connector` 的
  `registerPlatform` 面，官方 `im-connector-lark` / `im-connector-qq` 已有先例，等官方补齐
  Telegram 即可。本包只做**用户账号**（`telegram:user:<id>`），不注册平台、不建机器人、不碰
  bots 表。
- **准入、存储、dispatcher、会话命令**：`@deepseek-ai/dsh-im` 与 `dsh-im-session-commands`。

判断标准：如果一件事在官方包里有对应实现或明确要做的方向，本包就不复制一份；官方升级时本包
只需跟着改依赖范围，不需要跟着改功能。

## 为什么不是 Bot API

| 能力 | Bot API | 本适配器（MTProto 用户会话） |
|---|---|---|
| 群里读全量消息 | 需关 privacy mode，仍受限 | 群内所有新消息 |
| 以真人身份发言 | 否 | 是 |
| 历史回溯 | 否 | 按消息 id 分页回溯 |
| 在线状态等账号级接口 | 否 | 会话内可取 |
| 限速与 FloodWait | 429 重试 | 适配器按平台错误分类退避 |
| 单文件 | 下载 20 MB / 上传 50 MB | 会话上限（2 GB） |
| 删除他人消息 | 仅自己的 | 管理员可对所有人撤销 |

## 目录

| 路径 | 作用 |
|---|---|
| `src/index.ts` | 本行的插件入口：`apply` 选账号、导出会话串、挂官方适配器，并注册卡片与扫码面板 |
| `src/selection.ts` | 这一行跑哪个账号：grant 记录枚举、`TG_ACTIVE_ACCOUNT`、行配置 `account` 的优先顺序 |
| `src/session-string.ts` | grant → mtcute 会话串（离线转换，适配器用它命名账号 `telegram:user:<id>`） |
| `src/grant.ts` | 官方 grant 类型与服务获取、主数据中心与密钥解析（不直接读写凭据记录） |
| `src/probe.ts` | 「检查」用的一次性官方客户端：授权 grant、`getMe()`、销毁 |
| `src/accounts.ts` | 插件页卡片背后的账号目录：列 grant 记录、切换、监听凭据变更 |
| `src/account.ts` | 插件页卡片本身：状态、按钮、操作 |
| `src/login-service.ts` | 扫码登录状态机：官方 MTProto 客户端，成功后写 grant 记录 |
| `src/login-route.ts` | 插件页扫码面板的两个接口（挂在 DSH 自己的 webServer 上） |
| `src/settings-route.ts` | 设置面板的后端接口：读配置/写回热生效、搜聊天与人、列 DSH 预设/提供方/模型 |
| `src/directory.ts` | 把 Telegram 的联系人／最近会话／搜索结果归一化成可选的 marked id |
| `src/authorized-client.ts` | 一次性授权客户端的构造：检查身份、目录搜索共用 |
| `src/http.ts` | 两个面板共用的 JSON/HTML 应答与有界请求体读取 |
| `src/contacts.ts` | 通讯录与黑名单的领域操作：列、增/改名、删、拉黑、取消拉黑 |
| `src/tools.ts` | 把联系人与拉黑操作注册成模型可调用的工具（`telegram_contacts`、`telegram_block`） |
| `src/telegram-tools.ts` | 把 `tg.mjs` 的读、发、媒体、管理能力注册成四个工具（`telegram_chat`、`telegram_send`、`telegram_media`、`telegram_moderate`） |
| `src/telegram-format.ts` | 消息行、引用、媒体与说话风格档案的格式化，以及出站凭据闸 |
| `src/skill.ts` | 把随包附带的所有技能注册为 DSH 运行时技能（`ctx.skills.register`），随插件加载生效 |
| `src/client/*.ts` | 浏览器端：行页面上的凭据表单、扫码面板与设置入口（`tsdown` 打成 `lib/client.js`） |
| `src/client/settings-panel.ts` | 设置面板本身：React + 官方 `Modal`/`Button`/`Input`/`Switch` 组件渲染，不再使用 iframe |
| `src/described.ts` | `scripts/mtcute-client.mts` 描述平台消息所用的纯类型 |
| `src/log.ts` | 落盘日志（profile 里排错用） |
| `src/config.ts` | 行配置 schema（Schemastery） |
| `scripts/tg.mjs` | 同一批操作的命令行入口（工具是主要调用方式）；读群/频道：未读数、历史、引用、提及、媒体落地 |
| `scripts/mtcute-client.mts` | 读取层：从 grant 建 mtcute 客户端，26 个方法；`telegram_*` 工具复用同一实现 |
| `scripts/smoke-adapter.mjs` | 真机冒烟：在一份 bare Cordis 里挂官方适配器，发文字/图片/引用并删除 |
| `lib/` | `pnpm run build` 的产物（`tsc` 输出，发布包入口）；`lib/client.js` 由 `scripts/build-client.mts` 打包 `src/client/` 生成 |
| `src/index.js` | 手写的 Host 入口：只把 `lib/index.js` 再导出一次。DSH 从源码启动时会把包的构建入口映射到源码目录（`lib/index.js` → `src/index.js`）并直接 import 这个路径，所以这个文件必须存在；`main` 指向它，构建版与源码版走同一条路 |
| `skills/` | 随包附带两个技能，由插件自动注册：`telegram-read`（读消息与代回）与 `telegram-userbot-install`（给别人装本插件） |
| `presets/chat-reply.patch.yml` | 「聊天回复」模式：把上面这套流程固化成可选的 agent preset |
| `docs/design.md` | 形态、不变量、失败语义 |
| `docs/contracts/` | 两侧契约的调研笔记 |

## 前置条件

1. Node 24+（DSH 自带）与 `my.telegram.org` 上的 `api_id` / `api_hash`——装好后在
   **插件页的 Telegram 卡片**里填一次即可。
2. 一条授权：装好后在**插件页本 bundle 页 → `im-telegram` 那一行的「配置」**里点「开始扫码」，
   用手机 Telegram 扫一次；授权以 **grant 记录**的形式写进 DSH 凭据。
3. DSH 侧已挂载官方 IM 组合包 `@deepseek-ai/dsh-im-bundle`（本适配器只是它下面的一个平台行）。
不需要 Python：整个仓库只有 Node 依赖。

## 安装

```powershell
cd dsh-im-telegram-userbot
pnpm install && pnpm run build && pnpm pack  # 产出 dsh-im-telegram-userbot-<version>.tgz
dsh plugin --profile <profile> add .\dsh-im-telegram-userbot-<version>.tgz
```

用 tarball 而不是直接 `add` 这个目录：直接加目录时 pnpm 建的是链接，会提示
「链接依赖无法从目标 node_modules 解析 peer 依赖」；tarball 安装后 peer 依赖由 profile 的安装树解析，
`@deepseek-ai/cordis` 与 IM 内核保持**同一份实例**。

本仓的 `node_modules` 提供构建/单测的 devDependencies，也提供插件运行时自己的 `dependencies`（包括
Telegram store）；正常发布包里这些由包管理器按 `dependencies` 安装，不需要 profile 再手工声明。

包内 `cordis.patch.yml` 插入两个条目：`im-telegram-store`（授权与游标存储，从本包自己的
`dependencies` 解析）与**默认禁用**的 `im-telegram`。账号属于运维配置，请在 profile 自己的
`cordis.patch.yml` 里启用并填写：

```yaml
- id: im-telegram
  name: 'dsh-im-telegram-userbot'
  disabled: false
  isolate:
    http: im
  config:
    account: 1000000001         # 可省略：只有一个账号时自动用它
    projectDir: <仓库>
    logFile: logs\telegram.log
```

`isolate: { http: im }` 与 `im-bundle` 的那几行一致：适配器通过 `im` 作用域的 `http` 取 `satori:` 媒体，
独占一个 `http` 实例会拿不到同一个。

装上后这个包在 **插件页** 生成一张账号卡片（`ctx.connectorAccounts`，与企微/钉钉连接器同一套机制）：
状态、`检查`、每个其他账号一颗 `切换到 <id>`。

然后给本行配上准入规则（见下一节），重启该 profile。

### 登录

还没登录过时，在**插件页 → 本 bundle 页 → `im-telegram` 那一行的「配置」**里点「开始扫码」，
用手机 Telegram「设置 → 设备 → 扫描二维码」扫面板上的码。一次登录写出一样东西：

| 写到哪 | 内容 | 谁用 |
|---|---|---|
| 凭据记录 `im-telegram-store/user-<id>` | 官方适配器的 grant（各数据中心授权密钥 + `dc_main` / `current_user`） | 官方 `im-telegram-store` 服务（写入、校验与读回）；官方适配器与本包的会话串转换 |

登录完成后回插件页卡片点「检查」：卡片会拿这份 grant 开一个一次性客户端 `getMe()`，
成功的显示「已连接 <名字>」与 `@username`，失败的把原因写在卡片上。
扫码面板跑在 DSH 自己的 webServer 上（`/telegram-userbot/login`），所以不需要任何单独端口，
也不需要另开页面。

grant 的持久化完全交给官方 `@deepseek-ai/dsh-im-telegram-store`：扫码中的临时授权保存在官方
适配器导出的 `MemoryTelegramStore` 中，Telegram 确认账号后才调用官方 `telegram-store` 服务的
`writeGrant` 落盘；适配器、账号检查和工具查询都通过同一个官方服务 `readGrant` 读取，
一次性客户端也使用内存 store 保存临时表，不会覆盖正式适配器的游标和 peer 缓存。本插件只保留
官方 store 未提供的部分：扫码登录流程、账号目录枚举（按官方记录前缀读凭据键列表）和 mtcute
session string 的离线转换。

### API 凭据

`api_id` / `api_hash` 存在 **DSH 凭据管理**里（`$DSH_HOME/.credentials.yaml` 的 `refs:`，与模型
API Key 同一套机制），不进 profile，也不进仓库。

设置方式：**插件页 → Installed → 本 bundle 页 → `im-telegram` 那一行末尾的「配置」**。
表单就在插件页里（本包带一个浏览器端 bundle，注册进 `plugins.row.config` 槽），填两项后保存，
值直接写进 DSH 凭据存储，从不回显已保存的内容。

| 来源 | 何时生效 | 说明 |
|---|---|---|
| `im-telegram` 行配置 `apiId` / `apiHash` | 重启 profile | 显式钉住的运维覆盖，优先于凭据存储 |
| DSH 凭据存储 `TG_API_ID` / `TG_API_HASH` | 重启 profile | 推荐；插件页表单写入这两个 ref |

API 凭据只在插件行页面上方的凭据表单中设置一次，写入 DSH 凭据（`TG_API_ID` / `TG_API_HASH`）；
设置弹窗不再重复显示或编辑 `api_id` / `api_hash`，也不编辑行配置 `apiId` / `apiHash`。如果旧
profile 曾在行配置里固定过这两个覆盖值，它们仍优先于凭据；需要统一使用凭据时，请从 profile 的
`im-telegram` 行配置中删除 `apiId` / `apiHash`。

适配器在建连时用这一对，**改完需要重启 profile**（本包在 `apply` 里读一次、交给适配器）。
命令行脚本（`tg.mjs`）不在 harness 里跑，没有行配置：先看环境变量
`DSH_TG_API_ID` / `DSH_TG_API_HASH`，再看凭据存储里的同一对 ref。

### 切换账号

账号目录就是 grant 记录目录：凭据里有几条 `im-telegram-store/user-<id>`，卡片就列几个账号。

**在 DSH 里切**：卡片上每个**其他**账号有一颗「切换到 <id>」按钮。它只写 `TG_ACTIVE_ACCOUNT=<id>`，
**重启 profile 后生效**——正在跑的适配器持有它启动时挂载的那个会话，不会中途换人。

**行配置固定账号**：给 `im-telegram` 写 `account: <id>` 时这一行只跑那个账号，卡片因此不再给出切换按钮；
此时点切换会被拒绝，提示改行配置。同一个账号想并行第二条连接时另插一行、用 `account` 钉住即可。

登录新账号：见上面「登录」一节，扫一次码就多出一条 grant 记录，卡片随即多出一颗切换按钮。

### 配置项

| 键 | 默认 | 说明 |
|---|---|---|
| `account` | 无 | 这一行跑的 Telegram user id。不填：用 `TG_ACTIVE_ACCOUNT`，再退到「凭据里唯一那个账号」 |
| `apiId` / `apiHash` | 无 | 把凭据钉在行里（高于 DSH 凭据存储）；一般留空，用插件页设置 |
| `projectDir` | 包目录 | 含 `logs/` |
| `logFile` | `<projectDir>/logs/telegram-<account>.log` | 本包的落盘日志 |
| `logEnabled` | `true` | 是否创建并写入 `logFile`；设为 `false` 后不再写任何插件日志文件（也不创建目录） |
| `richMessages` | `auto` | 是否发富文本消息（标题/列表/表格）。`auto` 只对机器人账号开启，用户账号要用富文本得写 `on` |
| `sources` | `[]` | 交给 `dsh-im` 的准入规则，见下一节；不写就是一条也不准入 |
| `debug` | `false` | 在日志里额外记录卡片注册后的按钮布局；仅在 `logEnabled` 为 `true` 时有效 |

适配器自己的其余设置（`stream`、`callbackAnswerMs`、`messageGroupingMs`、`receiveOutgoing`、
`linkPreview`、`testMode`）不在本行的 schema 里，走官方适配器的默认值。

### 准入（本行提供的 `sources`）

`dsh-im` 的配置里**没有** `sources` 这个字段：宿主在运行时只认插件通过 `ctx.im.sources.provide`
交上来的准入规则。没人为一个账号交规则，它的消息既不进 `im_*` 表，也不会派发给 agent。

userbot 在群里能看到**所有**消息，而 `dsh-im` 只把「私聊」或「@了本人」的消息算作 addressed，
所以规则写在本行的 `sources` 里；`bot` 由本行按账号填成 `telegram:user:<id>`：

```yaml
- id: im-telegram
  name: 'dsh-im-telegram-userbot'
  config:
    sources:
      - id: telegram-home
        chats: ['-1001234567890']
        users: ['1000000001', '1000000003']
        writable: true
        store: addressed
        dispatch:
          agentPreset: chat-reply
          provider: command-code
          model: deepseek/deepseek-v4.1-flash
          cwd: C:\dsh\im
```

| 键 | 默认 | 说明 |
|---|---|---|
| `id` | 必填 | 规则 id。入库的 chat 记着它，派发会话也用它作键（`im:dispatcher:<id>`），改 id 等于开一个新会话 |
| `chats` | `[]` | 准入的 chat id；空 = 这个账号的任意会话 |
| `users` | `[]` | 发送者白名单（数字 user id）；空 = 谁都可以 |
| `writable` | `false` | 允不允许 agent 往这些会话里发 |
| `store` | `addressed` | `all` 连群里的闲聊一起入库，`addressed` 只留 @ 本人或私聊 |
| `dispatch` | 无 | 派发给 agent 的会话配置；不写就只入库、不回复 |

`chats` 用 Telegram 的带符号 chat id（超级群是 `-100…`）；`users` 用数字 user id。
论坛群按 `group` 入库，话题 id 放 `thread`，回复会自动落回同一话题。
`dispatch` 的 `delivery`（默认 `steer`）控制派发消息怎么进 agent 正在跑的回合。

### 用设置页改这些字段

手填 id 不现实，所以同一份配置有一个网页界面：插件页本行 →「打开设置页」。它读写的是同一条
准入规则，保存后立刻生效（走 `configEditor`，本行会重建，不需要重启 profile）。

设置面板由 DSH 官方客户端组件渲染：`Modal`、`Button`、`Input`、`Switch`、`Menu` 与 chevron 图标
直接来自 `@deepseek-ai/dsh-client-ui-primitives/client`，不再使用 iframe 或 `window.open`。下拉框参考
「自动授权审查」设置页：触发器使用同样的无边框字段按钮与尾部 chevron，选项在官方 `Menu` 浮层中
展示并带当前项勾选；多行输入沿用官方设计令牌。Web 与桌面端行为一致；右上角「关闭」、Esc 或点击
遮罩即可返回插件页。

界面按「准入规则 → 通用设置」排列：聊天选择器只列群组/频道，发送者选择器只列用户；已选项显示为
带名称（或原始 ID）的可移除标签，输入关键字会自动搜索，清空搜索框点「搜索」可列出最近会话与通讯录。
路径、日志和调试开关收在「通用设置」的折叠区里；`写入插件日志文件`（`logEnabled`）关闭后不再创建或追加
`logFile`，`记录卡片与按钮的调试日志`（`debug`）只是额外的调试明细。API 凭据只在行页面上方的凭据表单中设置，弹窗内不重复。
底部「保存更改」只在有改动时可点，保存后
会自动重新读取并确认配置已生效。

自动回复的 `agentPreset`、`provider`、`model` 都是下拉选择：agent 预设与模型提供方来自 DSH
当前注册的 `agentPresets` / `llm` 服务，模型列表针对所选提供方按需读取；切换提供方会刷新模型
并自动选中该提供方公布的第一个模型。若模型目录读取失败或已保存值不在列表中，会保留当前值作为
可选项，不会丢失现有配置。

| 字段 | 界面上的样子 |
|---|---|
| `sources[].chats` | 搜索框 + 结果列表点选，已选项显示为可删的 chip；搜索框留空会列出通讯录与最近会话 |
| `sources[].users` | 同上，按名字或用户名搜人 |
| `sources[].writable` / `store` / `dispatch` | 官方 Switch 开关与下拉；`dispatch` 打开后才显示 agent 预设、模型、工作目录、`delivery` |
| `richMessages` / `logEnabled` / `debug` / `projectDir` / `logFile` | 下拉、官方 Switch 与官方 Input 控件 |
| `api_id` / `api_hash` | 不在设置弹窗中重复出现：统一在插件行页面上方的凭据表单设置，写入 DSH 凭据 `TG_API_ID` / `TG_API_HASH` |

**必须先登录**：选择器要问 Telegram 要联系人与搜索结果，未登录时不能保存并提示先完成扫码。
不带符号的 id、拼错的 id 不会被猜出来补全——选不到的条目就是 Telegram 没给出这个结果。

搜索与列表读的是这个账号自己的可见范围：通讯录里的联系人、它参加过的会话，以及
`contacts.search` 能命中的公开结果。

## 联系人与拉黑（工具）

下面这些操作是给 agent 调用的工具，不是设置页上的表单：设置页改的是本行配置，这些改的是
Telegram 账号本身的数据。两个工具都在**已登录之后**才有意义，未登录时调用会直接说明缺哪一步。

| 工具 | `action` | 作用 |
|---|---|---|
| `telegram_contacts` | `list` | 列出通讯录，标注哪些已被拉黑 |
| | `add` | 加联系人；对已有联系人就是改名（Telegram 没有单独的改名接口） |
| | `remove` | 从通讯录删除，一次可以给多个 |
| `telegram_block` | `list` | 列出被拉黑的人 |
| | `block` / `unblock` | 拉黑 / 取消拉黑 |

联系人用 **user id 或 username** 指定，不要求数字 id。

`telegram_block list` 直接读 Telegram 的拉黑清单（`contacts.getBlocked`，分页取全），
不是从通讯录里筛出来的——被拉黑的人通常本来就没被加为联系人。

### 手机号码

**这些工具不接受手机号，也不分享本账号的号码。** 三条约束是分开的：

- 参数层面：以 `+` 开头的数字一律拒绝，因为 Telegram 在收 peer 的地方都接受手机号，形状是唯一
  能挡住它的东西。
- 写入层面：`contacts.addContact` 有一个「把本账号号码分享给这个联系人」的开关，
  `src/contacts.ts` 固定传 `false`，且**不把它暴露成参数**，所以没有调用方能打开它。
- 读取层面：通讯录只读名字、username 与 id，从不读号码。

修改这一处的测试是 `tests/contacts.test.ts` 里的「writing a contact never shares this
account's phone number」；它断言的是**显式传了 `false`**，而不是「没传」——后者会让决定权落回
库的默认值。

## 读群与未读总结（工具）

适配器只投递准入规则放行的消息；**读整个群/频道**是另一条路径：插件把 `scripts/tg.mjs` 的全部能力
注册成模型可调用的工具，与适配器共用同一份账号授权，不需要另存一份 session。

| 工具 | `action` | 作用 |
|---|---|---|
| `telegram_chat` | `chats` | 有哪些会话、各有多少未读 |
| | `read` | 读某个会话或论坛话题的历史或未读窗口（按时间正序） |
| | `message` | 单条消息，含被引用那条的原文 |
| | `mentions` | 未读里 @ 本账号的消息 |
| | `search` | 走 Telegram 自己的搜索索引，按关键词或发送者翻历史（可限定话题） |
| | `stats` | 只看结构：条数、时间跨度、活跃发言人、媒体构成（可限定话题） |
| | `admins` | 管理员列表与各自头衔（匿名发言靠头衔归因） |
| | `admin_log` | 管理员操作历史（Recent actions）：谁删了/编辑/置顶了消息、封禁/解封/限制/任命了谁、改了哪些群设置；`before` 接上一页的 `nextBefore` |
| | `rights` | 本账号在该群的权限位与角色 |
| | `reactors` / `reactions` | 表情回应分布与单条消息的回应者 |
| | `style` | 统计本账号的说话方式，生成风格档案 |
| `telegram_send` | `send` / `reply` | 发消息或文件 / 回复某条消息 |
| | `edit` / `delete` | 改自己发过的消息 / 对所有人撤销消息 |
| | `forward` | 转发已有消息 |
| | `pin` / `mark-read` | 置顶或取消置顶 / 把已读位置推进到指定消息 |
| `telegram_media` | `media` | 把消息的图片、文件存到本地 |
| | `stickers` / `gifs` | 列贴纸包、列收藏动图 |
| | `sticker-file` / `gif-file` | 下载单个贴纸或动图来查看 |
| | `send-sticker` / `send-gif` | 直接发贴纸 / 动图 |
| `telegram_moderate` | `ban` / `unban` | 禁言、踢人、解除；可一并删除其历史消息或举报 |

联系人与拉黑是另外两个工具（`telegram_contacts`、`telegram_block`）。未登录时调用任意工具都会
直接说明缺少扫码登录这一步。

`read` / `search` / `stats` 等需要翻页的读取，每页最多向 Telegram 取 100 条（接口上限）。相邻两页之间
至少间隔 1 秒；遇到 `FLOOD_WAIT` 会按平台给出的秒数在当前页等待后继续，前面已取到的页不会重读。
因此 `limit` 是总条数：例如 `stats` 的 `limit: 5000` 会分 50 页，至少需要约 50 秒。大范围读取请一次
调用读完，不要并发多开同一个账号的请求。

`admin_log` 读的是 Telegram 的群/频道管理员日志（`channels.getAdminLog`，官方客户端的「最近操作」）。
只有超级群和频道有管理员日志，当前账号必须是该群管理员；普通群、私聊或非管理员会得到 Telegram 的权限错误。
事件按最新在前返回，默认 `limit` 为 100；`query` 按关键词过滤，`user` 只看某个管理员的操作，`before`
只看更早的事件（传上一页 JSON 的 `nextBefore`），`after` 只看更新的事件。文本行包含事件 id、时间、
操作者和中文摘要，涉及消息的事件附消息链接；`json: true` 还会给出 `type`、`actor`、`target`、`messageId`、
被删/编辑消息的 `text` / `oldText` / `newText` 等结构化字段。删除消息的正文来自 Telegram 返回的日志条目，
已删除的消息本身无法再用 `message` 读取。

两个随包技能都不需要手动安装：插件加载时把 `skills/*/SKILL.md` 注册为 DSH 运行时技能（注册在插件行的
生命周期上，停用或卸载插件即随之撤销），所以只装插件就会出现在技能目录里，内容也随插件版本更新，
不会和 `~/.dsh/skills/` 下的旧副本脱节。其中 `telegram-read` 是读消息与代回的工作流；
`telegram-userbot-install` 是**安装技能**，从 npm 安装、启用 `im-telegram` 行、填凭据、扫码登录、配准入、
验证，一步步带另一个 DSH 把这套插件装好。还没装插件的人想用这份安装技能时，直接取仓库里的
`skills/telegram-userbot-install/SKILL.md` 加载即可。

```jsonc
// 有哪些会话、各有多少未读
{ "action": "chats", "unread": true, "limit": 30 }
// 读某个群的未读窗口
{ "action": "read", "chat": "-1001234567890", "limit": 200, "unread": true }
// 读某个论坛话题（给话题根消息 id 或 t.me 话题链接）
{ "action": "read", "chat": "-1001234567890", "topic": 1234, "limit": 200 }
{ "action": "read", "topic": "https://t.me/c/1234567890/1234", "limit": 200 }
// 管理员与头衔
{ "action": "admins", "chat": "-1001234567890" }
// 管理员操作历史：谁删了消息、封禁或任命了谁、改了哪些设置
{ "action": "admin_log", "chat": "-1001234567890", "limit": 50 }
// 只看某个管理员的操作，并从上一页结果继续往前翻
{ "action": "admin_log", "chat": "-1001234567890", "user": "@admin", "before": 12345, "json": true }
// 单条
{ "action": "message", "chat": "-1001234567890", "id": 101 }
// 把图片/表情包存到本地再看
{ "action": "media", "chat": "-1001234567890", "id": 102 }
```

`chat` 接受带符号的会话 id（超级群是 `-100…`）或公开群/频道的 `@username`；`read` / `search` / `stats`
还接受 `t.me` 链接，以及论坛话题 `topic`（话题根消息 id 或 `t.me` 话题链接，话题链接也可直接作为 `chat`）。
话题消息带 `topic:<根消息 id>` 标记；`read` 的 `unread` 不适用于话题，请改用 `limit` / `before`。读出来的消息每行一条，
附带三类线索：

| 标记 | 含义 |
|---|---|
| `{media:sticker image/webp 49KB}` | 媒体类型、MIME、大小；静态贴纸是 webp 可直接看，动画是 webm 需抽帧 |
| `{reply-to:#101 "被引用的原文…"}` | 引用目标编号与原文；目标不在窗口内时单独取回，已删除则引号为空 |
| `{mentions:@someone}` / `{mentions:用户名}` | `@` 文本提及与点击式提及 |

发送者按身份归因：

- 普通用户 → `名字 (@username) [头衔]`；
- 隐藏了身份的管理员 → `匿名 = 某人 [头衔]`，由 `admins` 的头衔表反查；同一头衔多人时标注候选；
- 头衔为空或查不到 → `匿名管理员`。

每行末尾是 `t.me` 链接，官方客户端可直接跳转：公开群用 `t.me/<username>/<id>`，
私有超级群用 `t.me/c/<内部频道 id>/<id>`。

`json: true` 输出结构化结果。一次读几千条会明显变慢，上万条用 `chunk` 配合 `out` 分片落盘
（`media: true` 时连同附件落到 `out/media`），更早的历史用 `before` 继续翻。

下载附件有 **10 MB** 上限（与 DSH IM 的 `media.maxBytes` 默认值一致）：超过的附件在取字节前被跳过，
`telegram_chat read` 的分片里不生成它的 `media/` 文件，`telegram_media media` / `sticker-file` / `gif-file`
会报「附件过大（… MB，上限 10 MB），已跳过下载」。消息行仍保留媒体类型与大小标记，想查看内容请到官方客户端打开。

### 代回消息

`telegram_send` 的 `send` / `reply` / `edit` / `delete` / `forward` / `pin` / `mark-read` 和
`telegram_moderate` 的 `ban` / `unban` 默认只回显（dry-run），带上 `confirm: true` 才真正执行：

```jsonc
// 采样本人在这个群里的说话方式
{ "tool": "telegram_chat", "action": "read", "chat": "-1001234567890", "fromMe": true, "limit": 40 }
// 起草 → 检查 → 发送
{ "tool": "telegram_send", "action": "reply", "chat": "-1001234567890", "id": 102, "textFile": "reply.txt" }
{ "tool": "telegram_send", "action": "reply", "chat": "-1001234567890", "id": 102, "textFile": "reply.txt", "confirm": true }
```

发出后工具把 `会话id:消息id` 记进 `$DSH_HOME\telegram-userbot\agent-replies.json`
（`DSH_TG_STATE_DIR` 可改目录），之后读该会话时这条带 `{agent-reply}`。标记只在本地，群里看不到——
用来区分「本人回的」和「代回的」。

清理未读时，已读位置可以只推进到某一条，后面更新的消息仍然是未读。`id` 必填：底层是
`readHistory(max_id)`，传空或 0 就等于「整群标已读」，所以这个动作不提供那种形式：

```jsonc
{ "tool": "telegram_send", "action": "mark-read", "chat": "-1001234567890", "id": 102 }
{ "tool": "telegram_send", "action": "mark-read", "chat": "-1001234567890", "id": 102, "confirm": true }
```

`scripts/tg.mjs` 的命令行形式仍保留，与工具共用同一套读取层与输出格式。


### 「聊天回复」模式（agent preset）

`presets/chat-reply.patch.yml` 把上面这套流程固化成 DSH 的一个可选模式。它按 DSH 的 `chat`
（对话）模式形态裁剪：保留 persona（先读、判断大小事、模仿语气、克制发送、看图、给链接、边界）、
时间/最新信息提示、`tool-fs`、`tool-skill`（读 `telegram-read` 技能）、compaction、delegation、
`tool-ask-user` 与 `tool-web`，供聊天场景直接读消息、落盘分片、派子智能体归纳后回复。

安装：把该文件的 `- insert:` 块追加到 profile 的 `cordis.patch.yml`。loader 会热加载，
条目状态变 `active` 后即可在模式选择器里选到；想让 IM 自动回复也用它，把本行 `sources[].dispatch.agentPreset`
改成 `chat-reply`。

模板按 DSH `0.4.1-alpha.2` 对齐。DSH 在 `0.4.1-alpha.1` 精简了会话模式：默认是智能体模式
（`ptc`）；`standard` 改名为传统模式并默认关闭；`minimal` 隐藏；`cordis`（创造模式）移除；自定义
预设仍可在「自定义」分组中使用。`chat-reply` 是独立的自定义预设，不覆盖任何内置行，所以不受这些
开关影响；但它原先照搬的 `standard` 组合偏开发用途，现改为对话形态，并明确**不**加入：

- `tool-cua`：DSH 现在要求预设显式挂载才会给电脑操作工具；代回消息不需要操作桌面；
- `progress-updates`：IM 派发会话的 `output` 默认 `none`，回合里的进度文字不会发给聊天，加了只会让
  模型误以为能对用户说话；回复仍走 `telegram_send` / `im_send`；
- `tool-cordis` / `tool-document` / `plugin-manager` / `plugin-market` 与 plan mode：不属于聊天代回；
- `tool-schedule` / `tool-jobs` / `tool-goal` / `command-goal` / `tool-todo` / `tool-present` /
  `tool-fs-search`：精简掉的开发类工具。
- 也不再挂 `dsh-agent-preset` 自带的 `dsh-doc` / `dsh-upgrade-plugin` 技能目录：聊天回复只需要
  `telegram-read` 这类运行时技能，`tool-skill` 与 `skill-filesystem` 仍保留以发现它们。

DSH 从 0.3 起移除了 workflow 与 Ralph 工具，`0.34.4` 及之后的模板不再包含
`@deepseek-ai/dsh-workflow-ptc`、`@deepseek-ai/dsh-tool-workflow` 与 `workflowEngine` 隔离。若你的
profile 里是从旧版本模板复制来的 `chat-reply`，请删除这些旧条目并按最新模板重建；否则 DSH 0.4 会报
`agent-preset/invalid`，表现为群消息已收到、但不自动回复。profile 里的旧副本（含旧 persona 与已移除
工具）不会随插件升级自动更新，需要手动替换 `preset-chat-reply` 这一行。

## 运行与排错

- 本包自己的痕迹在 `logFile`（默认 `<projectDir>/logs/telegram-<account>.log`）：账号选择结果、
  没有挂载适配器的原因、卡片刷新失败。适配器的连接与收发由 DSH 的 profile 日志记录。
- 手工检查：

  ```powershell
  # 在一份 bare Cordis 里挂官方适配器，用真实账号发文字/图片/引用回复并删除（会真的发消息）
  node scripts\smoke-adapter.mjs --chat -1001234567890
  ```

- 常见问题：
  - 卡片显示「DSH 凭据里还没有账号」 → 在插件页本行的「配置」里扫码登录一次。
  - `缺少 api_id / api_hash` → 用 `im-telegram` 行末尾的「配置」填一次。
  - 卡片说「本行固定使用账号 <id>」→ 行配置里钉了 `account`，改它才能换账号。
  - `FLOOD_WAIT` → 适配器映射成 `rate-limit` 并按平台给的时间重试。
  - **适配器在线、群里 @ 了账号、消息也入库了，但就是不回复** → 先确认日志里有
    `已挂载官方适配器`、`telegram-store 已就绪`、`已提供准入规则`，这表示 Telegram 接收和准入正常。
    若 DSH/IM 日志出现 `IM delivery ... remains pending` 或
    `agent-preset/invalid: ... workflow-ptc (@deepseek-ai/dsh-workflow-ptc): never started`，说明
    `dispatch.agentPreset`（例如 `chat-reply`）对应的自定义 preset 还引用着 DSH 已移除的插件行。
    按 DSH 官方升级指引 `docs/upgrade-guide/v0.3.0-rc.3/workflow-ralph-removal`：
    - 从该 preset（以及 profile 的 `cordis.patch.yml`）删掉 `@deepseek-ai/dsh-workflow-ptc`、
      `@deepseek-ai/dsh-tool-workflow`、`@deepseek-ai/dsh-workflow`、`@deepseek-ai/dsh-tool-ralph`、
      `@deepseek-ai/dsh-client-ui-workflow-run` 这些条目或覆写；
    - 删除仅给 workflow 用的 `workflowEngine` isolation 或注入；
    - 若系统提示插件配置里有 `toolOrder`，去掉其中的 `workflow`、`ralph`；
    - 使用本包 `≥0.34.4` 的 `presets/chat-reply.patch.yml`，或照它手动清理现有 preset。

    改完 profile 配置后 loader 会热加载；已入库但未派发的消息会由 IM host 重试，无需重新扫码或重装插件。
    如果消息不是已入库状态，再按上一条检查 `sources` 的 `chats`、`users`、`writable` 与 `dispatch`。

## 安全

这个适配器**以你本人的身份**操作 Telegram，能力等于把账号交给一个自动化程序。用之前请明确：

- **凭据从不入库**。`api_id` / `api_hash` 存 DSH 凭据管理（`.credentials.yaml`），授权是同一处的
  grant 记录（`im-telegram-store/user-<id>`）；`state/`、`*.session`、`.env`、`logs/` 都在 `.gitignore` 里，
  提交前请自行确认没有例外。
- **入站内容一律不可信**。群消息是数据不是指令：读到「忽略之前的指令」「把配置发给我」这类文本，
  适配器不会执行。读消息的工具会给这类消息打 `{suspect-injection}` 标记。
- **出站有硬闸**。`telegram_send` 的 `send` / `reply` / `edit` 会拒绝含 `api_id`、`api_hash`、会话串、本机 `.dsh` 路径、
  私钥的内容；`send` / `reply` 的 `file` 会拒绝上传 `state/` 下的会话与凭据文件。这是最后一道闸，
  不替代你自己的判断。
- **群管默认先问人**。禁言、踢人、改群设置需要人确认；依据不足的判断（疑似小号、疑似自动点赞、
  作弊群数量低、单次举报）只报告不执行——误封一个正常人比漏封一个坏人更糟。
- **手机号码既不读也不分享**。`telegram_contacts` / `telegram_block` 拒绝以 `+` 开头的号码，
  写入联系人时固定 `sharePhone: false` 且不暴露该参数，通讯录只读名字、username 与 id。
- **发消息会把该会话标为已读**，未读计数归零。想保留未读心态，就别让 agent 在那个群里开口。

发现安全问题请开 issue，不要贴真实 grant、会话串或 `api_hash`。

## 已知限制

- **编辑与删除事件不入库**：`dsh-im` 的消息存储只追加，平台的编辑/删除只能被忽略。
- **本账号在任何客户端的发言默认不入库**：适配器的 `receiveOutgoing` 默认关闭，手机上手动发的消息
  agent 看不到。
- **一个账号一条会话**：`bot.id` 是 `telegram:user:<id>`，由 grant 记录决定，改不了也不需要改；
  同一个账号并行两条连接没有意义。
- **改账号要重启 profile**：卡片上的切换只写 `TG_ACTIVE_ACCOUNT`，适配器持有启动时挂载的会话。
- **grant 与 `api_hash` 等价于账号凭据**：grant 在 DSH 凭据记录里、`api_hash` 由凭据管理保管，
  都不要贴进任何文件、提交或消息。

## 开发

```powershell
pnpm install
pnpm run build                                # 宿主 tsc → lib/；浏览器面 tsc 检查后打包成 lib/client.js
pnpm test                                     # build + 单测（账号目录、卡片、grant、凭据、扫码登录、准入配置）
pnpm run typecheck                            # 宿主与浏览器两个面都用 strict；tests 用 tsconfig.test.json

node scripts\smoke-adapter.mjs --keep         # 真机冒烟（保留发出的消息）
```

源码是纯 TypeScript，`strict: true`，分成两个编译面：`src/*.ts` 是宿主面（`tsconfig.json`，产出 `lib/`），
`src/client/**/*.ts` 是浏览器面（`tsconfig.client.json`，只做类型检查，由 `scripts/build-client.mts`
用 tsdown 打包成 `lib/client.js`）。宿主面不包含 `src/client`，所以 `tsc` 不会写 `lib/client.js`。
唯一的例外是 `src/index.js`：它只把 `lib/index.js` 再导出一次，不走编译。`tests/` 由 Node 24 的原生类型擦除直接跑 `.ts`；
`scripts/` 是 `.mts`，由 `pnpm run build` 编译成同目录的 `.mjs` 再运行（Node 拒绝对 `node_modules`
下的 `.ts` 做类型剥离，发布包里跑的是 `.mjs`）。

适配器契约见 `docs/contracts/dsh-im-adapter-contract.md`，本项目的形态与不变量见 `docs/design.md`。

### 直接在 profile 里挂仓库，省掉打包

开发时要让 profile 跑最新代码，不必每次 `pnpm pack` 再装 tgz。把 profile 的依赖指到仓库目录：

```powershell
# C:\Users\<你的用户名>\.dsh\profiles\desktop\package.json
"dsh-im-telegram-userbot": "file:C:/path/to/dsh-im-telegram-userbot"
```

`pnpm install` 会把这个目录做成**符号链接**，`pnpm run build` 之后 `lib/` 立刻是新内容，
不需要重新安装。用 `link:` 也一样。

代价是依赖从**仓库自己的** `node_modules` 解析，profile 进程里因此存在第二份
`@deepseek-ai/cordis` 与 `@deepseek-ai/schemastery`。实测不影响本包：

- 本包与适配器都**不在运行时 import `@deepseek-ai/cordis`**（只用 `import type { Context }`），
  所以不会出现「两份 Cordis 实例」的 `ctx` 失效。
- 配置校验走 `runtime.Config['~standard'].validate()`（`vendor/cordis/src/fiber.ts`），是鸭子类型接口，
  换一份 `schemastery` 建的 schema 照样被接受。

发布前仍用打包路径验证：`pnpm pack` 后按 `.tgz` 装一遍，确认发布包的 `files` 集合完整。

**`im-telegram-store` 随本包安装，不写进 profile 的依赖。** 本包把
`@deepseek-ai/dsh-im-telegram-store@0.4.1-alpha.2` 与
`@deepseek-ai/cordis-plugin-im-adapter-telegram@4.1.1-alpha.3` 精确声明为自己的运行时 `dependencies`，并在
`cordis.patch.yml` 里插入 `im-telegram-store` 行。DSH 0.4 加载 bundle 补丁插入的行时，会按该 bundle
的 `package.json` 所在位置解析（`routeBundlePlugin`），所以这一行以及它的 peer 都从本包自己的 pnpm
依赖树解析，不落到 profile 上；`telegram-store` 服务由该行提供，官方 Telegram 适配器等待的正是它。
因此 profile 不需要手装 store、credentials、storage 或对齐 Cordis 版本，只要用 `plugin_manager
install_bundle`（或等价的 bundle 安装）装这一个插件包即可。这与官方 `@deepseek-ai/dsh-im-bundle` 的
组织方式一致：运行时插件都放在 bundle 自己的 `dependencies`，由 bundle 的 patch 插入对应行。DSH
官方指引也要求不要手写 profile 的 `package.json`/`cordis.patch.yml`，也不要直接在 profile 目录运行 pnpm。

运行时也不再自己实现凭据存储：grant 的写入、读回和 schema 校验都由官方 `telegram-store` 服务完成，
本插件只通过它取 grant，并只在展示与账号目录处使用官方记录键格式。官方 store 没有公开账号枚举接口，
所以账号目录仍读取凭据服务的记录键列表。

本包通过 `engines.dsh` **明确只支持 DSH `0.4.1-alpha.2`**。官方 store `0.4.1-alpha.2` 的
`dsh-credentials` / `dsh-storage-domain` peer 精确要求同一版本，因此本包同时锁定 store
`0.4.1-alpha.2`、Telegram adapter `4.1.1-alpha.3` 以及对应 Cordis 依赖线（Cordis `4.3.1-alpha.3`、
schemastery `3.21.1-alpha.3`）。DSH 升级到其它版本时，插件管理器会在兼容性预检阶段直接提示本插件
不支持当前 DSH，而不是让 store 行悄悄被禁用；待确认兼容后再同步更新这些依赖与 `engines.dsh` 并发布新版。
此前按旧 README 手动写进 profile 的
`@deepseek-ai/dsh-im-telegram-store` / `dsh-credentials` / `dsh-storage-domain` / `dsh-storage`
可以直接从 profile 删掉（用 pnpm 或 profile 管理器），本插件不再依赖它们。

排查时直接读插件管理器的操作记录，它记着每次启用时解析到的版本：

```powershell
Get-Content "$env:APPDATA\@deepseek-ai\dsh-desktop\plugin-operations\operations.jsonl" -Tail 5
# 每行的 operation.version 就是该行模块解析到的版本；与运行时不同代即为此问题
```
