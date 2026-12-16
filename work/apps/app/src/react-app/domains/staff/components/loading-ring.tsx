// LoadingRing.tsx
import React from "react";

/* ================================================================== */
/* 圆环遮罩：SVG data URI                                             */
/* ================================================================== */

const RING_SVG =
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="1.5 1.5 13 13">` +
  `<path fill-rule="evenodd" fill="#000" d="` +
  `M8,12.5C10.485281,12.5,12.5,10.485281,12.5,8C12.5,5.5147185,10.485281,3.5,8,3.5` +
  `C5.5147185,3.5,3.5,5.5147185,3.5,8C3.5,10.485281,5.5147185,12.5,8,12.5Z ` +
  `M8,14.5C11.58985,14.5,14.5,11.58985,14.5,8C14.5,4.4101491,11.58985,1.5,8,1.5` +
  `C4.4101491,1.5,1.5,4.4101491,1.5,8C1.5,11.58985,4.4101491,14.5,8,14.5Z"/>` +
  `</svg>`;

const RING_MASK = `url("data:image/svg+xml,${encodeURIComponent(RING_SVG)}")`;

/* ================================================================== */
/* 组件                                                               */
/* ================================================================== */

export interface LoadingRingProps {
  /** 圆环尺寸，数字(px) 或 CSS 长度字符串，默认 20 */
  size?: number | string;
  /** 圆环主色，同时作为文本默认颜色，默认 #1890ff */
  color?: string;
  /** 渐变的起始透明色，默认 transparent */
  trackColor?: string;
  /** 旋转一圈耗时，默认 "1s"（覆盖 animate-spin 的默认时长） */
  speed?: string;
  /** 圆环与文本的排列方向，默认 "row"（横向） */
  direction?: "row" | "column";
  /** 圆环与文本的间距，数字(px) 或 CSS 长度，默认 8 */
  gap?: number | string;
  /** 文本字号，数字(px) 或 CSS 长度，默认 14 */
  fontSize?: number | string;
  /** 文本内容，不传则只显示圆环 */
  children?: React.ReactNode;
  /** 无障碍标签；无文本时若不传，默认 "loading" */
  ariaLabel?: string;
  /** 外层容器 className */
  className?: string;
  /** 外层容器 style，可覆盖默认文本颜色 / 字号 */
  style?: React.CSSProperties;
  /** 圆环自身的额外 style */
  ringStyle?: React.CSSProperties;
  /** 圆环自身的额外 className */
  ringClassName?: string;
}

const LoadingRing: React.FC<LoadingRingProps> = ({
  size = 20,
  color = "#1890ff",
  trackColor = "transparent",
  speed,
  direction = "row",
  gap = 8,
  fontSize = 14,
  children,
  ariaLabel,
  className = "",
  style,
  ringStyle,
  ringClassName = "",
}) => {
  const dimension = typeof size === "number" ? `${size}px` : size;
  const gapValue = typeof gap === "number" ? `${gap}px` : gap;
  const fontSizeValue =
    typeof fontSize === "number" ? `${fontSize}px` : fontSize;
  const hasText = Boolean(children);

  // 无文本时给个默认无障碍标签，有文本则由文本承担可读性
  const a11yLabel = ariaLabel ?? (!hasText ? "loading" : undefined);

  return (
    <span
      role="status"
      aria-label={a11yLabel}
      className={className}
      style={{
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        flexDirection: direction,
        gap: gapValue,
        // 文本默认颜色跟随圆环主色
        color,
        // 文本默认字号固定 14，避免继承父级大字号被撑大
        fontSize: fontSizeValue,
        // 行高固定为 1，避免不同字体下垂直对齐抖动
        lineHeight: 1,
        ...style,
      }}
    >
      {/* 圆环本体（装饰性，对屏幕阅读器隐藏） */}
      <span
        aria-hidden
        className={`animate-spin ${ringClassName}`.trim()}
        style={{
          display: "inline-block",
          flexShrink: 0,
          width: dimension,
          height: dimension,
          // 锥形渐变：正上方 → 一圈由透明过渡到主色
          background: `conic-gradient(from 90deg at 50% 50%, ${trackColor} 0deg, ${color} 360deg)`,
          // 用 SVG 圆环裁剪成环形
          maskImage: RING_MASK,
          WebkitMaskImage: RING_MASK,
          maskSize: "100% 100%",
          WebkitMaskSize: "100% 100%",
          maskRepeat: "no-repeat",
          WebkitMaskRepeat: "no-repeat",
          maskPosition: "center",
          WebkitMaskPosition: "center",
          // speed 可选：覆盖 animate-spin 的默认时长
          ...(speed ? { animationDuration: speed } : null),
          ...ringStyle,
        }}
      />

      {/* 文本（可选），颜色 / 字号继承自外层容器 */}
      {hasText && <span>{children}</span>}
    </span>
  );
};

export default LoadingRing;