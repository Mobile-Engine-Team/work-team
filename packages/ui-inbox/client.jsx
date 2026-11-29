import { contributePage } from '@team-workbench/ui-workspace-shell/contract'

export const inject = ['slots']
export function apply(ctx) {
  contributePage(ctx, 'inbox', '收件箱', 20)
}
