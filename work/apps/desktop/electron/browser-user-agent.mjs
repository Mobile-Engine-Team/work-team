const EMBEDDED_BROWSER_PRODUCT_NAME = "MWDesktop";

function electronUserAgentProductName(applicationName) {
  if (typeof applicationName !== "string" || !applicationName.trim()) {
    throw new TypeError("Electron application name is required.");
  }
  return applicationName.replace(/\s+/g, "");
}

export function normalizeEmbeddedBrowserUserAgent(defaultUserAgent, applicationName) {
  if (typeof defaultUserAgent !== "string" || !defaultUserAgent.trim()) {
    throw new TypeError("Electron default user agent is required.");
  }

  const applicationProductPrefix = `${electronUserAgentProductName(applicationName)}/`;
  const normalized = defaultUserAgent
    .trim()
    .split(/\s+/)
    .map((token) => (
      token.startsWith(applicationProductPrefix) && token.length > applicationProductPrefix.length
        ? `${EMBEDDED_BROWSER_PRODUCT_NAME}/${token.slice(applicationProductPrefix.length)}`
        : token
    ))
    .join(" ");

  if (/Mobile/i.test(normalized)) {
    throw new Error("Embedded browser user agent still identifies as mobile.");
  }
  return normalized;
}
