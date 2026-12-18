/**
 * Pure hashline engine: content-derived line anchors, bounded read windows,
 * and atomic edit batches over the file's current text. No DSH imports.
 *
 * Anchor grammar: `<1-based line>#<4-char Crockford base32>`.
 * A read line is rendered as `<anchor>|<line text>`.
 */

import { createHash } from 'node:crypto'

export const HASH_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'
export const HASH_LENGTH = 4

const ALPHABET = new Set(HASH_ALPHABET)
const EDIT_TYPES = new Set(['replace', 'delete', 'insert_before', 'insert_after', 'append'])

/** Error carrying a stable code for configuration and engine failures. */
export class HashlineError extends Error {
  /**
   * @param {string} message
   * @param {string} [code]
   * @param {{ cause?: unknown }} [options]
   */
  constructor(message, code = 'HL_ERROR', options) {
    super(message, options)
    this.name = 'HashlineError'
    this.code = code
  }
}

function fail(message, code) {
  throw new HashlineError(message, code)
}

function isPlainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

/** First 20 bits of a SHA-256 digest as four Crockford base32 characters. */
function hashFromDigest(digest) {
  const bits = digest.readUInt32BE(0) >>> 12
  let out = ''
  for (let i = HASH_LENGTH - 1; i >= 0; i--) {
    out = HASH_ALPHABET[(bits >>> (i * 5)) & 31] + out
  }
  return out
}

/**
 * Convert a full-file SHA-256 base64url digest into the opaque revision token
 * returned by read and required by edit. r1- + 22 base64url chars = 132 bits.
 * @param {string} digestBase64Url
 */
function revisionFromDigest(digestBase64Url) {
  return `r1-${digestBase64Url.slice(0, 22)}`
}

/**
 * Compute the whole-file revision token. Any changed UTF-16 code unit changes
 * the token (the exact text is hashed as UTF-8).
 * @param {string} text
 * @returns {string}
 */
export function fileRevision(text) {
  if (typeof text !== 'string') fail('file content must be a string', 'HL_INPUT')
  return revisionFromDigest(createHash('sha256').update(text, 'utf8').digest('base64url'))
}

/**
 * First 20 bits of SHA-256 over a line's exact UTF-8 content (without EOL),
 * encoded as four Crockford base32 characters.
 * @param {string} text
 * @returns {string}
 */
export function hashLine(text) {
  if (typeof text !== 'string') fail('line content must be a string', 'HL_INPUT')
  return hashFromDigest(createHash('sha256').update(text, 'utf8').digest())
}

function normalizeDigest(raw) {
  const upper = raw.toUpperCase()
  let out = ''
  for (const ch of upper) {
    const mapped = ch === 'O' ? '0' : ch === 'I' || ch === 'L' ? '1' : ch
    if (!ALPHABET.has(mapped) || mapped === 'U') return undefined
    out += mapped
  }
  return out.length === HASH_LENGTH ? out : undefined
}

/**
 * Format the canonical anchor for a line.
 * @param {number} lineNumber 1-based line number
 * @param {string} text line text without its EOL
 */
export function formatAnchor(lineNumber, text) {
  if (!Number.isSafeInteger(lineNumber) || lineNumber < 1) {
    fail(`invalid line number for anchor: ${String(lineNumber)}`, 'HL_INPUT')
  }
  return `${lineNumber}#${hashLine(text)}`
}

/**
 * Parse `<line>#<hash>`. Lowercase and Crockford lookalikes (O→0, I/L→1) are
 * accepted and canonicalized; everything else is rejected instead of guessed.
 * @param {unknown} raw
 * @param {string} [label]
 * @returns {{ lineNumber: number, hash: string }}
 */
export function parseAnchor(raw, label = 'anchor') {
  if (typeof raw !== 'string') {
    fail(`invalid ${label}: expected a string like "12#7K3M"`, 'HL_INPUT')
  }
  const value = raw.trim()
  const match = /^([1-9]\d*)#([0-9A-Za-z]{4})$/.exec(value)
  if (!match) {
    fail(`invalid ${label} "${raw}": expected LINE#HASH (for example "12#7K3M")`, 'HL_INPUT')
  }
  const lineNumber = Number(match[1])
  const hash = normalizeDigest(match[2])
  if (!Number.isSafeInteger(lineNumber)) {
    fail(`invalid ${label} "${raw}": line number is too large`, 'HL_INPUT')
  }
  if (hash === undefined) {
    fail(`invalid ${label} "${raw}": hash must use four Crockford base32 characters (0-9, A-H, J, K, M, N, P-T, V-Z)`, 'HL_INPUT')
  }
  return { lineNumber, hash }
}

