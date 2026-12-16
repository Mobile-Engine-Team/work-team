/** @jsxImportSource react */
import { cn } from "@/lib/utils";

/**
 * 左边栏会话状态图标(中移高保真):执行中(旋转蓝环)/ 执行完成(蓝对勾)/
 * 执行失败(红色感叹圆)/ 待确认(黄色徽章)。对勾与感叹圆的 path 取自设计稿导出的
 * 静态 SVG;「执行中」设计稿为静态圆环,这里用 conic 渐变环 + animate-spin 实现
 * loading 旋转效果。
 */

type IconProps = {
  className?: string;
};

/** 执行中 —— 蓝色渐变圆环,持续旋转(loading)。 */
export function SessionRunningIcon({ className }: IconProps) {
  return (
    <span
      aria-hidden
      className={cn("size-4 shrink-0 animate-spin rounded-full", className)}
      style={{
        background: "conic-gradient(from 0deg, rgba(24, 144, 255, 0) 0%, var(--mw-brand) 90%)",
        maskImage: "radial-gradient(farthest-side, transparent calc(100% - 2px), #000 calc(100% - 2px))",
        WebkitMaskImage: "radial-gradient(farthest-side, transparent calc(100% - 2px), #000 calc(100% - 2px))",
      }}
    />
  );
}

/** 执行完成 —— 蓝色对勾。 */
export function SessionDoneIcon({ className }: IconProps) {
  return (
    <svg
      aria-hidden
      viewBox="0 0 16 16"
      fill="none"
      className={cn("size-4 shrink-0", className)}
    >
      <path
        d="M6.433689587402344,9.921512639062499C6.433689587402344,9.921512639062499,12.656351087402344,3.6988525390625,12.656351087402344,3.6988525390625C12.656351087402344,3.6988525390625,13.575590087402343,4.6180914090625,13.575590087402343,4.6180914090625C13.575590087402343,4.6180914090625,6.433689587402344,11.7599897390625,6.433689587402344,11.7599897390625C6.433689587402344,11.7599897390625,1.9743270874023438,7.3006289390625,1.9743270874023438,7.3006289390625C1.9743270874023438,7.3006289390625,2.893565777402344,6.3813898390625,2.893565777402344,6.3813898390625C2.893565777402344,6.3813898390625,6.433689587402344,9.921512639062499,6.433689587402344,9.921512639062499Z"
        fill="var(--mw-brand)"
      />
    </svg>
  );
}

/** 执行失败 —— 红色感叹圆。 */
export function SessionErrorIcon({ className }: IconProps) {
  return (
    <svg
      aria-hidden
      viewBox="0 0 16 16"
      fill="none"
      className={cn("size-4 shrink-0", className)}
    >
      <path
        d="M15,8.0000024C15.000001,4.1340091,11.865995,1.0000011829168,8.0000024,1.0000000000010978C4.1340091,0.9999978581429,1.0000011829168,4.1340048,1.0000000000010978,7.9999981C0.9999978581429,11.865992,4.1340048,14.999999,7.9999981,15C11.865992,15.000001,14.999999,11.865995,15,8.0000024ZM8.4999981,4.000303000000001C8.4999981,4.000303000000001,8.4999981,9.4999943,8.4999981,9.4999943C8.4999981,9.4999943,7.4999981,9.4999943,7.4999981,9.4999943C7.4999981,9.4999943,7.4999981,4.000303000000001,7.4999981,4.000303000000001C7.4999981,4.000303000000001,8.4999981,4.000303000000001,8.4999981,4.000303000000001ZM7.3942852,10.9999943C7.3942852,10.9999943,8.594285,10.9999943,8.594285,10.9999943C8.594285,10.9999943,8.594285,12.199994,8.594285,12.199994C8.594285,12.199994,7.3942852,12.199994,7.3942852,12.199994C7.3942852,12.199994,7.3942852,10.9999943,7.3942852,10.9999943Z"
        fill="var(--mw-error)"
      />
    </svg>
  );
}

/** 待确认 —— 黄色徽章(背景 #FFFAF2 / 文案 #F8B02D,圆角 4)。 */
export function SessionWaitingBadge({ className, text }: IconProps & { text: string }) {
  return (
    <span
      aria-hidden
      className={cn(
        "flex h-[22px] shrink-0 items-center rounded-[4px] bg-[#FFFAF2] px-2 text-[12px] leading-none text-[var(--mw-notice)]",
        className,
      )}
    >
      {text}
    </span>
  );
}
