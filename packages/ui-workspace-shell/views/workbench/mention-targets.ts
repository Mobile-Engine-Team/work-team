export type MentionTarget = {kind: "member" | "agent" | "squad"; id: string; label: string; aliases?: string[]};

// Resolve full labels, including names with spaces. IDs always come from the
// current workspace directory; changing a draft never creates a conversation.
export function mentionTargets(prompt: string, directory: MentionTarget[]): MentionTarget[] {
  const found = new Map<string, MentionTarget>();
  const choices = directory.flatMap(target => [...new Set([target.label, ...(target.aliases || [])])]
    .filter(Boolean).map(label => ({target, label}))).sort((a,b) => b.label.length-a.label.length);
  const pattern = /(^|\s)@/gu;
  for (let match = pattern.exec(prompt); match; match = pattern.exec(prompt)) {
    const rest = prompt.slice(pattern.lastIndex);
    const matches = (label: string) => rest.startsWith(label) && (!rest.slice(label.length) || /^[\s，。！？、,;:：；!?]/u.test(rest.slice(label.length)));
    const choice = choices.find(item => matches(item.label));
    if (!choice && /^(work|团队助手)(?=$|[\s，。！？、,;:：；!?])/iu.test(rest)) { pattern.lastIndex += 4; continue; }
    if (!choice) throw Error("请从伙伴菜单选择当前工作区的成员、智能体或小队。");
    if (choices.some(item => item.label === choice.label && (item.target.id !== choice.target.id || item.target.kind !== choice.target.kind)))
      throw Error("有多个伙伴使用此名称，请使用成员账号或为智能体设置不同名称。");
    found.set(choice.target.kind+":"+choice.target.id, choice.target);
    pattern.lastIndex += choice.label.length;
  }
  return [...found.values()];
}

// Only explicit recipients count. Neither the previous chat nor its history
// is an implicit participant in a new private message.
export function mentionsWork(prompt: string) {
  return /(?:^|\s)@(?:work|团队助手)(?=$|[\s，。！？、,;:：；!?])/iu.test(prompt);
}

export function mentionRoute(targets: MentionTarget[], prompt = "") {
  if (!targets.length) return "work";
  if (mentionsWork(prompt) || targets.length > 1 || targets[0].kind === "squad") return "group";
  return targets[0].kind === "member" ? "direct" : "agent-chat";
}
