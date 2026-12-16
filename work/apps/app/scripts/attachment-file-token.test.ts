import { describe, expect, it } from "bun:test";

import type { ComposerAttachment } from "../src/app/types";
import {
  ATTACHMENT_FILE_TOKEN_SOURCE,
  attachmentFileName,
  attachmentFileTokenPath,
  buildAttachmentParts,
  buildAttachmentPolicyText,
  formatAttachmentFileToken,
  isBinaryFilePath,
  stripAttachmentPolicyBlock,
  stripUserMessageMachineText,
} from "../src/react-app/domains/session/sync/prompt-attachment-parts";

// bun 测试环境无浏览器 FileReader(inlineFilePart 直传路径要用)。补一个最小垫片,
// 让「直传/回退」路径能跑通——这里只关心路由决策(是否落盘/是否附 file part),不校验
// data URL 内容。生产运行在浏览器,自带 FileReader。
if (typeof (globalThis as { FileReader?: unknown }).FileReader === "undefined") {
  class MinimalFileReader {
    result: string | null = null;
    onload: (() => void) | null = null;
    onerror: (() => void) | null = null;
    readAsDataURL(blob: Blob) {
      blob
        .arrayBuffer()
        .then((buf) => {
          this.result = `data:${blob.type || "application/octet-stream"};base64,${Buffer.from(buf).toString("base64")}`;
          this.onload?.();
        })
        .catch(() => this.onerror?.());
    }
  }
  Reflect.set(globalThis, "FileReader", MinimalFileReader);
}

function makeAttachment(name: string, mimeType: string, kind: "image" | "file"): ComposerAttachment {
  const file = new File([new Uint8Array([1, 2, 3])], name, { type: mimeType });
  return { id: name, name, mimeType, size: file.size, kind, file };
}

const NO_CAPS = { image: false, video: false };

describe("附件文件标记格式(单一事实来源)", () => {
  it("formatAttachmentFileToken 生成 [附件文件:PATH]", () => {
    expect(formatAttachmentFileToken(".mobilework/inbox/a.xlsx")).toBe("[附件文件:.mobilework/inbox/a.xlsx]");
  });

  it("attachmentFileTokenPath 只在整段是标记时取路径", () => {
    expect(attachmentFileTokenPath("[附件文件:x/y.txt]")).toBe("x/y.txt");
    expect(attachmentFileTokenPath("普通正文")).toBeNull();
    expect(attachmentFileTokenPath("[skill foo]")).toBeNull();
  });

  it("attachmentFileName 取 basename,纯文件名原样返回", () => {
    expect(attachmentFileName(".mobilework/inbox/report.xlsx")).toBe("report.xlsx");
    expect(attachmentFileName("plain.txt")).toBe("plain.txt");
  });

  it("ATTACHMENT_FILE_TOKEN_SOURCE 可匹配一个标记", () => {
    expect(new RegExp(ATTACHMENT_FILE_TOKEN_SOURCE).test("前缀[附件文件:a]后缀")).toBe(true);
  });
});

// @ 引用工作区文件时,draftToParts 据 isBinaryFilePath 决定走「附件文件」文本标记还是
// file:// 内联。黑名单必须与 opencode Read 工具(read.ts isBinaryFile)一致——漏掉任何
// 一个,server 就会抢先用 Read 内联并抛「Cannot read binary file」打断会话(见 bug 截图:
// @工作进展汇报.pptx)。
describe("isBinaryFilePath(与 opencode Read 黑名单一致)", () => {
  it("Office/压缩/可执行等扩展名判为二进制", () => {
    for (const p of [
      "工作进展汇报.pptx",
      "dir/报告.PPTX",
      "a.doc", "a.docx", "a.xls", "a.xlsx", "a.ppt",
      "a.odt", "a.ods", "a.odp",
      "a.zip", "a.tar", "a.gz", "a.7z",
      "a.exe", "a.dll", "a.wasm", "a.bin",
      "C:\\Users\\guang\\Desktop\\工作进展汇报.pptx",
    ]) {
      expect(isBinaryFilePath(p)).toBe(true);
    }
  });

  it("文本类与图片/PDF 不判为二进制(维持 file:// 内联现状)", () => {
    for (const p of [
      "notes.md", "a.txt", "a.ts", "a.json", "a.csv", "a.log",
      "pic.png", "photo.jpg", "scan.pdf", "无扩展名",
    ]) {
      expect(isBinaryFilePath(p)).toBe(false);
    }
  });
});

