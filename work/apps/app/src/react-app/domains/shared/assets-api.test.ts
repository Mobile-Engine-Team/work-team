import { afterEach, beforeEach, describe, expect, it } from "bun:test";

import {
  AssetApiError,
  AssetPackageDownloadError,
  downloadAssetInstallPackage,
  getAssetDetail,
  isAssetApiSuccess,
  listAssets,
  needsAuthorizedAssetFetch,
  resolveAssetDownloadUrl,
  resolveAssetIconDownloadUrl,
} from "./assets-api";

/**
 * 云溪切换相关变更行的回归测试：
 * - isAssetApiSuccess：code 0（旧资产中心）/200（云溪）双成功码；
 * - buildAssetUrl 的 /mw2yunxi 前缀补全（经 listAssets 间接触达）；
 * - resolveAssetDownloadUrl / resolveAssetIconDownloadUrl 的网关前缀识别；
 * - listAssets / getAssetDetail / install-package / result-file 的成功码判定。
 *
 * fetch 一律 stub，不触网；env 通过 process.env（Bun 下 import.meta.env 是其
 * 运行时别名）注入 token/基址，用例间还原。
 */

const ENV_KEYS = ["VITE_MOBILEWORK_ASSETS_API_BASE", "VITE_MOBILEWORK_ASSETS_API_TOKEN"] as const;

const realFetch = globalThis.fetch;
const savedEnv = new Map<string, string | undefined>();

let respond: (url: string) => Response;
let fetchedUrls: string[] = [];

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "content-type": "application/json" },
  });
}

beforeEach(() => {
  fetchedUrls = [];
  process.env.VITE_MOBILEWORK_ASSETS_API_TOKEN = "test-token";
  delete process.env.VITE_MOBILEWORK_ASSETS_API_BASE;
  globalThis.fetch = (input: string | URL | Request, _init?: RequestInit): Promise<Response> => {
    const url = String(input);
    fetchedUrls.push(url);
    return Promise.resolve(respond(url));
  };
});

afterEach(() => {
  globalThis.fetch = realFetch;
  for (const key of ENV_KEYS) {
    const saved = savedEnv.get(key);
    if (saved === undefined) delete process.env[key];
    else process.env[key] = saved;
  }
});

for (const key of ENV_KEYS) savedEnv.set(key, process.env[key]);

describe("isAssetApiSuccess", () => {
  it("0（旧资产中心）与 200（云溪）均为成功", () => {
    expect(isAssetApiSuccess(0)).toBe(true);
    expect(isAssetApiSuccess(200)).toBe(true);
  });

  it("其他值（含字符串 \"0\"/\"200\"）均不算成功", () => {
    expect(isAssetApiSuccess(1)).toBe(false);
    expect(isAssetApiSuccess(500)).toBe(false);
    expect(isAssetApiSuccess("0")).toBe(false);
    expect(isAssetApiSuccess("200")).toBe(false);
    expect(isAssetApiSuccess(undefined)).toBe(false);
    expect(isAssetApiSuccess(null)).toBe(false);
  });
});

describe("needsAuthorizedAssetFetch（资产资源需鉴权）", () => {
  it("资产图标需鉴权", () => {
    expect(
      needsAuthorizedAssetFetch("/asset/api/v1/admin/skills/abc/icon"),
    ).toBe(true);
    expect(
      needsAuthorizedAssetFetch(
        "https://gw.example.com/mw2yunxi/asset/api/v1/admin/skills/abc/icon",
      ),
    ).toBe(true);
  });

  it("公网直链不走鉴权拉取（iframe / 裸 fetch 仍可用）", () => {
    expect(needsAuthorizedAssetFetch("https://cdn.example.com/report.pdf")).toBe(false);
  });
});

describe("resolveAssetIconDownloadUrl（云溪前缀兼容）", () => {
  it("带 /mw2yunxi 前缀的 platform 图标地址改写为 admin 侧", () => {
    expect(resolveAssetIconDownloadUrl("/mw2yunxi/asset/api/v1/platform/assets/abc/icon")).toBe(
      "/mw2yunxi/asset/api/v1/admin/assets/abc/icon",
    );
  });

  it("不带前缀的 platform 图标地址同样改写为 admin 侧", () => {
    expect(resolveAssetIconDownloadUrl("/asset/api/v1/platform/assets/abc/icon")).toBe(
      "/asset/api/v1/admin/assets/abc/icon",
    );
  });

  it("绝对地址带 /mw2yunxi 前缀：改写后按相对基址归一为同源路径", () => {
    expect(
      resolveAssetIconDownloadUrl("https://gw.example.com/mw2yunxi/asset/api/v1/platform/assets/abc/icon"),
    ).toBe("/mw2yunxi/asset/api/v1/admin/assets/abc/icon");
  });

  it("非图标地址不改动", () => {
    expect(resolveAssetIconDownloadUrl("/asset/api/v1/admin/assets/abc/icon")).toBe(
      "/asset/api/v1/admin/assets/abc/icon",
    );
  });
});

