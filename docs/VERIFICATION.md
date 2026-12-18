# 验证记录

本文件记录实际执行过的验证；未执行或无法执行的项目会明确标注。日期为本地日期（Asia/Shanghai）。

## 2026-12-18 · v0.3.0 增强功能：时间线压缩与「增强功能」设置页（当前版本）

### 环境与实现依据

- 运行中 DSH：`0.3.0-rc.4`；profile：`desktop`；插件版本：`0.3.0`（包名、bundle、patch 行 id 均为 `deeperseek-harness`）。
- 对照 DSH 安装版 `compaction-basic` 源码：阈值/溢出自动压缩在开放回合的 `agent/pre-step`（`compactIfNeeded(agent, 'pressure', signal)`）或 `agent/request-error` 的 `context-overflow` 恢复路径发生；`compaction.compactNow()` 经 `agent.runMaintenance` 运行，日志中的压缩事件 `turn` 为 `null`。本特性据此只在 Agent 回到空闲后调用官方 `compactNow()`，不写日志、不改 `timeline` 投影。

### 自动化检查

- `npm test`：**75/75 通过**（Node v20.14.0，`node:test`）。新增 `tests/timeline-compact.test.js` 覆盖触发分类、回合中只记 pending、空闲触发、合并/防重入、busy 重试、cooldown、abort 与监听清理；新增 `tests/settings.test.js` 覆盖快照/内容 revision、提交校验、owner-only RPC、`deeperseek/conflict`、只读与非法值。包清单测试已更新到 0.3.0。
- `npm run pack:check`：通过。补记本记录前的 0.3.0 tarball 为 26 个文件、63499 字节，SHA-256 `517a3686b488fb2fa7bdf924484d9be59ac5f06716e8ec52036e33618c038f2c`；该 tarball 已安装到 `desktop` profile，结果为 `application: applied`、`warnings: []`、`version: 0.3.0`。本记录补写后又以相同源码快照重新打包并重装，最终大小与 SHA-256 以 `dist/deeperseek-harness-0.3.0.tgz.sha256` 为准。

### 真实设置页读取、保存与恢复

- 经 CUA 打开真实 DSH 窗口的 **设置 → 增强功能**。可访问性树确认页面完整显示两个特性卡片：hashline 的 `readLimit=2000`、`readMaxLineLength=2000`、`readMaxBytes=51200`、`maxEchoAnchors=40`、`maxEdits=100`、`editMaxFileBytes=8388608`、`hideApplyPatch` 开启；timeline-compact 的 `triggerOn` 为“仅任务树更新（推荐）”、`cooldownSeconds=0`。初始“保存更改/放弃更改”均禁用，说明 GET 经真实 Connection RPC 返回并由页面渲染。
- **保存 #1**：在真实页面把 `cooldownSeconds` 从 0 改为 1，按钮变为可用；点击“保存更改”后页面显示“已保存，设置已生效。”且按钮重新禁用。`C:\Users\86139\.dsh\profiles\desktop\cordis.patch.yml` 中本插件行的 `features.timeline-compact.cooldownSeconds` 随即变为 `1`，其余规范化配置和 hashline 配置保留。这确认保存走真实 owner-only RPC → `configEditor.edit()` → 本插件行持久化，而非直接改 profile。
- **保存 #2（恢复默认）**：在同一页面把 `cooldownSeconds` 改回 0，再次点击保存并看到“已保存，设置已生效。”；profile 中该值回到 `0`，页面控件同步为 0，保存按钮再次禁用。两次保存都触发插件重载；之后本轮继续通过 hashline `read`/`edit` 正常读写项目文件，确认重载后工具仍可用。
- 真实 UI 仅修改并保存了 `cooldownSeconds`（0 → 1 → 0），未逐项在真实界面操作其余开关/字段；这些字段的读取已在页面核对。并发冲突（`deeperseek/conflict`）、只读、非法提交值、非 owner 拒绝只有单元测试覆盖，未在真实 UI 中制造。CUA 截图在本环境仍不可用（`WINDOW_CHANGED`），页面可见性与控件值通过真实窗口的可访问性树核实，未做像素级视觉比对。

