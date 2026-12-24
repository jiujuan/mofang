// 依赖边界检查：校验应用与各包 src/ 下模块引用的方向、契约分层与包内结构。
// 既是在仓库根目录运行的脚本，也导出 checkBoundaries 供 tests/unit/boundaries.test.mjs 在临时目录里直接调用。
import console from 'node:console'
import { globSync, readFileSync } from 'node:fs'
import { isBuiltin } from 'node:module'
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path'
import process from 'node:process'
import { URL, fileURLToPath, pathToFileURL } from 'node:url'
import ts from 'typescript'

// 各区域可以经由包入口导入的依赖，省略 '@mofang/' 前缀。
const allowed = {
  desktop: ['contracts/public', 'client', 'react-app'],
  'platform-host': ['contracts/public', 'contracts/internal', 'platform-core', 'storage/sqlite', 'storage/files'],
  worker: ['contracts/internal', 'runtime/runner'],
  web: ['contracts/public', 'client', 'react-app', 'platform-host', 'platform-core', 'storage/files'],
  contracts: [],
  client: ['contracts/public'],
  'react-app': ['contracts/public', 'client'],
  'platform-core': ['contracts/public', 'contracts/internal'],
  storage: ['contracts/public', 'platform-core/dependencies'],
  runtime: ['contracts/public', 'contracts/internal'],
}

const allowedByArea = {
  web: {
    renderer: ['contracts/public', 'client', 'react-app'],
    server: ['contracts/public', 'contracts/internal', 'client', 'platform-host', 'platform-host/compose', 'platform-host/http', 'platform-core', 'storage/files'],
  },
}

// Every import and re-export stays within the allowed direction, including type-only edges.
const contractLayers = {
  shared: ['shared'],
  public: ['public', 'shared'],
  internal: ['internal', 'public', 'shared'],
}

// 只允许类型导入的入口：值导入会把本包和另一个包的实现绑在一起。
const typeOnly = { storage: ['@mofang/platform-core/dependencies'] }

const sourcePatterns = ['apps/*/src/**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}', 'packages/*/src/**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}']

// 规则编号 → 报错时的说明。编号同时界定了基线清单里可以出现的规则。
const rules = {
  'package-direction': 'the package does not allow this dependency',
  'relative-escape': 'a relative import must stay inside the package src/',
  'contract-layer': 'a contract layer may only import lower layers, and only zod/v4 from outside',
  'browser-builtin': 'browser code cannot import Node builtins or Electron',
  'platform-core-third-party': 'platform-core imports only relative paths and @mofang packages',
  'literal-module-path': 'the module path must be a string literal',
  'platform-core/domain-to-application': 'a domain may not import the application layer',
  'platform-core/kernel-boundary': 'kernel may not import domains or the application layer',
  'storage/dependencies-type-only': '@mofang/platform-core/dependencies must be imported with import type',
  'react-app/feature-entry': 'features import each other only through index.ts',
  'react-app/ui-no-features': 'ui cannot import features',
  'platform-core/no-file-cycle': 'platform-core source files must not form dependency cycles (including type-only imports)',
  'platform-core/tasks-no-execution-import': 'tasks must not import execution (domain direction is execution -> tasks)',
}

// `import type`、`import { type A }` 与 `export type { A }` 的依赖可被擦除；其余写法都会加载模块。
function isTypeOnly(node) {
  const importing = ts.isImportDeclaration(node)
  const clause = importing ? node.importClause : undefined
  // 类型标记的位置不同：import 写在 import 子句上，`export type { A } from` 写在语句上。
  if (importing ? clause?.isTypeOnly : node.isTypeOnly) return true
  // 默认导入与命名空间导入是值绑定；`import 'x'` 和 `export * from 'x'` 会加载模块。
  if (importing ? !clause || clause.name || !clause.namedBindings : !node.exportClause) return false
  const bindings = importing ? clause.namedBindings : node.exportClause
  return !ts.isNamespaceImport(bindings) && !ts.isNamespaceExport(bindings)
    && bindings.elements.length > 0 && bindings.elements.every(element => element.isTypeOnly)
}

const isRequire = (node, requires) => ts.isIdentifier(node) && (node.text === 'require' || requires.has(node.text))
const isCreateRequire = node => !!node && ts.isCallExpression(node) && ts.isIdentifier(node.expression)
  && node.expression.text === 'createRequire'

