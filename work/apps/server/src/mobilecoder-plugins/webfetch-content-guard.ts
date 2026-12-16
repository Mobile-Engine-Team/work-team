const UNUSABLE_CONTENT = "WEBFETCH_UNUSABLE_CONTENT: 目标页面为访问拦截或人机验证页面，未获得有效正文。不得将该页面作为资料来源，不要自动重试、更换工具或尝试绕过验证。";
const CHALLENGE_TEXT_LIMIT = 2000;

function visibleText(value: string): string {
  return value
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, " ")
    .replace(/<[^>]*>/g, " ")
    .replace(/&(?:nbsp|#160);/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function isUnusableContent(value: string): boolean {
  const text = visibleText(value);
  // 长文即使讨论 WAF 也保留，不尝试从网页中提取或重写正文。
  if (!text || text.length > CHALLENGE_TEXT_LIMIT) return false;
  const verification = /请完成安全验证|输入验证码|验证码|人机验证|\bChecking\s+your\s+browser\b|\bVerify\s+(?:you\s+are|that\s+you'?re)\s+human\b|\bcomplete\s+the\s+security\s+check\b/i.test(text);
  if (!verification) return false;
  const opening = text.slice(0, 240);
  const accessBlocked = /请求被(?:网站)?(?:安全防护|防火墙)?拦截|访问被(?:网站安全防护|防火墙)?(?:拦截|拒绝)|\bAccess\s+Denied\b|\bRequest\s+(?:was\s+)?Blocked\b|\bYou\s+have\s+been\s+blocked\b/i.test(opening);
  const firewallDetected = /\bWeb\s+Application\s+Firewall\b.{0,120}\b(?:detected|blocked|denied)\b/i.test(opening);
  const challengeTitle = /^(?:Just\s+a\s+moment|Checking\s+your\s+browser|Attention\s+Required!|Security\s+check|安全验证|人机验证)/i.test(opening);
  return accessBlocked || firewallDetected || challengeTitle;
}

export function replaceWebfetchUnusableContent(value: string): string {
  return isUnusableContent(value) ? UNUSABLE_CONTENT : value;
}