/**
 * Split text into logical lines while retaining every EOL. A trailing newline
 * terminates the last line; it does not create an extra empty line. CRLF is
 * kept as a per-line EOL; a lone CR is part of the line text.
 * @param {string} text
 * @returns {Array<{ text: string, eol: '\n' | '\r\n' | '' }>}
 */
export function splitLines(text) {
  if (typeof text !== 'string') fail('file content must be a string', 'HL_INPUT')
  /** @type {Array<{ text: string, eol: '\n' | '\r\n' | '' }>} */
  const lines = []
  let start = 0
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) !== 10) continue
    let end = i
    let eol = '\n'
    if (end > start && text.charCodeAt(end - 1) === 13) {
      end -= 1
      eol = '\r\n'
    }
    lines.push({ text: text.slice(start, end), eol })
    start = i + 1
  }
  if (start < text.length) lines.push({ text: text.slice(start), eol: '' })
  return lines
}

/** @param {Array<{ eol: string }>} lines */
function dominantEol(lines) {
  let lf = 0
  let crlf = 0
  for (const line of lines) {
    if (line.eol === '\n') lf += 1
    else if (line.eol === '\r\n') crlf += 1
  }
  return crlf > lf ? '\r\n' : '\n'
}

function truncateLine(text, maxLineLength) {
  return text.length > maxLineLength
    ? `${text.slice(0, maxLineLength)}... (line truncated to ${maxLineLength} chars)`
    : text
}

function sliceToUtf8Bytes(text, maxBytes) {
  if (maxBytes <= 0) return ''
  if (Buffer.byteLength(text, 'utf8') <= maxBytes) return text
  let lo = 0
  let hi = text.length
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2)
    if (Buffer.byteLength(text.slice(0, mid), 'utf8') <= maxBytes) lo = mid
    else hi = mid - 1
  }
  // Never end a slice on the high half of a surrogate pair.
  if (lo > 0 && lo < text.length) {
    const prev = text.charCodeAt(lo - 1)
    const next = text.charCodeAt(lo)
    if (prev >= 0xD800 && prev <= 0xDBFF && next >= 0xDC00 && next <= 0xDFFF) lo -= 1
  }
  return text.slice(0, lo)
}

/**
 * Build one bounded hashline window. Anchors always hash the complete line,
 * even when the displayed text is truncated.
 * @param {string[]} rawLines raw line texts (without EOL)
 * @param {{
 *   offset: number, limit: number, maxLineLength: number, maxBytes: number,
 *   path?: string
 * }} options
 * @returns {Array<{ number: number, text: string, anchor: string }> & { total?: never }}
 */
export function buildReadWindow(rawLines, options) {
  if (!Array.isArray(rawLines) || rawLines.some(line => typeof line !== 'string')) {
    fail('rawLines must be an array of strings', 'HL_INPUT')
  }
  const {
    offset,
    limit,
    maxLineLength,
    maxBytes,
    path = '<file>',
  } = options
  if (!Number.isSafeInteger(offset) || offset < 1) fail('offset must be a positive integer', 'HL_INPUT')
  if (!Number.isSafeInteger(limit) || limit < 1) fail('limit must be a positive integer', 'HL_INPUT')
  if (!Number.isSafeInteger(maxLineLength) || maxLineLength < 1) fail('maxLineLength must be a positive integer', 'HL_INPUT')
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) fail('maxBytes must be a positive integer', 'HL_INPUT')

  const totalLines = rawLines.length
  if (offset > totalLines && !(totalLines === 0 && offset === 1)) {
    fail(`offset ${offset} is out of range for "${path}" (${totalLines} lines)`, 'HL_RANGE')
  }

  /** @type {Array<{ number: number, text: string, anchor: string }>} */
  const lines = []
  let bytes = 0
  let truncatedByBytes = false
  const last = Math.min(totalLines, offset - 1 + limit)

  for (let index = offset - 1; index < last; index++) {
    const fullText = rawLines[index]
    const anchor = formatAnchor(index + 1, fullText)
    let text = truncateLine(fullText, maxLineLength)
    const prefix = `${anchor}|`
    let size = Buffer.byteLength(prefix + text, 'utf8') + (lines.length > 0 ? 1 : 0)
    if (bytes + size > maxBytes) {
      if (lines.length > 0) {
        truncatedByBytes = true
        break
      }
      const room = maxBytes - Buffer.byteLength(prefix, 'utf8')
      if (room < 1) fail('maxBytes is too small to render one anchor and line', 'HL_CONFIG')
      text = sliceToUtf8Bytes(text, room)
      size = Buffer.byteLength(prefix + text, 'utf8')
      bytes += size
      lines.push({ number: index + 1, text, anchor })
      truncatedByBytes = true
      break
    }
    bytes += size
    lines.push({ number: index + 1, text, anchor })
  }

  return { lines, totalLines, truncatedByBytes }
}

