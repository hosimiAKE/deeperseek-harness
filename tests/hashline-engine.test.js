import test from 'node:test'
import assert from 'node:assert/strict'

import {
  HashlineError,
  HASH_ALPHABET,
  HASH_LENGTH,
  applyHashlineEdits,
  buildDiffHunks,
  buildReadWindow,
  contentToLines,
  formatAnchor,
  formatReadEnvelope,
  fileRevision,
  hashLine,
  parseAnchor,
  splitLines,
  scanHashlineChunks,
} from '../src/hashline/engine.js'

function anchorAt(text, lineNumber) {
  return formatAnchor(lineNumber, splitLines(text)[lineNumber - 1].text)
}

function anchorsOf(text) {
  return splitLines(text).map((line, i) => formatAnchor(i + 1, line.text))
}

function apply(text, edits, options) {
  return applyHashlineEdits(text, edits, options)
}

test('hashLine is deterministic 4-char Crockford base32 over exact content', () => {
  assert.equal(hashLine('hello'), '4SK5')
  assert.equal(hashLine('hello').length, HASH_LENGTH)
  assert.match(hashLine('hello'), /^[0-9A-HJKMNP-TV-Z]{4}$/)
  for (const ch of hashLine('hello')) assert.ok(HASH_ALPHABET.includes(ch))
  assert.equal(hashLine('one'), 'C9TE')
  assert.notEqual(hashLine('x'), hashLine('x '))
  assert.notEqual(hashLine('x'), hashLine('x\r'))
  assert.notEqual(hashLine('你好'), hashLine('你 好'))
  assert.equal(hashLine('😀 café'), hashLine('😀 café'))
})

test('formatAnchor / parseAnchor canonicalize case and Crockford lookalikes', () => {
  assert.equal(formatAnchor(1, 'hello'), '1#4SK5')
  assert.equal(formatAnchor(12, 'hello'), '12#4SK5')
  assert.deepEqual(parseAnchor('12#4sk5'), { lineNumber: 12, hash: '4SK5' })
  const canonical = formatAnchor(9, 'zero one')
  const [lineNumber, hash] = canonical.split('#')
  let lookalike = hash
  if (lookalike.includes('0')) lookalike = lookalike.replace('0', 'O')
  if (lookalike.includes('1')) lookalike = lookalike.replace('1', 'L')
  assert.equal(parseAnchor(`${lineNumber}#${lookalike}`).hash, hash)
  assert.deepEqual(parseAnchor(`  ${canonical}  `), { lineNumber: 9, hash })

  for (const bad of ['0#4SK5', '1#4SK', '1#4SK55', '1#UUUU', '1#4SK!', '01#4SK5', '#4SK5', '1#', '', null, undefined, 42]) {
    assert.throws(() => parseAnchor(bad), HashlineError)
  }
})

test('splitLines preserves EOL, blank lines, CRLF, and trailing-newline semantics', () => {
  assert.deepEqual(splitLines(''), [])
  assert.deepEqual(splitLines('a'), [{ text: 'a', eol: '' }])
  assert.deepEqual(splitLines('a\n'), [{ text: 'a', eol: '\n' }])
  assert.deepEqual(splitLines('a\n\n'), [{ text: 'a', eol: '\n' }, { text: '', eol: '\n' }])
  assert.deepEqual(splitLines('\n'), [{ text: '', eol: '\n' }])
  assert.deepEqual(splitLines('a\r\nb\nc'), [
    { text: 'a', eol: '\r\n' },
    { text: 'b', eol: '\n' },
    { text: 'c', eol: '' },
  ])
  assert.deepEqual(splitLines('a\rb\n'), [{ text: 'a\rb', eol: '\n' }])
})

