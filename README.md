# deeperseek-harness

面向 **DeepSeek Harness（DSH）** 的实用功能集合，重点强化模型的编码表现与编码全流程。它不是一整块不可拆的功能，而是一个**特性宿主**：每个能力独立成模块，新增功能只需新增特性和注册一行。

当前版本 `0.2.0`，首个特性是 **hashline 行锚点编辑**：模型读取文件时拿到每行的内容哈希锚点和整文件 `file_revision`，编辑时用锚点定位并携带 revision。只要被引用的锚点或整文件 revision 与当前内容不再匹配，就拒绝写入，而不是猜测该改哪一行。

## 当前特性

| 特性 | 状态 | 行为 |
|---|---|---|
| `hashline` | 默认启用 | 用流式、revision 保护的 hashline 版本替换 `read`、`edit`；启用时隐藏旧的 `apply_patch`。`write` 保持原有用途。支持 execution host 与单次沙箱提权参数。 |

## 安装

- 运行要求：DSH `0.3.0-rc.4`（`engines.dsh: ^0.3.0-rc.4`），Node.js 20+。Host-only bundle，无构建步骤、无第三方运行时依赖。
- 对 DSH 安装自带的 `@deepseek-ai/dsh-fs-exec-host` 与 `@deepseek-ai/dsh-sandbox` 声明了**可选的、精确锁定 `0.3.0-rc.4` 的 peerDependencies**；仅在使用 execution host 或沙箱提权时由 DSH 运行时解析，不单独打包。
- 可分发文件：[`dist/deeperseek-harness-0.2.0.tgz`](dist/deeperseek-harness-0.2.0.tgz)（由 `npm pack` 生成，解包后是完整 DSH bundle）；SHA-256 见同目录的 `.tgz.sha256` 文件。

在 DSH 中安装 tarball（本会话的 `desktop` profile 就是这样安装的）：

```powershell
# 插件管理器：install_bundle，target 为 tarball 的绝对路径
# 或标准 DSH CLI：
dsh plugin --profile desktop add "C:\path\to\deeperseek-harness-0.2.0.tgz"
```

安装成功后，Plugins（插件）页面会列出 bundle **Deeperseek Harness** 及插件行 `deeperseek-harness`，也可在页面开关或卸载。新会话自动生效；已有 Agent 在下一次模型步骤使用新的工具定义。

完整安装、更新、卸载与真实验证记录见 [docs/VERIFICATION.md](docs/VERIFICATION.md)。

## 使用 hashline

### 1. `read` 返回锚点与 `file_revision`

`read` 通过 `ctx.fs.streamText` **流式扫描**文件（或经 execution host 的 `streamText`），只保留返回窗口的显示内容，同时计算每行完整哈希、总行数和整文件 revision：

```text
<path>C:\work\src\demo.js</path>
<type>file</type>
<content>
1#4SK5|import fs from 'node:fs'
2#C9TE|const name = 'demo'
3#7K3M|console.log(name)

(End of file - total 3 lines)
file_revision: r1-REPLACED_BY_REAL_READ
</content>
```

- 锚点格式：`<行号>#<4 位 Crockford base32 哈希>`，哈希来自该行**完整**原文（不含换行符）的 SHA-256 前 20 位。
- `file_revision` 是整文件原文（UTF-16 码元精确参与 UTF-8 字节哈希）的 SHA-256 截断摘要，格式 `r1-` + 22 位 base64url（132 bit）；即使只改一个字符也会变化。分页读取同一个文件得到相同的 revision。
- 行号从 1 开始；重复内容的两行因行号不同仍是不同锚点。
- 超长行被截断显示时，锚点仍由完整行计算，不会错位。
- 返回文本仍使用 `<path>…</path> / <type>file</type> / <content>…</content>` 外壳和分页脚注；`file_revision:` 是紧跟在脚注后的最后一行。
- 流式结束后会再次 `stat` 并比较版本；文件在读取过程中被改写时会报错并提示重试，不返回混合快照。

### 2. `edit` 使用锚点和 `file_revision`

```json
{
  "file_path": "src/demo.js",
  "file_revision": "r1-REPLACED_BY_REAL_READ",
  "edits": [
    { "type": "replace", "start": "2#C9TE", "content": "const name = 'deeperseek-harness'" },
    { "type": "insert_after", "anchor": "3#7K3M", "content": "console.log('done')" },
    { "type": "append", "content": "// end" }
  ]
}
```

