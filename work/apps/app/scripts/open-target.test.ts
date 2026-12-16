import { describe, expect, it } from "bun:test";
import type { UIMessage } from "ai";

import {
  deriveOpenTargets,
  isCollectibleArtifactTarget,
  matchFileTargetByPath,
  resolveCollectibleTargetByPath,
  type OpenTarget,
} from "../src/react-app/domains/session/artifacts/open-target";

function message(id: string, role: "user" | "assistant", text: string): UIMessage {
  return { id, role, parts: [{ type: "text", text, state: "done" }] };
}

function toolMessage(
  id: string,
  toolName: string,
  input: Record<string, unknown>,
  output: unknown,
): UIMessage {
  return {
    id,
    role: "assistant",
    parts: [{
      type: "dynamic-tool",
      toolName,
      toolCallId: `${id}_tool`,
      state: "output-available",
      input,
      output,
    }],
  };
}

describe("deriveOpenTargets", () => {
  it("extracts file and localhost URL targets from recent assistant output", () => {
    const targets = deriveOpenTargets([
      toolMessage("msg_tool", "write", { filePath: "reports/revenue.xlsx" }, { filePath: "reports/revenue.xlsx" }),
      message("msg_1", "assistant", "Created reports/revenue.xlsx and started http://localhost:5173 for preview."),
    ]);

    expect(targets.map((target) => target.value)).toContain("reports/revenue.xlsx");
    expect(targets.map((target) => target.value)).toContain("http://localhost:5173");
    expect(targets.find((target) => target.value === "reports/revenue.xlsx")?.preview).toBe("sheet");
  });

  it("decodes percent-encoded display names from remote file URLs", () => {
    const fileName = "植萃光_GlowHerb_小红书种草策略.docx";
    const url = `https://files.example.com/deliverables/${encodeURIComponent(fileName)}`;
    const targets = deriveOpenTargets([
      toolMessage("msg_rf", "result_file", { output_path: url }, "结果文件已就绪。"),
    ]);

    const target = targets.find((item) => item.value === url);
    expect(target?.name).toBe(fileName);
  });

  it("keeps malformed percent sequences in display names as-is", () => {
    const targets = deriveOpenTargets([
      toolMessage("msg_rf", "result_file", { output_path: "result_file/100%E6报告.docx" }, "结果文件已就绪。"),
    ]);

    expect(targets.find((item) => item.value === "result_file/100%E6报告.docx")?.name).toBe("100%E6报告.docx");
  });

  it("extracts websocket URLs so local socket/dev-server hints stay visible", () => {
    const targets = deriveOpenTargets([
      toolMessage("msg_tool", "write", { filePath: "dist/index.html" }, { filePath: "dist/index.html" }),
      message("msg_1", "assistant", "Socket open at ws://localhost:5173/socket and preview at dist/index.html"),
    ]);

    expect(targets.map((target) => target.value)).toContain("ws://localhost:5173/socket");
    expect(targets.map((target) => target.value)).toContain("dist/index.html");
  });

  it("normalizes Workspace/<id>/ prefixes from artifact paths", () => {
    const targets = deriveOpenTargets([
      toolMessage("msg_tool_1", "write", { filePath: "Workspace/32423/reports/artifact-eval.md" }, { filePath: "Workspace/32423/reports/artifact-eval.md" }),
      toolMessage("msg_tool_2", "write", { filePath: "Workspace/32423/reports/artifact-eval.csv" }, { filePath: "Workspace/32423/reports/artifact-eval.csv" }),
      message("msg_1", "assistant", "See Workspace/32423/reports/artifact-eval.md and Workspace/32423/reports/artifact-eval.csv"),
    ]);

    expect(targets.map((target) => target.value)).toContain("reports/artifact-eval.md");
    expect(targets.map((target) => target.value)).toContain("reports/artifact-eval.csv");
  });

  it("prefers explicit dynamic tool metadata over prose guesses", () => {
    const targets = deriveOpenTargets([
      toolMessage("msg_tool", "write", { path: "summary.md" }, { path: "summary.md" }),
    ]);

    expect(targets[0]).toMatchObject({ value: "summary.md", preview: "markdown", confidence: 95 });
  });

  it("extracts filePath metadata from write tools", () => {
    const targets = deriveOpenTargets([
      toolMessage("msg_tool", "write", { filePath: "reports/summary.md" }, { filePath: "reports/summary.md" }),
    ]);

    expect(targets[0]).toMatchObject({ value: "reports/summary.md", preview: "markdown", confidence: 95 });
  });

  it("extracts PowerPoint decks from assistant artifact summaries", () => {
    const targets = deriveOpenTargets([
      message("msg_1", "assistant", "Updated file: decks/openwork-vertebrae-deck.pptx"),
    ]);
    const deck = targets.find((target) => target.value === "decks/openwork-vertebrae-deck.pptx");

    expect(deck).toMatchObject({ preview: "slides", confidence: 65 });
    expect(deck ? isCollectibleArtifactTarget({ ...deck, exists: true }) : false).toBe(true);
  });

  it("extracts artifact paths from OpenWork extension call metadata", () => {
    const targets = deriveOpenTargets([
      toolMessage("msg_tool", "openwork_extension_call", {
        extensionId: "openai-image-generation",
        action: "image_generate",
      }, {
        ok: true,
        extensionId: "openai-image-generation",
        action: "image_generate",
        path: "artifacts/potato.png",
        result: {
          path: "artifacts/potato.png",
          bytes: 12345,
          model: "gpt-image-2",
        },
      }),
    ]);

    expect(targets[0]).toMatchObject({ value: "artifacts/potato.png", preview: "image", confidence: 95 });
  });

  it("extracts ordered deliverables from result_file output_paths", () => {
    const paths = [
      "https://files.example.com/deliverables/article.html",
      "https://files.example.com/deliverables/article.md",
      "https://files.example.com/deliverables/report.pptx",
      "https://files.example.com/deliverables/report.pdf",
      "https://files.example.com/deliverables/poster.png",
      "https://files.example.com/deliverables/final.mp4",
    ];
    const targets = deriveOpenTargets([
      toolMessage("msg_tool", "result_file", { output_paths: paths, label: "综合交付文件" }, "done"),
    ]);

    expect(targets.map((target) => target.value)).toEqual(paths);
    expect(targets.map((target) => target.preview)).toEqual(["html", "markdown", "slides", "pdf", "image", "video"]);
    expect(targets.every((target) => target.reason === "result_file metadata")).toBe(true);
  });

  it("extracts artifact targets from attachment sources", () => {
    const targets = deriveOpenTargets([
      {
        id: "msg_attachment",
        role: "assistant",
        parts: [{
          type: "source-document",
          sourceId: "attachment-source",
          mediaType: "text/csv",
          title: "customers.csv",
          filename: "reports/customers.csv",
        }],
      },
    ]);

    expect(targets[0]).toMatchObject({ value: "reports/customers.csv", preview: "sheet", confidence: 95 });
  });

  it("keeps URI-backed source documents as URL targets when filename is missing", () => {
    const targets = deriveOpenTargets([
      {
        id: "msg_source",
        role: "assistant",
        parts: [{
          type: "source-document",
          sourceId: "url-source",
          mediaType: "text/html",
          title: "https://example.com/docs/report.html",
        }],
      },
    ]);

    expect(targets[0]).toMatchObject({ kind: "url", value: "https://example.com/docs/report.html", preview: "browser" });
  });

  it("does not extract file artifacts from read tool metadata or output", () => {
    const targets = deriveOpenTargets([
      toolMessage(
        "msg_tool",
        "read",
        { filePath: "reports/source.md" },
        { content: "Reviewed reports/source.md and referenced reports/source.csv" },
      ),
      message("msg_2", "assistant", "Reviewed reports/source.md and reports/source.csv."),
    ]);

    expect(targets.map((target) => target.value)).not.toContain("reports/source.md");
    expect(targets.map((target) => target.value)).not.toContain("reports/source.csv");
  });

  it("extracts paths written by apply_patch metadata", () => {
    const targets = deriveOpenTargets([
      toolMessage("msg_tool", "apply_patch", {
        patchText: "*** Begin Patch\n*** Add File: reports/new-report.md\n+hello\n*** Update File: reports/existing-report.csv\n@@\n-old\n+new\n*** End Patch",
      }, "Success. Updated files."),
    ]);

    expect(targets.map((target) => target.value)).toContain("reports/new-report.md");
    expect(targets.map((target) => target.value)).toContain("reports/existing-report.csv");
  });

  it("does not turn package search results into artifacts", () => {
    const targets = deriveOpenTargets([
      toolMessage("msg_tool", "glob", { pattern: "**/package.json" }, {
        files: [
          "package.json",
          "apps/app/package.json",
          "packages/ui/package.json",
          "reports/revenue.csv",
        ],
      }),
      message("msg_2", "assistant", "Found package.json, apps/app/package.json, and reports/revenue.csv"),
    ]);

    expect(targets.map((target) => target.value)).not.toContain("package.json");
    expect(targets.map((target) => target.value)).not.toContain("apps/app/package.json");
    expect(targets.map((target) => target.value)).not.toContain("packages/ui/package.json");
    expect(targets.map((target) => target.value)).not.toContain("reports/revenue.csv");
  });

  it("does not turn discovery tool markdown listings into artifacts", () => {
    const targets = deriveOpenTargets([
      toolMessage("msg_write", "write", { filePath: "reports/created-report.md" }, { filePath: "reports/created-report.md" }),
      toolMessage("msg_tool", "glob", { pattern: "**/*.md" }, {
        files: [
          "README.md",
          ".opencode/skills/example/SKILL.md",
          "reports/created-report.md",
        ],
      }),
      message("msg_2", "assistant", "Created reports/created-report.md as the deliverable."),
    ]);

    expect(targets.map((target) => target.value)).toContain("reports/created-report.md");
    expect(targets.map((target) => target.value)).not.toContain("README.md");
    expect(targets.map((target) => target.value)).not.toContain(".opencode/skills/example/SKILL.md");
  });

  it("does not collect server-verified missing file targets", () => {
    const target = deriveOpenTargets([
      toolMessage("msg_tool", "write", { filePath: "index.html" }, { filePath: "index.html" }),
      message("msg_1", "assistant", "Preview file: index.html"),
    ])[0];

    expect(target).toMatchObject({ value: "index.html", preview: "html" });
    expect(isCollectibleArtifactTarget({ ...target, exists: false })).toBe(false);
    expect(isCollectibleArtifactTarget({ ...target, exists: true })).toBe(true);
  });

  it("does not auto-open generated html files or localhost browser previews", () => {
    const targets = deriveOpenTargets([
      toolMessage("msg_tool", "write", { filePath: "public/index.html" }, { filePath: "public/index.html" }),
      message("msg_1", "assistant", "Created public/index.html. API: `http://localhost:3000/api/info`. App: `http://localhost:3000`."),
    ]).map((target) => ({ ...target, exists: target.kind === "url" || target.value === "public/index.html" }));

    expect(targets.map((target) => target.value)).toContain("http://localhost:3000/api/info");
    expect(targets.map((target) => target.value)).toContain("http://localhost:3000");
  });

  it("normalizes escaped localhost root URL variants into one target", () => {
    const targets = deriveOpenTargets([
      message("msg_1", "assistant", "App: `http://localhost:3000/\\` and also http://localhost:3000//"),
    ]);

    expect(targets.filter((target) => target.value === "http://localhost:3000")).toHaveLength(1);
    expect(targets.map((target) => target.name)).not.toContain("\\");
  });

  it("keeps accessible targets from earlier session messages", () => {
    const targets = deriveOpenTargets([
      toolMessage("msg_tool", "write", { filePath: "reports/earlier.csv" }, { filePath: "reports/earlier.csv" }),
      message("msg_1", "assistant", "Created reports/earlier.csv"),
      ...Array.from({ length: 12 }, (_, index) => message(`msg_noise_${index}`, "assistant", `Status update ${index + 1}`)),
      message("msg_last", "assistant", "Server running at http://localhost:3000"),
    ]);

    expect(targets.map((target) => target.value)).toContain("reports/earlier.csv");
    expect(targets.map((target) => target.value)).toContain("http://localhost:3000");
  });

  // 用户「添加到对话框」引用并发送的工作区文件以 file part 持久化。此前 file part
  // 不参与目标扫描，引用的文件只有在路径碰巧经写工具/助手文案等通道进入目标集时
  // 卡片才可点（如脚本生成的 PDF：路径从未被扫描 → FileMessage 不可点）。
  it("collects user-quoted file parts as verified targets", () => {
    const targets = deriveOpenTargets([
      {
        id: "msg_quoted",
        role: "user",
        parts: [{
          type: "file",
          url: "file:///C:/Users/ysg/MobileWork/2026-10-23-17-25-54/%E9%9A%8F%E6%9C%BA%E6%95%B0%E5%AD%97.pdf",
          mediaType: "application/pdf",
          filename: "随机数字.pdf",
        }],
      },
    ]);

    const target = targets.find((item) => item.value.endsWith("/随机数字.pdf"));
    expect(target).toMatchObject({ kind: "file", confidence: 90, reason: "user quoted file", preview: "pdf" });
    expect(isCollectibleArtifactTarget({ ...target!, exists: true })).toBe(true);
    expect(isCollectibleArtifactTarget({ ...target!, exists: false })).toBe(false);
  });

  it("collects user-quoted file parts from any message role", () => {
    const targets = deriveOpenTargets([
      {
        id: "msg_quoted_assistant",
        role: "assistant",
        parts: [{
          type: "file",
          url: "file:///C:/ws/reports/summary.md",
          mediaType: "text/plain",
          filename: "summary.md",
        }],
      },
    ]);

    expect(targets.map((target) => target.value)).toContain("/C:/ws/reports/summary.md");
  });

  it("does not collect data: or http(s) file parts as file targets", () => {
    const targets = deriveOpenTargets([
      {
        id: "msg_inline",
        role: "user",
        parts: [
          { type: "file", url: "data:application/pdf;base64,JVBERi0xLjQ=", mediaType: "application/pdf", filename: "随机数字.pdf" },
          { type: "file", url: "https://example.com/reports/report.pdf", mediaType: "application/pdf", filename: "report.pdf" },
        ],
      },
    ]);

    expect(targets).toHaveLength(0);
  });
});

