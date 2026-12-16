import { z } from "zod";

const requestRequiredString = z.string().trim().min(1);
const responseRequiredString = z.string().refine((value) => value.trim().length > 0, {
  message: "Expected a non-empty string",
});
// 平台响应中的业务 ID 当前可能是数字，也可能是字符串；平台层统一输出字符串。
const responseIdentifier = z.union([
  responseRequiredString,
  z.number().int(),
]).transform(String);
const httpUrl = z.string().refine(
  (value) => {
    try {
      const parsed = new URL(value);
      return parsed.protocol === "http:" || parsed.protocol === "https:";
    } catch {
      return false;
    }
  },
  { message: "Expected an absolute HTTP(S) URL" },
);
const downloadUrl = z.union([
  httpUrl,
  z.string().regex(/^\/\S*$/, "Expected an absolute HTTP(S) URL or an absolute path"),
]);

/** 公共响应 */
export const agentResponseEnvelopeSchema = z.object({
    code: z.number().int(),
    msg: z.string().nullable(),
    data: z.unknown().optional(),
});

/** 获取 Agent 包下载地址与详细信息 */
export const agentDownloadUrlRequestSchema = z.object({
  agentId: requestRequiredString,
});

export const agentDownloadResultSchema = z.object({
  agentId: responseIdentifier,
  agentSlug: responseRequiredString,
  fileName: responseRequiredString,
  url: downloadUrl,
  version: responseRequiredString,
});

/** AgentVersion 查询/持久化契约（camelCase，与 store SELECT 别名对齐） */
export const agentVersionResultSchema = z.object({
  agentId: z.string().nullable(),
  version: z.string().nullable(),
  agentsFileList: z.string().nullable(),
  skillsFileList: z.string().nullable(),
  installTime: z.string().nullable(),
  status: z.string().nullable(),
});

export const agentDownloadResponseSchema = agentResponseEnvelopeSchema.extend({
  data: agentDownloadResultSchema,
});

/** 删除数智员工 */
export const agentDeleteRequestSchema = z.object({
  agentId: z.number().int(),
});

export const agentDeleteResponseSchema = agentResponseEnvelopeSchema.extend({
  data: z.string(),
});
