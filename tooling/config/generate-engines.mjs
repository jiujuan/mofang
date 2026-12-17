// 引擎公共配置生成器：从 tooling/config/engines.toml 生成 contracts TS 与 runtime MJS 两份常量。
// 生成期解析受控 TOML 子集并严格校验字段，运行时不解析 TOML，也不把 TOML 打进 Electron 产物。
import console from 'node:console'
import { readFile, writeFile } from 'node:fs/promises'
import process from 'node:process'
import { URL, fileURLToPath, pathToFileURL } from 'node:url'

const root = fileURLToPath(new URL('../../', import.meta.url))
const tomlPath = fileURLToPath(new URL('./engines.toml', import.meta.url))
const tsOutput = fileURLToPath(new URL('../../packages/contracts/src/internal/engines.generated.ts', import.meta.url))
const mjsOutput = fileURLToPath(new URL('../../packages/runtime/src/engines.generated.mjs', import.meta.url))
const versionPattern = /^\d+\.\d+\.\d+$/
const capabilityKeys = ['input', 'events', 'interrupt', 'file_delivery', 'session_binding', 'approval', 'tools']
const capabilityStates = ['native', 'emulated', 'degraded', 'unsupported', 'unknown']
const engineKeys = ['engine', 'minimum_version', 'excluded_versions', 'adapter_version', 'protocol_version', 'capabilities']
const piOnlyKeys = ['minimum_magpie_version', 'excluded_magpie_versions', 'routes']
const engines = ['codex', 'pi']

function fail(message) {
  throw new Error('engines.toml: ' + message)
}

// 只支持本配置需要的 TOML 子集：表头、字符串、字符串数组（可跨行）、注释。
function stripComment(line) {
  let quoted = false
  let escaped = false
  for (let index = 0; index < line.length; index += 1) {
    const character = line[index]
    if (escaped) { escaped = false; continue }
    if (character === '\\' && quoted) { escaped = true; continue }
    if (character === '"') { quoted = !quoted; continue }
    if (character === '#' && !quoted) return line.slice(0, index)
  }
  return line
}

function parseString(raw) {
  const text = raw.trim()
  if (text.length < 2 || !text.startsWith('"') || !text.endsWith('"')) fail('expected a quoted string: ' + raw)
  try {
    return JSON.parse(text)
  } catch {
    fail('invalid quoted string: ' + raw)
  }
}

function parseArray(raw) {
  const text = raw.trim()
  if (!text.startsWith('[') || !text.endsWith(']')) fail('expected a string array: ' + raw)
  const inner = text.slice(1, -1).trim()
  if (!inner) return []
  const values = []
  let index = 0
  while (index < inner.length) {
    while (index < inner.length && /\s/.test(inner[index])) index += 1
    if (inner[index] !== '"') fail('array values must be quoted strings: ' + raw)
    let end = index + 1
    let escaped = false
    while (end < inner.length) {
      if (escaped) escaped = false
      else if (inner[end] === '\\') escaped = true
      else if (inner[end] === '"') break
      end += 1
    }
    if (inner[end] !== '"') fail('unterminated string in array: ' + raw)
    values.push(parseString(inner.slice(index, end + 1)))
    index = end + 1
    while (index < inner.length && /\s/.test(inner[index])) index += 1
    if (index < inner.length) {
      if (inner[index] !== ',') fail('array values must be comma separated: ' + raw)
      index += 1
    }
  }
  return values
}

function parseValue(raw) {
  const text = raw.trim()
  if (text.startsWith('"')) return parseString(text)
  if (text.startsWith('[')) return parseArray(text)
  if (text === 'true') return true
  if (text === 'false') return false
  fail('unsupported value: ' + raw)
}

export function parseEnginesToml(source) {
  const data = {}
  const seen = new Set()
  let current = data
  let currentPath = ''
  let pendingKey
  let pendingValue
  for (const rawLine of source.split(/\r?\n/)) {
    const line = stripComment(rawLine).trim()
    if (!line) continue
    if (pendingKey !== undefined) {
      pendingValue += ' ' + line
      if (pendingValue.trimEnd().endsWith(']')) {
        current[pendingKey] = parseValue(pendingValue)
        pendingKey = undefined
        pendingValue = ''
      }
      continue
    }
    if (line.startsWith('[')) {
      if (!line.endsWith(']')) fail('unterminated table header: ' + line)
      const path = line.slice(1, -1).trim()
      const parts = path.split('.')
      if (parts.some(part => !part)) fail('invalid table header: ' + line)
      let target = data
      for (const part of parts) {
        target[part] ??= {}
        if (typeof target[part] !== 'object' || Array.isArray(target[part])) fail('table conflicts with value: ' + path)
        target = target[part]
      }
      current = target
      currentPath = path
      continue
    }
    const equals = line.indexOf('=')
    if (equals <= 0) fail('expected key = value: ' + line)
    const key = line.slice(0, equals).trim()
    const value = line.slice(equals + 1).trim()
    if (!/^[a-z][a-z0-9_]*$/.test(key)) fail('invalid key: ' + key)
    const qualified = currentPath ? currentPath + '.' + key : key
    if (seen.has(qualified)) fail('duplicate key: ' + qualified)
    seen.add(qualified)
    if (value.startsWith('[') && !value.trimEnd().endsWith(']')) {
      pendingKey = key
      pendingValue = value
      continue
    }
    current[key] = parseValue(value)
  }
  if (pendingKey !== undefined) fail('unterminated array: ' + pendingKey)
  return data
}

function assertKeys(object, allowed, label) {
  for (const key of Object.keys(object)) {
    if (!allowed.includes(key)) fail('unknown key ' + label + '.' + key)
  }
  for (const key of allowed) {
    if (!(key in object)) fail('missing key ' + label + '.' + key)
  }
}