function inspect(root, file) {
  const [kind, name, , area, ...rest] = file.split(sep)
  const path = resolve(root, file)
  const src = resolve(root, kind, name, 'src') + sep
  const browser = ['client', 'react-app', 'contracts', 'platform-core'].includes(name)
    || (name === 'desktop' && ['renderer', 'bridge'].includes(area))
    || (name === 'web' && area === 'renderer')
  const source = ts.createSourceFile(file, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest,
    /\.(m|c)?jsx?$/.test(file) ? ts.ScriptKind.JS : ts.ScriptKind.TS)
  const violations = []
  const imports = []
  const requires = new Set()
  const report = (node, target, rule, key) => violations.push({
    file: file.split(sep).join('/'), line: source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1,
    target, rule, key, reason: rules[rule],
  })

  // 相对引用在 src/ 下的位置；指向 src/ 之外或不落在前缀内时为 undefined。
  const inside = (target, ...prefix) => {
    const location = relative(src, resolve(dirname(path), target))
    const parts = isAbsolute(location) ? [] : location.split(sep)
    return parts.length > prefix.length && parts[0] !== '..' && prefix.every((part, index) => parts[index] === part)
      ? parts.slice(prefix.length) : undefined
  }

  function check(node, target, erasable = false) {
    const internal = target.startsWith('@mofang/')
    const relativePath = target.startsWith('.')
    const hostProtocol = name === 'desktop' && area === 'main' && target === '@mofang/contracts/internal'
    const domain = name === 'platform-core' && rest.length > 0 && !['application', 'kernel'].includes(area)
    const kernelTarget = name === 'platform-core' && area === 'kernel' && rest.length > 0 && relativePath
      ? inside(target) : undefined
    // 另一个 feature 只能经它的目录或 index 文件导入。
    const feature = relativePath && name === 'react-app' ? inside(target, 'features') : undefined
    const entry = feature?.length === 1 || (feature?.length === 2 && /^index(\.\w+)?$/.test(feature[1]))
    const failures = [
      [internal && !hostProtocol && !(allowedByArea[name]?.[area] ?? allowed[name])?.includes(target.slice(8)), 'package-direction'],
      [relativePath && !resolve(dirname(path), target).startsWith(src), 'relative-escape'],
      [relativePath && name === 'contracts' && !contractLayers[area]?.includes(inside(target)?.[0]), 'contract-layer'],
      [!relativePath && name === 'contracts' && target !== 'zod/v4', 'contract-layer'],
      [browser && (isBuiltin(target) || target === 'electron'), 'browser-builtin'],
      [name === 'platform-core' && !relativePath && !internal, 'platform-core-third-party'],
      [domain && inside(target)?.[0] === 'application', 'platform-core/domain-to-application'],
      [kernelTarget?.length > 1 && kernelTarget[0] !== 'kernel', 'platform-core/kernel-boundary'],
      [typeOnly[name]?.includes(target) && !erasable, 'storage/dependencies-type-only'],
      [name === 'react-app' && area === 'features' && feature && feature[0] !== rest[0] && !entry, 'react-app/feature-entry'],
      [name === 'react-app' && area === 'ui' && feature, 'react-app/ui-no-features'],
      [name === 'platform-core' && area === 'tasks' && rest.length > 0 && relativePath && inside(target)?.[0] === 'execution', 'platform-core/tasks-no-execution-import'],
    ]
    // 同一文件对同一目标可以既有值导入又有类型导入，基线按键豁免，所以类型导入要单独成键。
    const key = (relativePath ? relative(root, resolve(dirname(path), target)).split(sep).join('/') : target)
      + (erasable ? ' (type)' : '')
    imports.push({ target, line: source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1 })
    for (const [failed, rule] of failures) if (failed) report(node, target, rule, key)
  }

  // 解析一处模块引用；base 为 true 时允许 createRequire 以本模块的 URL 为基准。
  function reference(node, argument, base = false) {
    if (argument && ts.isStringLiteralLike(argument)) return check(argument, argument.text)
    if (base && argument) {
      if (argument.getText(source) === 'import.meta.url') return
      // `new URL('./x', import.meta.url)` 按其中的字面量路径检查。
      const inner = ts.isNewExpression(argument) && argument.arguments?.[0]
      if (inner && ts.isStringLiteralLike(inner) && argument.arguments[1]?.getText(source) === 'import.meta.url') {
        return check(inner, inner.text)
      }
    }
    report(node, argument?.getText(source).slice(0, 60) ?? '', 'literal-module-path', '')
  }

  const loadsModule = node => node.expression.kind === ts.SyntaxKind.ImportKeyword
    || isRequire(node.expression, requires)
    || (ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === 'resolve'
      && isRequire(node.expression.expression, requires))

  function visit(node) {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      if (node.moduleSpecifier) check(node.moduleSpecifier, node.moduleSpecifier.text, isTypeOnly(node))
    } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument) && ts.isStringLiteralLike(node.argument.literal)) {
      check(node.argument.literal, node.argument.literal.text, true)
    } else if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) {
      reference(node, node.moduleReference.expression)
    } else if (ts.isVariableDeclaration(node) && isCreateRequire(node.initializer)) {
      requires.add(node.name.getText(source))
      reference(node, node.initializer.arguments[0], true)
    } else if (ts.isCallExpression(node) && loadsModule(node)) {
      reference(node, node.arguments[0])
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return { violations, imports }
}

