import { contributePage } from '@team-workbench/ui-workspace-shell/contract'

export const inject = ['slots']
export function apply(ctx) {
  contributePage(ctx, 'squads', '智能体小队', 30)
}
