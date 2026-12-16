/**
 * Excel 数字格式（子集）→ 显示文本，供表格单元格与图表坐标轴复用。
 *
 * 只覆盖预览里最常见的几种：百分比、带/不带千分位的定点小数、General。
 * 日期、会计专用、条件分节等复杂格式保留原值，不做近似——表格里日期仍走
 * ExcelJS 的 `cell.text`。
 */
export function formatSpreadsheetNumber(
  value: number,
  formatCode: string | null | undefined,
): string {
  if (!Number.isFinite(value)) return "";
  const code = formatCode?.split(";")[0]?.trim() ?? "";
  if (code === "" || code === "General" || code === "@") {
    return trimFloat(value);
  }

  const percentAt = code.indexOf("%");
  if (percentAt >= 0) {
    const decimals = decimalCount(code.slice(0, percentAt));
    return `${(value * 100).toFixed(decimals)}%`;
  }

  const decimals = decimalCount(code);
  if (code.includes(",")) {
    return new Intl.NumberFormat("en-US", {
      minimumFractionDigits: decimals,
      maximumFractionDigits: decimals,
    }).format(value);
  }
  if (code.includes("0") || code.includes("#")) return value.toFixed(decimals);
  return trimFloat(value);
}

function decimalCount(code: string): number {
  const dot = code.indexOf(".");
  if (dot < 0) return 0;
  let count = 0;
  for (const char of code.slice(dot + 1)) {
    if (char !== "0" && char !== "#") break;
    count += 1;
  }
  return count;
}

/** 去掉浮点噪声但保留整数原样（0.1+0.2 之类不出 0.30000000000000004）。 */
function trimFloat(value: number): string {
  if (Number.isInteger(value)) return String(value);
  return String(Number(value.toPrecision(12)));
}
