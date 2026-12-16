/** @jsxImportSource react */
import { cn } from "@/lib/utils";

/**
 * 账户头像：有自定义图片就显示图片，否则回退到首字圆签。
 *
 * 图片那一路只有这一处实现（设置页账户卡 50、侧栏 32 两处、修改头像弹窗的回显 240 共用）；
 * 圆签的字号按各入口既有的高保真稿比例给：账户卡 50→20（0.4），侧栏 32→16（0.5，MasterGo 627:31810）。
 */
const GLYPH_TONES = {
  /** 账户卡：品牌渐变底 + 白字（MasterGo 627:27214）。 */
  gradient: { frame: "bg-[image:var(--mw-gradient)] font-medium text-white", ratio: 0.4 },
  /** 侧栏：品牌实底 + Gray10 首字（MasterGo 627:31810）。 */
  brand: { frame: "bg-[var(--mw-brand)] font-normal text-[var(--mw-gray-10)]", ratio: 0.5 },
} as const;

export function AccountAvatar(props: {
  /** 自定义头像（本机存的数据地址）；为空时显示首字圆签。 */
  src?: string | null;
  /** 直径（px）。 */
  size: number;
  glyph: string;
  tone: keyof typeof GLYPH_TONES;
}) {
  const tone = GLYPH_TONES[props.tone];
  if (props.src) {
    return (
      <span
        className="inline-flex shrink-0 overflow-hidden rounded-full"
        style={{ width: props.size, height: props.size }}
      >
        <img src={props.src} alt="" className="size-full object-cover" />
      </span>
    );
  }
  return (
    <span
      aria-hidden
      className={cn("inline-flex shrink-0 items-center justify-center rounded-full leading-none", tone.frame)}
      style={{ width: props.size, height: props.size, fontSize: Math.round(props.size * tone.ratio) }}
    >
      {props.glyph}
    </span>
  );
}
