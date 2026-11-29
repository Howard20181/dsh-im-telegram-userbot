# daemon 还是内置 MTProto：与官方连接器形态的对比

> 状态：已实现。默认 	ransport: gramjs，	ransport: daemon 保留为可选实现。验证记录见文末。

本文记录「能不能照 Telegram Web 那样，用纯 JS 的 MTProto 代替 Python daemon」的结论与证据。

## 1. 官方两条路线

### 1.1 官方 IM 适配器：进程内纯 JS

`@deepseek-ai/dsh-im` 是宿主，平台适配器是 Satori 插件，和宿主同进程：

| 适配器 | 传输 | 登录 |
|---|---|---|
| `@deepseek-ai/cordis-plugin-im-adapter-lark` | 飞书 HTTP + 长连接 | 应用凭据（appId/appSecret） |
| `@deepseek-ai/cordis-plugin-im-adapter-qq` | QQ WebSocket 网关 + REST | 应用凭据（appId/secret） |

它们直接 `extends Adapter`（`vendor/im/adapter-qq/src/bot.ts:67`），没有第二个进程、没有 IPC。
**共同点：DSH 自己完成平台协议，进程就是宿主进程。**

### 1.2 官方连接器（企微/钉钉/腾讯会议/腾讯文档）：CLI 包装

这类产品没有公开的轻量协议实现，官方做法是**把厂商 CLI 注册成一个账号**，DSH 不实现协议：

```ts
ctx.cliAccounts.register({ name, packageName, cli: { program, executable }, operations, copy, present, ... })
```

（`packages/connector/wecom/src/index.ts:50`）

`@deepseek-ai/dsh-cli-account` 负责三件事（`packages/connector/cli-account/src/index.ts:42`）：

1. 把 CLI 的绝对路径写进模型的运行时上下文，让模型知道该调用哪个程序；
2. 把账号状态渲染到**插件页**（`ctx.connectorAccounts`，`ui-connector-account` 提供页面）；
3. 串行执行插件的账号操作——登录/授权交给 CLI：企微的 `auth init` 打印一个二维码链接，
   页面把它作为「授权页」打开（`packages/connector/wecom/src/account.ts:37-49`）。

**共同点：凭据与登录属于 CLI，DSH 只做 UI 与「跑命令」；同样没有 DSH 管理的常驻子进程。**

### 1.3 我们现在的形态是第三种

`Node 适配器（宿主内） + Python daemon（常驻子进程，HTTP 桥）`。官方没有这种先例，代价在
desktop 集成里都出现了：包目录被 daemon 当工作目录导致 `EPERM`、热更新时的单实例竞态、
需要空闲退出兜底。

## 2. 纯 JS MTProto 可行性（已实测）

Telegram Web 用的是自家 WASM MTProto，npm 上可用的等价物是 **gramjs**（包名 `telegram`）。

- 版本：`telegram@2.26.22`，2026-07 仍有发版；`@mtproto/core` 自 2023-07 停更，不可用。
- 会话迁移：gramjs 的 `StringSession` 解码器**能识别 Telethon 的 352 字节布局**
  （`sessions/StringSession.js` 里分支注释 `// Telethon session`），因此可以把现有 Telethon
  SQLite 会话迁移过来，不必重新登录。

实测脚本 `.spike/import.mjs`：

```
node:sqlite 读出 { dcId: 5, address: '91.108.56.192', port: 443, keyBytes: 256 }
编码成 StringSession（369 字符）→ gramjs 连接
AUTHORIZED id=1000000001 username=demo_user name=DemoUser
```

即：**同一份 auth_key，纯 JS 客户端能直接用**，全程没有 Python。

## 3. 两种实现对比

| | Python daemon（现状） | 内置 gramjs |
|---|---|---|
| 进程 | 2（宿主 + daemon） | 1 |
| 运行时依赖 | Python 3.11+、venv、telethon、aiohttp | 一个 npm 依赖 |
| 会话 | Telethon SQLite（现有文件可直接用） | StringSession（可从现有会话一次性导出，已验证） |
| 登录 | daemon 本地授权页 + 插件页卡片 | 同样可在宿主内实现（gramjs `signIn`，代码/2FA） |
| 协议覆盖 | Telethon 完整（历史、话题、大文件流式） | gramjs 覆盖主要路径，细节需逐个验证 |
| 故障隔离 | daemon 崩溃不影响宿主 | 长连接状态与宿主生命周期绑死 |
| 生命周期 | 单实例锁、空闲退出、HTTP 鉴权 | 随插件 mount/unmount 自然建立与释放 |
| 部署 | 打包时要处理 Python 环境与目录锁 | 纯 npm 包，热更新干净 |
| 与官方形态 | 无先例 | 与官方 IM 适配器一致（进程内 Bot） |

## 4. 建议的迁移路径

1. 保留现有 daemon 实现，抽出传输层接口：`connect/events/send/delete/history/members/media`。
2. 新增 `transport: 'gramjs'`：用 gramjs 实现同一接口，`decode.js` 的输入改为 gramjs 消息对象，
   `sendPayload/upload/deletePart` 直接调用 gramjs。
3. 用现有会话导出 StringSession 跑真机冒烟（文字/图片/引用/删除/历史），与 daemon 版行为对齐。
4. 行为对齐后删除 `daemon/`、`src/daemon.js`、HTTP 协议与单实例锁，插件页卡片与登录流程复用。

风险点（迁移时要先验证）：论坛话题的 `reply_to` 语义、长消息分片的 HTML 解析回退、大文件流式上传、
断线重连后的事件补洞（gramjs 没有 Telethon 的 `catch_up`）。

## 5. 实施结果

- 新增 `src/transport/`（`gramjs` / `daemon` 两个实现 + 选择器），适配器只依赖这层接口。
- 会话迁移 `scripts/import-session.mjs`（Telethon SQLite → StringSession）与登录 `scripts/login.mjs`。
- 单测 38 项通过（decode / mode / transport / 账号卡片）；真机冒烟（文字、图片、引用回复、删除）通过。
- desktop profile 实测：插件页账号卡片出现、群内 @ 触发入库与回复，进程里没有 Python daemon。
- 已知遗留：热更新会短暂挂载两个实例（两份 MTProto 连接），入库按消息键去重，不影响结果。
