import assert from 'node:assert/strict'
import { test } from 'node:test'
import { stabilizeStreamingMarkdown } from '@mofang/react-app/features/task-detail/streaming-markdown'

test('stabilize closes unclosed fences, inline code and emphasis only while streaming', () => {
  assert.equal(stabilizeStreamingMarkdown('```js\nconst a = 1', true), '```js\nconst a = 1\n```')
  assert.equal(stabilizeStreamingMarkdown('```js\nconst a = 1\n```', true), '```js\nconst a = 1\n```')
  assert.equal(stabilizeStreamingMarkdown('使用 `console.log', true), '使用 `console.log`')
  assert.equal(stabilizeStreamingMarkdown('这是 **加粗', true), '这是 **加粗**')
  assert.equal(stabilizeStreamingMarkdown('这是 *斜体', true), '这是 *斜体*')
  assert.equal(stabilizeStreamingMarkdown('这是 __加粗', true), '这是 __加粗__')
  assert.equal(stabilizeStreamingMarkdown('这是 _斜体', true), '这是 _斜体_')
  assert.equal(stabilizeStreamingMarkdown('```js\nconst a = 1', false), '```js\nconst a = 1')
})

test('stabilize ignores markers inside fences and drops partial table delimiters', () => {
  assert.equal(stabilizeStreamingMarkdown('```\n**未闭合强调仍在代码块内', true), '```\n**未闭合强调仍在代码块内\n```')
  assert.equal(stabilizeStreamingMarkdown('| 列 A | 列 B |\n| -', true), '| 列 A | 列 B |')
  assert.equal(stabilizeStreamingMarkdown('| 列 A | 列 B |\n| --- | --- |', true), '| 列 A | 列 B |\n| --- | --- |')
  assert.equal(stabilizeStreamingMarkdown('| 列 A | 列 B |\n| -', false), '| 列 A | 列 B |\n| -')
})

test('stabilize does not break snake_case or completed inline code', () => {
  assert.equal(stabilizeStreamingMarkdown('snake_case_name', true), 'snake_case_name')
  assert.equal(stabilizeStreamingMarkdown('代码 `a` 已完成', true), '代码 `a` 已完成')
})
