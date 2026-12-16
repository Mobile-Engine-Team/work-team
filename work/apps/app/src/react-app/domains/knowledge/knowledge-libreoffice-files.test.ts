import { describe, expect, test } from "bun:test";

import type { ComponentGateState } from "@/react-app/domains/desktop-component/desktop-component-view";
import {
  isLibreofficeDependentSourceFile,
  resolveLibreofficeBannerMode,
} from "./knowledge-libreoffice-files";

describe("依赖 LibreOffice 的源文件判定", () => {
  test("doc/docx/docm/ppt/pptx/pptm 命中，且忽略大小写", () => {
    for (const name of [
      "季度汇报.docx",
      "合同.DOC",
      "带宏文档.docm",
      "方案.pptx",
      "老版演示.ppt",
      "带宏演示.PPTM",
    ]) {
      expect(isLibreofficeDependentSourceFile(name)).toBe(true);
    }
  });

  test("PDF、表格、文本等不依赖该组件的类型不置灰", () => {
    for (const name of ["说明.pdf", "预算.xlsx", "老表.xls", "笔记.md", "页面.html", "归档.txt", "无扩展名", ".docx"]) {
      expect(isLibreofficeDependentSourceFile(name)).toBe(false);
    }
  });

  test("只看最后一段扩展名，路径与文件名中的点不影响判定", () => {
    expect(isLibreofficeDependentSourceFile("v1.2.最终版.docx")).toBe(true);
    expect(isLibreofficeDependentSourceFile("备份.docx.pdf")).toBe(false);
  });
});

describe("提示条与进度行的取舍", () => {
  test("仅本地缺失出提示条、先问是否下载", () => {
    expect(resolveLibreofficeBannerMode("missing")).toBe("alert");
  });

  test("版本过低不弹提示条：组件已在本地，升级由面板自动开始", () => {
    expect(resolveLibreofficeBannerMode("outdated")).toBeNull();
  });

  test("下载、更新、失败 → 进度行", () => {
    for (const state of ["downloading", "updating", "failed"] as const) {
      expect(resolveLibreofficeBannerMode(state)).toBe("progress");
    }
  });

  test("就绪、桌面桥不可用或状态未知 → 整套门控让开", () => {
    for (const state of ["ready", "unavailable", "unknown"] as ComponentGateState[]) {
      expect(resolveLibreofficeBannerMode(state)).toBeNull();
    }
  });
});
