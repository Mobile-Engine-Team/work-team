import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

/**
 * 检查系统是否安装了 pdftotext（Poppler）。
 * 只在用户已安装时才启用 fallback，不引入额外原生依赖。
 */
/** @internal 仅用于测试 */
export async function isPdftotextAvailable(): Promise<boolean> {
  try {
    await execFileAsync("pdftotext", ["-v"]);
    return true;
  } catch {
    return false;
  }
}

/**
 * 使用系统 pdftotext 解析 PDF。
 * 输出按页分隔的 Markdown，与 pdfjs 路径保持格式一致。
 */
/** @internal 仅用于测试 */
export async function parsePdfWithPdftotext(
  filePath: string,
  startPage?: number,
  endPage?: number,
): Promise<string> {
  const args = ["-layout"];
  if (startPage !== undefined) args.push("-f", String(startPage));
  if (endPage !== undefined) args.push("-l", String(endPage));
  args.push(filePath, "-");

  const { stdout } = await execFileAsync("pdftotext", args);
  const pages = stdout
    .split("\f")
    .map((page) => page.trim())
    .filter(Boolean);

  if (pages.length === 0) {
    return "PDF 文件中未提取到文本内容。";
  }

  // pdftotext 在分页输出时，第一页就是 startPage
  const firstPage = startPage ?? 1;
  return pages
    .map((text, index) => `## 第 ${firstPage + index} 页\n\n${text}`)
    .join("\n\n");
}

/**
 * 评估 pdfjs 提取结果是否可用。
 * 主要检测：空文本、乱码/占位符字符比例过高。
 */
/** @internal 仅用于测试 */
export function isPdfTextQualityGood(text: string): boolean {
  const trimmed = text.trim();
  if (trimmed.length === 0) return false;

  // 统计明显乱码或缺失字体的字符：�、□、■、替换字符 U+FFFD 等
  const suspiciousPattern = /[\uFFFD\u25A1\u25A0\u25AF\u2017]/g;
  const suspiciousCount = (trimmed.match(suspiciousPattern) ?? []).length;
  const suspiciousRatio = suspiciousCount / trimmed.length;

  // 乱码字符超过 5% 认为质量不可接受
  return suspiciousRatio < 0.05;
}

