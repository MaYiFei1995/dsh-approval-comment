# dsh-approval-plugin

DSH（DeepSeek Harness）Web 审批增强插件：**无感替代内置审批窗口**，支持「拒绝并附言」，并在拒绝后**终止当前回合**、让模型**重新结合附言思考**。

- 纯 host + client 双半区插件，零第三方依赖、零构建步骤（纯 JS）。
- 不修改任何 `@deepseek-ai/dsh*` 核心包；核心升级不会覆盖本插件。
- 安装进 web profile 即生效（下次 `dsh web` 启动自动加载）。

## 解决的问题

默认审批流程有两个不符合真实工作场景的行为：

1. 点「拒绝」后，模型不会停下，而是继续下一轮思考、**猜测你拒绝的原因并换其他方案**。
2. 手动停止后，拒绝这件事**不进模型上下文**，下一次请求就"丢了上下文"。

本插件改为：

- 审批窗保持原样（警示条 + 工具名 + 允许一次/拒绝），并**新增一个附言输入框**。
- 点「拒绝」：
  - 若填写了附言 → 附言作为一条用户消息进入会话，当前回合被**终止**，模型在下一回合**重新结合附言思考**；
  - 若未填附言 → 当前回合被**终止**，模型停止并等待你的下一条指令（不再猜测、不再换方案）。
- 拒绝与附言都留在 transcript 中，手动停止后再发请求也不会丢上下文。

## 安装

### 方式一：GitHub Release（远程，推荐）

1. 在仓库 Releases 新建版本（如 tag `v0.1.0`），把 `npm pack` 产出的 `.tgz` 作为资产上传。
2. 目标设备执行：

```powershell
dsh plugin --profile web add https://github.com/<owner>/<repo>/releases/download/v0.1.0/dsh-approval-plugin-0.1.0.tgz
```

### 方式二：本地文件夹 / 拷贝

```powershell
# 本机（插件目录绝对路径）
dsh plugin --profile web add C:\path\to\dsh-approval-plugin

# 或相对路径（锚定到执行命令的目录）
dsh plugin --profile web add dsh-approval-plugin
```

### 方式三：git 源

```powershell
dsh plugin --profile web add git+https://github.com/<owner>/<repo>.git
```

> git 源会运行 prepare 脚本，pnpm 默认拦截；需按 pnpm 提示把包名加入 profile 的
> `pnpm-workspace.yaml` 的 `allowBuilds`。Release tarball 是预构建产物，无需此步。

安装后重启 `dsh web`（`Ctrl+C` 后重新 `dsh web`）即可生效。验证：

```powershell
dsh --profile web --dump-config   # 应能看到 approval-plugin 行
```

卸载：

```powershell
dsh plugin --profile web remove dsh-approval-plugin
```

## 工作原理

| 半区 | 文件 | 作用 |
|---|---|---|
| host | `lib/index.js` | `approval/request` 前置监听观察拒绝结果；`agent/pre-step` 守卫在拒绝后的续步返回 `{ kind: 'reject' }` 终止回合 |
| client | `lib/client.js` | 以 `conversation.composer` 链 `priority: 0` 顶替内置审批面板，新增附言框；拒绝时经 `conversation.send` 送达附言 |

时序（拒绝并附言）：

```
模型调用需越权的工具
  → 审批面板（本插件版）弹出，附言框可用
  → 用户填写原因并点「拒绝」
      a) 附言经 conversation.send 进入会话（排队为下一回合输入）
      b) 应答 rejected → 工具结果 = the user rejected tool "X"（核心文本，不可改）
  → agent/pre-step 守卫：检测到刚被拒绝 → 返回 { kind: 'reject' }，当前回合终止
  → 循环认领附言作为下一回合输入 → 模型重新结合附言思考
```

无附言的纯「拒绝」：守卫同样终止当前回合；模型停止并等待你的下一条指令。

`approval/policy = 'never'` 的自动拒绝（无人值守/CI）在应答链之前短路，**不受**停止守卫影响。

## 构建与分发

```powershell
npm run check   # 契约校验（host/client 半区、package.json、cordis.patch.yml 的挂载契约）
npm run build   # 别名：同 check（本插件纯 JS，无需转译）
npm pack        # 产出 dsh-approval-plugin-<version>.tgz（上传到 GitHub Release 即可）
```

> 仓库自带 GitHub Actions：`push` 时跑语法+契约校验并产出 tarball；推 `v*` tag 时自动把
> tarball 作为 Release 资产发布。

## 目录结构

```
├── lib/index.js          # host 插件（ESM，零依赖）
├── lib/client.js         # client 插件（__ModuleLoader__ bundle，零依赖）
├── cordis.patch.yml      # bundle 层：insert 挂载 host 半区
├── package.json          # dsh.bundle.patch + dsh.client 声明
├── scripts/check.mjs     # 契约校验脚本
├── .github/workflows/ci.yml
└── docs/DESIGN.md        # 设计文档
```

## 已知边界

- 审批面板以 `reason`（或"工具 X 请求越权执行"）为标题；内置面板额外显示的命令原文未复刻（需复用会话内部 helper，属于非必要）。
- 若目标设备无可用审批 UI（非 web 场景），应答链回退为 `unavailable`，行为与现状一致。
- 客户端半区改动后需浏览器硬刷新（非 dev 模式无热更新）。

## License

[MIT](./LICENSE)
