# 设计文档：dsh-approval-plugin

## 1. 目标与形态

修复 DSH Web 审批的两个缺陷：

1. 点「拒绝」后模型继续猜测、换方案（应停止等待）；
2. 拒绝不可附言，且手动停止后拒绝不进模型上下文（应可附言、可持久）。

形态：独立 dsh bundle 插件（host + client 双半区），装进 `$DSH_HOME/profiles/web`，核心升级不覆盖，可经 GitHub Release / 文件夹 / git 分发。

## 2. 架构总览

```
                    ┌──────────────────────────── host ────────────────────────────┐
审批请求 ──► approval/request 前置监听(prepend) ──next()──► 内置 web 应答器(展示审批UI)
                  ▲  观察 outcome，rejected/cancelled 时记录 agent.id               │
                  └──────────────────────────────────────────────────────────────┘
                    工具结果 = "the user rejected tool X"  →  loop 提议续步
                    ┌──────────────────────────────────────────────────────────────┐
agent/pre-step 守卫：该 agent 刚被拒绝 → 返回 { kind: 'reject' } → 当前回合终止      │
  - 附言已排队(nextTurn) → 循环认领附言 → 新回合：模型重新结合附言思考               │
  - 无附言 → 模型停止，等待用户下一条指令                                          │
                    └──────────────────────────────────────────────────────────────┘

                    ┌────────────────────────── client ────────────────────────────┐
conversation.composer 链 priority:0（内置面板 priority:1）→ 本插件面板胜出          │
  UI：警示条 + 工具名 + 附言文本框 + [拒绝][允许一次]                              │
  拒绝时：conversation.send(附言) 排队 → respond({outcome:'rejected'})             │
                    └──────────────────────────────────────────────────────────────┘
```

## 3. 关键契约（均已在本机核对源码）

| 契约 | 来源 |
|---|---|
| 审批结果词汇封闭：`allowed-once / rejected / cancelled / unavailable`；客户端应答 payload 仅 `{sessionId, approvalId, outcome}` | `dsh-user-approval`、`dsh-host-apiproxy/approvals` |
| 拒绝映射为工具结果文本 `the user rejected tool "<name>"`，且 `approval/asked`/`decided` 仅写审计日志不进模型上下文 | `dsh-tools` `serviceAsk` |
| `approval/request` 为 waterfall，`prepend: true` 可先于内置 web 应答器注册 | cordis `ctx.on`、`dsh-host-apiproxy` |
| `approval/policy='never'` 在应答链前短路返回 `rejected`（不受本插件影响） | `dsh-user-approval` `decide()` |
| `agent/pre-step` payload 携带 `{agent, messages, turn, step, signal}`；决策 `{kind:'reject'} / {kind:'enter', messages}` | `dsh-agent/runtime-types` |
| `agent` 有 `inbox`（`nextTurn`/`nextStep`、`hasPending`、`append/prepend`）与 `session.events` | `dsh-agent/inbox` |
| client 半区：`dsh.client{platform:'web', inject:[...]}` + `exports["./client"]`，bundle 以 `window.__ModuleLoader__.load({id, factory})` 注册，factory 返回 `{apply, inject}` | `dsh-client-modules`（node+browser） |
| `conversation.composer` 链按 priority 取首个 select 匹配者；内置 `ApprovalPanel` priority 1 | `dsh-client-web-react` `renderOutletContent`、`dsh-client-ui-conversation` |
| 客户端经 `sessions.binding(id).session.prompt(content, 'steer'|'queue')` 发送用户消息 | `dsh-client-runtime` `session.d.ts` |

## 4. host 半区（lib/index.js）

- `ctx.on('approval/request', handler, {prepend:true})`：`await next()` 委托内置应答器，观察 outcome，`rejected`/`cancelled` 时把 `req.agent.id` 记入 `Set`。
- `ctx.on('agent/pre-step', handler)`：`await next()` 后若 `decision.kind === 'enter'` 且该 agent 在拒绝集内 → 清除标记；若本步 `payload.messages` 已含 role=`user` 的消息（附言以 steer 送达）则放行，否则返回 `{kind:'reject'}` 终止回合。
- 附言以 `session.prompt(…, 'steer')` 注入 next-step，会被 claim 进下一步的 `payload.messages` → 守卫放行，模型据附言调整并自动继续；纯拒绝无附言 → 守卫终止。

## 5. client 半区（lib/client.js）

- `select({interactions}) = interactions.find(i => i.kind === 'approval')`。
- `ctx.slots.register({name:'conversation.composer', select, priority:0}, Panel)` 顶替内置面板。
- 面板：警示条 + 工具名/`reason` + 附言 textarea + [拒绝][允许一次]。
- 允许/拒绝统一走 `submit(outcome)`：附言非空则先 `sessions.binding(sessionId).session.prompt([{type:'text',text}], 'steer')`（失败回退 `'queue'`），再 `pending.respond({ok:true, value:{sessionId, approvalId, outcome}})`；送达失败仍应答（决策不丢）。
- `inject: ['slots','sessions']`；`dsh.client.inject: ['@deepseek-ai/dsh-client-ui-conversation']` 保证 conversation 先 apply（slot 已声明）。

## 6. 分发

- 文件：`dsh plugin --profile web add <目录>`（pnpm link，`anchorPathSpec` 锚定相对路径）。
- GitHub Release：`npm pack` 出 `.tgz` 作为资产，`dsh plugin --profile web add <asset-url>`（pnpm 按 `.tgz` 识别 URL tarball，预构建无 prepare 脚本、无需 allowBuilds）。
- git：`dsh plugin --profile web add git+https://...`（需 allowBuilds）。
- `reconcilePlugins` 按安装后 package.json 的 `dsh.bundle.patch` 识别 bundle，与来源无关。

## 7. 验证清单

1. 拒绝（无附言）→ 当前回合终止，模型不再调用工具、不猜测。
2. 拒绝并附言 → 附言经 steer 注入当前回合，模型据附言调整并**自动继续**（不停止）。
3. 允许并附言 → 附言一并生效，模型在下一步据附言调整并继续。
4. 拒绝/附言后手动停止 → 新请求模型仍记得（transcript 持久）。
5. 允许一次 / 纯拒绝 / 取消不回归；`policy='never'` 不触发守卫。
6. 核心升级后插件仍工作；`dsh plugin` 装/卸干净。
7. GitHub Release 远程安装到第二台设备后功能一致。
