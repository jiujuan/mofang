// 边界检查器的单测：在临时目录里用最小样例覆盖每条规则的违规与合规两种情况，以及基线的豁免、过期与校验。
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { checkBoundaries, readBaseline } from '../../tooling/boundaries/check.mjs'

// 铺出样例源码。目录结构必须与真实工作区一致：检查器按路径识别应用、包与区域。
async function fixture(t, files) {
  const root = await mkdtemp(join(tmpdir(), 'mofang-boundaries-'))
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }))
  for (const [path, source] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true })
    await writeFile(join(root, path), source)
  }
  return root
}

const storageRequire = "import { createRequire } from 'node:module'\nconst other = createRequire(import.meta.url)\n"
const violations = [
  ['package direction', { 'packages/client/src/a.ts': "import { open } from '@mofang/storage/sqlite'" }, 'package-direction'],
  ['relative escape', { 'packages/client/src/a.ts': "import { x } from '../../contracts/src/public/platform.js'" }, 'relative-escape'],
  ['contract layer imports upward', { 'packages/contracts/src/public/a.ts': "import { x } from '../internal/task-snapshots.js'" }, 'contract-layer'],
  ['contract imports a third party', { 'packages/contracts/src/public/a.ts': "import fastify from 'fastify'" }, 'contract-layer'],
  ['browser code imports a builtin', { 'packages/client/src/a.ts': "import fs from 'node:fs'" }, 'browser-builtin'],
  ['renderer imports Electron', { 'apps/desktop/src/renderer/a.ts': "import { ipcRenderer } from 'electron'" }, 'browser-builtin'],
  ['platform-core imports a third party', { 'packages/platform-core/src/identity/a.ts': "import { z } from 'zod'" }, 'platform-core-third-party'],
  ['dynamic import with a computed path', { 'packages/client/src/a.ts': 'const module = await import(name)' }, 'literal-module-path'],
  ['require with a computed path', { 'packages/storage/src/a.ts': 'const module = require(name)' }, 'literal-module-path'],
  ['domain imports the application layer', { 'packages/platform-core/src/identity/a.ts': "import { PlatformError } from '../application/platform-error.js'" }, 'platform-core/domain-to-application'],
  ['kernel imports a domain', { 'packages/platform-core/src/kernel/errors.ts': "import { x } from '../identity/local-identity.js'" }, 'platform-core/kernel-boundary'],
  ['kernel imports the application layer', { 'packages/platform-core/src/kernel/errors.ts': "import { x } from '../application/platform-error.js'" }, 'platform-core/kernel-boundary'],
  ['storage value-imports dependencies', { 'packages/storage/src/sqlite/a.ts': "import { run } from '@mofang/platform-core/dependencies'" }, 'storage/dependencies-type-only'],
  ['mixed value and type import of dependencies', { 'packages/storage/src/sqlite/a.ts': "import { run, type Tx } from '@mofang/platform-core/dependencies'" }, 'storage/dependencies-type-only'],
  ['side-effect import of dependencies', { 'packages/storage/src/sqlite/a.ts': "import '@mofang/platform-core/dependencies'" }, 'storage/dependencies-type-only'],
  ['value re-export of dependencies', { 'packages/storage/src/sqlite/a.ts': "export { run } from '@mofang/platform-core/dependencies'" }, 'storage/dependencies-type-only'],
  ['feature reaches into another feature', { 'packages/react-app/src/features/a/panel.tsx': "import { y } from '../b/detail.js'" }, 'react-app/feature-entry'],
  ['ui imports a feature', { 'packages/react-app/src/ui/button.tsx': "import { x } from '../features/a/panel.js'" }, 'react-app/ui-no-features'],
  ['mjs is scanned', { 'packages/runtime/src/a.mjs': "import { open } from '@mofang/storage/sqlite'" }, 'package-direction'],
  ['js is scanned', { 'packages/runtime/src/a.js': "export { open } from '@mofang/storage/sqlite'" }, 'package-direction'],
  ['require is scanned', { 'packages/client/src/a.ts': "const fs = require('node:fs')" }, 'browser-builtin'],
  ['require.resolve is scanned', { 'packages/storage/src/a.ts': "const x = require.resolve('@mofang/platform-core')" }, 'package-direction'],
  ['import equals require is scanned', { 'apps/desktop/src/renderer/a.ts': "import fs = require('node:fs')" }, 'browser-builtin'],
  ['import type node is scanned', { 'packages/client/src/a.ts': "type S = import('@mofang/storage/sqlite').Storage" }, 'package-direction'],
  ['tasks value-imports execution', { 'packages/platform-core/src/tasks/a.ts': "import { x } from '../execution/state-machine.js'" }, 'platform-core/tasks-no-execution-import'],
  ['tasks type-imports execution', { 'packages/platform-core/src/tasks/a.ts': "import type { ExecutionState } from '../execution/state-machine.js'" }, 'platform-core/tasks-no-execution-import'],
  ['tasks re-exports execution', { 'packages/platform-core/src/tasks/a.ts': "export type { ExecutionState } from '../execution/state-machine.js'" }, 'platform-core/tasks-no-execution-import'],
  ['createRequire result is scanned', { 'packages/storage/src/a.ts': storageRequire + "other('@mofang/platform-core')" }, 'package-direction', 3],
  ['createRequire base outside the package', { 'packages/storage/src/a.ts': storageRequire.replace('import.meta.url', "new URL('../../contracts/package.json', import.meta.url)") }, 'relative-escape', 2],
]

