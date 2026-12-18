# deeperseek-harness

A practical, extensible coding toolkit for **DeepSeek Harness (DSH)**. Version `0.2.0` ships its first feature, **hashline editing**: every `read` line carries a content-derived line anchor and each read carries a whole-file `file_revision`, so `edit` can reject stale context instead of making the model repeat old code.

## Features

| Feature | Default | Behavior |
|---|---|---|
| `hashline` | On | Replaces `read`/`edit` with streaming, revision-guarded hashline versions. Hides legacy `apply_patch` while active. Supports execution hosts and one-shot sandbox escalation. `write` is unchanged. |

## Install

Requirements: DSH `0.3.0-rc.4` (`engines.dsh: ^0.3.0-rc.4`), Node.js 20+. Host-only bundle; no build step and no third-party runtime dependencies. Two **optional, exact `0.3.0-rc.4` peer dependencies** (`@deepseek-ai/dsh-fs-exec-host` and `@deepseek-ai/dsh-sandbox`) are resolved lazily from the DSH installation only when the corresponding feature path runs.

The downloadable package is [`dist/deeperseek-harness-0.2.0.tgz`](dist/deeperseek-harness-0.2.0.tgz) (produced by `npm pack`); its SHA-256 is in the adjacent `.tgz.sha256` file. Install the tarball's absolute path with the DSH plugin manager's `install_bundle`, or from the standard DSH CLI:

```sh
dsh plugin --profile desktop add /path/to/deeperseek-harness-0.2.0.tgz
```

The bundle appears as **Deeperseek Harness** in both English and Chinese, with row id `deeperseek-harness`. New sessions pick it up automatically; existing Agents use the new tools from their next model step. Full evidence is in [docs/VERIFICATION.md](docs/VERIFICATION.md).

## Using hashline

`read` scans the file as a text stream (only the returned window is retained for display) and returns:

```text
<path>/work/src/demo.js</path>
<type>file</type>
<content>
1#4SK5|import fs from 'node:fs'
2#C9TE|const name = 'demo'
3#7K3M|console.log(name)

(End of file - total 3 lines)
file_revision: r1-REPLACED_BY_REAL_READ
</content>
```

- An anchor is `<1-based line>#<4-char Crockford base32>`; it hashes the complete raw line (without EOL) with the first 20 bits of SHA-256. Truncated display does not change it.
- `file_revision` is `r1-` + 22 base64url characters (132 bits) of the whole file's exact UTF-8 SHA-256. Any single changed character changes it. Paginated reads of one file carry the same token.
- The read compares file version before/after streaming and fails with a retry hint if the file changed mid-read.

`edit` takes `file_path`, `file_revision`, and a non-empty `edits` array:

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

| `type` | Required | Meaning |
|---|---|---|
| `replace` | `start`, `content`; optional `end` | Replace inclusive `start..end`; empty `content` deletes the range. |
| `delete` | `start`; optional `end` | Delete inclusive `start..end`. |
| `insert_before` / `insert_after` | `anchor`, non-empty `content` | Insert at the anchor's line boundary. |
| `append` | non-empty `content` | Append at EOF; the only operation that works on an empty file. |

All anchors in a batch refer to the file as originally read. Ranges must not overlap; pure insertions cannot sit strictly inside a replacement range. **Any content change anywhere — including inside a multi-line replacement range — makes `file_revision` stale**, and the edit is rejected with a re-read hint before any write. A batch is then written once with `replaceIfVersion`; a failure leaves the file unchanged. The result includes fresh anchors for changed lines **and a new `file_revision`** for follow-up edits. File EOL style, CRLF, and trailing-newline state are preserved. Passing the old `old_string` / `new_string` shape is rejected with a recovery hint pointing to `read` and anchor-based `edits`.

### Large files

`read` streams text and computes per-line hashes incrementally; retained display memory is bounded by the read caps. The remote provider's `streamText` may itself return the full text in one chunk, per DSH `0.3.0-rc.4`. `edit` is still an atomic whole-file rewrite and needs the file text; `editMaxFileBytes` defaults to 8 MiB and rejects larger files before writing. Raise it in config if needed.

