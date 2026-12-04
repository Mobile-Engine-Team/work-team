import { contributePage } from '@team-workbench/ui-workspace-shell/contract'

export const inject = ['slots']
export function apply(ctx) {
  contributePage(ctx, 'agent-chat', '智能体对话', 44)
  contributePage(ctx, 'settings', '协作空间', 40)
  contributePage(ctx, 'runtime', '运行时', 43)
  contributePage(ctx, 'agents', '智能体', 41)
  contributePage(ctx, 'auto-tasks', '自动任务', 42)
}
