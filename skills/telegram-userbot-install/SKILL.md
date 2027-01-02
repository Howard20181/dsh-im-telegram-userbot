---
name: telegram-userbot-install
description: 安装并接通 DeepSeek Harness 的 Telegram userbot 插件 dsh-im-telegram-userbot：从 npm 装进 profile、启用 im-telegram 行、填 api_id/api_hash、扫码登录、配置准入规则并验证工具可用。用户要求安装/启用 DSH 的 Telegram 插件、接入自己的 Telegram 账号、或排查插件装好但没反应时加载本技能。
---

# 安装 dsh-im-telegram-userbot

把 `dsh-im-telegram-userbot` 装进一个 DSH profile，并用 Telegram 账号授权。它通过 MTProto 用户会话工作，
不是 Bot API：能读本人可见的群消息，也提供 `telegram_chat` / `telegram_send` / `telegram_media` /
`telegram_moderate` / `telegram_contacts` / `telegram_block` 工具和 `telegram-read` 技能。

凡是要求你把 `api_id`、`api_hash`、手机号、验证码或二维码内容发到对话里的做法都不要做——这些只由用户在
DSH 界面里亲手填写或扫描。本技能只负责操作和查证，不索取这些值。

## 0. 先确认环境

- 需要 DSH 桌面端或 Web 端，并且 profile 已启用官方 IM 组合包 `@deepseek-ai/dsh-im-bundle`（桌面端与 Web 端
  发行版自带）。在 DSH 里用 `plugin_manager` 的 `list_bundles` 查；没有就先把它是启用的，否则 `im-telegram`
  行没有可挂靠的 `dsh-im`。
- 该插件当前可用于 npm 的版本要求 **≥ 0.34.22**（只支持 DSH `0.4.1-alpha.2`；全部工具、`telegram-read` 与本安装技能齐全）。不要装 0.34.21 或更早的包。
- 如果手上有 `plugin_manager` 工具（DSH 桌面端/Web 会话通常有），优先用它；否则用终端里的 `dsh plugin`
  命令。两条路都走 profile 的正常安装流程，不要手动改 profile 的 `node_modules`。

## 1. 安装 bundle

先在 `plugin_manager` 调 `action: "list_bundles"`（可加 `target` 过滤），确认 `dsh-im-telegram-userbot` 是否
已经装过、装的是哪个 `version` 和 `source`：

- 已装且版本 ≥ 0.34.22：跳到第 2 步，不重复安装。
- 未装：调 `plugin_manager`：

  ```json
  { "action": "install_bundle", "target": "dsh-im-telegram-userbot@0.34.22" }
  ```

  若返回里出现 `pendingBuilds`，先向用户说明并征得同意，再带 `approvedBuilds` 重试；不要自作主张批准安装脚本。
  返回的 `nextStep` 是权威的下一步：`applied` 表示已生效，`restart-required` 就明确告诉用户需要重启 DSH。

- 没有 `plugin_manager` 时，在终端运行（`--profile` 必须写在 `add` 前面；把 `<profile>` 换成目标 profile 名，
  桌面端通常是 `desktop`）：

  ```powershell
  dsh plugin --profile <profile> add dsh-im-telegram-userbot@0.34.22
  ```

  成功的安装要修改该 profile 的依赖与 bundle 列表，随后**重启对应 profile** 才会加载新 bundle。

- 只有本地开发目录时（不是普通用户路径）：`pnpm install && pnpm run build`、`pnpm pack` 得到 tarball，再
  `dsh plugin --profile <profile> add .\dsh-im-telegram-userbot-<version>.tgz`。不要把目录直接 `add` 成链接
  （会因 peer 依赖无法解析而失败）。

装好后，本包的 `cordis.patch.yml` 会向 profile 插入两行：`im-telegram-store`（授权和游标存储）与
`im-telegram`（**默认 `disabled: true`**，必须启用）。store 行指向精确锁定的官方 store
`0.4.1-alpha.2`，它是本插件自己的运行时依赖；DSH 会按本 bundle 的位置解析它，profile 不需要额外安装
store、credentials、storage 或改依赖版本。插件 `engines.dsh` 只接受 `0.4.1-alpha.2`。

## 2. 启用 im-telegram 行

用 `plugin_manager` 的 `list_plugins` 找到条目 id `include:im-telegram`（以及 `include:im-telegram-store`，
它应随行一起启用），然后：

```json
{ "action": "set_plugin", "target": "include:im-telegram", "enabled": true }
```