const moduleExtensions = ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs']

// 相对引用按 NodeNext 习惯解析（.js 对应 .ts、省略扩展名、目录 index）；越出包 src/ 或不存在的路径不进图。
function resolveRelativeImport(fromFile, target, fileSet, packageSrc) {
  if (!target.startsWith('.')) return undefined
  const raw = resolve(dirname(fromFile), target)
  const stem = raw.replace(/\.(?:m|c)?jsx?$/, '')
  const candidates = [
    raw,
    ...moduleExtensions.map(ext => `${stem}${ext}`),
    ...moduleExtensions.map(ext => `${stem}/index${ext}`),
  ]
  const found = candidates.find(candidate => fileSet.has(candidate))
  return found && found.startsWith(packageSrc) ? found : undefined
}

function stronglyConnectedComponents(nodes, adjacency) {
  let counter = 0
  const indices = new Map(), lows = new Map(), stack = [], onStack = new Set(), components = []
  function visit(node) {
    indices.set(node, counter)
    lows.set(node, counter)
    counter++
    stack.push(node)
    onStack.add(node)
    for (const edge of adjacency.get(node) ?? []) {
      const next = edge.file
      if (!indices.has(next)) {
        visit(next)
        lows.set(node, Math.min(lows.get(node), lows.get(next)))
      } else if (onStack.has(next)) lows.set(node, Math.min(lows.get(node), indices.get(next)))
    }
    if (lows.get(node) === indices.get(node)) {
      const component = []
      let item
      do {
        item = stack.pop()
        onStack.delete(item)
        component.push(item)
      } while (item !== node)
      if (component.length > 1 || (adjacency.get(node) ?? []).some(edge => edge.file === node)) components.push(component)
    }
  }
  for (const node of [...nodes].sort()) if (!indices.has(node)) visit(node)
  return components
}

// 在一个 SCC 内找经过锚点文件的最短闭环，让报错直接给出一条具体可拆的环链。
function shortestCycleThrough(anchor, members, adjacency) {
  const memberSet = new Set(members)
  const queue = [[anchor]]
  const visited = new Set([anchor])
  for (let index = 0; index < queue.length; index++) {
    const path = queue[index]
    for (const edge of adjacency.get(path[path.length - 1]) ?? []) {
      if (!memberSet.has(edge.file)) continue
      if (edge.file === anchor) return [...path, anchor]
      if (!visited.has(edge.file)) {
        visited.add(edge.file)
        queue.push([...path, edge.file])
      }
    }
  }
  return [anchor]
}

