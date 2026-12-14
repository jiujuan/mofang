import console from 'node:console'
import { globSync, readFileSync } from 'node:fs'
import { isBuiltin } from 'node:module'
import { dirname, resolve, sep } from 'node:path'
import ts from 'typescript'

const allowed = {
  desktop: ['contracts/public', 'client', 'react-app'],
  'platform-host': ['contracts/public', 'contracts/internal', 'platform-core', 'storage/sqlite'],
  worker: ['contracts/internal', 'runtime/runner'],
  contracts: [],
  client: ['contracts/public'],
  'react-app': ['contracts/public', 'client'],
  'platform-core': ['contracts/public', 'contracts/internal'],
  storage: ['contracts/public', 'platform-core/dependencies'],
  runtime: ['contracts/public', 'contracts/internal'],
}

// Every import and re-export stays within the allowed direction, including type-only edges.
const contractLayers = {
  shared: ['shared'],
  public: ['public', 'shared'],
  internal: ['internal', 'public', 'shared'],
}

const files = globSync(['apps/*/src/**/*.{ts,tsx}', 'packages/*/src/**/*.{ts,tsx}'])
for (const file of files) {
  const [, name, , area] = file.split(sep)
  const browser = ['client', 'react-app', 'contracts', 'platform-core'].includes(name)
    || (name === 'desktop' && ['renderer', 'bridge'].includes(area))
  const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest)
  function check(specifier) {
    const target = specifier.text
    const internal = target.startsWith('@mofang/')
    const relative = target.startsWith('.')
    const root = resolve(...file.split(sep).slice(0, 3)) + sep
    const hostProtocol = name === 'desktop' && area === 'main' && target === '@mofang/contracts/internal'
    const contractTarget = relative && name === 'contracts'
      ? resolve(dirname(file), target).slice(root.length).split(sep)[0]
      : undefined
    const violation = (internal && !hostProtocol && !allowed[name]?.includes(target.slice(8)))
      || (relative && !resolve(dirname(file), target).startsWith(root))
      || (name === 'contracts' && (relative
        ? !contractLayers[area]?.includes(contractTarget)
        : target !== 'zod/v4'))
      || (browser && (isBuiltin(target) || target === 'electron'))
      || (name === 'platform-core' && !relative && !internal)
    if (violation) throw new Error(`Invalid dependency in ${file}: ${target}`)
  }
  function visit(node) {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier) {
      check(node.moduleSpecifier)
    }
    if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument) && ts.isStringLiteral(node.argument.literal)) {
      check(node.argument.literal)
    }
    if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      if (!ts.isStringLiteral(node.arguments[0])) throw new Error(`Dynamic path in ${file}`)
      check(node.arguments[0])
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
}
console.log(`Checked ${files.length} source files`)