/**
 * Streaming read scanner. Counts every logical line, hashes complete lines
 * incrementally for the requested window, caps memory per line to the display
 * limit, and computes the whole-file revision token from all chunk text.
 * Chunk boundaries may fall inside CRLF pairs or lines; CRLF is handled by
 * carrying a trailing CR between chunks.
 * @param {AsyncIterable<string>} chunks
 * @param {{ offset: number, limit: number, maxLineLength: number, maxBytes: number, path?: string }} options
 */
export async function scanHashlineChunks(chunks, options) {
  const {
    offset,
    limit,
    maxLineLength,
    maxBytes,
    path = '<file>',
  } = options
  if (!Number.isSafeInteger(offset) || offset < 1) fail('offset must be a positive integer', 'HL_INPUT')
  if (!Number.isSafeInteger(limit) || limit < 1) fail('limit must be a positive integer', 'HL_INPUT')
  if (!Number.isSafeInteger(maxLineLength) || maxLineLength < 1) fail('maxLineLength must be a positive integer', 'HL_INPUT')
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) fail('maxBytes must be a positive integer', 'HL_INPUT')

  const windowEnd = offset - 1 + limit
  const fileHash = createHash('sha256')
  const lines = []
  let bytes = 0
  let truncatedByBytes = false
  let windowClosed = false
  let lineNumber = 0
  let currentText = ''
  let currentLength = 0
  let currentHasher
  let lineHasAny = false
  let pendingCR = ''

  function beginLine() {
    currentText = ''
    currentLength = 0
    lineHasAny = false
    currentHasher = !windowClosed && lineNumber + 1 >= offset && lineNumber + 1 <= windowEnd
      ? createHash('sha256')
      : undefined
  }

  function feedSegment(segment) {
    if (segment.length === 0) return
    lineHasAny = true
    if (currentHasher === undefined) return
    currentHasher.update(segment, 'utf8')
    if (currentLength < maxLineLength) {
      const room = maxLineLength - currentLength
      currentText += segment.length <= room ? segment : segment.slice(0, room)
    }
    currentLength += segment.length
  }

  function finishLine() {
    lineNumber += 1
    if (currentHasher !== undefined) {
      const anchor = `${lineNumber}#${hashFromDigest(currentHasher.digest())}`
      const text = currentLength > maxLineLength
        ? `${currentText}... (line truncated to ${maxLineLength} chars)`
        : currentText
      const prefix = `${anchor}|`
      let size = Buffer.byteLength(prefix + text, 'utf8') + (lines.length > 0 ? 1 : 0)
      if (bytes + size > maxBytes) {
        if (lines.length > 0) {
          truncatedByBytes = true
          windowClosed = true
        } else {
          const room = maxBytes - Buffer.byteLength(prefix, 'utf8')
          if (room < 1) fail('maxBytes is too small to render one anchor and line', 'HL_CONFIG')
          const fitted = sliceToUtf8Bytes(text, room)
          bytes += Buffer.byteLength(prefix + fitted, 'utf8')
          lines.push({ number: lineNumber, text: fitted, anchor })
          truncatedByBytes = true
          windowClosed = true
        }
      } else {
        bytes += size
        lines.push({ number: lineNumber, text, anchor })
        if (lineNumber >= windowEnd) windowClosed = true
      }
    }
    beginLine()
  }

  beginLine()
  for await (const chunk of chunks) {
    if (typeof chunk !== 'string') fail('text stream yielded a non-string chunk', 'HL_INPUT')
    fileHash.update(chunk, 'utf8')
    let text = pendingCR + chunk
    pendingCR = ''
    if (text.endsWith('\r')) {
      pendingCR = '\r'
      text = text.slice(0, -1)
    }
    let start = 0
    for (;;) {
      const newline = text.indexOf('\n', start)
      if (newline === -1) break
      let segment = text.slice(start, newline)
      if (segment.endsWith('\r')) segment = segment.slice(0, -1)
      feedSegment(segment)
      finishLine()
      start = newline + 1
    }
    if (start < text.length) feedSegment(text.slice(start))
  }
  if (pendingCR !== '') {
    feedSegment(pendingCR)
    pendingCR = ''
  }
  if (lineHasAny) finishLine()

  const totalLines = lineNumber
  if (offset > totalLines && !(totalLines === 0 && offset === 1)) {
    fail(`offset ${offset} is out of range for "${path}" (${totalLines} lines)`, 'HL_RANGE')
  }
  return {
    lines,
    totalLines,
    truncatedByBytes,
    fileRevision: revisionFromDigest(fileHash.digest('base64url')),
  }
}

