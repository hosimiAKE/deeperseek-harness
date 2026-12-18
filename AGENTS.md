# CLAUDE.md

本文件是 `deeperseek-harness` 的项目上下文与开发约定。修改代码前先读完本文件；完成一批工作后同步更新“当前状态”和“验证记录”。

## 项目定位

- **是什么**：面向 DeepSeek Harness（DSH）的实用功能集合，重点强化模型的编码表现与编码全流程。
- **怎么扩展**：一切功能都按 `Feature` 独立注册，核心只负责配置、生命周期、按 Agent 挂载/卸载和工具作用域。新增功能不应修改已有功能的实现。
- **当前重点**：用 hashline 行锚点编辑替换 DSH 的单文件编辑流程，并以整文件 `file_revision`、流式读取、execution-host 与单次沙箱提权支撑完整编码工作流。
- **非目标**：不改 DSH 安装目录或 app.asar；不把上下文面板等无关能力塞进本插件；不绑定某一特定模型或供应商。

## 当前状态

- 版本：`0.3.0`
- 运行目标：DSH `0.3.0-rc.4`（运行中实测版本，`engines.dsh: ^0.3.0-rc.4`）
- 当前特性：`hashline`、`timeline-compact`；另有 Web Client 的「增强功能」设置页
- 入口：Host `index.js`、Web Client `client.js`；纯 ESM（客户端为页面模块加载器脚本），无构建步骤，无普通第三方运行时依赖。
- 包名：`deeperseek-harness`（与 bundle 名、patch 行 id 相同）
- 当前 live 安装：`desktop` profile 已从旧名切换为 `deeperseek-harness`（bundle、patch 行 id、已安装包名一致）。
- 可选 peerDependencies（精确锁定 `0.3.0-rc.4`，均由 DSH 安装自带、运行时解析）：`@deepseek-ai/dsh-fs-exec-host`、`@deepseek-ai/dsh-sandbox`。

## 架构与目录

```text
CLAUDE.md                 本文件（项目上下文）
AGENTS.md                 与 CLAUDE.md 同内容的代理入口
README.md / README.en.md  使用、安装、配置、扩展与限制
package.json              npm 清单、dsh.bundle 声明、exports、files、可选 peerDependencies
cordis.patch.yml          插件 bundle 的行声明
index.js                  Host 入口：读取配置、创建扩展宿主、派生 inject；可选注册设置 RPC
client.js                 Web Client 入口：在 DSH 设置注册「增强功能」页（settings.section + icon）
src/core/                 配置解析、FeatureHost、Agent 生命周期
src/features/            各功能模块，每个目录一个独立特性
  hashline/index.js       hashline 特性配置、per-Agent 安装、apply_patch 隐藏
  hashline/tools.js       read/edit 工具定义、revision 校验、exec-host 与提权接入
  timeline-compact/index.js  时间线记录触发官方 compactNow；空闲调度、合并/重入保护与清理
  timeline-compact/triggers.js  无 DSH 依赖的 Timeline 记录分类
src/hashline/engine.js    无 DSH 依赖：锚点、流式窗口、整文件 revision、补丁纯函数
src/integrations/         DSH 随附可选包的惰性运行时桥（dsh-runtime.js）
locale/                   插件管理页的本地化标题与说明
docs/                     扩展指南与验证记录
tests/                    node:test 单元/集成测试（不连接真实 DSH；runtime 用 fake 注入）
examples/                 Feature 模板
scripts/check-package.js  manifest/资源/npm pack 文件清单检查
src/core/settings.js        设置快照、内容 revision、提交归一化校验
src/core/settings-bridge.js owner-only Connection RPC（settings/get、settings/save）
tests/settings.test.js     设置快照/桥接/冲突/只读等单测
tests/timeline-compact.test.js  触发分类与安全调度单测
```

### 核心不变量