或者在 DSH 插件页找到本 bundle 页，把 `im-telegram` 行打开。若返回 `nextStep` 要求重启，就按它说的做。
不要在 profile 目录运行 pnpm 或手改 profile 的 `package.json`；如果旧版插件曾在 profile 留下
`im-telegram-store` 行或手动的 `@deepseek-ai/dsh-im-telegram-store` / `dsh-credentials` /
`dsh-storage-domain` / `dsh-storage` 依赖，删掉它们再重启即可，新版本不再需要。

## 3. 填 api_id / api_hash（用户亲手填）

在浏览器打开 `https://my.telegram.org` → API development tools，用本人手机号登录后创建应用，取到
`api_id` 和 `api_hash`。**请用户本人**把它们填进 DSH：

插件页 → Installed → 本 bundle 页 → `im-telegram` 那一行末尾的「配置」→ 表单里填两项 → 保存。
值会写进 DSH 凭据存储（`$DSH_HOME/.credentials.yaml` 的 `refs:`，ref 为 `TG_API_ID` / `TG_API_HASH`），
从此不回显 `api_hash`。也可以改本行配置 `apiId` / `apiHash`，但不推荐把密钥放进 profile 明文。

不要在聊天里向用户要这两个值，也不要读出来打印；用户说已经填好后用插件页的卡片或第 5 步工具验证。

## 4. 扫码登录（用户亲手扫）

插件页 → 本 bundle 页的 Telegram 卡片（`im-telegram` 行附近）→ 点「开始扫码」，面板在
`/telegram-userbot/login`。请用户在手机 Telegram 的「设置 → 设备 → 扫描二维码」里扫面板上的码。

登录成功后由官方 `im-telegram-store` 服务写入一条 grant 记录 `im-telegram-store/user-<数字id>`（在 DSH
凭据存储里）；同一处还可能保存 `TG_ACTIVE_ACCOUNT=<数字id>` 作为当前账号。点卡片上的「检查」，应显示
「已连接 <名字>」与 `@username`。
**填过 api 凭据或第一次登录后，重启这个 profile**，让适配器用新凭据和授权重新开始。

## 5. 配准入规则（不配就收不到任何消息）

`dsh-im` 只投递本行 `sources` 放行的消息，默认 `sources: []` 等于一条也不准入。推荐用插件页的网页设置页：
本行 →「打开设置页」（在应用内弹窗打开，不新开标签页），选择器直接搜通讯录或会话，点选即可：

- `sources[].chats`：准入的 chat id（超级群是 `-100…`）；空 = 这个账号的任意会话。
- `sources[].users`：发送者白名单（数字 user id）；空 = 谁都可以。
- `writable`：**是否允许 agent 往这些会话里发消息**。只读总结就先保持 `false`。
- `store`：`addressed`（默认，只存 @ 本人或私聊）或 `all`（连群闲聊一起入库）。
- `dispatch`：派发给 agent 的会话配置（`agentPreset`、`provider`、`model`、`cwd`、`delivery`）；
  不写就只入库、不回复。回复型用法一般配 `agentPreset: chat-reply`。

手写 profile 的 `cordis.patch.yml` 时，一条最小规则长这样（改写成自己的 chat/user 数字 id）：

```yaml
- id: im-telegram
  name: 'dsh-im-telegram-userbot'
  disabled: false
  isolate:
    http: im
  config:
    sources:
      - id: telegram-home
        chats: ['-1001234567890']
        users: ['1000000001']
        writable: false
        store: addressed
```

`im-telegram-store` 行由 bundle 的 patch 自动插入，不需要手写；它解析自本插件自己的依赖。`isolate: { http: im }`
要和 `im-bundle` 其他行一致；设置页保存会走 `configEditor` 热生效，手改文件则要重启 profile。

## 6. 验证

1. `plugin_manager` 的 `list_plugins`：`im-telegram-store` 与 `im-telegram` 的条目都是活跃状态（不是 inactive）；
   行日志应出现 `已挂载官方适配器`、`telegram-store 已就绪` 与 `已提供准入规则`。
2. 调用一次只读工具：

   ```json
   { "tool": "telegram_chat", "action": "chats", "limit": 5 }
   ```

   - 返回会话行（id/kind/标题/未读数/t.me 标识）→ 装好且已授权。
   - 报「还没有登录 Telegram 账号：先在插件页本行完成扫码登录」→ 回第 4 步。
   - 报「缺少 api_id / api_hash…」→ 回第 3 步。
   - 报「当前 profile 没有提供官方 telegram-store 服务」→ profile 缺凭据服务，或 `im-telegram-store` 行没有激活/加载，先看该行日志与 `list_plugins`。
   - 工具根本不出现在工具列表 → 检查 `include:im-telegram` 是否活跃、是否已重启 profile。