/**
 * Render the standard read envelope with hashline lines and the file revision
 * token that edit must echo back.
 * @param {string} path canonical path
 * @param {{ offset: number, totalLines: number, lines: Array<{number: number, text: string, anchor: string}>, truncatedByBytes: boolean, fileRevision?: string }} window
 */
export function formatReadEnvelope(path, window) {
  const { lines, offset, totalLines, truncatedByBytes, fileRevision: revision } = window
  const endLine = lines.at(-1)?.number ?? Math.max(0, offset - 1)
  let footer
  if (truncatedByBytes) {
    footer = `(Output capped. Showing lines ${offset}-${endLine}. Use offset=${endLine + 1} to continue.)`
  } else if (endLine < totalLines) {
    footer = `(Showing lines ${offset}-${endLine} of ${totalLines}. Use offset=${endLine + 1} to continue.)`
  } else {
    footer = `(End of file - total ${totalLines} lines)`
  }
  const body = lines.length > 0
    ? `${lines.map(line => `${line.anchor}|${line.text}`).join('\n')}\n\n${footer}`
    : footer
  const revisionLine = typeof revision === 'string' ? `\nfile_revision: ${revision}` : ''
  return `<path>${path}</path>\n<type>file</type>\n<content>\n${body}${revisionLine}\n</content>`
}

/**
 * Interpret edit content as line texts. CRLF becomes LF, one trailing newline
 * is ignored, and the empty string means zero lines (delete).
 * @param {string} content
 * @param {string} label
 * @returns {string[]}
 */
export function contentToLines(content, label) {
  if (typeof content !== 'string') fail(`${label} must be a string`, 'HL_INPUT')
  if (content === '') return []
  let normalized = content.replace(/\r\n/g, '\n')
  if (normalized.endsWith('\n')) normalized = normalized.slice(0, -1)
  return normalized.split('\n')
}

function assertKnownFields(edit, allowed, index, type) {
  for (const key of Object.keys(edit)) {
    if (!allowed.includes(key)) {
      fail(`edit #${index + 1} (${type}): unexpected field "${key}"; allowed fields: ${allowed.join(', ')}`, 'HL_INPUT')
    }
  }
}

function resolveAnchorInFile(raw, label, lines) {
  const parsed = parseAnchor(raw, label)
  if (parsed.lineNumber > lines.length) {
    if (lines.length === 0) {
      fail(`${label} "${raw}": the file is empty; use append to add content`, 'HL_RANGE')
    }
    fail(`${label} "${raw}": line ${parsed.lineNumber} is out of range (file has ${lines.length} lines); re-read the file`, 'HL_RANGE')
  }
  const actual = hashLine(lines[parsed.lineNumber - 1].text)
  if (actual !== parsed.hash) {
    fail(`stale ${label} "${raw}" — line ${parsed.lineNumber} is now "${parsed.lineNumber}#${actual}"; re-read the file before editing`, 'HL_STALE_ANCHOR')
  }
  return parsed.lineNumber
}

/**
 * Validate and apply one atomic batch of hashline edits against the supplied
 * file text. All anchors refer to the original file and all ranges are
 * inclusive. Nothing is mutated outside the returned new text.
 *
 * @param {string} originalText
 * @param {unknown[]} edits
 * @param {{ maxEdits?: number }} [options]
 * @returns {{
 *   afterText: string, changed: boolean, linesAdded: number, linesRemoved: number,
 *   lineDelta: number, beforeLineCount: number, afterLineCount: number,
 *   changedAnchors: string[], changedRanges: Array<{startLine: number, endLine: number}>
 * }}
 */
