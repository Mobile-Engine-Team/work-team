/**
 * MobileWork `read-image` tool — 给纯文本主模型补识图能力。
 *
 * 主会话模型不支持图片输入，无法用 opencode 内置 read 直接读图。本工具读取
 * 图片文件，调用独立的 VL 模型（默认 pz/qwen3-vl-235b，经 MOBILEWORK_VL_*
 * 环境变量配置，桌面端随网关地址注入）拿到文字理解结果，再作为工具结果返回。
 *
 * 注意：本文件是 opencode 插件入口，只能导出插件函数本身（default 与命名别名
 * 同引用，加载器按引用去重）；逻辑一律放 read-image-core.ts。契约由
 * plugin-entry-exports.test.ts 守护。
 */

import { readFile, stat } from "node:fs/promises";
import { extname } from "node:path";
import { z } from "zod";

import {
  DEFAULT_VL_MODEL,
  MAX_IMAGE_BYTES,
  SUPPORTED_IMAGE_EXTENSIONS,
  describeImageWithVl,
  imageMimeForExtension,
  resolveImagePath,
  resolveVlEndpointConfig,
} from "./read-image-core.js";

type OpenCodeContext = {
  agent?: string;
  sessionID?: string;
  messageID?: string;
  directory?: string;
  worktree?: string;
};

const readImageArgsSchema = z.object({
  file_path: z.string().describe("图片文件路径（工作区相对路径或绝对路径）"),
  question: z
    .string()
    .optional()
    .describe("关于图片的问题（可选），例如「提取图中所有文字」「描述图表趋势」。不传则做整体描述。"),
});

const DEFAULT_QUESTION =
  "请描述这张图片的内容，包括其中的文字、图表和关键信息。";

export const MobileWorkReadImage = async () => ({
  tool: {
    "read-image": {
      description:
        "识别并理解图片内容。读取图片文件（" +
        SUPPORTED_IMAGE_EXTENSIONS.join("/") +
        "），通过视觉模型（" +
        DEFAULT_VL_MODEL +
        "）返回图片的文字描述或问题答案。" +
        "当用户让你查看、识别、分析图片、截图、照片、扫描件时，务必调用本工具；" +
        "当前主模型不支持直接读图，不要用 read 工具读图片文件。" +
        "file_path 直接传附件标记里的工作区相对路径（如 .mobilework/inbox/<会话id>/xx.png）即可，不要自己加 ../ 前缀。",
      args: readImageArgsSchema.shape,
      async execute(rawArgs: unknown, context: OpenCodeContext): Promise<string> {
        // 1. 解析参数
        const args = readImageArgsSchema.parse(rawArgs);
        const extension = extname(args.file_path).toLowerCase();
        const mime = imageMimeForExtension(extension);
        if (!mime) {
          return (
            `不支持的图片格式 **${extension || "（无扩展名）"}**。\n\n` +
            `支持的格式：${SUPPORTED_IMAGE_EXTENSIONS.join(" ")}`
          );
        }

        // 2. 解析文件路径
        let absPath: string;
        try {
          absPath = resolveImagePath(context.directory, context.worktree, args.file_path);
        } catch (error) {
          return `路径解析失败：${error instanceof Error ? error.message : String(error)}`;
        }

        // 3. 检查文件
        let fileInfo: Awaited<ReturnType<typeof stat>>;
        try {
          fileInfo = await stat(absPath);
        } catch {
          return `文件不存在：${args.file_path}`;
        }
        if (!fileInfo.isFile()) {
          return `路径不是文件：${args.file_path}`;
        }
        if (fileInfo.size > MAX_IMAGE_BYTES) {
          return `图片过大（${(fileInfo.size / 1024 / 1024).toFixed(1)}MB），超过 ${MAX_IMAGE_BYTES / 1024 / 1024}MB 上限。`;
        }

        // 4. 读取文件
        let imageBase64: string;
        try {
          imageBase64 = (await readFile(absPath)).toString("base64");
        } catch (error) {
          return `读取图片失败：${error instanceof Error ? error.message : String(error)}`;
        }

        // 5. 解析 VL 端点配置
        const config = resolveVlEndpointConfig(process.env);
        if (!config.ok) return config.error;

        // 6. 调用 VL 模型
        try {
          return await describeImageWithVl({
            config,
            mime,
            imageBase64,
            question: args.question?.trim() || DEFAULT_QUESTION,
          });
        } catch (error) {
          return error instanceof Error ? error.message : String(error);
        }
      },
    },
  },
});

export default MobileWorkReadImage;
