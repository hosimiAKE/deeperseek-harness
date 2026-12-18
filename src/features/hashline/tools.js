/**
 * DSH tool definitions for the hashline feature. Public Host seams only:
 * ToolDefinition objects are registered on each Agent scope; file access uses
 * ctx.fs or the DSH execution-host file provider selected by exec.host.
 */

import {
  HashlineError,
  applyHashlineEdits,
  buildDiffHunks,
  fileRevision,
  formatReadEnvelope,
  scanHashlineChunks,
} from '../../hashline/engine.js'
import { defaultRuntime } from '../../integrations/dsh-runtime.js'

// Matches @deepseek-ai/dsh-sandbox's ESCALATION_TARGETS in DSH 0.3.0-rc.4.
const ESCALATION_TARGETS = Object.freeze(['workspace-write', 'danger-full-access'])

const READ_PARAMETERS = Object.freeze({
  type: 'object',
  additionalProperties: false,
  properties: {
    file_path: {
      type: 'string',
      description: 'Path to the UTF-8 text file, resolved like other filesystem tools (relative paths use the session working directory, or the selected execution host\'s directory).',
    },
    offset: {
      type: 'integer',
      description: '1-based first line to return. Defaults to 1.',
    },
    limit: {
      type: 'integer',
      description: 'Maximum number of lines to return. Defaults to and may not exceed the plugin readLimit.',
    },
  },
  required: ['file_path'],
})

const READ_OUTPUT_SCHEMA = Object.freeze({
  type: 'object',
  additionalProperties: false,
  properties: {
    path: { type: 'string' },
    offset: { type: 'integer' },
    lines: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          number: { type: 'integer' },
          text: { type: 'string' },
          anchor: { type: 'string' },
        },
        required: ['number', 'text', 'anchor'],
      },
    },
    totalLines: { type: 'integer' },
    truncatedByBytes: { type: 'boolean' },
    fileRevision: { type: 'string' },
  },
  required: ['path', 'offset', 'lines', 'totalLines', 'truncatedByBytes', 'fileRevision'],
})

const EDIT_PARAMETERS = Object.freeze({
  type: 'object',
  additionalProperties: false,
  properties: {
    file_path: {
      type: 'string',
      description: 'Existing UTF-8 text file to edit; relative paths use the session working directory, or the selected execution host\'s directory.',
    },
    file_revision: {
      type: 'string',
      description: 'The file_revision token returned by read or by the previous edit for this file. The edit is rejected if the file changed since that revision.',
    },
    edits: {
      type: 'array',
      description: 'Non-empty batch of edits resolved against the file as read. Ranges are inclusive and must not overlap. All anchors and file_revision are validated before anything is written; one failure writes nothing.',
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          type: {
            type: 'string',
            enum: ['replace', 'delete', 'insert_before', 'insert_after', 'append'],
            description: 'replace or delete lines by range; insert_before/insert_after at an anchor; append at end of file (also works for empty files).',
          },
          start: {
            type: 'string',
            description: 'First line anchor for replace/delete, e.g. "12#7K3M" (line number and hash from read).',
          },
          end: {
            type: 'string',
            description: 'Last line anchor for replace/delete, inclusive. Defaults to start.',
          },
          anchor: {
            type: 'string',
            description: 'Line anchor for insert_before/insert_after, e.g. "12#7K3M".',
          },
          content: {
            type: 'string',
            description: 'Line text for replace/insert_before/insert_after/append. For replace, an empty string deletes the range. One trailing newline is ignored; file EOL style is preserved. Not used by delete.',
          },
        },
        required: ['type'],
      },
    },
  },
  required: ['file_path', 'file_revision', 'edits'],
})

const EDIT_OUTPUT_SCHEMA = Object.freeze({
  type: 'object',
  additionalProperties: false,
  properties: {
    path: { type: 'string' },
    before: { type: 'string' },
    after: { type: 'string' },
    editCount: { type: 'integer' },
    linesAdded: { type: 'integer' },
    linesRemoved: { type: 'integer' },
    lineDelta: { type: 'integer' },
    changedAnchors: { type: 'array', items: { type: 'string' } },
    fileRevision: { type: 'string' },
  },
  required: ['path', 'before', 'after', 'editCount', 'linesAdded', 'linesRemoved', 'lineDelta', 'changedAnchors', 'fileRevision'],
})

