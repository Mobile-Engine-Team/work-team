import { describe, expect, test } from "bun:test";

import { modelRefFromJobModel } from "./session-model";

describe("自动化任务模型展示", () => {
  test("按第一个 / 切分，modelID 允许自带 /", () => {
    expect(modelRefFromJobModel("moma-dsv4/moma/dsv4")).toEqual({
      providerID: "moma-dsv4",
      modelID: "moma/dsv4",
    });
  });

  test("普通 provider/model 原样解析", () => {
    expect(modelRefFromJobModel("juzhi-dsv4/dsv4")).toEqual({
      providerID: "juzhi-dsv4",
      modelID: "dsv4",
    });
  });

  test("空值、缺斜杠、尾斜杠都视为没有绑定模型", () => {
    expect(modelRefFromJobModel("")).toBeNull();
    expect(modelRefFromJobModel(undefined)).toBeNull();
    expect(modelRefFromJobModel("juzhi-dsv4")).toBeNull();
    expect(modelRefFromJobModel("/dsv4")).toBeNull();
    expect(modelRefFromJobModel("juzhi-dsv4/")).toBeNull();
  });
});
