/**
 * 行盒中心与字形墨迹中心的差值。正值表示墨迹偏上，需要向下平移。
 * 英文字母有的只占中线、有的带上伸或下伸，不能共用同一条基线居中。
 */
export function glyphShiftToCenterInk(
  lineBoxHeight: number,
  baselineFromLineBoxTop: number,
  actualAscent: number,
  actualDescent: number,
): number {
  if (!(lineBoxHeight > 0) || !(actualAscent > 0 || actualDescent > 0)) return 0;
  const inkCenterFromTop = baselineFromLineBoxTop + (actualDescent - actualAscent) / 2;
  const shift = lineBoxHeight / 2 - inkCenterFromTop;
  if (!Number.isFinite(shift) || Math.abs(shift) < 0.25) return 0;
  return Math.round(shift * 10) / 10;
}
