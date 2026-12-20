// Read-only role capability matrix shown on the Roles & Permissions page. Mirrors the server capability table;
// it is explanatory copy only and never decides access. Single-user confirmations follow the execution's approval level.
import type { IdentityCapability } from '@mofang/contracts/public'

export const roleColumns = ['Member', 'Builder', 'Approver', 'Admin'] as const
export type RoleColumn = typeof roleColumns[number]

export interface RoleCapabilityMatrixRow {
  readonly key: string
  readonly label: string
  readonly capability: IdentityCapability
  readonly cells: Readonly<Record<RoleColumn, string>>
}

export const roleCapabilityMatrix: readonly RoleCapabilityMatrixRow[] = [
  {
    key: 'workbench', capability: 'workbench.use',
    label: '工作台、空间、任务提交 / 续聊 / 停止 / 重试 / 交付下载',
    cells: {
      Member: '是', Builder: '是',
      Approver: '否（除非同时持有 Member）', Admin: '否（除非同时持有 Member）',
    },
  },
  {
    key: 'agents-read', capability: 'agents.read',
    label: '读取 Agent 目录与运行摘要',
    cells: { Member: '是', Builder: '是', Approver: '否', Admin: '是' },
  },
  {
    key: 'agents-manage', capability: 'agents.manage',
    label: 'Agent 草稿、发布、版本与停用',
    cells: { Member: '否', Builder: '是', Approver: '否', Admin: '是' },
  },
  {
    key: 'runtime-manage', capability: 'runtime.manage',
    label: '运行环境查看与启停（引擎 / 网关 / 模型引用）',
    cells: { Member: '否', Builder: '否', Approver: '否', Admin: '是' },
  },
  {
    key: 'audit-read', capability: 'audit.read',
    label: '诊断摘要与审计查看',
    cells: { Member: '否', Builder: '否', Approver: '否', Admin: '是' },
  },
  {
    key: 'approval-confirm', capability: 'approval.confirm',
    label: '本人发起操作的单次确认（按所选审批级别）',
    cells: { Member: '是', Builder: '是', Approver: '是', Admin: '是' },
  },
  {
    key: 'approval-review', capability: 'approval.review',
    label: '审批他人发起的高风险操作',
    cells: { Member: '否', Builder: '否', Approver: '是', Admin: '是' },
  },
  {
    key: 'identity-switch', capability: 'identity.switch',
    label: '查看自身角色与切换活动角色',
    cells: { Member: '是', Builder: '是', Approver: '是', Admin: '是' },
  },
  {
    key: 'identity-manage', capability: 'identity.manage',
    label: '查看账户角色与能力说明',
    cells: { Member: '否', Builder: '否', Approver: '否', Admin: '是' },
  },
]

export const SINGLE_ACCOUNT_APPROVAL_NOTE = '单用户可确认本人发起的操作：审批要求按任务所选级别执行（只读需确认写入与命令；自动沿用 Agent 的审批模式；完全访问在策略边界内不再确认），审计记录操作者与活动角色；审批他人发起的请求需要 approval.review。'
