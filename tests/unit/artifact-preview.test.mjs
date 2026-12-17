import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  PreviewLimitError, PreviewProbeError, formatPreviewJson, previewKindFor, previewLineCount, renderPreviewText,
} from '../../packages/platform-core/dist/index.js'
import { artifactPreviewKindFor, artifactPreviewLimits } from '../../packages/contracts/dist/public/index.js'
import { previewGateFor, previewKindLabel } from '../../packages/react-app/dist/features/deliveries/preview-policy.js'

test('preview kind mapping requires extension and media type to agree', () => {
  assert.equal(previewKindFor('result.md', 'text/markdown'), 'markdown')
  assert.equal(previewKindFor('notes.TXT', 'text/plain'), 'text')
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

test('client preview gate disables unsupported or oversized artifacts with download guidance', () => {
  const base = { artifact_id: 'a1', media_type: 'text/plain', size_bytes: 10 }
  assert.deepEqual(previewGateFor({ ...base, name: 'notes.txt' }), { enabled: true })
  assert.deepEqual(previewGateFor({ ...base, name: 'table.csv', media_type: 'text/csv' }), { enabled: true })
  assert.deepEqual(previewGateFor({ ...base, name: 'table.tsv', media_type: 'text/tab-separated-values' }), { enabled: true })
  assert.deepEqual(previewGateFor({ ...base, name: 'report.pdf', media_type: 'application/pdf' }), {
    enabled: false, reason: '仅支持另存下载',
  })
  assert.deepEqual(previewGateFor({ ...base, name: 'data.json', media_type: 'text/plain' }), {
    enabled: false, reason: '仅支持另存下载',
  })
  assert.deepEqual(previewGateFor({
    ...base, name: 'big.txt', size_bytes: artifactPreviewLimits.maxBytes + 1,
  }), { enabled: false, reason: '超出预览上限，请另存下载' })
  assert.equal(previewKindLabel('markdown'), 'Markdown 文档')
  assert.equal(previewKindLabel('text'), '纯文本')
  assert.equal(previewKindLabel('json'), 'JSON')
  assert.equal(previewKindLabel('csv'), 'CSV 文本')
  assert.equal(previewKindLabel('tsv'), 'TSV 文本')
})