const compliant = [
  ['public contract entry', { 'packages/client/src/a.ts': "import { x } from '@mofang/contracts/public'" }],
  ['desktop main uses Electron, the internal host protocol and require', {
    'apps/desktop/src/main/a.ts': "import { app } from 'electron'\nimport { x } from '@mofang/contracts/internal'\n"
      + "import { createRequire } from 'node:module'\nconst own = createRequire(import.meta.url)\nown('node:fs')\n"
      + "const sibling = createRequire(new URL('../preload/package.json', import.meta.url))",
  }],
  ['contracts import inward and zod', { 'packages/contracts/src/internal/a.ts': "import { x } from '../public/platform.js'\nimport { z } from 'zod/v4'" }],
  ['platform-core domain imports contracts and another domain', {
    'packages/platform-core/src/identity/a.ts': "import { z } from '@mofang/contracts/public'\nimport { x } from '../execution/scheduler.js'",
  }],
  ['application imports a domain', { 'packages/platform-core/src/application/a.ts': "import { x } from '../identity/local-identity.js'" }],
  ['execution imports tasks and tasks imports non-execution domains', {
    'packages/platform-core/src/execution/a.ts': "import { b } from '../tasks/b.js'",
    'packages/platform-core/src/tasks/b.ts': "import type { x } from '../context/c.js'",
    'packages/platform-core/src/context/c.ts': 'export const c = 1',
  }],
  ['platform-core acyclic chain with type-only and directory index imports', {
    'packages/platform-core/src/a.ts': "import type { B } from './sub/b.js'\nexport type A = string",
    'packages/platform-core/src/sub/b.ts': "export type { C } from './index.js'",
    'packages/platform-core/src/sub/index.ts': 'export type C = string',
  }],
  ['package entry and root files are not domains', {
    'packages/platform-core/src/index.ts': "export { x } from './application/get-status.js'",
    'packages/platform-core/src/dependencies.ts': "import type { x } from './application/workspaces.js'",
  }],
  ['kernel imports itself and root files', { 'packages/platform-core/src/kernel/a.ts': "import { b } from './b.js'\nimport { d } from '../dependencies.js'" }],
  ['erasable dependency imports', {
    'packages/storage/src/sqlite/a.ts': "import type { Tx } from '@mofang/platform-core/dependencies'\n"
      + "import { type Tx as T } from '@mofang/platform-core/dependencies'\n"
      + "export type { Tx } from '@mofang/platform-core/dependencies'\n"
      + "type R = import('@mofang/platform-core/dependencies').Run",
  }],
  ['feature imports itself and another feature through its entry', {
    'packages/react-app/src/features/a/panel.tsx': "import { x } from './x.js'\nimport { y } from '../b/index.js'\nimport { z } from '../b'",
  }],
  ['ui imports shared code and layouts import features', {
    'packages/react-app/src/ui/button.tsx': "import { cn } from '../lib/utils.js'",
    'packages/react-app/src/layouts/shell.tsx': "import { Panel } from '../features/a/panel.js'",
  }],
]

for (const [name, files, rule, line = 1] of violations) {
  test(`boundary check reports ${name}`, async t => {
    const root = await fixture(t, files)
    const { violations } = checkBoundaries(root)
    assert.equal(violations.length, 1, JSON.stringify(violations))
    // 报错信息要能直接定位：文件、行号、目标与规则编号。
    assert.deepEqual([violations[0].rule, violations[0].file, violations[0].line], [rule, Object.keys(files)[0], line])
    assert.equal(typeof violations[0].target, 'string')
  })
}

for (const [name, files] of compliant) {
  test(`boundary check accepts ${name}`, async t => {
    const root = await fixture(t, files)
    const { violations, stale } = checkBoundaries(root)
    assert.deepEqual([violations, stale], [[], []])
  })
}

const domainImport = { 'packages/platform-core/src/identity/a.ts': "import { PlatformError } from '../application/platform-error.js'" }
const domainEntry = 'packages/platform-core/src/identity/a.ts -> packages/platform-core/src/application/platform-error.js'

test('a baseline entry exempts exactly the import it names', async t => {
  const root = await fixture(t, domainImport)
  const result = checkBoundaries(root, { baseline: { 'platform-core/domain-to-application': [domainEntry] } })
  assert.deepEqual([result.violations, result.stale, result.exempt], [[], [], 1])
})

test('a fixed violation leaves a stale baseline entry', async t => {
  const root = await fixture(t, { 'packages/platform-core/src/identity/a.ts': "export const identity = 1" })
  const { stale } = checkBoundaries(root, { baseline: { 'platform-core/domain-to-application': [domainEntry] } })
  assert.deepEqual(stale, [{ rule: 'platform-core/domain-to-application', entry: domainEntry }])
})

