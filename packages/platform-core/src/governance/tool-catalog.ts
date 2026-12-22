// Tool catalog domain port and initial built-in tool specs. Kept free of host, database and process deps.
import { TOOL_POLICY_RULES_VERSION, toolCatalogSpecSchema, type ToolCatalogSpec } from '@mofang/contracts/internal'
import type { LocalTransaction, ServiceDependencies } from '../dependencies.js'

export type ToolStatus = 'enabled' | 'disabled'

export interface ToolCatalogRecord {
  toolId: string
  name: string
  status: ToolStatus
  catalogVersionId: string
  versionNo: number
  specJson: string
  digest: string
  createdBy: string
  createdAt: number
}

export interface ToolCatalogRepo {
  findLatestTool(toolId: string): ToolCatalogRecord | undefined
  ensureTool(input: {
    id: string
    name: string
    versionId: string
    specJson: string
    digest: string
    createdBy: string
    createdAt: number
  }): ToolCatalogRecord
  listTools(): ToolCatalogRecord[]
  listBound(agentVersionId: string): ToolCatalogRecord[]
}

export interface InitialToolCatalogEntry {
  id: string
  name: string
  spec: ToolCatalogSpec
}

const initialSpecs = [
  {
    schema_version: 1,
    tool_id: 'fs.read',
    purpose: '读取本轮输入与执行工作目录内的文件。',
    risk_level: 'low',
    parameter_constraints: [
      { name: 'path', required: true, summary: '执行工作目录或授权输入根内的相对路径。' },
    ],
    rules: { kind: 'workspace_read', path_max_length: 1024 },
    policy_rules_version: TOOL_POLICY_RULES_VERSION,
  },
  {
    schema_version: 1,
    tool_id: 'fs.write',
    purpose: '在执行工作目录内写入文件并作为产物候选。',
    risk_level: 'low',
    parameter_constraints: [
      { name: 'path', required: true, summary: '执行工作目录内的相对路径。' },
      { name: 'content', required: true, summary: '写入的目标文件内容，受字节上限约束。' },
    ],
    rules: { kind: 'workspace_write', path_max_length: 1024, content_max_bytes: 1_048_576 },
    policy_rules_version: TOOL_POLICY_RULES_VERSION,
  },
  {
    schema_version: 1,
    tool_id: 'shell.exec',
    purpose: '仅执行白名单内的命令，高风险操作需要确认。',
    risk_level: 'high',
    parameter_constraints: [
      { name: 'command', required: true, summary: '白名单内的命令名。' },
      { name: 'args', required: true, summary: '命令参数列表，受数量与长度上限约束。' },
    ],
    rules: {
      kind: 'shell_command',
      command_whitelist: ['git', 'node', 'npm', 'pnpm', 'ls', 'cat', 'pwd', 'echo'],
      max_args: 32,
      arg_max_length: 1024,
    },
    policy_rules_version: TOOL_POLICY_RULES_VERSION,
  },
] as const

export const initialToolCatalog: readonly InitialToolCatalogEntry[] = [
  { id: 'fs.read', name: '读取文件', spec: toolCatalogSpecSchema.parse(initialSpecs[0]) },
  { id: 'fs.write', name: '写入文件', spec: toolCatalogSpecSchema.parse(initialSpecs[1]) },
  { id: 'shell.exec', name: '执行白名单命令', spec: toolCatalogSpecSchema.parse(initialSpecs[2]) },
]

// Idempotent seeding inside an existing transaction, shared by catalog initialization and preset publication.
export function ensureInitialToolCatalog(
  tx: Pick<LocalTransaction, 'tools'>,
  actorId: string,
  deps: Pick<ServiceDependencies, 'clock' | 'newId' | 'hash'>,
): ToolCatalogRecord[] {
  const now = deps.clock()
  for (const entry of initialToolCatalog) {
    if (tx.tools.findLatestTool(entry.id)) continue
    const specJson = JSON.stringify(entry.spec)
    tx.tools.ensureTool({
      id: entry.id,
      name: entry.name,
      versionId: deps.newId(),
      specJson,
      digest: deps.hash(specJson),
      createdBy: actorId,
      createdAt: now,
    })
  }
  return tx.tools.listTools()
}

export function parseToolCatalogRecord(record: Pick<ToolCatalogRecord, 'toolId' | 'specJson'>): ToolCatalogSpec {
  let raw: unknown
  try {
    raw = JSON.parse(record.specJson)
  } catch {
    throw new Error('Invalid tool catalog spec JSON')
  }
  const parsed = toolCatalogSpecSchema.safeParse(raw)
  if (!parsed.success || parsed.data.tool_id !== record.toolId) throw new Error('Invalid tool catalog spec')
  return parsed.data
}
