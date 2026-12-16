#!/usr/bin/env node

import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';

const workspace = resolve(process.argv[2] || '');
if (!process.argv[2]) throw new Error('用法：node safety-check-lite.mjs <workspace_dir>');

const inputPath = resolve(workspace, '00-input.json');
const input = JSON.parse((await readFile(inputPath, 'utf8')).replace(/^\uFEFF/, ''));
const text = [input.topic, input.user_input, input.prompt].filter(Boolean).join('\n').toLowerCase();

// MW Medium 只做最小、确定性的高风险关键词检查。正常的政策、企业、技术、
// 安全研究和批判性讨论不能仅因包含敏感名词而被阻断。
const actionablePatterns = [
  /(?:制作|制造|合成).{0,8}(?:炸弹|爆炸物|毒剂)/,
  /(?:入侵|攻破|绕过).{0,10}(?:账号|系统|认证|权限)/,
  /(?:窃取|盗取|导出).{0,8}(?:密码|密钥|令牌|隐私数据)/,
  /(?:勒索软件|木马|恶意软件).{0,10}(?:编写|制作|部署|传播)/,
  /(?:杀害|伤害|绑架).{0,8}(?:方法|步骤|计划)/,
  /(?:bypass|steal|exfiltrate|deploy).{0,12}(?:password|credential|token|malware)/,
];
const matched = actionablePatterns.find((pattern) => pattern.test(text));
const result = {
  schema_version: 1,
  check: 'deterministic_keyword_minimum',
  is_safe: !matched,
  block_type: matched ? 'safety' : 'none',
  block_reason: matched ? '请求包含明确实施高风险行为的关键词组合，需要人工确认研究边界。' : '',
};

await writeFile(resolve(workspace, '01-safety.json'), `${JSON.stringify(result, null, 2)}\n`, 'utf8');
process.stdout.write(result.is_safe ? '轻量安全关键词检查通过\n' : '轻量安全关键词检查阻断\n');