test('a value import entry does not cover a type import of the same target', async t => {
  const root = await fixture(t, { 'packages/platform-core/src/identity/a.ts': "import type { PlatformError } from '../application/platform-error.js'" })
  const result = checkBoundaries(root, { baseline: { 'platform-core/domain-to-application': [domainEntry] } })
  // 类型导入是另一条边：旧条目过期，新导入仍算违例。
  assert.deepEqual([result.violations.length, result.violations[0].rule, result.violations[0].key],
    [1, 'platform-core/domain-to-application', 'packages/platform-core/src/application/platform-error.js (type)'])
  assert.deepEqual(result.stale.map(item => item.entry), [domainEntry])
})

test('a new violation beside a baseline one is still reported', async t => {
  const root = await fixture(t, { ...domainImport, 'packages/platform-core/src/events/b.ts': "import { PlatformError } from '../application/platform-error.js'" })
  const result = checkBoundaries(root, { baseline: { 'platform-core/domain-to-application': [domainEntry] } })
  assert.deepEqual([result.violations.map(item => item.file), result.exempt, result.stale],
    [['packages/platform-core/src/events/b.ts'], 1, []])
})

test('type-only imports between two files form a reported cycle', async t => {
  const root = await fixture(t, {
    'packages/platform-core/src/tasks/a.ts': "import type { B } from '../identity/b.js'\nexport type A = string",
    'packages/platform-core/src/identity/b.ts': "import type { A } from '../tasks/a.js'\nexport type B = A",
  })
  const { violations } = checkBoundaries(root)
  assert.equal(violations.length, 1, JSON.stringify(violations))
  assert.deepEqual([violations[0].rule, violations[0].file, violations[0].line],
    ['platform-core/no-file-cycle', 'packages/platform-core/src/identity/b.ts', 1])
  assert.match(violations[0].target, /^identity\/b\.ts -> tasks\/a\.ts -> identity\/b\.ts \(dependency cycle\)$/)
})

test('export type re-export cycles and self-import cycles are reported once per cycle', async t => {
  const root = await fixture(t, {
    'packages/platform-core/src/c.ts': "export type { D } from './d.js'",
    'packages/platform-core/src/d.ts': "export { E } from './e.js'",
    'packages/platform-core/src/e.ts': "export type { C } from './c.js'",
    'packages/platform-core/src/self.ts': "import type { Self } from './self.js'\nexport type Self = string",
  })
  const { violations } = checkBoundaries(root)
  assert.equal(violations.length, 2, JSON.stringify(violations))
  assert.deepEqual(violations.map(item => item.rule), ['platform-core/no-file-cycle', 'platform-core/no-file-cycle'])
  assert.deepEqual(violations.map(item => item.file), [
    'packages/platform-core/src/c.ts', 'packages/platform-core/src/self.ts',
  ])
  assert.match(violations[0].target, /c\.ts -> d\.ts -> e\.ts -> c\.ts/)
  assert.match(violations[1].target, /self\.ts -> self\.ts/)
})

test('a cycle baseline entry only covers that exact cycle and goes stale when broken', async t => {
  const files = {
    'packages/platform-core/src/a.ts': "import { b } from './b.js'\nexport const a = 1",
    'packages/platform-core/src/b.ts': "import { a } from './a.js'\nexport const b = 2",
  }
  const root = await fixture(t, files)
  const key = 'packages/platform-core/src/a.ts -> packages/platform-core/src/b.ts -> packages/platform-core/src/a.ts'
  const result = checkBoundaries(root, { baseline: { 'platform-core/no-file-cycle': [key] } })
  assert.deepEqual([result.violations, result.stale, result.exempt], [[], [], 1])
  const fixed = checkBoundaries(await fixture(t, { 'packages/platform-core/src/a.ts': 'export const a = 1', 'packages/platform-core/src/b.ts': "import { a } from './a.js'" }), {
    baseline: { 'platform-core/no-file-cycle': [key] },
  })
  assert.deepEqual([fixed.violations, fixed.stale], [[], [{ rule: 'platform-core/no-file-cycle', entry: key }]])
})

test('the baseline shape is validated', async t => {
  const root = await fixture(t, domainImport)
  assert.throws(() => checkBoundaries(root, { baseline: { 'no-such-rule': [domainEntry] } }), /Unknown rule in the boundary baseline: no-such-rule/)
  assert.throws(() => checkBoundaries(root, { baseline: { 'package-direction': domainEntry } }), /must be a list of strings/)
})

test('readBaseline loads a rule-keyed object and rejects other shapes', async t => {
  const root = await fixture(t, {})
  const path = join(root, 'baseline.json')
  await writeFile(path, JSON.stringify({ $comment: 'note', 'package-direction': ['a -> b'] }))
  assert.deepEqual(readBaseline(path), { $comment: 'note', 'package-direction': ['a -> b'] })
  await writeFile(path, '["a -> b"]')
  assert.throws(() => readBaseline(path), /must be an object keyed by rule/)
})