### 真实时间线更新触发的空闲压缩

验证会话为 `session-46108add-62ba-424e-ac19-bcd91c4ccb5d`；直接读取其 `session.v4.jsonl.zstd` 日志核对事件序列。触发范围使用默认的 `task-updates`（任务树更新），`cooldownSeconds=0`。

1. **首次触发（turn 2 内多次更新合并为一次）**：turn 2 中依次有时间线更新 `plugin:timeline/tree` seq 242、252、694、2405，以及 `plugin:timeline/request`/`report` seq 834/842、1653/1661、2401/2402，但回合内没有任何 `compaction/start`。`turn/end`（turn 2）为 seq 2418、16:40:44.401；仅 25ms 后 `compaction/start` seq 2419、16:40:44.426，`compactionId=f0689905-0e93-4142-b91e-dbd825bc838d`、`turn:null`。随后 `compaction/summary` seq 2421、16:41:25.325，`compaction/end` seq 2423、16:41:25.335，下一轮 `turn/start`（turn 3）seq 2424、16:41:25.344。压缩约 40.9 秒，完全发生在 turn 2 结束之后、turn 3 开始之前。之后真实 `timeline_read` 仍返回完整 7 项任务（状态、进度、备注保留）和全部 3 份时间线报告，`progress` 为 `0.35294117647058826`；随后 `timeline_tasks` 更新成功，证明时间线仍可维护。
2. **第二次触发（设置重载后再次更新）**：设置保存/恢复完成且本轮再次调用 `timeline_tasks` 写入 `plugin:timeline/tree` seq 2688 后，`turn/end`（turn 3）为 seq 2695、16:46:50.155；仅 15ms 后 `compaction/start` seq 2696、16:46:50.170，`compactionId=d8b29a2e-eb6c-4f09-ac60-df0e9a174bd5`、`turn:null`。`compaction/summary` seq 2698、16:47:19.761，`compaction/end` seq 2700、16:47:19.774，下一轮 `turn/start`（turn 4）seq 2701、16:47:19.821。压缩约 29.6 秒。之后再次 `timeline_read`：7 项任务、`progress` 为 `0.5882352941176471`、3 份报告均完整存在。
3. **归因**：两次压缩都紧跟在各自 `turn/end` 之后且在下一 `turn/start` 之前，日志标记 `turn:null`；这正是空闲维护 `compactNow()` 的形态，不是需要开放回合的 DSH 自动阈值/溢出压缩。第一次由同一回合多次更新只产生一次压缩，第二次由重载后的新更新再次产生压缩，证明合并与可重复触发均在实际运行中成立。

### 最终 tarball 复验

本节补写后重新运行 `npm test` 与 `npm run pack:check`，再以最终源码快照 `npm pack --pack-destination dist` 并更新同名 `.tgz.sha256`；随后对最终 tarball 再执行 `remove_bundle` → `install_bundle` 并从真实设置页确认读取。最终包大小、SHA-256 与安装结果以交付时的 tarball、sidecar 及本轮最终汇报为准。

## 2026-12-18 · 更名 deeperseek-harness 与 tarball 复验（v0.2.0）

### 更名与自动化检查

- 包名、`cordis.patch.yml` 行 id 与加载名、Host 导出 `name`、locale 显示名、日志前缀、图标内部 id、许可证与文档统一更名 `deeperseek-harness`；旧版 dist 产物移除。
- `npm test`：**54/54 通过**（Node 20，`node:test`）。
- `npm run pack:check`：通过（首次更名构建的 `npm pack --dry-run`：21 个文件、43246 字节）。
- 首次更名构建：`dist/deeperseek-harness-0.2.0.tgz`，21 个文件、43246 字节，SHA-256 `d14213026d9d97ae9a625be10989fbf65dd4916d01915081b9ff79de1bc1ec30`；该轮安装复验见下。

### 真实 DSH 安装与工具状态