1. **作用域正确**：内置 `read` / `edit` 在 Host 全局层注册。替换它们必须在**每个 Agent 自己的 scope** 注册同名工具，不能在 Host 全局同名注册（会冲突）。已有 Agent 和后续 `agent/created` 都要安装；Agent 销毁或插件卸载时清理。工具注册用 `agentCtx.tools.register/restrict`，工具执行里的服务访问用**插件 `ctx`**（`api.ctx`）。
2. **只增强，不吞掉其他扩展**：不得修改 DSH 安装目录、app.asar 或 profile 包清单。安装/卸载/更新只能通过插件管理器或标准包管理入口。
3. **完整性优先**：`edit` 必须同时验证 `file_revision`（整文件内容 SHA-256 截断摘要）和每个被引用锚点。任何内容变化（包括多行替换范围内部）都要在写盘前拒绝；所有操作一次计算、一次原子写回；使用 `replaceIfVersion` 版本保护并遵守当前沙箱策略。
4. **流式读取**：`read` 用 `streamText` 扫描，只保留输出窗口；行哈希增量计算，整文件 revision 也由流内容增量计算。读取前后比较 stat 版本，读取过程中变更则重试。
5. **大文件保护**：`edit` 仍为原子整文件改写，受 `editMaxFileBytes` 上限（默认 8 MiB）保护，超出时在写盘前明确拒绝；不要假装 `edit` 是流式写。
6. **遵守 DSH 持久化约定**：读取/编辑成功后发 `fs/observed`；read 返回的结构化值/文本带 `fileRevision`/`file_revision`；不要写未知会话事件。
7. **工具呈现兼容**：`read` 返回 `LINE#HASH|content` 行 + `file_revision: r1-...`；`edit` 接收 `file_path` + `file_revision` + `edits[]`。`write` 保持整文件语义；启用 hashline 时按 Agent 隐藏旧 `apply_patch`。
8. **纯函数内核**：所有哈希、行切分、窗口、流式扫描、补丁应用、diff 元数据逻辑放 `src/hashline/engine.js`；不得依赖 DSH。
9. **可配置且报错明确**：新增可调值走 Feature 的 `defaultConfig` + `validateConfig`；未知 id/键/数值错误必须让加载失败，不静默忽略。
10. **按 Feature 扩展**：在 `src/features/` 新建模块并在 `src/features/index.js` 追加；核心不写特性分支。需要新 Host 服务的 Feature 把服务名放在 `services`，由入口合并进 `inject`。
11. **DSH 辅助包惰性加载**：需要 DSH 随附可选包时，声明精确版本的可选 peerDependency，只在对应代码路径通过 `src/integrations/dsh-runtime.js` 动态 `import()`。不要顶层静态导入，否则纯 Node 测试无法运行。测试注入 fake runtime；再用真实 DSH 验证导入/语义。
12. **压缩不得破坏时间线维护**：`timeline-compact` 只在 Agent 空闲的安全点调用该 Agent 所属预设的官方 `compaction.compactNow()`；不得在回合中途切表面，不得改会话日志或 `timeline` 投影。同一回合多次更新合并为一次待处理压缩，单 Agent 防重入，busy 有界重试，失败只记录警告；清理时 abort 并移除监听。
13. **设置页只走官方通道**：Client 用 `settings.section` 槽位；Host 用 Connection owner-only RPC 通道 `/deeperseek-harness` 和 `configEditor.edit()` 写回本插件行；不得直接改 profile 配置，不得对非 owner 开放，不得吞掉其他插件的配置。

## hashline 协议（0.2.0）

- 锚点：`<1-based line>#<4-char Crockford base32>`，哈希取该行原文（不含行尾）UTF-8 SHA-256 前 20 位。显示截断不影响锚点；重复行靠行号区分。
- `read` 输出：`<path>…</path>`、`<type>file</type>`、`<content>`、窗口行（`anchor|text`）、分页/EOF 脚注、最后一行 `file_revision: r1-<22 base64url>`、`</content>`。
- `file_revision`：全文件精确文本的 SHA-256 base64url 前 22 字符（132 bit），加 `r1-` 前缀。任何码元变化都应改变它；分页共享同一 revision。
- `edit` 参数：`file_path`、`file_revision`、`edits[]`（非空，最多 `maxEdits`）。可选 `sandbox_permissions`/`justification` 仅在 `ctx.fs.sandboxMode !== undefined` 时进入 schema。
- `edits[]` 类型：`replace`（`start`、`content`、可选 `end`；空串删除）、`delete`（`start`、可选 `end`）、`insert_before`/`insert_after`（`anchor`、非空 `content`）、`append`（非空 `content`，空文件唯一可用操作）。
- 同批锚点均相对读取时文件；删除区间不重叠；纯插入点不得严格位于删除/替换区间内部（边界允许，同点多个插入按列表顺序）。所有锚点和 revision 都验证通过才写；无变化批拒绝。
- `file_revision` 与当前文件不一致 → `stale file_revision` 错误，提示重读；revision 一致但锚点不匹配 → `stale ... anchor` 错误。不得模糊匹配。
- 写回保留原行 EOL、主导换行风格和文件末尾是否有换行；`content` 的 CRLF 归一、忽略一个末尾换行。
- 成功结果含变更行新锚点（受 `maxEchoAnchors` 限制）和**新 `file_revision`**。行数变化时提示后续旧锚点失效；未变行号可直接用新锚点+新 revision 继续。
- `read` 对空文件：0 行，只有脚注与 `file_revision`；只允许 `append`。
- `edit` 的上下文：本地 `ctx.fs` 或 `exec.host` 绑定时的 `ctx.get('execHosts')` + `ExecHostFiles`。远端策略用 `remoteSandboxPolicy(effectivePolicy, host.cwd, () => capabilities.cwd)` 映射到目标机目录。

