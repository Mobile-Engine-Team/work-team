// cloud-tls.mjs：4.4/4.5/4.6 范围内云端域名 + HTTPS 的进程级信任锚。
//
// 盯三类回归：
//   1) 随包根证书资源必须存在且是交付的 CMCA 内部根（指纹核对）；
//   2) 打包配置必须把 resources/tls 带进安装包（否则打包态 https 全挂）；
//   3) 子进程 env 注入只补 NODE_EXTRA_CA_CERTS，且不覆盖用户显式设置。

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { X509Certificate } from "node:crypto";

import {
  applyCloudTlsEnv,
  cloudDispatcher,
  cloudFetch,
  resolveCloudRootCaPath,
} from "./cloud-tls.mjs";

const ROOT_CA_FINGERPRINT =
  "EC:AF:90:8D:AA:9C:3A:56:95:F9:F5:65:B2:8A:FE:B5:D9:84:8B:5F:A9:C5:A7:F9:6A:6E:7C:CD:90:82:8E:09";

describe("随包根证书", () => {
  it("dev 态能从 resources/tls 解析到证书文件", () => {
    const caPath = resolveCloudRootCaPath();
    assert.ok(caPath, "未找到随包根证书资源");
    assert.match(caPath, /resources[/\\]tls[/\\]mobilework-cloud-root-ca\.pem$/);
  });

  it("证书是交付的 CMCA 内部根（SHA-256 指纹钉住）", () => {
    const caPath = resolveCloudRootCaPath();
    assert.ok(caPath);
    const certificate = new X509Certificate(readFileSync(caPath));
    assert.equal(certificate.fingerprint256, ROOT_CA_FINGERPRINT);
    assert.match(certificate.subject, /CMCA Internal Root CA_2048/);
  });

  it("electron-builder 把 resources/tls 打进安装包", () => {
    const yml = readFileSync(new URL("../../electron-builder.yml", import.meta.url), "utf8");
    assert.match(yml, /-\s*from:\s*resources\/tls\s*\r?\n\s*to:\s*tls\b/);
  });

  it("能创建带根证书的 undici dispatcher 与 cloudFetch", () => {
    assert.ok(cloudDispatcher(), "未创建带 CA 的 undici Agent");
    assert.equal(typeof cloudFetch, "function");
  });
});

describe("子进程 env 注入", () => {
  it("未设置 NODE_EXTRA_CA_CERTS 时补上随包根证书路径", () => {
    /** @type {NodeJS.ProcessEnv} */
    const env = {};
    applyCloudTlsEnv(env);
    assert.equal(env.NODE_EXTRA_CA_CERTS, resolveCloudRootCaPath());
  });

  it("用户显式设置 NODE_EXTRA_CA_CERTS 时不覆盖", () => {
    /** @type {NodeJS.ProcessEnv} */
    const env = { NODE_EXTRA_CA_CERTS: "/custom/company-ca.pem" };
    applyCloudTlsEnv(env);
    assert.equal(env.NODE_EXTRA_CA_CERTS, "/custom/company-ca.pem");
  });
});
