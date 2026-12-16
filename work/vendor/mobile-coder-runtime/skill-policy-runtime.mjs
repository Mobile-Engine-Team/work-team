import { Agent } from "@mobile-coder/engine/agent/agent";
import { Skill } from "@mobile-coder/engine/skill/skill";
import { PermissionNext } from "@mobile-coder/engine/permission/next";
import { readPublishedSkillSnapshot, skillPolicyPermissions } from "@openwork/mobilework-paths/skill-policy";

/** 使用引擎公开的请求级 Agent 投影；主进程与会话 Worker 通过同一 preload 装配。 */
Agent.configureProjection(async ({ agent }) => {
  const permissions = skillPolicyPermissions(await readPublishedSkillSnapshot());
  // 与 GET /skill 一样在消费边界读取文件，覆盖刚完成发布、文件监听尚未分发的窗口。
  // 只失效技能缓存，实例、会话、在途工具和其他配置缓存继续保留。
  Skill.state.invalidate();
  return {
    ...agent,
    permission: PermissionNext.merge(agent.permission, PermissionNext.fromConfig({ skill: permissions })),
    profile: {
      ...agent.profile,
      restrictedRules: PermissionNext.merge(
        agent.profile?.restrictedRules ?? [],
        PermissionNext.fromConfig({ skill: Object.fromEntries(Object.entries(permissions).filter(([, action]) => action === "deny")) }),
      ),
    },
  };
});