function assertVersion(value, label) {
  if (typeof value !== 'string' || !versionPattern.test(value)) fail(label + ' must be a three-part version')
}

function assertStringList(value, label, validate) {
  if (!Array.isArray(value) || value.some(item => typeof item !== 'string')) fail(label + ' must be a string array')
  for (const item of value) validate?.(item, label)
}

export function validateEngines(parsed) {
  assertKeys(parsed, engines, 'root')
  for (const name of engines) {
    const config = parsed[name]
    if (!config || typeof config !== 'object' || Array.isArray(config)) fail(name + ' must be a table')
    assertKeys(config, name === 'pi' ? [...engineKeys, ...piOnlyKeys] : engineKeys, name)
    if (config.engine !== (name === 'pi' ? 'pi_rpc' : 'codex_app_server')) fail(name + '.engine is invalid')
    assertVersion(config.minimum_version, name + '.minimum_version')
    assertStringList(config.excluded_versions, name + '.excluded_versions',
      (value, label) => assertVersion(value, label + ' item'))
    if (typeof config.adapter_version !== 'string' || !versionPattern.test(config.adapter_version)) {
      fail(name + '.adapter_version must be a three-part version')
    }
    if (typeof config.protocol_version !== 'string' || !config.protocol_version.trim() ||
        config.protocol_version.length > 32) fail(name + '.protocol_version is invalid')
    const capabilities = config.capabilities
    if (!capabilities || typeof capabilities !== 'object' || Array.isArray(capabilities)) fail(name + '.capabilities must be a table')
    assertKeys(capabilities, capabilityKeys, name + '.capabilities')
    for (const key of capabilityKeys) {
      if (!capabilityStates.includes(capabilities[key])) fail(name + '.capabilities.' + key + ' is invalid')
    }
    if (name === 'pi') {
      assertVersion(config.minimum_magpie_version, 'pi.minimum_magpie_version')
      assertStringList(config.excluded_magpie_versions, 'pi.excluded_magpie_versions',
        (value, label) => assertVersion(value, label + ' item'))
      if (!Array.isArray(config.routes) || !config.routes.length) fail('pi.routes must not be empty')
      assertStringList(config.routes, 'pi.routes', (value, label) => {
        if (!/^[A-Za-z0-9._-]+\/[^/\s\r\n]+$/.test(value)) fail(label + ' contains an invalid route: ' + value)
      })
      if (new Set(config.routes).size !== config.routes.length) fail('pi.routes contains duplicates')
    }
  }
  return parsed
}

export function toEngineConfig(parsed) {
  const convert = (name) => {
    const source = parsed[name]
    const config = {
      engine: source.engine,
      minimumEngineVersion: source.minimum_version,
      excludedEngineVersions: [...source.excluded_versions],
      adapterVersion: source.adapter_version,
      protocolVersion: source.protocol_version,
      capabilities: Object.fromEntries(capabilityKeys.map(key => [key, source.capabilities[key]])),
    }
    if (name === 'pi') {
      return {
        ...config,
        minimumMagpieVersion: source.minimum_magpie_version,
        excludedMagpieVersions: [...source.excluded_magpie_versions],
        routes: [...source.routes],
      }
    }
    return config
  }
  return { codex: convert('codex'), pi: convert('pi') }
}

const quote = value => "'" + value.replace(/\\/g, '\\\\').replace(/'/g, "\\'") + "'"

function renderValue(value, indent, ts) {
  if (typeof value === 'string') return quote(value)
  if (typeof value === 'boolean' || typeof value === 'number') return String(value)
  if (Array.isArray(value)) {
    if (!value.length) return ts ? '[] as readonly string[]' : '[]'
    const items = value.map(item => ' '.repeat(indent + 2) + quote(item)).join(',\n')
    return '[\n' + items + ',\n' + ' '.repeat(indent) + ']' + (ts ? ' as readonly string[]' : '')
  }
  const entries = Object.entries(value).map(([key, entry]) =>
    ' '.repeat(indent + 2) + key + ': ' + renderValue(entry, indent + 2, ts)).join(',\n')
  return '{\n' + entries + ',\n' + ' '.repeat(indent) + '}'
}

function renderHeader() {
  return '// 由 tooling/config/engines.toml 生成，请勿手工修改；修改源文件后运行 pnpm engines:generate。\n'
}

export function renderEnginesTs(parsed) {
  const config = toEngineConfig(parsed)
  return renderHeader() + 'export const engineConfig = ' + renderValue(config, 0, true) + ' as const\n'
}

export function renderEnginesMjs(parsed) {
  const config = toEngineConfig(parsed)
  return renderHeader() + 'export const engineConfig = ' + renderValue(config, 0, false) + '\n'
}

async function main(args) {
  const check = args.includes('--check')
  if (args.some(arg => arg !== '--check')) throw new Error('usage: node tooling/config/generate-engines.mjs [--check]')
  const parsed = validateEngines(parseEnginesToml(await readFile(tomlPath, 'utf8')))
  const outputs = [
    [tsOutput, renderEnginesTs(parsed)],
    [mjsOutput, renderEnginesMjs(parsed)],
  ]
  if (check) {
    const stale = []
    for (const [path, expected] of outputs) {
      const actual = await readFile(path, 'utf8').catch(() => null)
      if (actual !== expected) stale.push(path.slice(root.length).replace(/\\/g, '/'))
    }
    if (stale.length) {
      throw new Error('generated engine config is stale: ' + stale.join(', ') + '; run pnpm engines:generate')
    }
    return
  }
  for (const [path, content] of outputs) await writeFile(path, content)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main(process.argv.slice(2)).catch(error => {
    console.error(error.message)
    process.exitCode = 1
  })
}
