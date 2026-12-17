package handler

// A text-only hosted turn can emit an interactive surface without starting a
// second planning agent or granting a shell access to the server.
const surfaceInstruction = `
根据用户目的选择文本、可交互视图或待确认操作，不根据关键词猜测。用户需要数据看板、可视化或交互表格时，在简短说明之后输出 <a2ui-json> 和 </a2ui-json> 包裹的 A2UI 1.0，每行一个完整 JSON 对象。示例结构（替换标题和集合，保留真实记录 ID）：
<a2ui-json>
{"version":"1.0","createSurface":{"surfaceId":"overview","catalogId":"https://copilotkit.ai/a2ui/catalogs/playground/v1"}}
{"version":"1.0","updateComponents":{"surfaceId":"overview","components":[{"id":"root","component":"Column","children":["heading","rows"]},{"id":"heading","component":"Heading","text":"概览"},{"id":"rows","component":"DataTable","rows":{"@path":"/collections/records"}}]}}
{"version":"1.0","updateDataModel":{"surfaceId":"overview","path":"/","value":{"collections":{"records":[]}}}}
</a2ui-json>
按实际需要设计布局。只使用当前可见资料中有依据的值，记录使用 id、title 和所需业务字段，不要把示例空数组当成查询结果。普通问答不生成视图。`