function platformCoreCycleViolations(root, files, inspected) {
  const packageSrc = resolve(root, 'packages', 'platform-core', 'src')
  const packagePrefix = packageSrc + sep
  const fileSet = new Set(files.map(file => resolve(root, file)))
  const adjacency = new Map()
  const workspaceNames = new Map()
  for (const { file, result } of inspected) {
    const abs = resolve(root, file)
    if (!abs.startsWith(packagePrefix)) continue
    workspaceNames.set(abs, relative(root, abs).split(sep).join('/'))
    const targets = new Map()
    for (const item of result.imports) {
      const targetFile = resolveRelativeImport(abs, item.target, fileSet, packagePrefix)
      if (targetFile && !targets.has(targetFile)) targets.set(targetFile, item.line)
    }
    adjacency.set(abs, [...targets].map(([targetFile, line]) => ({ file: targetFile, line })))
  }
  const relativeName = abs => relative(packageSrc, abs).split(sep).join('/')
  const components = stronglyConnectedComponents([...adjacency.keys()], adjacency)
    .sort((left, right) => {
      const first = [...left].sort()[0], second = [...right].sort()[0]
      return workspaceNames.get(first).localeCompare(workspaceNames.get(second))
    })
  return components.map(component => {
    const ordered = component.slice().sort((left, right) => workspaceNames.get(left).localeCompare(workspaceNames.get(right)))
    const anchor = ordered[0]
    const cycle = shortestCycleThrough(anchor, component, adjacency)
    const line = adjacency.get(anchor).find(edge => edge.file === cycle[1])?.line ?? 1
    // 基线按 `${file} -> ${key}` 拼条，key 只放锚点之后的路径段，避免链首重复。
    const key = cycle.slice(1).map(item => workspaceNames.get(item)).join(' -> ')
    return {
      file: workspaceNames.get(anchor),
      line,
      target: cycle.map(relativeName).join(' -> ') + ' (dependency cycle)',
      rule: 'platform-core/no-file-cycle',
      key,
      reason: rules['platform-core/no-file-cycle'],
    }
  })
}

function validateBaseline(baseline) {
  for (const [rule, keys] of Object.entries(baseline)) {
    if (rule.startsWith('$')) continue
    if (!(rule in rules)) throw new Error(`Unknown rule in the boundary baseline: ${rule}`)
    if (!Array.isArray(keys) || keys.some(key => typeof key !== 'string')) {
      throw new Error(`Boundary baseline entries must be a list of strings: ${rule}`)
    }
  }
}

export function readBaseline(path) {
  const baseline = JSON.parse(readFileSync(path, 'utf8'))
  if (!baseline || typeof baseline !== 'object' || Array.isArray(baseline)) {
    throw new Error('The boundary baseline must be an object keyed by rule')
  }
  return baseline
}

// 返回新违例与过期基线项。基线只减不增：清单里没有的违例必须修掉，清单里多余的项必须删掉，
// 否则残留的项会在同一个位置再次出现违例时把它掩盖掉。
export function checkBoundaries(root, { baseline = {} } = {}) {
  validateBaseline(baseline)
  const files = globSync(sourcePatterns, { cwd: root }).sort()
  const inspected = files.map(file => ({ file, result: inspect(root, file) }))
  const violations = [
    ...inspected.flatMap(item => item.result.violations),
    ...platformCoreCycleViolations(root, files, inspected),
  ]
  const covered = new Set()
  const fresh = violations.filter(violation => {
    const entry = `${violation.file} -> ${violation.key}`
    if (!baseline[violation.rule]?.includes(entry)) return true
    covered.add(`${violation.rule}:${entry}`)
  })
  const stale = Object.entries(baseline).flatMap(([rule, entries]) => (Array.isArray(entries) ? entries : [])
    .filter(entry => !covered.has(`${rule}:${entry}`)).map(entry => ({ rule, entry })))
  return { files: files.length, violations: fresh, stale, exempt: covered.size }
}

const describe = violation => `Invalid dependency in ${violation.file}:${violation.line}: ${violation.target}: ${violation.reason} [${violation.rule}]`

async function main() {
  const result = checkBoundaries(fileURLToPath(new URL('../../', import.meta.url)), {
    baseline: readBaseline(new URL('./baseline.json', import.meta.url)),
  })
  for (const violation of result.violations) {
    console.error(`${describe(violation)}\n  Not in tooling/boundaries/baseline.json, which only shrinks: fix the import.`)
  }
  for (const { rule, entry } of result.stale) {
    console.error(`Stale baseline entry, remove it from tooling/boundaries/baseline.json: [${rule}] ${entry}`)
  }
  if (result.violations.length || result.stale.length) {
    console.error(`Checked ${result.files} source files: ${result.violations.length} new violations, ${result.stale.length} stale baseline entries`)
    process.exitCode = 1
    return
  }
  console.log(`Checked ${result.files} source files (${result.exempt} baseline exemptions)`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main().catch(error => {
    console.error(error.message)
    process.exitCode = 1
  })
}
