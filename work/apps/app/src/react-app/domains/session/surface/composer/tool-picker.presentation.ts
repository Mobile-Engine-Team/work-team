/** 工具选择浮层 hover：标题用名称，描述用连接器说明（与技能 PickerHoverTip 同一套组件）。 */
export function getToolPickerHoverTip(item: { name: string; description?: string }) {
  const description = item.description?.trim();
  return {
    title: item.name,
    description: description || undefined,
  };
}