export function applyHashlineEdits(originalText, edits, options = {}) {
  if (typeof originalText !== 'string') fail('file content must be a string', 'HL_INPUT')
  if (!Array.isArray(edits) || edits.length === 0) {
    fail('edits must be a non-empty array', 'HL_INPUT')
  }
  if (options.maxEdits !== undefined && edits.length > options.maxEdits) {
    fail(`too many edits in one call (${edits.length} > ${options.maxEdits})`, 'HL_INPUT')
  }

  const beforeLines = splitLines(originalText)
  const replacementFor = [] // { index, start (0-based inclusive), end (exclusive), lines, order }
  const insertions = [] // { index, boundary (0..N), lines, order }

  for (let index = 0; index < edits.length; index++) {
    const edit = edits[index]
    if (!isPlainObject(edit)) fail(`edit #${index + 1} must be an object`, 'HL_INPUT')
    const type = edit.type
    if (typeof type !== 'string' || !EDIT_TYPES.has(type)) {
      fail(`edit #${index + 1}: type must be one of replace, delete, insert_before, insert_after, append`, 'HL_INPUT')
    }
    const prefix = `edit #${index + 1} (${type})`

    if (type === 'replace') {
      assertKnownFields(edit, ['type', 'start', 'end', 'content'], index, type)
      if (typeof edit.content !== 'string') fail(`${prefix}: content must be a string`, 'HL_INPUT')
      const startLine = resolveAnchorInFile(edit.start, `${prefix} start anchor`, beforeLines)
      const endLine = edit.end === undefined
        ? startLine
        : resolveAnchorInFile(edit.end, `${prefix} end anchor`, beforeLines)
      if (endLine < startLine) fail(`${prefix}: end line ${endLine} must not be before start line ${startLine}`, 'HL_INPUT')
      replacementFor.push({
        index,
        start: startLine - 1,
        end: endLine,
        lines: contentToLines(edit.content, `${prefix} content`),
        order: index,
      })
    } else if (type === 'delete') {
      assertKnownFields(edit, ['type', 'start', 'end'], index, type)
      const startLine = resolveAnchorInFile(edit.start, `${prefix} start anchor`, beforeLines)
      const endLine = edit.end === undefined
        ? startLine
        : resolveAnchorInFile(edit.end, `${prefix} end anchor`, beforeLines)
      if (endLine < startLine) fail(`${prefix}: end line ${endLine} must not be before start line ${startLine}`, 'HL_INPUT')
      replacementFor.push({ index, start: startLine - 1, end: endLine, lines: [], order: index })
    } else if (type === 'insert_before' || type === 'insert_after') {
      assertKnownFields(edit, ['type', 'anchor', 'content'], index, type)
      const anchorLine = resolveAnchorInFile(edit.anchor, `${prefix} anchor`, beforeLines)
      const lines = contentToLines(edit.content, `${prefix} content`)
      if (lines.length === 0) fail(`${prefix}: content must not be empty (use delete for removals)`, 'HL_INPUT')
      insertions.push({
        index,
        boundary: type === 'insert_before' ? anchorLine - 1 : anchorLine,
        lines,
        order: index,
      })
    } else {
      assertKnownFields(edit, ['type', 'content'], index, type)
      const lines = contentToLines(edit.content, `${prefix} content`)
      if (lines.length === 0) fail(`${prefix}: content must not be empty`, 'HL_INPUT')
      insertions.push({ index, boundary: beforeLines.length, lines, order: index })
    }
  }

  // Disjoint removals: sorted by start, compare each with the furthest end so far.
  const orderedRemovals = [...replacementFor].sort((a, b) => a.start - b.start || a.end - b.end)
  let widest
  for (const removal of orderedRemovals) {
    if (widest !== undefined && removal.start < widest.end) {
      fail(`edit #${removal.order + 1} overlaps edit #${widest.order + 1}; batch edits must target disjoint line ranges`, 'HL_RANGE')
    }
    if (widest === undefined || removal.end > widest.end) widest = removal
  }

  // A pure insertion may sit at a replacement range's start/end boundary, but
  // never strictly inside it. Same-boundary pure insertions keep edit order.
  for (const insertion of insertions) {
    const conflict = replacementFor.find(range => insertion.boundary > range.start && insertion.boundary < range.end)
    if (conflict !== undefined) {
      fail(
        `edit #${insertion.order + 1} inserts inside lines ${conflict.start + 1}-${conflict.end} targeted by edit #${conflict.order + 1}; `
        + 'anchor the insertion at the range boundary or combine it with the replacement',
        'HL_RANGE',
      )
    }
  }

  const insertionsAt = new Map()
  for (const insertion of insertions) {
    const bucket = insertionsAt.get(insertion.boundary)
    if (bucket === undefined) insertionsAt.set(insertion.boundary, [insertion])
    else bucket.push(insertion)
  }
  const replacementAt = new Map(replacementFor.map(range => [range.start, range]))
  const items = []
  const pushNew = (lines) => {
    for (const text of lines) items.push({ text, isNew: true })
  }

  for (let i = 0; i < beforeLines.length;) {
    for (const insertion of insertionsAt.get(i) ?? []) pushNew(insertion.lines)
    const replacement = replacementAt.get(i)
    if (replacement !== undefined) {
      pushNew(replacement.lines)
      i = replacement.end
    } else {
      items.push({ text: beforeLines[i].text, eol: beforeLines[i].eol, isNew: false })
      i += 1
    }
  }
  for (const insertion of insertionsAt.get(beforeLines.length) ?? []) pushNew(insertion.lines)

  const eol = dominantEol(beforeLines)
  const hadTrailingNewline = originalText.endsWith('\n')
  for (let i = 0; i < items.length; i++) {
    let itemEol = items[i].isNew ? eol : items[i].eol
    if (i < items.length - 1) {
      if (itemEol === '') itemEol = eol
    } else if (hadTrailingNewline) {
      if (itemEol === '') itemEol = eol
    } else {
      itemEol = ''
    }
    items[i].eol = itemEol
  }
  const afterText = items.map(item => item.text + item.eol).join('')

  const changedAnchors = []
  const changedRanges = []
  let rangeStart
  for (let i = 0; i < items.length; i++) {
    if (items[i].isNew) {
      changedAnchors.push(formatAnchor(i + 1, items[i].text))
      if (rangeStart === undefined) rangeStart = i + 1
    } else if (rangeStart !== undefined) {
      changedRanges.push({ startLine: rangeStart, endLine: i })
      rangeStart = undefined
    }
  }
  if (rangeStart !== undefined) changedRanges.push({ startLine: rangeStart, endLine: items.length })

  const linesAdded = items.filter(item => item.isNew).length
  const linesRemoved = replacementFor.reduce((sum, range) => sum + (range.end - range.start), 0)
  return {
    afterText,
    changed: afterText !== originalText,
    linesAdded,
    linesRemoved,
    lineDelta: items.length - beforeLines.length,
    beforeLineCount: beforeLines.length,
    afterLineCount: items.length,
    changedAnchors,
    changedRanges,
  }
}

