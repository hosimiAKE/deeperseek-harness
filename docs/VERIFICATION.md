# 验证记录

本文件记录实际执行过的验证；未执行或无法执行的项目会明确标注。日期为本地日期（Asia/Shanghai）。

## 2026-12-18 · 更名 deeperseek-harness 与 tarball 复验（当前版本）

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
