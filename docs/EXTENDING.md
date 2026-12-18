# 扩展 deeperseek-harness

这份文档面向要往工具箱里追加编码能力的开发者。目标：**新增一个特性 = 新增一个模块 + 在注册表追加一项**，不修改核心宿主的流程，也不改动已有特性。

## 1. 核心如何工作

```text
index.js
  └─ createFeatureHost(ctx, features, config)       src/core/feature-host.js
       ├─ resolveFeatureConfigs()                   src/core/config.js
       │    默认值 + enabled + validateConfig；未知 id/键直接报错
       ├─ 对每个启用的 Feature:
       │    setup(api) → cleanup (可选，插件级)
       │    installAgent(api) → cleanup (可选，每个 Agent)
       └─ 监听 agent/created / agent/disposed
            已有 Agent 来自 ctx.agents.list()
```

`index.js` 的 `inject` 是动态合并的：核心的 `tools`、`agents` 加上每个 Feature 的 `services`。追加一个需要 `commands` 服务的 Feature 后，bundle 会自动把它加入 Cordis 注入列表。

插件卸载时 `ctx.effect` 调用 `host.start()` 返回的 `stop()`：移除事件监听、调用所有 Agent 的 teardown、再反向调用所有 `setup` 清理函数。`agent/disposed` 也会单独释放该 Agent 的安装。

## 2. Feature 契约

`src/features/<id>/index.js` 默认导出一个对象：

| 字段 | 必填 | 说明 |
|---|---|---|
| `id` | 是 | 唯一字符串，也是配置键 `features.<id>` 的名字。 |
| `title` / `description` | 建议 | 开发者可读的元信息。 |
| `defaultConfig` | 否 | 默认配置对象（纯对象）。配置层会合并用户覆盖并 `Object.freeze` 结果。 |
| `defaultEnabled` | 否 | 默认 `true`；设为 `false` 可做 opt-in 特性。 |
| `validateConfig(config)` | 否 | 在合并默认值后调用；不合法时 `throw new Error('明确原因')`，加载会中止并显示 `features.<id>: 原因`。 |
| `services` | 否 | 额外 Host 服务名数组（例如 `['commands']`），合并进 bundle 的 `inject`。**即使特性被禁用也会要求这些服务存在**，所以按当前部署实际存在的服务声明。 |
| `setup(api)` | 否 | 插件级初始化，可返回清理函数。 |
| `installAgent(api)` | 否 | 给每个 Agent 安装能力，可返回清理函数；已有 Agent 与之后每个 `agent/created` 都会调用。 |

### API 对象

所有钩子收到：

```js
{
  ctx,          // 插件的 Cordis Context
  featureId,    // 你的 id
  definition,   // 你导出的 Feature 对象
  config,       // 已合并默认值、冻结的该特性配置
  logger,       // { debug, info, warn, error }，自动带 [deeperseek-harness:<id>] 前缀
}
```

`installAgent` 另外收到：

```js
{
  agent,        // DSH Agent（id、session、ctx 等）
  agentCtx,     // agent.ctx：Agent 自己的 scope
}
```

`setup` 的返回值必须是清理函数或 `undefined`；`installAgent` 同样。任何非函数返回值会被告警并忽略。`installAgent` 抛出的异常会被核心按 Agent 捕获、记录日志，**不会阻断 Agent 创建或其他特性**；`setup` 抛错会回滚本次启动并向上抛出。
**ctx 与 agentCtx 必须分工（实装教训）**：`api.ctx` 是拥有本插件 `inject` 的上下文，工具执行闭包访问 `fs`、`workingDirectory`、`emit`、`waterfall` 等服务时必须用它；`agentCtx` 只用于 scope 内的注册和生命周期（`agentCtx.effect`、`agentCtx.tools.register/restrict`、`agentCtx.systemPrompt`）。`agent.ctx` 不含插件的注入列表，直接访问 `agentCtx.fs` / `agentCtx.workingDirectory` 会抛 `cannot get property ... without inject`。

## 3. 从模板新增一个特性