function editParameters(escalationEnabled) {
  if (!escalationEnabled) return EDIT_PARAMETERS
  return {
    ...EDIT_PARAMETERS,
    properties: {
      ...EDIT_PARAMETERS.properties,
      sandbox_permissions: {
        type: 'string',
        enum: [...ESCALATION_TARGETS],
        description: 'The narrowest wider sandbox mode for a one-shot retry of the exact operation the sandbox just denied; the retry asks the user for approval.',
      },
      justification: {
        type: 'string',
        description: 'Required with sandbox_permissions: one sentence for the user explaining why this exact file operation needs the wider access. Use the language of the current user request.',
      },
    },
  }
}

function invalid(message) {
  throw new HashlineError(`invalid arguments: ${message}`, 'HL_INPUT')
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function assertOnlyKeys(value, allowed, label) {
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) invalid(`${label}: unexpected field "${key}"`)
  }
}

/** @param {unknown} args @param {{readLimit:number}} config */
export function parseReadArgs(args, config) {
  if (!isObject(args)) invalid('read arguments must be an object')
  assertOnlyKeys(args, ['file_path', 'offset', 'limit'], 'read')
  if (typeof args.file_path !== 'string' || args.file_path.trim() === '') {
    invalid('file_path must be a non-empty string')
  }
  const parsePositive = (value, name) => {
    if (!Number.isInteger(value) || value < 1) invalid(`${name} must be a positive integer`)
    return value
  }
  const offset = args.offset === undefined ? 1 : parsePositive(args.offset, 'offset')
  const limit = args.limit === undefined ? config.readLimit : parsePositive(args.limit, 'limit')
  if (limit > config.readLimit) invalid(`limit must be less than or equal to ${config.readLimit}`)
  return { filePath: args.file_path, offset, limit }
}

/** @param {unknown} args @param {{maxEdits:number}} config */
export function parseEditArgs(args, config) {
  if (!isObject(args)) invalid('edit arguments must be an object')
  if (Object.hasOwn(args, 'old_string') || Object.hasOwn(args, 'new_string') || Object.hasOwn(args, 'replace_all') || Object.hasOwn(args, 'input')) {
    invalid('edit uses hashline anchors, not old_string/new_string or patch input; call read, then pass file_revision and edits: [{ type: "replace", start: "LINE#HASH", content: "..." }]')
  }
  assertOnlyKeys(args, ['file_path', 'file_revision', 'edits', 'sandbox_permissions', 'justification'], 'edit')
  if (typeof args.file_path !== 'string' || args.file_path.trim() === '') {
    invalid('file_path must be a non-empty string')
  }
  if (typeof args.file_revision !== 'string' || args.file_revision.trim() === '') {
    invalid('file_revision is required; pass the file_revision returned by read')
  }
  if (!Array.isArray(args.edits) || args.edits.length === 0) {
    invalid('edits must be a non-empty array')
  }
  if (args.edits.length > config.maxEdits) {
    invalid(`too many edits in one call (${args.edits.length} > ${config.maxEdits})`)
  }
  if (args.sandbox_permissions !== undefined && typeof args.sandbox_permissions !== 'string') {
    invalid('sandbox_permissions must be a string')
  }
  if (args.justification !== undefined && typeof args.justification !== 'string') {
    invalid('justification must be a string')
  }
  return {
    filePath: args.file_path,
    fileRevision: args.file_revision.trim(),
    edits: args.edits,
    sandboxPermissions: args.sandbox_permissions,
    justification: args.justification,
  }
}

async function runtimeModule(runtime, kind) {
  try {
    if (kind === 'sandbox') return await runtime.loadSandbox()
    return await runtime.loadExecHostFiles()
  } catch (error) {
    throw new HashlineError(
      `hashline could not load the DSH ${kind === 'sandbox' ? '@deepseek-ai/dsh-sandbox' : '@deepseek-ai/dsh-fs-exec-host'} runtime helper: ${error instanceof Error ? error.message : String(error)}`,
      kind === 'sandbox' ? 'HL_SANDBOX_RUNTIME' : 'HL_EXEC_HOST_RUNTIME',
      { cause: error },
    )
  }
}

