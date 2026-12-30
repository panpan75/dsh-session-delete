# dsh-session-delete-ui

为 DeepSeek Harness（DSH）Web 的会话菜单补上“永久删除会话”入口。

DSH 0.4.0-rc.2 的 Workspace 核心已经实现了 `workspaceRegistry.deleteSession()`，但内置的 Workspace 控制器没有把它暴露为 Remote，Web 会话菜单里也只有“归档”。本插件用一个 bundle 同时补齐 Host 端点和前端入口，删除会真正移除会话历史、子代理会话以及工作区/归档/置顶引用，而不是只做隐藏。

## 功能

- 在会话列表的右键 / “…” 菜单底部增加红色危险项 **删除会话**。
- 带确认弹窗，支持取消和 `Esc`；删除中禁用按钮；失败原因在弹窗内显示（中英文）。
- 调用 `workspaceRegistry.deleteSession()`，永久删除目标会话、其 `subagent` / `side` 后代以及磁盘上的历史记录，并清理 Workspace 引用、归档集合和置顶集合。
- 对仍处于 live 状态（正在运行或刚被打开）的会话，先释放其 Agent、关闭持久化写句柄再重试删除；被其他进程占用的会话仍然拒绝删除。
- 删除当前正在查看的会话成功后，界面会切换到该工作区的新会话。
- 普通 fork 出来的会话保留自己的历史，不会被连带删除；子代理会话只能随父会话一起删除。

## 安装

要求 DSH `0.4.0-rc.2` 或兼容的 `0.4.x`。

从 GitHub 安装（在装有 DSH 的环境中执行）：

```sh
dsh plugin --profile web add github:panpan75/dsh-session-delete
```

也可以在插件管理器的“添加插件”中选择本仓库的本地目录。安装后在插件列表确认 `session-delete` 行处于启用状态；若页面未显示新菜单，刷新一次 Web 页面。

## 使用方式

1. 在左侧会话列表中找到目标会话；
2. 右键会话，或点击会话行上的“…”按钮；
3. 选择底部 **删除会话**；
4. 在确认弹窗中点击 **永久删除**。

空白会话（还没有任何消息的“新会话”草稿）在 Web 界面中没有会话菜单，不能通过本入口删除；普通会话不受影响。

## 删除范围

删除会同时移除：

- 目标会话存储的历史记录；
- 由它派生的子代理会话和侧边会话；
- 它在工作区、归档集合和置顶集合中的引用。

删除不可撤销，没有回收站。

## 限制

- 只提供 Web 界面入口，不向 agent 暴露删除工具。
- 需要 `workspaceRegistry.deleteSession()` 与会话持久化后端的删除能力；SQLite 会话存储后端不支持删除，会明确提示。
- 释放 live Agent 依赖于本版本 `AgentLoop` 的 Cordis effect 标签（`agentLoop.lifecycle(<sessionId>)` / `agentLoop.scope(<sessionId>)`）。升级 DSH 后若内部结构变化，请先重新验证；如宿主已内置删除会话，可直接停用本插件。
- 删除后的投影缓存等派生数据由 DSH 自己的缓存策略处理，本插件不直接改动存储目录。

## 结构

- `index.js`：Host 插件。`TypertRemoteService` 子类，命名空间 `workspace`，方法 `deleteSession`；通过手动应用 `Remote('deleteSession')` 标记走 Gateway 的源码模式回退，并负责 live Agent 释放与错误码映射。
- `client.js`：浏览器模块。通过 `ctx.remote.$mount()` 挂载 `workspace/deleteSession` 描述符，注册会话上下文菜单、图标、确认弹窗和文案。
- `cordis.patch.yml`：插入 `session-delete` 插件行。
- `locale/`、`icon.svg`、`docs/`：插件管理器的展示元数据与说明页。

## 验证

- 在隔离的 DSH 实例中验证：活跃会话删除成功并从 Session 列表、磁盘和历史索引中消失；归档会话可删除；重复删除返回 `session/not-found`；非法请求返回 `gateway/bad-request`；`workspace.json` 不再引用已删会话。
- 在 DSH Web 中验证 Client Slots 已注册 `sessionDelete.trash` 图标与 `session-delete.confirm` 弹窗。

## License

MIT