## DSH 接入要点（0.3.0-rc.4 已验证/依据源码）

- 运行时版本由 `cordis_inspect Runtime.getVersion` 确认；安装版在 `app.asar`，用 DSH 自带 Electron（`ELECTRON_RUN_AS_NODE=1`）或文件工具读取其内部；不要用普通 Node/PowerShell/ripgrep 搜 ASAR。
- `ctx.tools.register(definition)` 在调用上下文 scope 生效；`agent.ctx.tools.register/restrict` 做 per-Agent 覆盖/继承屏蔽。`agent.ctx` 只有 scope 注册用途；访问 `fs`/`workingDirectory`/`emit`/`waterfall` 必须用拥有 inject 的插件 `ctx`，否则报 `cannot get property "workingDirectory" without inject`。
- 原始 ToolDefinition 需要 `name/description/parameters/execute/output: { schema, render, presentationMeta? }`；参数校验由 `execute` 自己完成。DSH 支持的 schema 子集：`type`/`oneOf`/`properties`/`required`/`additionalProperties`/`items`/`enum`/`const`/`description`/`title`/`default`/`examples`；不支持 `minItems`、`pattern`、`anyOf` 等。
- `ctx.fs.resolve/stat/readText/streamText/writeText`；`writeText` 的 expected 为 `{ kind: 'replaceIfVersion', version }`，返回含新 `version`/`before`/`after`。成功读/写后用 `ctx.emit('fs/observed', target, { kind: 'present', version }, exec)`。
- 受限组合：`ctx.fs.sandboxMode` 存在时必须把 `ctx.get('sandboxPolicy').resolve({ session: exec.agent.session })` 的策略传给写操作；`@deepseek-ai/dsh-sandbox` 提供 `validateEscalationArgs`、`approveEscalation`、`remoteSandboxPolicy`、`sandboxDenialMarker`、`escalationHintMarker`、`ESCALATION_TARGETS`；审批走 `ctx.get('approval')`。
- Execution host：优先用 `@deepseek-ai/dsh-fs-exec-host` 的 `new ExecHostFiles(ctx.execHosts).files(ctx.execHosts.handle(exec.host.id))`；`ExecHostFiles` 实现 resolve/stat/streamText/readText/writeText/processPath 等。`exec.host` 为 `{ id, cwd? }`；忽略/假装本地会写错文件，必须替代而不是降级。
- DSH 运行时解析器对 profile 安装的插件与 linked 目录（按 peerDependencies 名称）路由 DSH 随附包。`@deepseek-ai/dsh-fs-exec-host` 与 `@deepseek-ai/dsh-sandbox` 已作为可选 peer 精确声明。
- 安装/更新/验证用 `plugin_manager`：目录链接适合开发迭代，最终交付必须重新打包 tarball 并在 **tarball 安装**上复测。`application: applied` 与真实工具调用都成功才算通过。
- 本地 linked 目录开发时 HMR 可能按文件 mtime 增量重载：改动了多个模块后，如发现只重载了部分模块（例如报某个新导出不存在），更新相应源文件 mtime 并 `set_plugin(include:deeperseek-harness, enabled: true)` 重新组合；不要靠重启掩盖问题。最终以 tarball 重装为准。
- 插件管理器的 `include:deeperseek-harness` 行 id 由 patch 行 `deeperseek-harness` 派生；bundle 名单里名字为 `deeperseek-harness`。
- 时间线与会话日志：Timeline 把任务树/报告等写入 `plugin:timeline/*`（`ignorable`）记录，`timeline` projection 折叠全部日志而非 surface；因此压缩对 surface 的替换不会丢任务状态。`timeline:state` 的 systemPrompt 快照按回合 signal 缓存，回合内靠最新工具结果补充，所以增强特性只在回合结束后的空闲期压缩，不引入回合中途压缩。
- 压缩服务的归属：Desktop 将 `compaction-basic` 等隔离在各自 Agent preset 内，根上下文读不到；用 `ctx.get('agentPresets')?.serviceFor(agent, 'compaction')`（可见 `ctx.get('compaction')` 回退）。`compactNow(agent, signal)` 会经 `agent.runMaintenance` 同步占用空闲维护阶段；紧凑失败会抛 `ManualCompactionError`（`code: 'busy'` 等）。
- 设置页：Client 在 `ctx.slots.inject('settings.section', () => ctx.slots.register({ name:'settings.section', id, order, label, locale, inject }, Component))` 注册；DSH 0.3.0-rc.4 的槽位会传 `t` 与 `inject` 函数返回值。Host 经 `ctx.inject(['connection','webServer'], scope => scope.connection.rpc.handle(channel, handler))` 注册 owner-only RPC；`scopeKeys` 只有 `fiber`，服务要用 `scope.connection` 或其 `get`。保存用 `ctx.fiber.entry` + `ctx.get('configEditor').edit(entry, change)`，普通字段会重载插件，因此保存响应由旧实例返回新快照。
- 改 plugin 代码后，linked 目录的 Host HMR 不一定自动重载：验证新行为前 `plugin_manager set_plugin(include:deeperseek-harness, enabled: true)`；Client 端可能仍缓存旧 bundle（本轮实测编辑 client.js 后页面未拾取，必要时重新打开会话页/新会话验证）。最终以 tarball 重装为准。

