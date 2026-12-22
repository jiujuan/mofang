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
    ]
    // 同一文件对同一目标可以既有值导入又有类型导入，基线按键豁免，所以类型导入要单独成键。
    const key = (relativePath ? relative(root, resolve(dirname(path), target)).split(sep).join('/') : target)
      + (erasable ? ' (type)' : '')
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
  return violations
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
  const violations = files.flatMap(file => inspect(root, file))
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