| `type` | 必填字段 | 含义 |
|---|---|---|
| `replace` | `start`、`content`；`end` 可选（默认 `start`） | 替换闭区间 `start..end` 的行；`content: ""` 表示删除这些行。 |
| `delete` | `start`；`end` 可选（默认 `start`） | 删除闭区间内的行。 |
| `insert_before` | `anchor`、`content` | 在该锚点行之前插入。 |
| `insert_after` | `anchor`、`content` | 在该锚点行之后插入。 |
| `append` | `content` | 追加到文件末尾；**空文件只能用 `append`**。 |

规则：

- 同一批 `edits` 的所有锚点都相对于**读取时**的文件；不是“改完上一条再取下一条”。
- `file_revision` 必须等于当前文件内容。**任何位置**（包括多行替换范围的内部）在读取后被改动，都会报 `stale file_revision ... re-read the file before editing`，不写入且不依赖只检查端点锚点。
- 替换/删除范围不能重叠；纯插入点不能落在其他替换/删除范围内部（范围起点和终点边界允许）。同一位置的多个插入按 `edits` 数组顺序生效。
- `content` 是行文本：`\r\n` 归一为 `\n`，忽略**一个**结尾换行；写回时保留原文件每行行尾、主导换行风格（LF/CRLF）以及文件“末尾是否有换行”的状态。
- 所有锚点与 revision 先校验，再一次计算、一次原子写回；任意一条失败，文件不变。
- 返回结果包含变更行的**新锚点**和**新的 `file_revision`**。若一次编辑改变了行数，后续行的旧锚点会因行号变化而失效，继续编辑前应重新 `read`；未变行号的后续编辑可用返回的新锚点 + 新 `file_revision` 直接进行。

### 大文件

- `read` 流式扫描任意大小的文本，仅保留输出窗口；输出仍受 `readLimit`、`readMaxLineLength`、`readMaxBytes` 限制。窗口内每行只保留显示上限所需的字符和增量行哈希，不会把整个文件读入内存。
- 远端 execution host 的 `streamText` 由其 DSH provider 实现；按 DSH 0.3.0-rc.4 文档，它可能一次返回完整文本，内存占用取决于 provider。
- `edit` 仍是原子整文件改写，因此需要整文件文本。默认上限 `editMaxFileBytes = 8388608`（8 MiB）；超过上限会在写盘前明确拒绝，可在配置中提高（代价是相应内存）。

### Execution host 与单次沙箱提权

- 当 DSH 将工具调用绑定到某个 execution host（`exec.host`）时，`read` / `edit` 通过 DSH 自带的 `ctx.execHosts` 与 `ExecHostFiles` 在该 host 上执行 resolve/stat/stream/read/write，并保持与本地相同的版本保护与结果格式。未安装 `ctx.execHosts`（或未注册目标 host）时返回明确错误，不会悄悄回退到本地文件。
- 当本地 `ctx.fs.sandboxMode` 存在（受限文件系统组合）时，`edit` 额外声明 `sandbox_permissions`（`workspace-write` / `danger-full-access`）与 `justification`。参数配对、审批、生效模式使用 DSH 自带的 `@deepseek-ai/dsh-sandbox` 规则；默认与 Session 当前沙箱策略一致，旧/新权限只在本次调用生效。
- 提权请求会走 DSH 审批通道；对 execution host 的请求会在提示与审计原因中写明该 host 与目录。被拒绝、取消或无法询问时不会执行写入。
- 被沙箱拒绝时返回 DSH 统一的 `[sandbox: file access denied under … mode]` 标记和可按原操作申请提权的提示。
- 没有受限文件系统时不会广告这些字段；直接传入会得到明确错误。

### 工具替换与旧工具

- 插件在每个 **Agent 自己的 scope** 注册 `read` 和 `edit`，覆盖继承的内置同名工具；不会和 Host 全局工具冲突。
- 启用 `hashline` 时通过 per-Agent 工具限制隐藏 `apply_patch`；`write` 仍然可用（新建或整文件覆盖）。
- 关闭插件或关闭 `hashline` 特性、卸载插件后，内置 `read` / `edit` / `apply_patch` 自动恢复。

## 配置

在 profile 的 `cordis.patch.yml` 覆盖 `deeperseek-harness` 行配置（注意：patch 会替换整份 `config`，按需写全）：

```yaml
- id: deeperseek-harness
  name: deeperseek-harness
  config:
    features:
      hashline:
        enabled: true
        readLimit: 2000            # 单次 read 返回的最大行数
        readMaxLineLength: 2000    # 单行显示上限（不影响完整行哈希）
        readMaxBytes: 51200        # 单次 read 输出字节上限
        maxEchoAnchors: 40         # edit 结果最多回显多少新锚点；0 表示不回显
        maxEdits: 100              # 单次 edit 最大操作数
        editMaxFileBytes: 8388608  # edit 原子整文件改写的最大字节数（默认 8 MiB）
        hideApplyPatch: true       # 隐藏旧的 apply_patch
```

