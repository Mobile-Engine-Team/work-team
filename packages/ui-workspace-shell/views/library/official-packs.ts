// Bundled Work releases. Lazy chunks are fetched only on preview/download.
// Keep executable or desktop-only dependencies out of the hosted skill store.
type FileLoader = () => Promise<{default:string}>;
type Release = {name:string;label:string;description:string;files:Record<string,FileLoader>};
export const skills:Release[] = [
  {name:"mindmap",label:"思维导图",description:"将需求、会议纪要或方案对比整理为分层 Markdown 脑图。",files:{
    "SKILL.md":()=>import("../../../../work/apps/desktop/resources/presets/skills/mindmap/SKILL.md?raw"),
  }},
  {name:"email-official",label:"正式邮件",description:"按收件人和沟通场景起草、润色中文商务邮件。",files:{
    "SKILL.md":()=>import("../../../../work/apps/desktop/resources/presets/skills/email-official/SKILL.md?raw"),
    "references/guoyang-email-guide.md":()=>import("../../../../work/apps/desktop/resources/presets/skills/email-official/references/guoyang-email-guide.md?raw"),
  }},
  {name:"brainstorm-with-file",label:"创意构思",description:"多视角发散创意、评估风险并收敛为可执行方案。",files:{
    "SKILL.md":()=>import("../../../../work/apps/desktop/resources/presets/skills/brainstorm-with-file/SKILL.md?raw"),
  }},
  {name:"poster-skill",label:"海报策划",description:"从主题到文案、版式和视觉风格，设计一份海报方案。",files:{
    "SKILL.md":()=>import("../../../../work/apps/desktop/resources/presets/skills/poster-skill/SKILL.md?raw"),
    "reference/copy-patterns.md":()=>import("../../../../work/apps/desktop/resources/presets/skills/poster-skill/reference/copy-patterns.md?raw"),
    "reference/layouts.md":()=>import("../../../../work/apps/desktop/resources/presets/skills/poster-skill/reference/layouts.md?raw"),
    "reference/styles.md":()=>import("../../../../work/apps/desktop/resources/presets/skills/poster-skill/reference/styles.md?raw"),
  }},
  {name:"sdd",label:"规格驱动开发",description:"按需求、设计和实施任务三个阶段组织研发文档。",files:{
    "SKILL.md":()=>import("../../../../work/apps/desktop/resources/presets/skills/sdd/SKILL.md?raw"),
    "index.md":()=>import("../../../../work/apps/desktop/resources/presets/skills/sdd/index.md?raw"),
    "reference.md":()=>import("../../../../work/apps/desktop/resources/presets/skills/sdd/reference.md?raw"),
    "templates/spec/design.md":()=>import("../../../../work/apps/desktop/resources/presets/skills/sdd/templates/spec/design.md?raw"),
    "templates/spec/requirements.md":()=>import("../../../../work/apps/desktop/resources/presets/skills/sdd/templates/spec/requirements.md?raw"),
    "templates/spec/tasks.md":()=>import("../../../../work/apps/desktop/resources/presets/skills/sdd/templates/spec/tasks.md?raw"),
    "templates/steering/coding-standards.md":()=>import("../../../../work/apps/desktop/resources/presets/skills/sdd/templates/steering/coding-standards.md?raw"),
  }},
 ];
export async function loadPack(name:string) {
  const release=skills.find(s=>s.name===name);
  if(!release) throw Error("技能已下架");
  const files=await Promise.all(Object.entries(release.files).map(async ([path,load])=>({path,content:(await load()).default})));
  const content=files.find(f=>f.path==="SKILL.md")?.content;
  if(!content)throw Error("技能缺少入口文件，请重新下载。");
  return {name,description:release.description,content,files:files.filter(f=>f.path!=="SKILL.md")};
}
