/**
 * 知识中心已下线：保留组件壳供 composer 工具栏 import。
 * 不查询知识库列表、不渲染浮层、不发起任何请求。
 *
 * 下线前的完整实现见 Git 历史；恢复知识中心时按需还原。
 */

export type KnowledgePickerItem = {
  id: string;
  name: string;
  description: string;
  status: "create" | "update" | "ready";
  referenceEnabled: boolean;
};

export type KnowledgePickerProps = {
  selectedKnowledgeBaseIds: string[];
  onToggleKnowledgeBase: (id: string, next: boolean) => void;
  disabled?: boolean;
  compact?: boolean;
  panelOnly?: boolean;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
};

export function KnowledgePicker(_props: KnowledgePickerProps) {
  return null;
}