describe("matchFileTargetByPath", () => {
  // server 归一后的核验目标一律是正斜杠相对路径 + exists:true。
  function fileTarget(value: string): OpenTarget {
    return {
      id: `file:${value.toLowerCase()}`,
      kind: "file",
      value,
      name: value.split("/").pop() ?? value,
      preview: "markdown",
      confidence: 100,
      reason: "result_file metadata",
      exists: true,
    };
  }

  const verified = [fileTarget("2025年智能体发展报告.md"), fileTarget("reports/revenue.xlsx")];

  it("matches a macOS absolute path by suffix against the relative target", () => {
    const match = matchFileTargetByPath(
      "/Users/noah/.mobilework/home/MobileWork/erbg7la5/2025年智能体发展报告.md",
      verified,
    );
    expect(match?.value).toBe("2025年智能体发展报告.md");
  });

  it("matches a Windows backslash absolute path (normalizes \\ to /)", () => {
    const match = matchFileTargetByPath(
      "C:\\Users\\CMCC\\MobileWork\\6mfqrrt9\\2025年智能体发展报告.md",
      verified,
    );
    expect(match?.value).toBe("2025年智能体发展报告.md");
  });

  it("matches a nested Windows path against a nested relative target by suffix", () => {
    const match = matchFileTargetByPath("D:\\ws\\proj\\reports\\revenue.xlsx", verified);
    expect(match?.value).toBe("reports/revenue.xlsx");
  });

  it("matches an exact relative path", () => {
    expect(matchFileTargetByPath("reports/revenue.xlsx", verified)?.value).toBe("reports/revenue.xlsx");
  });

  it("falls back to basename when neither exact nor suffix matches", () => {
    const match = matchFileTargetByPath("C:\\elsewhere\\2025年智能体发展报告.md", verified);
    expect(match?.value).toBe("2025年智能体发展报告.md");
  });

  it("is case-insensitive on the extension/name", () => {
    expect(matchFileTargetByPath("C:\\ws\\REPORTS\\REVENUE.XLSX", verified)?.value).toBe("reports/revenue.xlsx");
  });

  it("returns undefined when nothing matches", () => {
    expect(matchFileTargetByPath("C:\\ws\\unrelated.pdf", verified)).toBeUndefined();
  });

  it("returns undefined for an empty path", () => {
    expect(matchFileTargetByPath("   ", verified)).toBeUndefined();
  });

  it("ignores url targets when matching a file path", () => {
    const withUrl: OpenTarget[] = [
      { id: "url:https://example.com", kind: "url", value: "https://example.com", name: "example.com", preview: "browser", confidence: 90, reason: "message" },
      ...verified,
    ];
    expect(matchFileTargetByPath("C:\\ws\\revenue.xlsx", withUrl)?.value).toBe("reports/revenue.xlsx");
  });
});

