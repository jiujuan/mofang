import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  PreviewLimitError, PreviewProbeError, formatPreviewJson, preparePreviewText, previewKindFor, previewLineCount,
  renderPreviewText,
} from '@mofang/platform-core'
import { artifactPreviewKindFor, artifactPreviewLimits } from '@mofang/contracts/public'
import { previewGateFor, previewKindLabel } from '@mofang/react-app/features/deliveries/preview-policy'

test('preview kind mapping requires extension and media type to agree', () => {
  assert.equal(previewKindFor('result.md', 'text/markdown'), 'markdown')
  assert.equal(previewKindFor('notes.TXT', 'text/plain'), 'text')
  assert.equal(previewKindFor('server.log', 'text/plain'), 'text')
  assert.equal(artifactPreviewKindFor('readme.text', 'text/plain'), 'text')
  assert.equal(previewKindFor('data.json', 'application/json'), 'json')
  assert.equal(artifactPreviewKindFor('table.csv', 'text/csv'), 'csv')
  assert.equal(artifactPreviewKindFor('table.tsv', 'text/tab-separated-values'), 'tsv')
  assert.equal(previewKindFor('data.json', 'text/plain'), undefined)
  assert.equal(previewKindFor('report.pdf', 'application/pdf'), undefined)
  assert.equal(previewKindFor('no-extension', 'text/plain'), undefined)
})

test('JSON formatting keeps raw numbers, duplicate keys and escapes while adding layout', () => {
  const raw = String.raw`{"big":12345678901234567890,"html":"<script>alert(1)</script>","escape":"a\nb","dup":1,"dup":2,"empty":{},"list":[1,{"x":true}]}`
  const formatted = formatPreviewJson(raw)
  assert.equal(formatted, [
    '{',
    '  "big": 12345678901234567890,',
    '  "html": "<script>alert(1)</script>",',
    '  "escape": "a\\nb",',
    '  "dup": 1,',
    '  "dup": 2,',
    '  "empty": {},',
    '  "list": [',
    '    1,',
    '    {',
    '      "x": true',
    '    }',
    '  ]',
    '}',
  ].join('\n'))
  assert.equal(renderPreviewText('json', raw), formatted)
  assert.equal(previewLineCount(formatted), 14)
})

test('JSON formatting stops before excessive lines or characters', () => {
  const nested = '['.repeat(2100) + ']'.repeat(2100)
  assert.throws(() => formatPreviewJson(nested, { maxLines: 2000 }), PreviewLimitError)
  assert.throws(() => renderPreviewText('json', '["' + 'x'.repeat(50) + '"]', { maxChars: 20 }), PreviewLimitError)
})

test('content probing rejects invalid JSON and binary controls but keeps inert markup as text', () => {
  for (const raw of ['{not json', String.raw`{"broken":}`, '']) {
    assert.throws(() => renderPreviewText('json', raw), PreviewProbeError)
  }
  for (const raw of ['ok\u0000bad', 'bad\u0001text', 'escape\u001b[31m']) {
    assert.throws(() => renderPreviewText('text', raw), PreviewProbeError)
  }
  const html = '<script>window.previewExecuted = true</script>\n<img src="https://example.test/x.png">\n[链接](file:///private.md)'
  assert.equal(renderPreviewText('text', html), html)
  assert.equal(renderPreviewText('csv', 'a,b\n<script>x</script>'), 'a,b\n<script>x</script>')
  assert.equal(renderPreviewText('tsv', 'a\tb\n1\t2'), 'a\tb\n1\t2')
  assert.equal(renderPreviewText('text', 'a\tb\r\nc'), 'a\tb\r\nc')
})

test('preview line counting normalizes CRLF and trailing breaks', () => {
  assert.equal(previewLineCount('single'), 1)
  assert.equal(previewLineCount('a\nb'), 2)
  assert.equal(previewLineCount('a\r\nb\r\nc'), 3)
  assert.equal(previewLineCount('a\n'), 2)
  assert.equal(previewLineCount('a\rb'), 2)
})