## 新增一个特性的步骤

1. 建 `src/features/<id>/index.js`，导出 `id`、可选 `defaultConfig`/`defaultEnabled`/`validateConfig`/`services`/`setup(api)`/`installAgent(api)`；需要清理时返回清理函数。可选 `settings: { order, fields }` 元数据（字段类型 `integer`/`boolean`/`enum`，`integer` 可带 `min`/`max`）自动出现在「增强功能」页。
2. 在 `src/features/index.js` 的数组里追加。
3. 在 `tests/` 写纯函数测试 + 生命周期/集成测试（runtime 用 fake）；更新 README 与本文件“当前状态”/限制。
4. 运行 `npm test`、`npm run pack:check`，真实安装并用工具探针验证；最后记录验证证据。
5. 新事件/服务先经 `cordis_inspect` 查精确签名；不要把版本假设写成通用事实。

## 命令与验证

```powershell
$env:DSH_PROFILE                  # desktop
$env:DSH_PROFILE_DIR              # C:\Users\86139\.dsh\profiles\desktop
$env:DSH_INSTALL_DIR              # ...\app.asar\dsh\node_modules\@deepseek-ai\dsh
$env:DSH_NODE_EXECUTABLE          # DeepSeek Harness.exe

npm test                           # node:test；纯 Node 20 可跑；runtime 用 fake 注入
npm run pack:check                 # manifest/locale/icon/patch/文档/实际 npm pack 清单
npm pack --pack-destination dist   # 生成 dist/deeperseek-harness-0.3.0.tgz
```

- 真实会话验证至少覆盖：安装生效；read 返回锚点+`file_revision`；edit 正常/过期 revision/过期锚点/new revision；流式大文件；apply_patch 隐藏、write 可用；禁用/重启用恢复；新 Agent 生效；tarball 重装复测。v0.3.0 额外覆盖：设置页可见/可读/可保存；timeline-compact 在时间线更新后于空闲点触发官方压缩，压缩后 timeline 投影与任务树仍完整，后续时间线更新再次触发压缩。
- 文档只写已实现且验证过的行为；未实机验证的限制（如当前环境没有真实远端 exec host provider、审批弹窗需要用户交互）必须明确标注为环境限制并说明已由单元测试覆盖什么。

## 验证记录

- 2026-12-18（v0.1.0）：完成首个 hashline 版本，41 项测试通过，真实 DSH 会话验证读/编辑/过期锚点/禁用恢复/新 subagent；记录见 `docs/VERIFICATION.md`。
- 2026-12-18（v0.2.0 加固）：实现整文件 `file_revision`、流式 read、`editMaxFileBytes`、execution host 接入、单次沙箱提权；测试增加到 54 项（fake runtime 覆盖 exec host/提权/拒绝/策略映射）；当前 live DSH 已实测 read/revision、过期 revision 拒绝、真实 `@deepseek-ai/dsh-sandbox` 导入与校验、提权 no-op 成功。最终 tarball 安装与证据回填以 `docs/VERIFICATION.md` 为准。
- 2026-12-18（更名复验）：项目更名为 `deeperseek-harness`；54 项测试与 `pack:check` 通过，新 tarball 已安装并复测 hashline `read`/`edit`、过期 revision 拒绝及 `write` 整文件写入；详见 `docs/VERIFICATION.md`。
- 2026-12-18（v0.3.0 增强功能）：新增 `timeline-compact` 与「增强功能」设置页；75 项测试与 `pack:check` 通过。真实 DSH 0.3.0-rc.4 / desktop 的设置页读取、`cooldownSeconds` 0→1 保存并写回 profile、恢复 0 再保存均成功（重载后 hashline 仍可用）。真实会话在 turn 2 与 turn 3 结束后均于 25ms/15ms 内出现 `turn:null` 的官方 `compactNow` 压缩，分别约 40.9s/29.6s 后结束；压缩后时间线的 7 项任务、进度与 3 份报告保持完整且可继续更新，证明回合内合并、空闲触发与重载后可重复触发。最终 tarball 重装复验与哈希见 `docs/VERIFICATION.md`。