- `plugin_manager remove_bundle(target="dsh-coder-kit")`：`changed: true`、`application: applied`、`warnings: []`。
- `plugin_manager install_bundle(target="C:\Users\86139\Desktop\deeperseek-harness\dist\deeperseek-harness-0.2.0.tgz")`：`stage: "enable"`、`enabled: true`、`changed: true`、`application: applied`、`warnings: []`、`bundle: "deeperseek-harness"`、`version: "0.2.0"`。
- profile `package.json` 的依赖现为 `"deeperseek-harness": "file:C:/Users/86139/Desktop/deeperseek-harness/dist/deeperseek-harness-0.2.0.tgz"`，bundles 列表为 `deeperseek-harness`；profile 的已安装副本 package.json 与入口 `index.js` 也显示新名称。
- 重装后 `cordis_inspect` 的 `Config.listConfigs(entry="include:deeperseek-harness")` 显示 `name` 与 `packageDir` 指向新包；`Tool.listTools` 返回 61 个工具：
  - `read`：hashline 描述；参数含 `file_path`、`offset`、`limit`，返回 `LINE#HASH|content` 与 `file_revision`。
  - `edit`：hashline 描述；必填 `file_path`、`file_revision`、`edits`，支持 replace/delete/insert/append 的锚点批处理。
  - `write`：仍是 “Create or fully replace a UTF-8 text file.”；必填 `file_path`、`content`，无锚点或 `file_revision`。
  - `apply_patch` 不在工具列表；`glob`、`grep`、`read_image` 仍为普通搜索/读取 schema。

### 重装后的真实工具调用

- `read fixtures/hashline-smoke.txt`：返回 13 个锚点与 `file_revision: r1-j2pGRwFqyTsmunwM_0vSA8`。
- 带该 revision 的 `edit` 追加 `renamed-deeperseek-harness-verified` 成功：返回新锚点 `14#07BH` 与 `file_revision: r1-6qVh-6REblPd0cXfzJ75aa`。
- 再用旧 revision `r1-j2pGRwFqyTsmunwM_0vSA8` 调用 `edit`，被拒绝：`stale file_revision ... current file_revision: r1-6qVh-6REblPd0cXfzJ75aa`；复读仍为 14 行。
- 用 `write` 整文件覆盖 `fixtures/write-smoke.txt` 成功；随后 `read` 返回 `1#ZJE8|write remains whole-file, not hashline`、`2#8W9X|verified after rename`，`file_revision: r1-7zGD73esvLWzLsqxvfqnxh`。这确认 `write` 可用，但不是 hashline 的行锚点/revision 协议。
- 因本节是在首次打包并重装后补记的，写入本记录后又以最终源码快照重新生成 tarball 并复装；最终包大小与 SHA-256 以 `dist/deeperseek-harness-0.2.0.tgz.sha256` 为准（校验文件不进包，避免自引用改变哈希）。复装返回 `application: applied`、`warnings: []`，并再次核对 `Tool.listTools` 的 `read`/`edit`/`write` schema 与上述状态一致。

## 2026-12-18 · v0.2.0 工程加固（重命名前记录）

### 环境与依据

- 运行中 DSH：`0.3.0-rc.4`（`cordis_inspect Runtime.getVersion`）。
- Profile：`desktop`（`DSH_PROFILE_DIR=C:\Users\86139\.dsh\profiles\desktop`）。
- API 依据：运行中安装的 `@deepseek-ai/dsh-tool-fs`、`@deepseek-ai/dsh-tools`、`@deepseek-ai/dsh-sandbox`、`@deepseek-ai/dsh-fs-exec-host`、`@deepseek-ai/dsh-exec-host`、`@deepseek-ai/dsh-app-boot` 源码/README；运行中 `cordis_inspect` 查询了 `Runtime.getVersion`、`execHosts`、`toolExecHosts` 服务合同。

### 自动化测试

