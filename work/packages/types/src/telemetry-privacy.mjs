import { readFileSync } from "node:fs";

export function redactTelemetryText(text) {
  // 消息列表等属性本身是 JSON 字符串，先解码再清洗，避免替换破坏转义序列。
  if (/^\s*[\[{]/.test(text)) {
    let parsed;
    try { parsed = JSON.parse(text); } catch { /* 非 JSON 文本继续按普通文本处理。 */ }
    if (parsed && typeof parsed === "object") return JSON.stringify(redactTelemetryValue(parsed));
  }
  return text
    .replace(/(?<![A-Z0-9.!#$%&'*+/=?^_`{|}~-])[A-Z0-9.!#$%&'*+/=?^_`{|}~-]+\s*@\s*[A-Z0-9](?:[A-Z0-9.-]*[A-Z0-9])?\.[A-Z]{2,}/gi, "[邮箱已脱敏]")
    .replace(/(?<![\w])\+?\d(?:[ -]?\d){12,18}(?![\w]|[ -]?\d)/g, (match) => {
      const phone = normalizePhone(match);
      return phone ? maskPhone(phone) : "[银行卡号已脱敏]";
    })
    .replace(/(?<![\w])(?:\+?86[- ]?)?1[3-9](?:[- ]?\d){9}(?![\w])/g,
      (match) => maskPhone(normalizePhone(match)));
}

/** 仅处理遥测副本，不改业务对象；属性键、嵌套日志与异常文本均经过同一规则。 */
export function redactTelemetryValue(value, seen = new WeakSet()) {
  if (typeof value === "string") return redactTelemetryText(value);
  if (typeof value === "number") {
    const text = String(value);
    const redacted = redactTelemetryText(text);
    return redacted === text ? value : redacted;
  }
  if (value && typeof value === "object") {
    if (seen.has(value)) return "[循环引用]";
    seen.add(value);
    const result = Array.isArray(value)
      ? value.map((item) => redactTelemetryValue(item, seen))
      : Object.fromEntries(Object.entries(value).map(([key, item]) => [
        redactTelemetryText(key), redactTelemetryValue(item, seen),
      ]));
    seen.delete(value);
    return result;
  }
  return value;
}

function normalizePhone(value) {
  if (typeof value !== "string") return "";
  const phone = value.replace(/[\s()-]/g, "").replace(/^(?:\+86|0086|86)(?=1\d{10}$)/, "");
  return /^1[3-9]\d{9}$/.test(phone) ? phone : "";
}

function maskPhone(phone) {
  return `${phone.slice(0, 3)}****${phone.slice(-4)}`;
}

/** 手机号按前三后四供检索，可能重号；缺失时不伪造身份。 */
export function telemetryIdentity(account) {
  const attributes = {};
  if (typeof account?.username === "string" && account.username.trim()) {
    attributes["user.name"] = redactTelemetryText(account.username.trim());
  }
  const rawPhone = account?.reportPhone || account?.phoneNumber;
  const phone = normalizePhone(rawPhone);
  if (phone) attributes["user.phone"] = maskPhone(phone);
  else if (typeof rawPhone === "string" && /^1[3-9]\d\*+\d{4}$/.test(rawPhone.trim())) {
    attributes["user.phone"] = maskPhone(rawPhone.trim());
  }
  return attributes;
}

export function readTelemetryIdentity(accountPath) {
  try {
    return telemetryIdentity(JSON.parse(readFileSync(accountPath, "utf8"))?.account);
  } catch {
    return {};
  }
}

function withoutIdentity(attributes) {
  return Object.fromEntries(Object.entries(attributes ?? {}).filter(([key]) =>
    !["user.name", "user.phone"].includes(key)));
}

function copyWith(record, fields) {
  return Object.create(record, Object.fromEntries(Object.entries(fields).map(([key, value]) =>
    [key, { value, enumerable: true }])));
}

/** 在进入批处理队列前清洗；span 身份固定于开始时，关联日志沿用该身份。 */
export function createTelemetryProcessors({ readIdentity, resourceFromAttributes, getSpan }) {
  const spanResources = new WeakMap();
  const resources = new WeakMap();
  const resourceFor = (original) => {
    const identity = readIdentity();
    const key = JSON.stringify(identity);
    const cached = resources.get(original);
    if (cached?.key === key) return cached.resource;
    const resource = resourceFromAttributes({
      ...redactTelemetryValue(withoutIdentity(original.attributes)), ...identity,
    });
    resources.set(original, { key, resource });
    return resource;
  };
  return {
    spanProcessor(next) {
      return {
        onStart(span, context) {
          spanResources.set(span, resourceFor(span.resource));
          next.onStart(span, context);
        },
        onEnd(span) {
          next.onEnd(copyWith(span, {
            resource: spanResources.get(span),
            name: redactTelemetryText(span.name),
            attributes: redactTelemetryValue(withoutIdentity(span.attributes)),
            status: redactTelemetryValue(span.status),
            events: span.events.map((event) => ({ ...event,
              name: redactTelemetryText(event.name), attributes: redactTelemetryValue(event.attributes),
            })),
            links: span.links.map((link) => ({ ...link, attributes: redactTelemetryValue(link.attributes) })),
          }));
        },
        forceFlush: () => next.forceFlush(),
        shutdown: () => next.shutdown(),
      };
    },
    logProcessor(next) {
      return {
        onEmit(record, context) {
          const span = context && getSpan(context);
          next.onEmit(copyWith(record, {
            resource: (span && spanResources.get(span)) || resourceFor(record.resource),
            body: redactTelemetryValue(record.body),
            severityText: redactTelemetryValue(record.severityText),
            eventName: redactTelemetryValue(record.eventName),
            attributes: redactTelemetryValue(withoutIdentity(record.attributes)),
          }), context);
        },
        forceFlush: () => next.forceFlush(),
        shutdown: () => next.shutdown(),
      };
    },
  };
}