### Execution hosts and one-shot sandbox escalation

- When DSH binds a call to an execution host (`exec.host`), `read`/`edit` use DSH's `ctx.execHosts` + `ExecHostFiles` on that host with the same version guards and result format. A missing registry/host gives an explicit error; there is no silent local fallback.
- When local `ctx.fs.sandboxMode` exists, `edit` advertises `sandbox_permissions` (`workspace-write` or `danger-full-access`) and `justification`. Pairing, approval, and effective-mode rules come from DSH's `@deepseek-ai/dsh-sandbox` via `ctx.approval`; the grant is one-shot. Remote requests name the host and directory in the approval reason. Denials return the standard sandbox marker plus retry hint. Without a confining filesystem these fields are not advertised and are rejected if passed.

## Configuration

Override the inserted row in the profile's `cordis.patch.yml` (a patch replaces the whole `config` object):

```yaml
- id: deeperseek-harness
  name: deeperseek-harness
  config:
    features:
      hashline:
        enabled: true
        readLimit: 2000
        readMaxLineLength: 2000
        readMaxBytes: 51200
        maxEchoAnchors: 40
        maxEdits: 100
        editMaxFileBytes: 8388608
        hideApplyPatch: true
```

Unknown feature ids, unknown keys, and invalid values fail loudly at load time.

## Disable or uninstall

- Plugin manager: disable or remove the `deeperseek-harness` bundle, or toggle its plugin row.
- Temporarily disable only hashline: set `features.hashline.enabled: false` in the row config.
- Standard DSH CLI: `dsh plugin --profile desktop remove deeperseek-harness`。

The stock `read`, `edit`, and `apply_patch` tools return after disabling or uninstalling.

## Extending

1. Export a Feature from `src/features/<id>/index.js`.
2. Append it to the array in `src/features/index.js`.
3. Add tests/docs, then run `npm test` and `npm run pack:check`.

A feature may declare `defaultConfig`, `validateConfig`, `services`, `setup`, and `installAgent`. The core host handles defaults, required Host services, existing Agents, future `agent/created` events, Agent disposal, and plugin unload. Bind tools to the plugin `ctx` for injected services and register them in the Agent's `agentCtx`; see [docs/EXTENDING.md](docs/EXTENDING.md) and [`examples/feature-template.js`](examples/feature-template.js). DSH-shipped optional packages should be loaded lazily through `src/integrations/dsh-runtime.js` (or an injectable equivalent) so plain Node tests can use fakes.

## v0.1 limitations fixed in v0.2

- Interior lines of a multi-line replacement are now protected by the whole-file `file_revision` check.
- `read` no longer loads the whole file into memory; it streams and hashes incrementally.
- `exec.host` calls now run through DSH `ExecHostFiles`.
- One-shot sandbox escalation (`sandbox_permissions` + `justification`) now follows DSH approval/sandbox rules.

## Known limitations (0.2.0)

- `edit` is an atomic whole-file rewrite with an `editMaxFileBytes` cap; reading is streaming, writing is not.
- `file_revision` is strict: any concurrent change anywhere in the file invalidates it and requires a re-read.
- Execution-host and escalation paths depend on DSH `0.3.0-rc.4` optional runtime helpers; deployments without them get explicit errors on those paths.
- The verification environment had no remote execution-host provider configured. Remote paths are covered by injected-provider unit tests; local operations and real DSH sandbox-helper import/validation were verified live.
- Legacy `apply_patch` is hidden while active; `write` still performs whole-file writes. LSP diagnostics/formatting are not included.
- Not yet published to npm; install the tarball or a local directory. Publishing requires maintainer credentials.
- GUI rendering (Plugins page and tool cards) was not screenshot-verified because CUA repeatedly returned `WINDOW_CHANGED`; locale, SVG, and packaged resources were validated statically.

## Development and verification

```sh
npm test
npm run pack:check
npm pack --pack-destination dist
```

Built and verified against DSH `0.3.0-rc.4`. See [docs/VERIFICATION.md](docs/VERIFICATION.md) for test counts, live probes, installation results, and the final tarball checksum.

MIT License.