describe("resolveCollectibleTargetByPath", () => {
  // 已核验（exists:true）且可预览的 file 目标。
  function verifiedTarget(value: string, preview: OpenTarget["preview"] = "markdown", exists = true): OpenTarget {
    return {
      id: `file:${value.toLowerCase()}`,
      kind: "file",
      value,
      name: value.split("/").pop() ?? value,
      preview,
      confidence: 100,
      reason: "catalog",
      exists,
    };
  }

  const targets = [verifiedTarget("2025年智能体发展报告.md"), verifiedTarget("reports/revenue.xlsx", "sheet")];

  it("returns the verified target when an absolute path hits it by suffix", () => {
    expect(
      resolveCollectibleTargetByPath(
        "/Users/noah/.mobilework/home/MobileWork/erbg7la5/2025年智能体发展报告.md",
        targets,
      )?.value,
    ).toBe("2025年智能体发展报告.md");
  });

  it("returns the verified target for a Windows backslash path (\\ → / then suffix match)", () => {
    expect(resolveCollectibleTargetByPath("C:\\Users\\CMCC\\MobileWork\\6mfqrrt9\\reports\\revenue.xlsx", targets)?.value).toBe(
      "reports/revenue.xlsx",
    );
  });

  it("returns the target for an exact relative path", () => {
    expect(resolveCollectibleTargetByPath("reports/revenue.xlsx", targets)?.value).toBe("reports/revenue.xlsx");
  });

  it("returns null when exists is not strictly true", () => {
    const unverified = [verifiedTarget("2025年智能体发展报告.md", "markdown", false)];
    expect(resolveCollectibleTargetByPath("2025年智能体发展报告.md", unverified)).toBeNull();
  });

  it("returns null when the preview type is not collectible (external)", () => {
    const externalOnly = [verifiedTarget("archive.zip", "external")];
    expect(resolveCollectibleTargetByPath("archive.zip", externalOnly)).toBeNull();
  });

  it("returns null when nothing matches, instead of falling back to a raw path", () => {
    expect(resolveCollectibleTargetByPath("C:\\ws\\deleted.pdf", targets)).toBeNull();
  });

  it("returns null for an empty path", () => {
    expect(resolveCollectibleTargetByPath("   ", targets)).toBeNull();
  });

  it("ignores url targets when resolving a file path", () => {
    const withUrl: OpenTarget[] = [
      { id: "url:https://example.com", kind: "url", value: "https://example.com", name: "example.com", preview: "browser", confidence: 90, reason: "message" },
      ...targets,
    ];
    expect(resolveCollectibleTargetByPath("C:\\ws\\revenue.xlsx", withUrl)?.value).toBe("reports/revenue.xlsx");
  });
});