test('buildReadWindow returns anchors for the selected window and preserves total lines', () => {
  const lines = ['alpha', 'beta', 'gamma', 'delta', 'epsilon']
  const window = buildReadWindow(lines, { offset: 2, limit: 2, maxLineLength: 2000, maxBytes: 51200, path: 'x.txt' })
  assert.equal(window.totalLines, 5)
  assert.equal(window.truncatedByBytes, false)
  assert.deepEqual(window.lines.map(line => line.number), [2, 3])
  assert.deepEqual(window.lines.map(line => line.anchor), [formatAnchor(2, 'beta'), formatAnchor(3, 'gamma')])
  assert.ok(window.lines.every(line => /^\d+#[0-9A-HJKMNP-TV-Z]{4}\|/.test(`${line.anchor}|`)))
  const envelope = formatReadEnvelope('C:/tmp/x.txt', { ...window, offset: 2 })
  assert.match(envelope, /^<path>C:\/tmp\/x\.txt<\/path>\n<type>file<\/type>\n<content>\n2#/)
  assert.ok(envelope.includes('2#') && envelope.includes('|beta'))
  assert.match(envelope, /\(Showing lines 2-3 of 5\. Use offset=4 to continue\.\)\n<\/content>$/)

  const empty = buildReadWindow([], { offset: 1, limit: 10, maxLineLength: 100, maxBytes: 1000 })
  assert.equal(empty.totalLines, 0)
  assert.deepEqual(empty.lines, [])
  assert.match(formatReadEnvelope('empty', { ...empty, offset: 1 }), /\(End of file - total 0 lines\)\n<\/content>$/)
})

test('buildReadWindow hashes the complete line even when display text is truncated', () => {
  const base = 'a'.repeat(30)
  const longA = `${base}A`
  const longB = `${base}B`
  const window = buildReadWindow([longA, longB], {
    offset: 1, limit: 10, maxLineLength: 10, maxBytes: 10000, path: 'long.txt',
  })
  assert.equal(window.lines[0].anchor, formatAnchor(1, longA))
  assert.equal(window.lines[1].anchor, formatAnchor(2, longB))
  assert.notEqual(window.lines[0].anchor, window.lines[1].anchor)
  assert.match(window.lines[0].text, /^aaaaaaaaaa\.\.\. \(line truncated to 10 chars\)$/)
  assert.equal(window.lines[0].text.slice(0, 10), window.lines[1].text.slice(0, 10))
})

test('buildReadWindow enforces byte caps while counting all lines', () => {
  const lines = Array.from({ length: 12 }, (_, i) => `line-${i}-${'x'.repeat(40)}`)
  const window = buildReadWindow(lines, { offset: 1, limit: 12, maxLineLength: 2000, maxBytes: 180, path: 'cap.txt' })
  assert.equal(window.totalLines, 12)
  assert.equal(window.truncatedByBytes, true)
  assert.ok(window.lines.length >= 1 && window.lines.length < 12)
  let renderedBytes = 0
  for (const line of window.lines) renderedBytes += Buffer.byteLength(`${line.anchor}|${line.text}`, 'utf8') + (renderedBytes === 0 ? 0 : 1)
  assert.ok(renderedBytes <= 180)
  const envelope = formatReadEnvelope('cap.txt', { ...window, offset: 1 })
  assert.match(envelope, /\(Output capped\. Showing lines 1-\d+\. Use offset=\d+ to continue\.\)/)

  const tiny = buildReadWindow(['😀'.repeat(100)], { offset: 1, limit: 10, maxLineLength: 2000, maxBytes: 40, path: 'tiny' })
  assert.equal(tiny.lines.length, 1)
  assert.equal(tiny.truncatedByBytes, true)
  assert.ok(Buffer.byteLength(`${tiny.lines[0].anchor}|${tiny.lines[0].text}`, 'utf8') <= 40)
  assert.equal(tiny.lines[0].anchor, formatAnchor(1, '😀'.repeat(100)))
})

test('buildReadWindow rejects invalid windows and out-of-range offsets', () => {
  assert.throws(() => buildReadWindow(['a'], { offset: 2, limit: 1, maxLineLength: 10, maxBytes: 100 }), /out of range/)
  assert.throws(() => buildReadWindow([], { offset: 2, limit: 1, maxLineLength: 10, maxBytes: 100 }), /out of range/)
  assert.throws(() => buildReadWindow(['a'], { offset: 0, limit: 1, maxLineLength: 10, maxBytes: 100 }), /positive integer/)
  assert.throws(() => buildReadWindow(['a'], { offset: 1, limit: 0, maxLineLength: 10, maxBytes: 100 }), /positive integer/)
})

test('contentToLines ignores one trailing newline and normalizes CRLF', () => {
  assert.deepEqual(contentToLines('', 'c'), [])
  assert.deepEqual(contentToLines('\n', 'c'), [''])
  assert.deepEqual(contentToLines('a\nb', 'c'), ['a', 'b'])
  assert.deepEqual(contentToLines('a\nb\n', 'c'), ['a', 'b'])
  assert.deepEqual(contentToLines('a\n\n', 'c'), ['a', ''])
  assert.deepEqual(contentToLines('a\r\nb\r\n', 'c'), ['a', 'b'])
  assert.deepEqual(contentToLines('\r\n', 'c'), [''])
})

test('replace replaces a whole inclusive range and returns anchors for new lines', () => {
  const before = 'one\ntwo\nthree\nfour\n'
  const result = apply(before, [{
    type: 'replace',
    start: anchorAt(before, 2),
    end: anchorAt(before, 3),
    content: 'TWO\nTHREE\nEXTRA\n',
  }])
  assert.equal(result.afterText, 'one\nTWO\nTHREE\nEXTRA\nfour\n')
  assert.equal(result.changed, true)
  assert.equal(result.linesAdded, 3)
  assert.equal(result.linesRemoved, 2)
  assert.equal(result.lineDelta, 1)
  assert.deepEqual(result.changedAnchors, anchorsOf(result.afterText).slice(1, 4))
  assert.deepEqual(result.changedRanges, [{ startLine: 2, endLine: 4 }])
})

test('replace and delete accept end omitted, empty content, and delete whole file', () => {
  const before = 'one\ntwo\nthree\n'
  const single = apply(before, [{ type: 'replace', start: anchorAt(before, 2), content: 'TWO' }])
  assert.equal(single.afterText, 'one\nTWO\nthree\n')

  const deleteByContent = apply(before, [{
    type: 'replace', start: anchorAt(before, 1), end: anchorAt(before, 2), content: '',
  }])
  assert.equal(deleteByContent.afterText, 'three\n')
  assert.equal(deleteByContent.linesRemoved, 2)
  assert.equal(deleteByContent.linesAdded, 0)

  const deleteLine = apply(before, [{ type: 'delete', start: anchorAt(before, 2) }])
  assert.equal(deleteLine.afterText, 'one\nthree\n')
  assert.deepEqual(deleteLine.changedAnchors, [])

  const empty = apply(before, [{
    type: 'delete', start: anchorAt(before, 1), end: anchorAt(before, 3),
  }])
  assert.equal(empty.afterText, '')
  assert.equal(empty.lineDelta, -3)
  assert.equal(empty.changedAnchors.length, 0)
})

test('insert_before, insert_after, and append operate at the intended positions', () => {
  const before = 'one\ntwo\nthree\n'
  const beforeResult = apply(before, [{
    type: 'insert_before', anchor: anchorAt(before, 2), content: 'between-a\nbetween-b',
  }])
  assert.equal(beforeResult.afterText, 'one\nbetween-a\nbetween-b\ntwo\nthree\n')

  const afterResult = apply(before, [{
    type: 'insert_after', anchor: anchorAt(before, 2), content: 'after-two',
  }])
  assert.equal(afterResult.afterText, 'one\ntwo\nafter-two\nthree\n')

  const appendResult = apply(before, [{ type: 'append', content: 'four\nfive\n' }])
  assert.equal(appendResult.afterText, 'one\ntwo\nthree\nfour\nfive\n')

  const noNewline = 'one\ntwo'
  assert.equal(apply(noNewline, [{ type: 'append', content: 'three' }]).afterText, 'one\ntwo\nthree')
  assert.equal(apply(noNewline, [{ type: 'append', content: 'three\n' }]).afterText, 'one\ntwo\nthree')
  assert.equal(apply('', [{ type: 'append', content: 'first\nsecond\n' }]).afterText, 'first\nsecond')
  assert.deepEqual(apply('', [{ type: 'append', content: 'first\nsecond' }]).changedAnchors, anchorsOf('first\nsecond'))
})

test('batch edits all reference the original file and compose single-boundary operations', () => {
  const before = 'a\nb\nc\nd\ne\nf\n'
  const result = apply(before, [
    { type: 'insert_after', anchor: anchorAt(before, 1), content: 'after-a' },
    { type: 'replace', start: anchorAt(before, 2), end: anchorAt(before, 3), content: 'B-C' },
    { type: 'insert_before', anchor: anchorAt(before, 4), content: 'before-d' },
    { type: 'delete', start: anchorAt(before, 5), end: anchorAt(before, 6) },
    { type: 'append', content: 'tail' },
  ])
  assert.equal(result.afterText, 'a\nafter-a\nB-C\nbefore-d\nd\ntail\n')
  assert.equal(result.linesAdded, 4)
  assert.equal(result.linesRemoved, 4)
  assert.equal(result.lineDelta, 0)
  assert.deepEqual(result.changedRanges, [
    { startLine: 2, endLine: 4 },
    { startLine: 6, endLine: 6 },
  ])
})

test('same-boundary insertions keep edit order; replace boundaries stay outside replaced output', () => {
  const before = 'a\nb\nc\nd\n'
  const ordered = apply(before, [
    { type: 'insert_after', anchor: anchorAt(before, 1), content: 'second-in-list' },
    { type: 'insert_after', anchor: anchorAt(before, 1), content: 'third-in-list' },
    { type: 'insert_before', anchor: anchorAt(before, 2), content: 'first-in-list' },
  ])
  assert.equal(ordered.afterText, 'a\nsecond-in-list\nthird-in-list\nfirst-in-list\nb\nc\nd\n')

  const boundary = apply(before, [
    { type: 'insert_before', anchor: anchorAt(before, 2), content: 'before-replace' },
    { type: 'replace', start: anchorAt(before, 2), end: anchorAt(before, 3), content: 'B-C' },
    { type: 'insert_after', anchor: anchorAt(before, 3), content: 'after-replace' },
  ])
  assert.equal(boundary.afterText, 'a\nbefore-replace\nB-C\nafter-replace\nd\n')
})

test('overlapping ranges and insertions strictly inside replacements are rejected', () => {
  const before = 'a\nb\nc\nd\n'
  assert.throws(() => apply(before, [
    { type: 'replace', start: anchorAt(before, 2), end: anchorAt(before, 3), content: 'x' },
    { type: 'replace', start: anchorAt(before, 3), end: anchorAt(before, 4), content: 'y' },
  ]), /overlaps/)

  assert.throws(() => apply(before, [
    { type: 'replace', start: anchorAt(before, 2), end: anchorAt(before, 4), content: 'x' },
    { type: 'insert_before', anchor: anchorAt(before, 3), content: 'inside' },
  ]), /inserts inside/)
})

test('stale anchors, out-of-range lines, and malformed edits fail without producing new text', () => {
  const before = 'one\ntwo\nthree\n'
  const stale = new HashlineError('no', 'HL_TEST')
  assert.throws(() => apply(before, [{
    type: 'replace', start: formatAnchor(2, 'different'), content: 'x',
  }]), error => error instanceof HashlineError && error.code === 'HL_STALE_ANCHOR' && /re-read the file/.test(error.message))

  assert.throws(() => apply(before, [{
    type: 'delete', start: anchorAt(before, 1), end: `99#${hashLine('x')}`,
  }]), /out of range/)

  assert.throws(() => apply('', [{ type: 'delete', start: '1#4SK5' }]), /file is empty; use append/)

  assert.throws(() => apply(before, [{ type: 'append', content: 'ok' }, { type: 'replace', start: anchorAt(before, 2), content: 'new' }, {
    type: 'delete', start: formatAnchor(3, 'stale'), content: undefined,
  }]), /unexpected field "content"/)

  assert.throws(() => apply(before, [{
    type: 'replace', start: anchorAt(before, 3), end: anchorAt(before, 2), content: 'x',
  }]), /must not be before/)

  assert.throws(() => apply(before, [{ type: 'bogus' }]), /type must be one of/)
  assert.throws(() => apply(before, [{ type: 'insert_before', anchor: anchorAt(before, 1), content: '' }]), /must not be empty/)
  assert.throws(() => apply(before, [{ type: 'append', content: '' }]), /must not be empty/)
  assert.throws(() => apply(before, [{ type: 'replace', start: anchorAt(before, 1) }]), /content must be a string/)
  assert.throws(() => apply(before, [{ type: 'delete', start: anchorAt(before, 1), content: '' }]), /unexpected field "content"/)
  assert.throws(() => apply(before, []), /non-empty array/)
  assert.throws(() => apply(before, [{ type: 'append', content: 'x' }], { maxEdits: 0 }), /too many edits/)
})

test('CRLF, mixed EOL, BOM, and trailing-newline state are preserved', () => {
  const crlf = 'a\r\nb\r\nc\r\n'
  const replaced = apply(crlf, [{ type: 'replace', start: anchorAt(crlf, 2), content: 'x\ny' }])
  assert.equal(replaced.afterText, 'a\r\nx\r\ny\r\nc\r\n')
  assert.deepEqual(replaced.changedAnchors, [
    `2#${hashLine('x')}`,
    `3#${hashLine('y')}`,
  ])

  const mixed = 'a\r\nb\nc'
  const mixedResult = apply(mixed, [{ type: 'replace', start: anchorAt(mixed, 2), content: 'B\nB2' }])
  assert.equal(mixedResult.afterText, 'a\r\nB\nB2\nc')

  const noTrailing = 'a\nb'
  assert.equal(apply(noTrailing, [{ type: 'replace', start: anchorAt(noTrailing, 2), content: 'B\nB2' }]).afterText, 'a\nB\nB2')
  const withTrailing = 'a\nb\n'
  assert.equal(apply(withTrailing, [{ type: 'replace', start: anchorAt(withTrailing, 2), content: 'B\nB2' }]).afterText, 'a\nB\nB2\n')

  const bom = '\uFEFFalpha\nbeta\n'
  assert.equal(apply(bom, [{ type: 'replace', start: anchorAt(bom, 2), content: 'BETA' }]).afterText, '\uFEFFalpha\nBETA\n')
  assert.equal(anchorAt(bom, 1), `1#${hashLine('\uFEFFalpha')}`)
})

test('duplicate line content is addressed by line number as well as hash', () => {
  const text = 'same\nsame\nsame\n'
  const result = apply(text, [{ type: 'delete', start: anchorAt(text, 2) }])
  assert.equal(result.afterText, 'same\nsame\n')
  assert.equal(formatAnchor(1, 'same'), formatAnchor(2, 'same').replace(/^2#/, '1#'))
  assert.notEqual(formatAnchor(1, 'same'), formatAnchor(2, 'same'))
})

test('a replacement with identical text reports changed=false and no other edit leaks through', () => {
  const text = 'one\ntwo\n'
  const same = apply(text, [{ type: 'replace', start: anchorAt(text, 1), content: 'one' }])
  assert.equal(same.changed, false)
  assert.equal(same.afterText, text)
  assert.equal(same.linesAdded, 1)
  assert.equal(same.linesRemoved, 1)
})

test('buildDiffHunks keeps only changed lines plus their exact EOL', () => {
  assert.deepEqual(buildDiffHunks('same.txt', 'same\n', 'same\n'), [])
  assert.deepEqual(buildDiffHunks('file.txt', 'a\nb\nc\n', 'a\nB\nc\n'), [
    { path: 'file.txt', oldText: 'b\n', newText: 'B\n' },
  ])
  assert.deepEqual(buildDiffHunks('new.txt', '', 'a\nb\n'), [{ path: 'new.txt', oldText: '', newText: 'a\nb\n' }])
  assert.deepEqual(buildDiffHunks('crlf.txt', 'a\r\nb\r\n', 'a\r\nx\r\nb\r\n'), [
    { path: 'crlf.txt', oldText: '', newText: 'x\r\n' },
  ])
})

async function* chunksOf(text, size = 3) {
  const units = Array.from(text)
  for (let i = 0; i < units.length; i += size) yield units.slice(i, i + size).join('')
}

test('fileRevision is deterministic, opaque, and changes on any edit', () => {
  const revision = fileRevision('one\ntwo\n')
  assert.match(revision, /^r1-[A-Za-z0-9_-]{22}$/)
  assert.equal(revision, fileRevision('one\ntwo\n'))
  assert.notEqual(revision, fileRevision('one\nTWO\n'))
  assert.notEqual(revision, fileRevision('one\ntwo'))
  assert.notEqual(fileRevision(''), fileRevision('\n'))
  assert.match(fileRevision(''), /^r1-[A-Za-z0-9_-]{22}$/)
})

test('scanHashlineChunks streams arbitrary chunk boundaries and matches the synchronous window', async () => {
  const samples = [
    'alpha\nbeta\ngamma\n',
    'a\r\nb\nc',
    '\n\nlast',
    'x'.repeat(35) + 'Y\nz',
    'a\r',
    'a\r\r\nnext\r\n\r\nlast\n',
    '',
  ]
  for (const text of samples) {
    for (const size of [1, 2, 5, 500]) {
      const options = { offset: 1, limit: 100, maxLineLength: 10, maxBytes: 51200, path: 'stream.txt' }
      const streamed = await scanHashlineChunks(chunksOf(text, size), options)
      const sync = buildReadWindow(splitLines(text).map(line => line.text), options)
      assert.deepEqual(streamed.lines, sync.lines, `lines for ${JSON.stringify(text)} chunk=${size}`)
      assert.equal(streamed.totalLines, sync.totalLines)
      assert.equal(streamed.truncatedByBytes, sync.truncatedByBytes)
      assert.equal(streamed.fileRevision, fileRevision(text))
      for (const line of streamed.lines) {
        assert.equal(line.anchor, anchorAt(text, line.number))
      }
    }
  }
})

test('scanHashlineChunks handles partial windows, byte caps, and invalid windows', async () => {
  const text = 'l1\nl2\nl3\nl4\nl5\n'
  const options = { offset: 2, limit: 2, maxLineLength: 2000, maxBytes: 51200, path: 'w' }
  const streamed = await scanHashlineChunks(chunksOf(text, 2), options)
  assert.deepEqual(streamed.lines.map(line => line.number), [2, 3])
  assert.equal(streamed.totalLines, 5)

  const long = Array.from({ length: 10 }, (_, i) => `line-${i}-${'x'.repeat(40)}`).join('\n')
  const byteOptions = { offset: 1, limit: 10, maxLineLength: 2000, maxBytes: 180, path: 'cap' }
  const capped = await scanHashlineChunks(chunksOf(long, 7), byteOptions)
  const syncCapped = buildReadWindow(splitLines(long).map(line => line.text), byteOptions)
  assert.equal(capped.truncatedByBytes, true)
  assert.deepEqual(capped.lines, syncCapped.lines)
  assert.equal(capped.totalLines, syncCapped.totalLines)

  await assert.rejects(() => scanHashlineChunks(chunksOf('a\n'), { ...options, offset: 2, limit: 1 }), /out of range/)
  await assert.rejects(() => scanHashlineChunks(chunksOf(''), { ...options, offset: 2, limit: 1 }), /out of range/)
  await assert.rejects(() => scanHashlineChunks((async function* () { yield 42 })(), options), /non-string chunk/)
})

test('formatReadEnvelope renders file_revision only when supplied', () => {
  const window = buildReadWindow(['a'], { offset: 1, limit: 10, maxLineLength: 10, maxBytes: 100 })
  const withRevision = formatReadEnvelope('f', { ...window, offset: 1, fileRevision: 'r1-abcdefghijklmnopqrstuv' })
  assert.ok(withRevision.endsWith('(End of file - total 1 lines)\nfile_revision: r1-abcdefghijklmnopqrstuv\n</content>'))
  const withoutRevision = formatReadEnvelope('f', { ...window, offset: 1 })
  assert.ok(withoutRevision.endsWith('(End of file - total 1 lines)\n</content>'))
})