- `npm test`：**54/54 通过**（Node 20，`node:test`；DSH 运行时助手用 fake runtime 注入，不连接真实 DSH）。
  - 流式 read：`scanHashlineChunks` 在任意 chunk 边界（含 CRLF 跨 chunk、末尾 CR、空文件、空行、超长行截断、字节上限、分页）下与同步窗口一致；整文件 `fileRevision` 与实际全文哈希一致。
  - revision 完整性：只改多行替换范围内部行、但起止锚点仍匹配时，`stale file_revision` 在写入前拒绝；缺失 revision 是 invalid arguments；文件读取过程中变化会报 `HL_CHANGED_DURING_READ`。
  - 大文件：5000 行流式分页读取仅通过 `streamText`；`editMaxFileBytes` 超限在写入前拒绝（`readTextCalls === 0`、`writes === 0`）。
  - execution host：`exec.host` 选择 `ExecHostFiles.files(handle)`，读写落在远端 root，不触碰本地 `ctx.fs`；`remoteSandboxPolicy` 映射 workspaceRoot 到远端目录；缺失 `ctx.execHosts` 明确报错；ExecHostFiles 按 registry 缓存。
  - 沙箱提权：字段仅在 `ctx.fs.sandboxMode` 存在时广告；参数配对校验、`allowed-once` 批准、拒绝不写入、同模式无需审批、请求与审批内容（含远端 host 名和目录）、沙箱拒绝标记与提示、非受限组合直接拒绝。
  - 其他：per-Agent 替换/`apply_patch` 隐藏/回收、配置校验、FeatureHost 生命周期、包 manifest/可选 peerDependencies/locale/icon/docs、实际 `npm pack --dry-run` 清单。
- `npm run pack:check`：通过（校验 manifest、en/zh locale、SVG、patch、文档、`src/integrations/dsh-runtime.js` 与 npm pack 清单）。

### 真实 DSH 会话验证（开发期间目录链接安装）

`plugin_manager install_bundle(target=<工作区目录>)` 返回 `version: 0.2.0`、`application: applied`、`warnings: []`，pnpm 的依赖输出显示新增了指向 `..\..\..\Desktop\deeperseek-harness` 的目录链接包；pnpm 同时提示 linked 包的 peerDependencies 不解析其目标 node_modules（由 DSH 运行时解析器按 DSH 随附包路由，见后）。开发时曾遇到 HMR 只重载被改动 mtime 的模块导致 `engine.js does not provide an export named 'fileRevision'`；更新全部受影响源文件 mtime 并重新启用该插件行后重新组合成功。最终交付改用 tarball 安装验证。

真实工具调用（经当前 DSH Agent 工具管线，不是直接函数单测）：

1. **`read` 流式新格式**：`read fixtures/hashline-smoke.txt` 返回 9 个锚点、脚注与 `file_revision: r1-JfHkp4B4nM89vFz7MZWfKG`（输出与 v0.1 相比新增 revision 行；内部走 `ctx.fs.streamText`）。
2. **正常 edit + 新 revision**：带 `file_revision: r1-JfHkp4B4nM89vFz7MZWfKG` 的 `edit` 追加 `hardening-smoke-1` 成功，返回 `New anchors for changed lines: 10#RKD3` 与 `file_revision: r1-ENE5rmzCEhfrwTVvCJdiKK`。
3. **过期 revision**：用旧 token `r1-JfHkp4B4nM89vFz7MZWfKG` 和第 1..3 行锚点再次 edit，返回：
   `Error: stale file_revision "r1-JfHkp4B4nM89vFz7MZWfKG": the file changed since read (current file_revision: r1-ENE5rmzCEhfrwTVvCJdiKK); re-read the file before editing`
