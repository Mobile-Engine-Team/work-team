// Keep provider diagnostics available, while giving the user an actionable
// explanation for known transport and model-account failures.
export function executionErrorMessage(error: string): string {
  if (/insufficient[ _-]balance|insufficient_quota|credit balance|余额不足/i.test(error))
    return "模型服务余额不足，本次执行未完成。请为当前模型账号补充额度后重试。";
  if (/stream ended without a completed session step/i.test(error))
    return "Mobile Coder 没有返回完整会话。请重新启用本机执行端以加载模型配置后重试。";
  return error;
}
