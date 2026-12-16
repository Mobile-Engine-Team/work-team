/**
 * 首页快捷胶囊引用的内置技能 id 集合（随 welcome 胶囊增删自动维护）。
 *
 * 单一事实来源是 session/surface/welcome-presets 的 WELCOME_SCENES（胶囊清单
 * 所在地）；此处仅做派生并经 domains/shared 转出，供其他 domain（experts 技能
 * 管理页）消费，避免 experts → session 直连（跨域共享优先 shared/）。
 */
import { WELCOME_SCENES } from "../session/surface/welcome-presets";

export const WELCOME_BUILTIN_SKILL_IDS: ReadonlySet<string> = new Set(
  WELCOME_SCENES.flatMap((scene) => scene.actions.flatMap((action) => action.skills ?? [])),
);