async function loadSandboxApi(runtime) {
  const mod = await runtimeModule(runtime, 'sandbox')
  for (const key of ['validateEscalationArgs', 'approveEscalation', 'remoteSandboxPolicy', 'sandboxDenialMarker', 'escalationHintMarker']) {
    if (typeof mod?.[key] !== 'function') {
      throw new HashlineError(`DSH sandbox runtime does not export ${key}`, 'HL_SANDBOX_RUNTIME')
    }
  }
  return mod
}

async function loadExecHostApi(runtime) {
  const mod = await runtimeModule(runtime, 'exec')
  if (typeof mod?.ExecHostFiles !== 'function') {
    throw new HashlineError('DSH exec-host runtime does not export ExecHostFiles', 'HL_EXEC_HOST_RUNTIME')
  }
  return mod
}

/**
 * Resolve one call's files: local ctx.fs for a local call, or the selected
 * execution host's FileSystem-aligned operations for a bound remote call.
 * @param {object} ctx plugin context (with injected fs/workingDirectory and optional services via get)
 * @param {object} exec tool execution
 * @param {object} runtime lazy module loader
 * @param {{ registry?: object, execFiles?: object } | undefined} cache shared per tools instance
 */
async function filesFor(ctx, exec, runtime, cache) {
  if (exec === undefined || exec === null || exec.host === undefined) {
    let cwd
    if (exec?.agent !== undefined && exec.agent !== null) {
      cwd = await ctx.workingDirectory.ensure(exec.agent, exec.signal)
    }
    return {
      fs: ctx.fs,
      resolveOptions: { ...(cwd === undefined ? {} : { cwd }), signal: exec?.signal },
      remote: undefined,
    }
  }
  const registry = typeof ctx.get === 'function' ? ctx.get('execHosts') : undefined
  if (registry === undefined || registry === null || typeof registry.handle !== 'function') {
    throw new HashlineError(
      `execution host "${String(exec.host.id)}" was requested, but no ctx.execHosts registry is available`,
      'HL_HOST_UNAVAILABLE',
    )
  }
  const handle = registry.handle(exec.host.id)
  let execFiles = cache?.execFiles
  if (execFiles === undefined || cache.registry !== registry) {
    const { ExecHostFiles } = await loadExecHostApi(runtime)
    execFiles = new ExecHostFiles(registry)
    if (cache !== undefined) {
      cache.registry = registry
      cache.execFiles = execFiles
    }
  }
  return {
    fs: execFiles.files(handle),
    resolveOptions: {
      ...(exec.host.cwd === undefined ? {} : { cwd: exec.host.cwd }),
      signal: exec.signal,
    },
    remote: { registry, handle, target: exec.host },
  }
}

/**
 * Resolve the write policy for an edit call, including optional one-shot
 * escalation and mapping the effective policy onto an execution host.
 * Returns both the policy for writeText and any loaded sandbox helper module.
 */
