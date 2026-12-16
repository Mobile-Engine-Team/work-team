import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

import { resolveMobileWorkError } from "../../shared/errors/mobilework-error";
import { abortFailureRecord, presentationFailureRecord } from "../errors/session-failure";
import { SessionFailureCard, SessionFailureText } from "./session-failure-card";

function html(record: ReturnType<typeof presentationFailureRecord>, onAction = () => undefined) {
  return renderToStaticMarkup(<SessionFailureCard record={record} onAction={onAction} />);
}

describe("会话异常卡（高保真 354:45716 + SRS 4.2.6）", () => {
  test("F8 动作按需规渲染为同尺寸按钮，主按钮在最右", () => {
    const markup = html(presentationFailureRecord(resolveMobileWorkError("modelStreamIdleTimeout")));
    // 说明文案里也会出现「重新发送」，按钮位置取最后一次出现。
    const pos = (label: string) => markup.lastIndexOf(label);
    // 意见反馈云端本期不上线：F8 只剩重试、一键上报、切换模型；主按钮（重新发送）在最右。
    expect(pos("一键上报")).toBeLessThan(pos("切换模型"));
    expect(pos("切换模型")).toBeLessThan(pos("重新发送"));
    // 高保真按钮区：76×26、圆角 4、右对齐、间距 16。
    expect(markup).toContain("flex flex-wrap items-center justify-end gap-4");
    expect((markup.match(/h-\[26px\] min-w-\[76px\]/g) ?? []).length).toBe(3);
    expect(markup).toContain("bg-[var(--mw-brand)] text-white");
  });

  test("标题区 56、说明区 54、码在行尾，追踪编号默认折叠", () => {
    const markup = html(presentationFailureRecord(resolveMobileWorkError("networkTimeout"), "trace-123"));
    expect(markup).toContain("rounded-[16px] bg-[var(--mw-surface)]");
    expect(markup).toContain("ring-1 ring-inset ring-[color:var(--mw-failure-border)]");
    expect(markup).toContain("flex h-14 items-center gap-4 rounded-t-[15px] px-6");
    expect(markup).toContain("flex min-h-[54px] items-start gap-6 px-4 py-4");
    expect(markup).toContain("MW104032001");
    expect(markup).not.toContain("trace-123");
    expect(markup).toContain("查看详情");
    expect(markup).toContain('aria-expanded="false"');
  });

  test("F1 凭据无效：只有重试与切换模型，不给上报/反馈入口", () => {
    const markup = html(presentationFailureRecord(resolveMobileWorkError("providerAuthCredentialInvalid")));
    expect(markup).not.toContain("一键上报");
    expect(markup).not.toContain("提交反馈");
    expect(markup).toContain("切换模型");
    expect(markup).toContain("重新发送");
  });

  test("内容审核未通过只剩一键上报，没有主按钮", () => {
    const markup = html(presentationFailureRecord(resolveMobileWorkError("contentRejected")));
    expect(markup).toContain("一键上报");
    expect(markup).not.toContain("提交反馈");
    // 说明文案里的「重新发送」不是按钮；主按钮的蓝色底色不出现。
    expect(markup).not.toContain("bg-[var(--mw-brand)] text-white");
    expect((markup.match(/h-\[26px\] min-w-\[76px\]/g) ?? []).length).toBe(1);
  });

  test("三态共用同一套配色与高保 basic/error-circle 图标，靠状态文字区分", () => {
    const records = [
      presentationFailureRecord(resolveMobileWorkError("networkTimeout")),
      presentationFailureRecord(resolveMobileWorkError("sessionNetworkTimeout")),
      abortFailureRecord("user-stop"),
    ];
    for (const record of records) {
      const markup = html(record);
      expect(markup).toContain("bg-[var(--mw-failure-header-bg)]");
      expect(markup).toContain("ring-[color:var(--mw-failure-border)]");
      expect(markup).toContain("text-[var(--mw-failure-icon)]");
      // 高保三态只有 basic/error-circle 一种图标：18px 描边圆 + 实心叹号。
      expect(markup).toContain('width="18" height="18"');
      expect(markup).toContain('viewBox="0 0 16 16"');
      expect(markup).toContain("M8,1C11.865967,1,15,4.1340332");
      expect(markup).not.toContain('viewBox="0 0 20 20"');
    }
    expect(html(records[0]!)).toContain("失败");
    expect(html(records[1]!)).toContain("超时");
    expect(html(records[2]!)).toContain("中止");
  });

  test("用户主动取消只留标题：不显示说明区与任何后续动作", () => {
    const markup = html(abortFailureRecord("user-stop"));
    expect(markup).toContain("用户已取消");
    // 说明为空时说明区整块不渲染（含错误码行）。
    expect(markup).not.toContain("flex min-h-[54px] items-start gap-6 px-4 py-4");
    // 没有后续动作按钮；「查看详情」仍保留追踪编号折叠入口。
    expect(markup).not.toContain("继续执行");
    expect((markup.match(/h-\[26px\] min-w-\[76px\]/g) ?? []).length).toBe(0);
    expect(markup).toContain("查看详情");
    expect(markup).not.toContain("一键上报");
    expect(markup).not.toContain("提交反馈");
  });

  test("重复输出自动中止只留继续执行，不混入切换模型与上报/反馈", () => {
    const markup = html(abortFailureRecord("repeated-output"));
    expect(markup).toContain("检测到重复输出，已自动中止");
    expect(markup).toContain("继续执行");
    expect(markup).not.toContain("切换模型");
    expect(markup).not.toContain("一键上报");
    expect(markup).not.toContain("提交反馈");
    expect((markup.match(/h-\[26px\] min-w-\[76px\]/g) ?? []).length).toBe(1);
  });
});

describe("历史轮次的异常文字（单卡槽的另一半）", () => {
  test("只留标题与说明，不出错误码、按钮、折叠与卡片外壳", () => {
    const record = presentationFailureRecord(resolveMobileWorkError("sessionFailed"));
    const markup = renderToStaticMarkup(<SessionFailureText record={record} />);

    expect(markup).toContain(`${record.title}：${record.description}`);
    expect(markup).toContain('data-failure-text="true"');
    // 产品口径：历史轮的文字不展示错误码（20261103）。
    expect(markup).not.toContain("MW103050001");
    // 卡片专属的东西一律不出现：按钮、折叠、卡面底色与状态标识。
    expect(markup).not.toContain("<button");
    expect(markup).not.toContain("查看详情");
    expect(markup).not.toContain("data-failure-state");
    expect(markup).not.toContain("bg-[var(--mw-failure-header-bg)]");
    expect(markup).not.toContain("重新发送");
  });

  test("中止记录的说明为空时只留标题，不留空冒号", () => {
    const record = abortFailureRecord("user-stop");
    const markup = renderToStaticMarkup(<SessionFailureText record={record} />);
    expect(markup).toContain("用户已取消");
    expect(markup).not.toContain("用户已取消：");
    expect(markup).not.toContain("（）");
  });
});