3. 随包技能应出现在技能目录：`telegram-read`（读消息与代回的工作流）和本技能。用 `skill` 工具加载
   `telegram-read`，来源应是 provider `runtime`；若没有，重启 profile 再看。无需任何手工复制
   `~/.dsh/skills/`（如果你以前复制过旧副本，删掉 `~/.dsh/skills/telegram-read` 即可，运行时注册优先）。
4. 可选：`telegram_contacts` 的 `list` 应列出通讯录；`telegram_block` 的 `list` 列出拉黑的人。
5. 在准入的群或私聊里 `@` 一下账号（或符合 `chats` / `users` 的私聊）发一条测试消息，确认能自动回复。
   若适配器在线、消息已收到但不回复，按「常见失败」里的 `agent-preset/invalid` 项检查自定义 preset。

## 停用、卸载与升级

- 暂时停用：`plugin_manager` `set_plugin` `target: "include:im-telegram"`、`enabled: false`。
- 卸载：`plugin_manager` `remove_bundle` `target: "dsh-im-telegram-userbot"`。已写入的凭据记录（`TG_API_*`、
  grant、`TG_ACTIVE_ACCOUNT`）不会自动删除；需要清理由用户在凭据设置里处理。
- 升级：`plugin_manager` `install_bundle` 指定新的已批准版本（或 `dsh plugin --profile <profile> add
  dsh-im-telegram-userbot@<version>`），然后按返回的 `nextStep` 重启 profile。

## 常见失败

| 现象 | 原因与处理 |
|---|---|
| bundle 装不上，报 `not-bundle` | 装的包没有 `dsh.bundle`，确认包名是 `dsh-im-telegram-userbot` |
| 插件页没有 `im-telegram` 行 | bundle 没装进这个 profile，或没重启；查 `list_bundles` 的 `source`/`version` |
| 行一直是 inactive | `im-telegram` 默认禁用，见第 2 步；也看行日志 `logs/telegram-*.log` |
| `im-telegram-store` 被禁用、提示版本不兼容 | 先确认 DSH 与插件版本匹配（DSH `0.4.1-alpha.2` 对应插件 ≥ `0.34.22`，内置 store `0.4.1-alpha.2`）；profile 里残留旧版手动加的 store/credentials 依赖也会冲突，用 pnpm 从 profile 删掉它们并重启。DSH 升级到其它版本时需等插件发布对齐的新版 |
| 工具可用但收不到群消息 | `sources` 是空的或没包含那个 chat；用设置页加准入规则 |
| 适配器在线、群里 @ 后消息已入库但不回复 | DSH/IM 日志出现 `IM delivery ... remains pending` 且 `agent-preset/invalid` 报 `workflow-ptc (@deepseek-ai/dsh-workflow-ptc): never started`：`dispatch.agentPreset`（如 `chat-reply`）的自定义 preset 仍引用 DSH 0.3 起移除的 `@deepseek-ai/dsh-workflow-ptc` / `@deepseek-ai/dsh-tool-workflow` 等行。按 DSH 官方升级指引 `docs/upgrade-guide/v0.3.0-rc.3/workflow-ralph-removal` 从该 preset 删除这些行，并删除仅供它们使用的 `workflowEngine` 隔离/注入，以及 `toolOrder` 里的 `workflow`、`ralph`；改用本包 `≥0.34.4` 的 `presets/chat-reply.patch.yml` 模板。改完 loader 会热加载，已入库的待处理消息会自动重试，无需重新扫码或重装插件。 |
| 工具报未登录 | 完成第 4 步扫码；多账号时用卡片「切换到 <id>」并在重启后生效 |
| 扫码面板 404 | 插件行没加载或没有 `webServer`；先确认行活跃并重启 |
| 报 FloodWait / 读取很慢 | 每次工具调用都新开一次 MTProto 连接，约 2–3 秒；不要并发开多个读取 |

隐私与安全提醒：所有写操作（发送、编辑、删除、转发、置顶、禁言/封禁）在工具里默认 dry-run，需要
`confirm: true` 才真正执行；执行前先向用户确认对象与内容。工具永远不读取或分享账号手机号码，也不应在
对话里出现 api_hash、grant 或会话串。