describe("resolveAssetDownloadUrl（相对基址下的绝对地址归一）", () => {
  it("指向网关 /mw2yunxi/asset 的绝对地址裁剪为同源路径", () => {
    expect(resolveAssetDownloadUrl("https://gw.example.com/mw2yunxi/asset/api/v1/dl/x.zip?k=1")).toBe(
      "/mw2yunxi/asset/api/v1/dl/x.zip?k=1",
    );
  });

  it("指向网关 /asset 的绝对地址裁剪为同源路径", () => {
    expect(resolveAssetDownloadUrl("https://gw.example.com/asset/api/v1/dl/x.zip")).toBe(
      "/asset/api/v1/dl/x.zip",
    );
  });

  it("指向 /mobilework-server 的绝对地址裁剪为同源路径", () => {
    expect(resolveAssetDownloadUrl("https://gw.example.com/mobilework-server/files/a")).toBe(
      "/mobilework-server/files/a",
    );
  });

  it("非网关绝对地址原样返回", () => {
    expect(resolveAssetDownloadUrl("https://cdn.example.com/x.png")).toBe("https://cdn.example.com/x.png");
  });
});

describe("listAssets（成功码 + URL 前缀）", () => {
  const record = { assetId: "a1", assetName: "技能一", assetType: "skill", category: "办公" };

  it("云溪 code=200 视为成功；相对基址时 /asset 路径补 /mw2yunxi 前缀（同源相对地址）", async () => {
    respond = () =>
      jsonResponse({ code: 200, msg: "ok", data: { total: 1, pageNo: 1, pageSize: 50, records: [record] } });
    const result = await listAssets({ keyword: "技能" });
    expect(result.data?.records).toHaveLength(1);
    expect(fetchedUrls[0]).toMatch(/^\/mw2yunxi\/asset\/api\/v1\/platform\/assets\?/);
    expect(fetchedUrls[0]).toContain("keyword=%E6%8A%80%E8%83%BD");
  });

  it("绝对基址时按 origin 拼接补前缀后的 /asset 路径", async () => {
    process.env.VITE_MOBILEWORK_ASSETS_API_BASE = "https://gw.example.com/mw2yunxi/asset/api/v1/admin";
    respond = () =>
      jsonResponse({ code: 0, msg: "ok", data: { total: 0, pageNo: 1, pageSize: 50, records: [] } });
    const result = await listAssets({});
    expect(result.data?.records).toEqual([]);
    expect(fetchedUrls[0]).toMatch(/^https:\/\/gw\.example\.com\/mw2yunxi\/asset\/api\/v1\/platform\/assets\?/);
  });

  it("业务失败码（非 0/200）抛 AssetApiError 并保留 code", async () => {
    respond = () => jsonResponse({ code: 500, msg: "服务异常", data: null });
    const error = await listAssets({}).catch((e: unknown) => e);
    if (!(error instanceof AssetApiError)) throw new Error("应抛 AssetApiError");
    expect(error.message).toBe("服务异常");
    expect(error.code).toBe(500);
  });
});

describe("getAssetDetail（成功码判定）", () => {
  it("云溪 code=200 且有 data 视为成功", async () => {
    respond = () => jsonResponse({ code: 200, msg: "", data: { assetId: "a1", assetName: "详情" } });
    const result = await getAssetDetail("a1");
    expect(result.data?.assetId).toBe("a1");
    expect(fetchedUrls[0]).toBe("/mw2yunxi/asset/api/v1/platform/assets/a1/detail");
  });

  it("code=200 但 data 为空视为失败", async () => {
    respond = () => jsonResponse({ code: 200, msg: "无数据", data: null });
    const error = await getAssetDetail("a1").catch((e: unknown) => e);
    if (!(error instanceof AssetApiError)) throw new Error("应抛 AssetApiError");
    expect(error.message).toBe("无数据");
  });

  it("非成功码抛 AssetApiError 并保留 code", async () => {
    respond = () => jsonResponse({ code: 401, msg: "未授权", data: null });
    const error = await getAssetDetail("a1").catch((e: unknown) => e);
    if (!(error instanceof AssetApiError)) throw new Error("应抛 AssetApiError");
    expect(error.code).toBe(401);
  });
});

describe("downloadAssetInstallPackage（JSON 错误信封）", () => {
  it("200 + JSON 非成功码 → AssetPackageDownloadError（code 保留）", async () => {
    respond = () => jsonResponse({ code: 500, msg: "" });
    const error = await downloadAssetInstallPackage("a1", { version: "1.2.0" }).catch((e: unknown) => e);
    if (!(error instanceof AssetPackageDownloadError)) throw new Error("应抛 AssetPackageDownloadError");
    expect(error.code).toBe(500);
    expect(fetchedUrls[0]).toBe("/mw2yunxi/asset/api/v1/admin/assets/a1/install-package?version=1.2.0");
  });

  it("zip 字节 + content-disposition 正常返回", async () => {
    const zip = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3]);
    respond = () =>
      new Response(zip, {
        status: 200,
        headers: {
          "content-type": "application/zip",
          "content-disposition": "attachment; filename*=UTF-8''skill-pack.zip",
        },
      });
    const result = await downloadAssetInstallPackage("A1", { version: "2.0.0" });
    expect(result.filename).toBe("skill-pack.zip");
    expect(result.packageVersion).toBe("2.0.0");
    expect(Array.from(result.zipBytes)).toEqual(Array.from(zip));
  });
});