未知特性 id、未知配置键、非法数值都会让插件在加载时给出明确错误，不会静默忽略拼写错误。

## 卸载与停用

- 插件管理器：移除 `deeperseek-harness`，或关闭 bundle / 该插件行。
- 只想临时关闭 hashline：把配置中的 `features.hashline.enabled` 设为 `false`。
- 标准 DSH CLI：`dsh plugin --profile desktop remove deeperseek-harness`。

## 扩展新功能

核心不写任何 `if (featureId === ...)`。新增一个特性只需要：

1. 在 `src/features/<id>/index.js` 导出一个 Feature（默认配置、校验、可选 `setup`、可选 `installAgent`）。
2. 在 [`src/features/index.js`](src/features/index.js) 的数组里追加它。
3. 为其补测试、文档，并运行 `npm test` 与 `npm run pack:check`。

模板见 [`examples/feature-template.js`](examples/feature-template.js)，完整契约、生命周期与注意事项见 [docs/EXTENDING.md](docs/EXTENDING.md)。特性的 `services` 会自动并入 bundle 的 `inject`；核心统一负责已有 Agent、后续 `agent/created`、Agent 销毁和插件卸载时的安装/释放。

## v0.1 已知限制的修复情况

| v0.1 限制 | v0.2 状态 |
|---|---|
| 多行替换只校验端点，内部行改动不会发现 | **已修复**：`file_revision` 校验整文件内容。 |
| `read` 把整个文件读入内存 | **已修复**：`read` 改为 `streamText` 流式扫描 + 增量哈希；窗口仍有界。 |
| 不支持 execution host | **已修复**：已接入 DSH `ExecHostFiles`；需要运行时提供 `@deepseek-ai/dsh-fs-exec-host`。 |
| 没有单次沙箱提权参数 | **已修复**：按 DSH 沙箱规则声明、校验并审批 `sandbox_permissions` / `justification`。 |

## 已知限制（0.2.0）

- `edit` 为原子整文件改写，仍受 `editMaxFileBytes` 限制；提高上限会相应占用内存。`read` 的流式并不等于 `edit` 可流式写入。
- `file_revision` 是整文件严格校验：任何其他写入（哪怕在无关位置）都会使旧 token 失效，需要重新 `read`；这是用更多重读换取多行范围内部的安全。
- Execution host 与沙箱 helper 依赖运行中 DSH 提供对应包与 API（当前针对 `0.3.0-rc.4`）；自定义部署缺少这些可选 peer 时，对应功能路径会报明确错误而不是静默降级。
- 当前验证环境没有配置真实远端 execution host provider，因此远端路径通过带 fake provider 的单元测试覆盖；本地 `read`/`edit` 与 DSH 沙箱 helper 的真实导入、真实错误已实机验证。
- 启用 hashline 时旧的 `apply_patch` 被隐藏；`write` 没有改为行锚点语义。未包含 LSP 诊断、格式化或其他编码流程特性。
- 尚未发布到 npm：当前通过可下载 tarball 或本地目录安装；`npm publish` 需要维护者自行完成。
- GUI 视觉渲染未通过截图验证（CUA 对当前 Electron 窗口报 `WINDOW_CHANGED`）；中英文 locale、SVG 图标和打包资源已做静态校验。

## 开发与验证

```powershell
npm test                           # 引擎、FeatureHost、DSH 适配层与包清单测试
npm run pack:check                 # 校验 manifest、资源与 npm pack 清单
npm pack --pack-destination dist   # 生成 dist/deeperseek-harness-0.2.0.tgz
```

本版本针对 DSH `0.3.0-rc.4` 的真实运行时制作；具体测试数量、命令和安装/验证证据见 [docs/VERIFICATION.md](docs/VERIFICATION.md)。

## 目录

```text
index.js                      Host 入口（bundle 根）
cordis.patch.yml              bundle 行声明
src/core/                     配置解析 + FeatureHost 生命周期
src/features/index.js         唯一特性注册点
src/features/hashline/        hashline 工具定义、完整性/沙箱/exec-host 接入与 per-Agent 安装
src/hashline/engine.js        无 DSH 依赖的锚点、流式窗口、revision、补丁纯函数
src/integrations/             DSH 随附可选包的惰性运行时桥
tests/                        node:test 测试
docs/                         扩展指南与验证记录
examples/feature-template.js  新特性模板
CLAUDE.md / AGENTS.md         仓库开发上下文
```

MIT License。