async function resolveWritePolicy(ctx, input, exec, backend, runtime, escalationEnabled) {
  const fs = ctx.fs
  const fieldsProvided = input.sandboxPermissions !== undefined || (input.justification ?? '').trim() !== ''
  if (fs.sandboxMode === undefined) {
    if (fieldsProvided) {
      invalid('sandbox_permissions and justification are not available in this composition (no sandboxing filesystem to escalate)')
    }
    return { policy: undefined, sandbox: undefined }
  }
  const service = typeof ctx.get === 'function' ? ctx.get('sandboxPolicy') : undefined
  if (service === undefined || service === null || typeof service.resolve !== 'function') {
    throw new HashlineError(
      'hashline edit: the mounted filesystem confines writes, but no sandboxPolicy service is available',
      'HL_SANDBOX_POLICY',
    )
  }
  const standing = service.resolve(exec.agent?.session === undefined ? {} : { session: exec.agent.session })
  if (standing === undefined || standing === null) {
    throw new HashlineError('hashline edit: sandboxPolicy resolved no write policy for this session', 'HL_SANDBOX_POLICY')
  }

  let mode
  let sandbox
  if (fieldsProvided) {
    sandbox = await loadSandboxApi(runtime)
    if (input.sandboxPermissions !== undefined && input.sandboxPermissions === standing.mode) {
      // Requesting the already-effective mode is a no-op (no approval needed).
    } else {
      const justification = input.sandboxPermissions === undefined && (input.justification ?? '').trim() === ''
        ? undefined
        : input.justification
      sandbox.validateEscalationArgs(input.sandboxPermissions, justification)
      if (input.sandboxPermissions !== undefined && input.justification !== undefined) {
        const host = backend.remote !== undefined
          ? await escalationHost(backend.remote, exec)
          : undefined
        mode = await sandbox.approveEscalation({
          requestedMode: input.sandboxPermissions,
          justification: input.justification,
          effectiveMode: standing.mode,
          subject: 'operation',
          ...(host === undefined ? {} : { host }),
        }, {
          approver: typeof ctx.get === 'function' ? ctx.get('approval') : undefined,
          agent: exec.agent,
          callId: exec.callId,
          toolName: 'edit',
          signal: exec.signal,
        })
      }
    }
  }

  const localPolicy = mode === undefined ? standing : { ...standing, mode }
  if (backend.remote === undefined) return { policy: localPolicy, sandbox }

  sandbox ??= await loadSandboxApi(runtime)
  const { registry, handle, target } = backend.remote
  const policy = await sandbox.remoteSandboxPolicy(localPolicy, target.cwd, async () => {
    const capabilities = await registry.capabilities(handle, { signal: exec.signal })
    return capabilities.cwd
  })
  return { policy, sandbox }
}

async function escalationHost(remote, exec) {
  const { registry, handle, target } = remote
  const info = registry.get(handle)
  let directory = target.cwd
  if (directory === undefined) {
    const capabilities = await registry.capabilities(handle, { signal: exec.signal })
    directory = capabilities.cwd
  }
  return { name: info.displayName, directory }
}

function editSummaryText(value, maxEchoAnchors) {
  const edits = `${value.editCount} edit${value.editCount === 1 ? '' : 's'}`
  const lines = [`Updated ${value.path}: ${edits} (+${value.linesAdded}/-${value.linesRemoved} lines).`]
  if (value.lineDelta !== 0) {
    lines.push(`Line counts changed by ${value.lineDelta > 0 ? '+' : ''}${value.lineDelta}; re-read before using old anchors for later lines.`)
  }
  if (value.changedAnchors.length > 0 && maxEchoAnchors > 0) {
    const shown = value.changedAnchors.slice(0, maxEchoAnchors)
    lines.push(`New anchors for changed lines: ${shown.join(' ')}`)
    if (value.changedAnchors.length > shown.length) {
      lines.push(`(${value.changedAnchors.length - shown.length} more changed anchors not shown; call read to inspect.)`)
    }
  } else if (value.changedAnchors.length > 0) {
    lines.push('Call read for the new anchors if you need another edit.')
  } else if (value.lineDelta !== 0) {
    lines.push('Deleted lines leave no new anchors.')
  }
  lines.push(`file_revision: ${value.fileRevision}`)
  return lines.join('\n')
}

/**
 * Build the read/edit definitions bound to one Agent-scoped tool registration
 * but backed by the plugin's injected service context.
 * @param {object} ctx plugin context with fs/workingDirectory and optional execHosts/approval/sandboxPolicy
 * @param {{ readLimit: number, readMaxLineLength: number, readMaxBytes: number, maxEchoAnchors: number, maxEdits: number, editMaxFileBytes: number }} config
 * @param {typeof defaultRuntime} [runtime] lazy DSH helper loader (tests inject fakes)
 */
