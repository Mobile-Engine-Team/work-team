// 输出长度安全约束：预防模型单次输出/单次工具参数过长触发 finish=length
// （MW204015002 输出超限终局，见 sync/output-length.ts）。截断后的工具参数 JSON
// 不可恢复，只能靠模型主动分块规避，所以该约束无条件恒定注入（非语言约束，
// en locale 同样需要），且文本必须逐轮字节一致以保证 KV 缓存前缀稳定。
const OUTPUT_CHUNKING_SYSTEM_PROMPT = [
  "输出长度安全要求（全程有效，每次工具调用同样适用）：",
  "- 写文件必须分块：文件内容较长时，先用 write 写入第一块，后续内容改用追加方式（如 shell 的 cat >> 或编辑工具）逐块写入；单次工具调用写入的内容控制在约 400 行以内。",
  "- 生成超长文档、长代码或批量内容时，先规划为多个块、多个步骤，逐块完成，不要在一次工具调用或一段回复中输出全文。",
  "- 工具调用参数是 JSON，单次过长会被硬截断且无法恢复；宁可多分几次，也不要在一次调用里塞入超长内容。",
  "- 正式回复预计很长时，先给结论与结构，再分段展开。",
].join("\n");

export function buildOutputChunkingSystemPrompt(): string {
  return OUTPUT_CHUNKING_SYSTEM_PROMPT;
}