4. **真实 `@deepseek-ai/dsh-sandbox` 导入 + 同模式无审批提权路径**：带当前 revision 的 edit 传入 `sandbox_permissions: "danger-full-access"`（不传 justification；当前 standing mode 也是 danger-full-access）成功追加 `escalation-noop-ok`，返回新锚点 `11#NJHD` 与 `file_revision: r1-DUfV3W4s5U66_wdOsrA_NB`。该路径先动态 `import('@deepseek-ai/dsh-sandbox')`，说明 DSH 运行时解析器成功解析可选 peer。
5. **真实 DSH 沙箱参数校验**：带当前 revision 传入 `sandbox_permissions: "workspace-write"` 但不传 justification，真实返回 `Error: invalid escalation: sandbox_permissions requires a justification`（来自真实 `@deepseek-ai/dsh-sandbox` 的 validateEscalationArgs），文件没有被修改（复读仍为 11 行、revision 仍为 `r1-DUfV3W4s5U66_wdOsrA_NB`）。

#### 未在本环境实机覆盖的路径

- **真实远端 execution host provider**：当前 profile 没有绑定真实远端执行主机，无法发起真实远程文件操作；`exec.host`→`ExecHostFiles`→远端读写/策略映射由注入 fake provider 的单元测试覆盖，运行中 DSH 的 `execHosts` 服务合同与 `ExecHostFiles` 源码语义已核对。`@deepseek-ai/dsh-fs-exec-host` 的运行时 import 机制与已验证成功的 `@deepseek-ai/dsh-sandbox` 同属 DSH 运行时解析条目，但本次没有直接调用成功的在席日志。
- **实际审批弹窗/用户拒绝**：当前会话是 `danger-full-access` 且审批被禁用，无法安全触发真实弹窗；批准、拒绝、缺失审批、host 提示的流程由 fake approval 单元测试覆盖；真实模块的导入与参数校验已实测。
- **GUI 实际渲染**：CUA 对 Electron 窗口的截图持续失败（`WINDOW_CHANGED`），可访问性树只有窗口节点；未看到 Plugins 页图标、换行/截断或工具卡片的实际外观。

### 最终 tarball 交付

- 重命名前的首轮 v0.2.0 打包：21 个文件、42889 字节、SHA-256 `2151d3b7ab44a2a36623afd3f1919168c16dc4a55d9f11d15f6478760bcb38f1`。先 `remove_bundle`（目录链接，`changed: true`、`application: applied`），再 `install_bundle(target=<tarball 绝对路径>)`：`version: 0.2.0`、`enabled: true`、`changed: true`、`application: applied`、`warnings: []`。profile 依赖随后指向旧包名的 v0.2.0 tarball，已安装副本不是链接，version 为 0.2.0 且包含 `fileRevision: window.fileRevision` 的读取代码。
- tarball 安装后的真实 `read fixtures/hashline-smoke.txt` 返回 11 个锚点、`file_revision: r1-DUfV3W4s5U66_wdOsrA_NB`；带该 token 的真实 `edit` 追加 `tarball-0.2-verified` 成功，返回 `12#2N0X` 与新 `file_revision: r1-Ea8-iYlNoJU5T5Y0O0jY5v`。
- 新的子 Agent（`subagent` 工具创建）只调用一次 v0.2 `read` 读取 `fixtures/write-smoke.txt`，返回 `1#ZD5K|write still works` 与 `file_revision: r1-HKRj61W3DxOCUXsCVvl-Kz`，确认 `agent/created` 路径也拿到带 revision 的新协议。
- 因本节在验证后补记，重命名前的最终 tarball 已在补记后以同一源码快照重新生成；其 SHA-256 记录在 dist 同目录的 `.tgz.sha256` 文件（不写进包内，避免自引用改变哈希）。最终 tarball 再次 `remove_bundle` → `install_bundle` 后返回 `application: applied`、`warnings: []`，且复测 `read` 给出 `file_revision`、其后的 `edit` 携带该 revision 成功。测试文件 `fixtures/` 不进入 npm 包。

## 2026-12-18 · v0.1.0 首次交付（历史）

- 41 项测试通过；在 `desktop` profile 上验证了目录链接安装与 tarball 重装；真实 `read`/`edit`（无 revision 的旧协议）、过期锚点拒绝、新锚点复用、`write` 保留、`apply_patch` 隐藏、禁用/重启用恢复、新 subagent 获得 hashline `read`。旧包名的 0.1.0 tarball 已被 v0.2.0 取代。