describe("buildAttachmentParts", () => {
  it("无附件返回空结果", async () => {
    const built = await buildAttachmentParts({ attachments: [], caps: NO_CAPS, uploadFile: async () => null });
    expect(built).toEqual({ leadingText: null, fileParts: [], routedFileCount: 0, routedPaths: [] });
  });

  it("落盘文件 → 前置标记+读取指示文本、无 file part、计数正确", async () => {
    const built = await buildAttachmentParts({
      attachments: [makeAttachment("a.xlsx", "application/vnd.ms-excel", "file")],
      caps: NO_CAPS,
      uploadFile: async () => ".mobilework/inbox/a.xlsx",
    });
    expect(built.routedFileCount).toBe(1);
    expect(built.fileParts).toHaveLength(0);
    expect(built.leadingText?.text.startsWith("[附件文件:.mobilework/inbox/a.xlsx]\n<mobilework-attachment-policy>\n")).toBe(true);
    expect(built.leadingText?.text.endsWith("</mobilework-attachment-policy>\n")).toBe(true);
    // xlsx 是 Office 二进制，读取指示里应带专用技能引导
    expect(built.leadingText?.text).toContain("openpyxl");
  });

  it("多个落盘文件 → 标记按顺序拼接,读取指示紧随其后", async () => {
    const paths = [".mobilework/inbox/a.txt", ".mobilework/inbox/b.pdf"];
    let i = 0;
    const built = await buildAttachmentParts({
      attachments: [makeAttachment("a.txt", "text/plain", "file"), makeAttachment("b.pdf", "application/pdf", "file")],
      caps: NO_CAPS,
      uploadFile: async () => paths[i++] ?? null,
    });
    expect(built.routedFileCount).toBe(2);
    expect(built.leadingText?.text.startsWith("[附件文件:.mobilework/inbox/a.txt][附件文件:.mobilework/inbox/b.pdf]\n<mobilework-attachment-policy>\n")).toBe(true);
    // 无 Office 二进制，不带专用技能引导
    expect(built.leadingText?.text).not.toContain("二进制格式");
  });

  it("落盘失败 → 回退直传 file part,不进标记,计数为 0", async () => {
    const built = await buildAttachmentParts({
      attachments: [makeAttachment("a.txt", "text/plain", "file")],
      caps: NO_CAPS,
      uploadFile: async () => null,
    });
    expect(built.routedFileCount).toBe(0);
    expect(built.leadingText).toBeNull();
    expect(built.fileParts).toHaveLength(1);
    expect(built.fileParts[0]?.type).toBe("file");
  });

  it("模型支持图片时,图片直传为 file part,不落盘", async () => {
    let uploadCalled = false;
    const built = await buildAttachmentParts({
      attachments: [makeAttachment("pic.png", "image/png", "image")],
      caps: { image: true, video: false },
      uploadFile: async () => {
        uploadCalled = true;
        return ".mobilework/inbox/pic.png";
      },
    });
    expect(uploadCalled).toBe(false);
    expect(built.routedFileCount).toBe(0);
    expect(built.leadingText).toBeNull();
    expect(built.fileParts).toHaveLength(1);
  });
});