test('client preview gate keeps safe kinds previewable and disables unsupported kinds', () => {
  const base = { artifact_id: 'a1', media_type: 'text/plain', size_bytes: 10 }
  assert.deepEqual(previewGateFor({ ...base, name: 'notes.txt' }), { enabled: true })
  assert.deepEqual(previewGateFor({ ...base, name: 'server.log' }), { enabled: true })
  assert.deepEqual(previewGateFor({ ...base, name: 'notes.text' }), { enabled: true })
  assert.deepEqual(previewGateFor({ ...base, name: 'table.csv', media_type: 'text/csv' }), { enabled: true })
  assert.deepEqual(previewGateFor({ ...base, name: 'table.tsv', media_type: 'text/tab-separated-values' }), { enabled: true })
  assert.deepEqual(previewGateFor({ ...base, name: 'report.pdf', media_type: 'application/pdf' }), {
    enabled: false, reason: '仅支持另存下载',
  })
  assert.deepEqual(previewGateFor({ ...base, name: 'data.json', media_type: 'text/plain' }), {
    enabled: false, reason: '仅支持另存下载',
  })
  // Oversized safe kinds stay previewable because the host truncates them and flags the result.
  assert.deepEqual(previewGateFor({
    ...base, name: 'big.txt', size_bytes: artifactPreviewLimits.maxBytes + 1,
  }), { enabled: true })
  assert.equal(previewKindLabel('markdown'), 'Markdown 文档')
  assert.equal(previewKindLabel('text'), '纯文本')
  assert.equal(previewKindLabel('json'), 'JSON')
  assert.equal(previewKindLabel('csv'), 'CSV 文本')
  assert.equal(previewKindLabel('tsv'), 'TSV 文本')
})

const previewCaps = { maxChars: artifactPreviewLimits.maxBytes, maxLines: artifactPreviewLimits.maxLines }

test('bounded text preview truncates oversized content with an explicit flag', () => {
  const long = 'x'.repeat(artifactPreviewLimits.maxBytes + 10)
  const bounded = preparePreviewText('text', long, previewCaps)
  assert.equal(bounded.text.length, artifactPreviewLimits.maxBytes)
  assert.equal(bounded.truncated, true)
  const manyLines = Array.from({ length: artifactPreviewLimits.maxLines + 5 }, (_, index) => `line ${index}`).join('\n')
  const lines = preparePreviewText('text', manyLines, previewCaps)
  assert.equal(previewLineCount(lines.text), artifactPreviewLimits.maxLines)
  assert.equal(lines.truncated, true)
  const small = preparePreviewText('text', 'a\tb\r\nc', previewCaps)
  assert.deepEqual(small, { text: 'a\tb\r\nc', truncated: false })
})

test('bounded text preview does not split surrogate pairs at the cut', () => {
  const emoji = '😀'
  const fitted = preparePreviewText('text', emoji.repeat(4), { maxChars: 5, maxLines: 10 })
  assert.equal(fitted.truncated, true)
  assert.equal(fitted.text, emoji.repeat(2))
})

test('bounded JSON preview formats readable output and truncates instead of rejecting oversize', () => {
  const raw = JSON.stringify({ list: Array.from({ length: 500 }, (_, index) => ({ index, text: 'value-' + index })) })
  const bounded = preparePreviewText('json', raw, { maxChars: 200, maxLines: 2000 })
  assert.equal(bounded.truncated, true)
  assert.ok(bounded.text.length <= 200)
  assert.ok(bounded.text.startsWith('{'))
  const lineCapped = preparePreviewText('json', raw, { maxChars: 1024 * 1024, maxLines: 20 })
  assert.equal(lineCapped.truncated, true)
  assert.ok(previewLineCount(lineCapped.text) <= 20)
  const small = preparePreviewText('json', '{"a":1}', previewCaps)
  assert.equal(small.truncated, false)
  assert.equal(small.text, '{\n  "a": 1\n}')
})

test('bounded preview rejects binary controls and invalid JSON but keeps markup inert', () => {
  assert.throws(() => preparePreviewText('text', 'bad\u0000text', previewCaps), PreviewProbeError)
  assert.throws(() => preparePreviewText('json', '{"broken":}', previewCaps), PreviewProbeError)
  const html = '<script>window.previewExecuted = true</script>\n<iframe src="https://example.test/"></iframe>'
  const prepared = preparePreviewText('text', html, previewCaps)
  assert.equal(prepared.text, html)
})