1. 复制 [`examples/feature-template.js`](../examples/feature-template.js) 到 `src/features/<your-id>/index.js`，重命名 `id`。
2. 按需添加工具/资源模块，并在 `installAgent` 中注册。
3. 在 [`src/features/index.js`](../src/features/index.js) 追加：

   ```js
   import { myFeature } from './my-feature/index.js'

   export const features = Object.freeze([
     hashlineFeature,
     myFeature,
   ])
   ```

4. 在 `tests/` 写纯函数测试和生命周期/集成测试；运行 `npm test`、`npm run pack:check`。
5. 更新 README 与 CLAUDE.md 的当前状态/限制。

## 4. 按 Agent 注册与清理（必须遵守）

内置 `read` / `edit` 在 Host 全局层。替换它们、给模型新增工具或隐藏继承工具，都在**每个 Agent 的 scope** 做：

```js
installAgent(api) {
  const { ctx, agentCtx, config, logger } = api
  const myTool = createMyTool(ctx, config) // 用 ctx 访问注入的服务
  return agentCtx.effect(() => {
    const disposers = []
    const cleanup = () => {
      for (const dispose of disposers.splice(0).reverse()) {
        try { dispose() } catch {}
      }
    }
    try {
      disposers.push(agentCtx.tools.register(myTool))
      // 只隐藏继承的工具；本 scope 自己注册的工具不受 restrict 影响
      disposers.push(agentCtx.tools.restrict({ deny: ['someInheritedTool'] }))
      return cleanup
    } catch (error) {
      cleanup()
      throw error
    }
  }, 'deeperseek-harness: my-feature')
}
```

为什么这样写：

- `agentCtx.tools.register()` 返回的 disposer 由 Agent scope 拥有；`agentCtx.effect` 再给它一层组合生命周期。
- 核心的 `agent/disposed` 监听会调用这个 teardown；插件卸载时也会调用。两处都做幂等/容错，避免 Agent 先销毁时的二次释放报错。
- **不要在 `setup` 里直接 `ctx.tools.register({ name: 'read' })`** 来替换内置工具：那是 Host 全局层，会因同名注册与内置工具冲突，导致插件加载失败。
- 不要手改 DSH 安装目录、profile 的 `package.json` / `cordis.patch.yml`。安装与配置必须通过 DSH 插件管理器/标准配置层完成。

## 5. 定义工具

本项目直接注册 `ToolDefinition` 对象（不依赖 `@deepseek-ai/dsh-tools` 包）。可用字段：

| 字段 | 说明 |
|---|---|
| `name` | 全局唯一工具名（同一 scope 中不可重复；`run_code` 保留）。 |
| `description` | 给模型的功能说明。 |
| `parameters` | 原始 JSON Schema（见下方支持子集）。 |
| `execute(args, exec)` | 异步执行。`exec` 提供 `agent`、`signal`、`callId`、`host` 等。**原始定义不会像 `defineTool` 那样自动校验参数**，请在 `execute` 开头自行校验并给出清晰错误。 |
| `output.schema` | 返回值（canonical value）的 JSON Schema；管线会校验。 |
| `output.render(args, value)` | 返回 `ContentBlock[]`（通常是 `[{ type: 'text', text }]`），模型看到的文本。 |
| `output.presentationMeta?(args, value)` | JSON 元数据，用于 Web UI（如 Diff/Read 卡片）并写入会话日志；必须是纯 JSON。不要把完整旧文件/新文件无节制塞进 meta。 |
| `guidance?` | `{ order: 'TOOL_READ' | 'TOOL_EDIT' | ... , text, retirement? }`。注册同名工具时沿用内置 section 名（默认 `tool:<name>`）会覆盖旧提示；被替换的内置工具提示因身份不匹配自动不渲染。 |
| `host?` | `'bound'` 可让工具跟随执行 host（偏远程）。本项目 hashline 声明 `'bound'` 但当前只实现本地 `ctx.fs`，非本地 `exec.host` 明确拒绝。 |
| `isConcurrencySafe?(args)` | 只有返回严格 `true` 才会与其他只读工具并行；写类工具不要声明。 |

