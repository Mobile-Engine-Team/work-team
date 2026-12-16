#!/usr/bin/env node
/**
 * Send Build desktop release notification email via SMTP.
 *
 * Usage:
 *   node scripts/release/notify-desktop-release-email.mjs \
 *     --product-version MW-V1.0.1 \
 *     --build-env prod \
 *     --run-url https://github.com/org/repo/actions/runs/123 \
 *     [--tag release/MW-V...]
 *
 * Env (required):
 *   RELEASE_NOTIFY_EMAIL, SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS
 *   SMTP_FROM (optional, defaults to SMTP_USER)
 */
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

/** @param {string} buildEnv */
export const formatBuildEnvLabel = (buildEnv) => {
  const normalized = buildEnv.trim().toLowerCase();
  if (normalized === "prod") return "PROD";
  if (normalized === "uat") return "UAT";
  throw new Error(`Invalid build env '${buildEnv}', expected prod|uat`);
};

/** @param {string[]} argv */
const readArg = (argv, name) => {
  const inline = argv.find((arg) => arg.startsWith(`--${name}=`));
  if (inline) return inline.split("=").slice(1).join("=");
  const index = argv.indexOf(`--${name}`);
  if (index >= 0 && index + 1 < argv.length) return argv[index + 1];
  return null;
};

/** @param {{ productVersion: string; buildEnv: string; runUrl: string; tag?: string | null }} input */
export const buildReleaseEmail = (input) => {
  const buildEnvLabel = formatBuildEnvLabel(input.buildEnv);
  const subject = `[MobileWork] 桌面版打包完成 ${input.productVersion} (${buildEnvLabel})`;
  const lines = [
    "MobileWork 桌面版打包已完成。",
    "",
    `对外版本：${input.productVersion}`,
    `构建环境：${buildEnvLabel}`,
  ];
  if (input.tag) {
    lines.push(`Release tag：${input.tag}`);
  }
  lines.push(`Actions run：${input.runUrl}`);
  lines.push("", "安装包已上传至 GitHub Actions Artifacts，请在上述 run 页面下载。");

  const text = `${lines.join("\n")}\n`;
  const htmlLines = lines.map((line) => {
    if (line.startsWith("http://") || line.startsWith("https://")) {
      return `<p><a href="${escapeHtml(line)}">${escapeHtml(line)}</a></p>`;
    }
    if (line.startsWith("  http://") || line.startsWith("  https://")) {
      const url = line.trim();
      return `<p style="margin-left:1em"><a href="${escapeHtml(url)}">${escapeHtml(url)}</a></p>`;
    }
    if (line.startsWith("- ")) {
      return `<p>${escapeHtml(line)}</p>`;
    }
    if (line === "") return "<br/>";
    return `<p>${escapeHtml(line)}</p>`;
  });

  return {
    subject,
    text,
    html: `<!doctype html><html><body>${htmlLines.join("\n")}</body></html>`,
  };
};

/** @param {string} value */
const escapeHtml = (value) =>
  value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

/** @param {{ to: string; from: string; subject: string; text: string; html: string; smtp: { host: string; port: number; user: string; pass: string; secure: boolean } }} input */
export const sendSmtpEmail = async (input) => {
  const require = createRequire(import.meta.url);
  let nodemailer;
  try {
    nodemailer = require("nodemailer");
  } catch {
    throw new Error(
      "nodemailer is not installed. Run `npm install nodemailer@8 --no-save` before notify-desktop-release-email.mjs.",
    );
  }

  const transporter = nodemailer.createTransport({
    host: input.smtp.host,
    port: input.smtp.port,
    secure: input.smtp.secure,
    auth: {
      user: input.smtp.user,
      pass: input.smtp.pass,
    },
  });

  await transporter.sendMail({
    from: input.from,
    to: input.to,
    subject: input.subject,
    text: input.text,
    html: input.html,
  });
};

/** @param {string[]} [argv] */
export const main = async (argv = process.argv.slice(2)) => {
  const productVersion = readArg(argv, "product-version");
  const buildEnv = readArg(argv, "build-env");
  const runUrl = readArg(argv, "run-url");
  const tag = readArg(argv, "tag");

  if (!productVersion || !buildEnv || !runUrl) {
    throw new Error(
      "Usage: node scripts/release/notify-desktop-release-email.mjs --product-version <MW-V*> --build-env <prod|uat> --run-url <url> [--tag <tag>]",
    );
  }

  const to = process.env.RELEASE_NOTIFY_EMAIL?.trim() ?? "";
  const smtpHost = process.env.SMTP_HOST?.trim() ?? "";
  const smtpPortRaw = process.env.SMTP_PORT?.trim() ?? "587";
  const smtpUser = process.env.SMTP_USER?.trim() ?? "";
  const smtpPass = process.env.SMTP_PASS?.trim() ?? "";
  const smtpFrom = process.env.SMTP_FROM?.trim() || smtpUser;

  if (!to || !smtpHost || !smtpUser || !smtpPass) {
    throw new Error(
      "RELEASE_NOTIFY_EMAIL, SMTP_HOST, SMTP_USER, and SMTP_PASS are required for release notification email.",
    );
  }

  const smtpPort = Number(smtpPortRaw);
  if (!Number.isFinite(smtpPort) || smtpPort <= 0) {
    throw new Error(`Invalid SMTP_PORT '${smtpPortRaw}'`);
  }

  const email = buildReleaseEmail({ productVersion, buildEnv, runUrl, tag });

  await sendSmtpEmail({
    to,
    from: smtpFrom,
    subject: email.subject,
    text: email.text,
    html: email.html,
    smtp: {
      host: smtpHost,
      port: smtpPort,
      user: smtpUser,
      pass: smtpPass,
      secure: smtpPort === 465,
    },
  });

  console.log(`Release notification email sent to ${to}.`);
};

const isMain = process.argv[1] === fileURLToPath(import.meta.url);
if (isMain) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
}
