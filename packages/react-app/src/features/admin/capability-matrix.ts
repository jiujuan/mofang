// Read-only role capability matrix shown on the Roles & Permissions page. Mirrors ui-design §2.3 and the server
// capability table; it is explanatory copy only and never decides access.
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
    label: '低风险操作单次确认（本人发起）',
    cells: { Member: '是', Builder: '是', Approver: '是', Admin: '是' },
  },
  {
    key: 'approval-review', capability: 'approval.review',
    label: '高风险操作独立审批',
    cells: {
      Member: '否（本人不得自批）', Builder: '否（本人不得自批）',
      Approver: '否（单账户下因本人身份仍不可确认）', Admin: '否（单账户下因本人身份仍不可确认）',
    },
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

export const SINGLE_ACCOUNT_APPROVAL_NOTE = '单账户试点下高风险操作需要独立审批人，当前不可确认；高风险操作不能由发起人本人批准，切换活动角色不改变这一点。'