DSH `0.3.0-rc.4` 支持的 Tool JSON Schema 子集：`type`、`oneOf`（至少两个分支）、`properties`、`required`（字符串数组）、布尔 `additionalProperties`、`items`、标量 `enum`/`const`、`description`/`title`/`default`/`examples`。**不支持** `minItems`、`maxLength`、`pattern`、`anyOf` 等；这类约束放在 `execute` 中检查。

### 读写文件的公共约定

- 用 `ctx.workingDirectory.ensure(exec.agent, exec.signal)` 取 Session cwd，再 `ctx.fs.resolve(path, { cwd, signal })`；使用 `ctx.fs.processPath(target)` 得到返回给模型的规范路径。
- 读取后发 `ctx.emit('fs/observed', target, { kind: 'present', version }, exec)`，让观察策略/编辑器知道文件已被查看。
- 写入前后注意 `ctx.fs.sandboxMode`：若存在，必须从 `ctx.get('sandboxPolicy')` 解析策略并传给 `ctx.fs.writeText`，不能绕过沙箱。
- 写已有文件时传 `{ kind: 'replaceIfVersion', version }` 并在受控失败后发新的 `fs/observed`。
- 工具失败抛 `Error`（或带 `code` 的自定义错误）即可，工具管线会把消息规范化给模型；不要返回伪造的成功。
- 只把可重建状态放进内存；不要追加未知 `session` 事件类型。

### 可选 DSH 运行时助手

如果新特性需要 DSH 随附包（例如 `@deepseek-ai/dsh-sandbox`、`@deepseek-ai/dsh-fs-exec-host`）的导出：

- 在 `package.json` 的 `peerDependencies` 列入精确版本，并在 `peerDependenciesMeta` 标 `optional: true`，让 DSH 运行时解析器把 import 路由到宿主自带的同一版本；不要复制成普通 dependency，也不要硬编码 `app.asar` 路径。
- 不要在模块顶层静态 `import` 这些包，否则 `node:test` 无法直接运行。参考 `src/integrations/dsh-runtime.js` 的惰性 `import()` 桥，或给工具工厂注入一个 runtime（测试传入 fake）。只有真正执行到对应能力路径时才加载。
- 单元测试覆盖正常、拒绝、抛错与回退路径；再用真实 DSH 会话确认导入与调用语义，因为 fake 只能证明你的逻辑。

## 6. 配置新增规则

配置形状固定为：

```yaml
config:
  features:
    <feature-id>:
      enabled: true
      <defaultConfig 中的键>...
```

- 顶层只允许 `features`；`features` 只允许已注册 id；每个特性只允许 `enabled` 与 `defaultConfig` 中出现的键。
- 默认生命周期：`entry.enabled ?? definition.defaultEnabled ?? true`。
- 特性配置在 `resolveFeatureConfigs` 中即被冻结；不要修改传入的 `config`，需要派生状态请在自己的作用域里创建。
- 需要复杂嵌套配置时，把整块对象作为默认值并自行在 `validateConfig` 中做完整校验；核心只校验第一层键名。
- 模型/用户可调的行为都应走配置，不要写死魔法值。

## 7. 测试与交付清单

- [ ] 纯函数/核心逻辑单测（不含 DSH 依赖）。
- [ ] 生命周期/集成测试：已有 Agent、新 Agent、Agent 销毁、插件停止、安装失败隔离。
- [ ] `npm test` 全部通过。
- [ ] `npm run pack:check` 通过，实际 tarball 文件列表包含新模块。
- [ ] 用 `plugin_manager` 真实安装一次，在会话里调用到新能力，并用 `cordis_inspect` / `Tool.listTools` 核对生效。
- [ ] 更新 README 的功能、配置、限制与 `docs/VERIFICATION.md`。
- [ ] 卸载后恢复原行为；再按需要重新启用。

如果新特性需要新的 DSH 事件或服务，先用 `cordis_inspect` 查清**当前运行版本**的精确签名与调用语义，再写代码；不要把内部实现路径当作公共 API。
