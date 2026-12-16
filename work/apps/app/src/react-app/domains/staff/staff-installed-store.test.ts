import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import {
  installLocalStorageMock,
  type LocalStorageMockHandle,
} from "../../../test/helpers/mock-window";
import {
  getInstalledDigitalEmployees,
  upsertInstalledDigitalEmployee,
} from "./staff-installed-store";

let mock: LocalStorageMockHandle;

beforeEach(() => {
  mock = installLocalStorageMock({ dispatchEvent: () => true });
});

afterEach(() => {
  mock.restore();
});

describe("数智员工已安装登记表", () => {
  test("简介落盘前截断到 300 字符", () => {
    upsertInstalledDigitalEmployee({
      agentId: "1",
      agentSlug: "agent-1",
      name: "客服员工",
      description: "x".repeat(400),
    });
    expect(getInstalledDigitalEmployees()[0]?.description).toHaveLength(300);
  });

  test("配额不足时去掉简介重试，员工登记仍然保存", () => {
    const setItem = mock.storage.setItem.bind(mock.storage);
    let rejectedOnce = false;
    mock.storage.setItem = (key: string, value: string) => {
      if (!rejectedOnce && value.includes('"description"')) {
        rejectedOnce = true;
        throw new Error("quota exceeded");
      }
      setItem(key, value);
    };

    upsertInstalledDigitalEmployee({
      agentId: "1",
      agentSlug: "agent-1",
      name: "客服员工",
      description: "负责客服接待",
    });

    const items = getInstalledDigitalEmployees();
    expect(items).toHaveLength(1);
    expect(items[0]?.name).toBe("客服员工");
    expect(items[0]?.description).toBeUndefined();
  });
});