export function createHashlineTools(ctx, config, runtime = defaultRuntime) {
  const escalationEnabled = ctx.fs.sandboxMode !== undefined
  const filesCache = {}

  const read = {
    name: 'read',
    description: 'Read a UTF-8 text file with hashline anchors and a file_revision token. Each returned line is LINE#HASH|content; pass its LINE#HASH anchors and file_revision to edit.',
    parameters: {
      ...READ_PARAMETERS,
      properties: {
        ...READ_PARAMETERS.properties,
        limit: {
          ...READ_PARAMETERS.properties.limit,
          description: `Maximum number of lines to return. Defaults to and may not exceed ${config.readLimit}.`,
        },
      },
    },
    guidance: {
      order: 'TOOL_READ',
      text: 'Use the read tool — not shell commands like cat, sed, head, or tail — to inspect text files. It returns hashline anchors as LINE#HASH|content plus a file_revision token; use those anchors and file_revision with edit. Re-read after external changes.',
      retirement: 'The read tool is no longer available. Its guidance no longer applies.',
    },
    output: {
      schema: READ_OUTPUT_SCHEMA,
      render: (_args, value) => [{
        type: 'text',
        text: formatReadEnvelope(value.path, {
          offset: value.offset,
          lines: value.lines,
          totalLines: value.totalLines,
          truncatedByBytes: value.truncatedByBytes,
          fileRevision: value.fileRevision,
        }),
      }],
      presentationMeta: (_args, value) => ({
        path: value.path,
        offset: value.offset,
        lines: value.lines.map(line => ({ number: line.number, text: line.text })),
        totalLines: value.totalLines,
      }),
    },
    host: 'bound',
    isConcurrencySafe: () => true,
    async execute(args, exec) {
      const input = parseReadArgs(args, config)
      const backend = await filesFor(ctx, exec, runtime, filesCache)
      const target = await backend.fs.resolve(input.filePath, backend.resolveOptions)
      const info = await backend.fs.stat(target, exec.signal)
      if (info === undefined) {
        throw new HashlineError(`cannot read "${input.filePath}": not found`, 'HL_NOT_FOUND')
      }
      if (info.type !== 'file') {
        throw new HashlineError(`cannot read "${input.filePath}": not a regular file`, 'HL_NOT_REGULAR_FILE')
      }
      const chunks = await backend.fs.streamText(target, exec.signal)
      const window = await scanHashlineChunks(chunks, {
        offset: input.offset,
        limit: input.limit,
        maxLineLength: config.readMaxLineLength,
        maxBytes: config.readMaxBytes,
        path: input.filePath,
      })
      // A read must yield anchors and a revision for the same bytes. Refuse a
      // file that changed during the stream instead of returning a mixed view.
      const after = await backend.fs.stat(target, exec.signal)
      if (after === undefined || after.type !== 'file' || after.version !== info.version) {
        throw new HashlineError(
          `the file "${input.filePath}" changed while it was being read; retry read`,
          'HL_CHANGED_DURING_READ',
        )
      }
      const canonicalPath = backend.fs.processPath(target)
      ctx.emit('fs/observed', target, { kind: 'present', version: after.version }, exec)
      return {
        path: canonicalPath,
        offset: input.offset,
        lines: window.lines,
        totalLines: window.totalLines,
        truncatedByBytes: window.truncatedByBytes,
        fileRevision: window.fileRevision,
      }
    },
  }

  const edit = {
    name: 'edit',
    description: 'Edit an existing UTF-8 text file with hashline anchors and file_revision from read. Replace, insert, or delete lines in one atomic batch; stale anchors or a changed file are rejected.',
    parameters: editParameters(escalationEnabled),
    guidance: {
      order: 'TOOL_EDIT',
      text: 'Use hashline edit for targeted changes: read returns LINE#HASH|content anchors and a file_revision token. Call edit with file_path, that file_revision, and anchor-based edits. Ranges are inclusive and non-overlapping. Do not reproduce old content. If an anchor or file_revision is stale, re-read and retry. Use the file_revision returned by an edit for a follow-up edit.',
      retirement: 'The hashline edit tool is no longer available. Its guidance no longer applies.',
    },
    output: {
      schema: EDIT_OUTPUT_SCHEMA,
      render: (_args, value) => [{ type: 'text', text: editSummaryText(value, config.maxEchoAnchors) }],
      presentationMeta: (_args, value) => ({
        path: value.path,
        diffs: buildDiffHunks(value.path, value.before, value.after),
      }),
    },
    host: 'bound',
    async execute(args, exec) {
      const input = parseEditArgs(args, config)
      if (!escalationEnabled && (input.sandboxPermissions !== undefined || (input.justification ?? '').trim() !== '')) {
        invalid('sandbox_permissions and justification are not available in this composition (no sandboxing filesystem to escalate)')
      }
      const backend = await filesFor(ctx, exec, runtime, filesCache)
      const target = await backend.fs.resolve(input.filePath, backend.resolveOptions)
      const info = await backend.fs.stat(target, exec.signal)
      if (info === undefined) {
        throw new HashlineError(`cannot edit "${input.filePath}": not found`, 'HL_NOT_FOUND')
      }
      if (info.type !== 'file') {
        throw new HashlineError(`cannot edit "${input.filePath}": not a regular file`, 'HL_NOT_REGULAR_FILE')
      }
      if (info.size !== undefined && info.size > config.editMaxFileBytes) {
        throw new HashlineError(
          `cannot edit "${input.filePath}": file is too large for atomic hashline edit (${info.size} bytes > editMaxFileBytes ${config.editMaxFileBytes}); raise features.hashline.editMaxFileBytes in the plugin config`,
          'HL_FILE_TOO_LARGE',
        )
      }
      const before = await backend.fs.readText(target, exec.signal)
      const beforeBytes = Buffer.byteLength(before, 'utf8')
      if (beforeBytes > config.editMaxFileBytes) {
        throw new HashlineError(
          `cannot edit "${input.filePath}": file is too large for atomic hashline edit (${beforeBytes} bytes > editMaxFileBytes ${config.editMaxFileBytes}); raise features.hashline.editMaxFileBytes in the plugin config`,
          'HL_FILE_TOO_LARGE',
        )
      }
      const currentRevision = fileRevision(before)
      if (input.fileRevision !== currentRevision) {
        throw new HashlineError(
          `stale file_revision "${input.fileRevision}": the file changed since read (current file_revision: ${currentRevision}); re-read the file before editing`,
          'HL_STALE_REVISION',
        )
      }

      const result = applyHashlineEdits(before, input.edits, { maxEdits: config.maxEdits })
      // Our own read observed this version, so observation policies stay in sync.
      ctx.emit('fs/observed', target, { kind: 'present', version: info.version }, exec)
      if (!result.changed) {
        throw new HashlineError(`no changes: the edits leave "${input.filePath}" unchanged`, 'HL_NO_CHANGE')
      }

      const { policy } = await resolveWritePolicy(ctx, input, exec, backend, runtime, escalationEnabled)
      // Give write-intent policies (for example an observation policy) their
      // documented veto point. Our replaceIfVersion guard is still applied below.
      if (typeof ctx.waterfall === 'function') {
        await ctx.waterfall('fs/write-intent', target, exec, () => undefined)
      }

      let outcome
      try {
        outcome = await backend.fs.writeText(
          target,
          result.afterText,
          { kind: 'replaceIfVersion', version: info.version },
          exec.signal,
          policy,
        )
      } catch (error) {
        if (error !== null && typeof error === 'object' && error.code === 'FS_STALE_VERSION') {
          throw new HashlineError(
            `${error.message} — the file changed after hashline read it; re-read the file, then retry`,
            'HL_STALE_FILE',
            { cause: error },
          )
        }
        if (error !== null && typeof error === 'object' && error.code === 'FS_SANDBOX_DENIED' && policy !== undefined) {
          const sandbox = await loadSandboxApi(runtime)
          throw new HashlineError(
            `${sandbox.sandboxDenialMarker(policy.mode)}\n${sandbox.escalationHintMarker('operation')}`,
            'HL_SANDBOX_DENIED',
            { cause: error },
          )
        }
        throw error
      }
      ctx.emit('fs/observed', target, { kind: 'present', version: outcome.version }, exec)
      const after = outcome.after ?? result.afterText
      return {
        path: backend.fs.processPath(target),
        before,
        after,
        editCount: input.edits.length,
        linesAdded: result.linesAdded,
        linesRemoved: result.linesRemoved,
        lineDelta: result.lineDelta,
        changedAnchors: result.changedAnchors,
        fileRevision: fileRevision(after),
      }
    },
  }

  return { read, edit }
}