function splitSegmentsWithEol(text) {
  const out = []
  let start = 0
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 10) {
      out.push(text.slice(start, i + 1))
      start = i + 1
    }
  }
  if (start < text.length) out.push(text.slice(start))
  return out
}

/**
 * Produce one minimal-prefix/suffix diff hunk for persisted edit-card metadata.
 * Multiple distant changes share one hunk; the diff stays exact.
 * @param {string} path
 * @param {string} beforeText
 * @param {string} afterText
 * @returns {Array<{ path: string, oldText: string, newText: string }>}
 */
export function buildDiffHunks(path, beforeText, afterText) {
  if (beforeText === afterText) return []
  const before = splitSegmentsWithEol(beforeText)
  const after = splitSegmentsWithEol(afterText)
  let prefix = 0
  while (prefix < before.length && prefix < after.length && before[prefix] === after[prefix]) prefix += 1
  let beforeEnd = before.length
  let afterEnd = after.length
  while (beforeEnd > prefix && afterEnd > prefix && before[beforeEnd - 1] === after[afterEnd - 1]) {
    beforeEnd -= 1
    afterEnd -= 1
  }
  return [{
    path,
    oldText: before.slice(prefix, beforeEnd).join(''),
    newText: after.slice(prefix, afterEnd).join(''),
  }]
}