describe("buildAttachmentPolicyText", () => {
  it("包含附件标注锚点、禁止臆测语义与固定围栏", () => {
    const prompt = buildAttachmentPolicyText(["a.txt"]);
    expect(prompt).toContain("附件文件");
    expect(prompt).toContain("禁止凭空假设");
    expect(prompt.startsWith("<mobilework-attachment-policy>\n")).toBe(true);
    expect(prompt.endsWith("</mobilework-attachment-policy>")).toBe(true);
  });

  it("无 Office 文件时不追加专用技能引导", () => {
    const prompt = buildAttachmentPolicyText(["readme.txt", "data.csv"]);
    expect(prompt).not.toContain("二进制格式");
    expect(prompt).not.toContain("xlsx");
  });

  it("空路径列表不追加引导", () => {
    const prompt = buildAttachmentPolicyText([]);
    expect(prompt).not.toContain("二进制格式");
  });

  it("含 Excel 文件时追加引导", () => {
    const prompt = buildAttachmentPolicyText(["测试用例.xlsx"]);
    expect(prompt).toContain("二进制格式");
    expect(prompt).toContain("openpyxl");
    expect(prompt).toContain("不要直接使用 read 工具");
  });

  it("含 Word 文件时追加引导", () => {
    const prompt = buildAttachmentPolicyText([".mobilework/inbox/report.docx"]);
    expect(prompt).toContain("二进制格式");
    expect(prompt).toContain("python-docx");
  });

  it("含 PPT 文件时追加引导", () => {
    const prompt = buildAttachmentPolicyText(["presentation.ppt"]);
    expect(prompt).toContain("二进制格式");
    expect(prompt).toContain("python-pptx");
  });

  it("混合文件时只要有一个 Office 文件就追加引导", () => {
    const prompt = buildAttachmentPolicyText(["notes.txt", "data.xlsx", "image.png"]);
    expect(prompt).toContain("二进制格式");
  });
});

describe("stripAttachmentPolicyBlock", () => {
  it("剥离围栏段，保留正文", () => {
    const text = `[附件文件:.mobilework/inbox/a.txt]\n${buildAttachmentPolicyText(["a.txt"])}\n帮我汇总这个文件`;
    expect(stripAttachmentPolicyBlock(text)).toBe("[附件文件:.mobilework/inbox/a.txt]\n帮我汇总这个文件");
  });

  it("无围栏段时原样返回", () => {
    expect(stripAttachmentPolicyBlock("普通正文")).toBe("普通正文");
  });
});

describe("stripUserMessageMachineText", () => {
  it("附件标记 + policy 围栏 + 正文：全部剥到只剩正文", () => {
    const text = `[附件文件:.mobilework/inbox/a.docx]\n${buildAttachmentPolicyText(["a.docx"])}\n请把我提供的资料制作成一套 PPT 演示文稿`;
    expect(stripUserMessageMachineText(text)).toBe("请把我提供的资料制作成一套 PPT 演示文稿");
  });

  it("多个附件标记连在一起剥净", () => {
    const text = `[附件文件:.mobilework/inbox/a.docx][附件文件:.mobilework/inbox/b.xlsx]\n${buildAttachmentPolicyText(["a.docx", "b.xlsx"])}\n汇总这两个文件`;
    expect(stripUserMessageMachineText(text)).toBe("汇总这两个文件");
  });

  it("policy 围栏混在手打正文中间（粘贴回灌场景）：剥围栏段、保留前后手打内容", () => {
    const text = `第一段手打\n${buildAttachmentPolicyText([])}\n第二段手打`;
    expect(stripUserMessageMachineText(text)).toBe("第一段手打\n第二段手打");
  });

  it("无机器文案时原样返回", () => {
    expect(stripUserMessageMachineText("普通正文")).toBe("普通正文");
  });

  it("剥净后为空串（纯机器文案消息）", () => {
    const text = `[附件文件:.mobilework/inbox/a.txt]\n${buildAttachmentPolicyText(["a.txt"])}\n`;
    expect(stripUserMessageMachineText(text)).toBe("");
  });
});
