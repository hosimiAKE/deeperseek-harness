/**
 * Lazy bridges to packages shipped by DeepSeek Harness. They are resolved by
 * DSH's runtime resolver (declared as optional peer dependencies), and only
 * loaded on code paths that need the corresponding Host capability. Plain
 * Node tests inject fakes instead of executing these bare imports.
 */

export const defaultRuntime = Object.freeze({
  async loadSandbox() {
    return import('@deepseek-ai/dsh-sandbox')
  },
  async loadExecHostFiles() {
    return import('@deepseek-ai/dsh-fs-exec-host')
  },
})
