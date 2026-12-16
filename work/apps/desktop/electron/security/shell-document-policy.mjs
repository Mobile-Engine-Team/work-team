import path from "node:path";

import {
  MOBILEWORK_SHELL_HOST,
  MOBILEWORK_SHELL_INDEX_PATH,
  MOBILEWORK_SHELL_SCHEME,
} from "@openwork/mobilework-paths/constants";

export const SHELL_DOCUMENT_POLICY_VERSION = 1;
export const SHELL_DOCUMENT_POLICY_ARGUMENT_PREFIX =
  "--mobilework-shell-document-policy=";

const DEVELOPMENT_PROTOCOLS = new Set(["http:", "https:"]);
const PACKAGED_DOCUMENT_SUFFIX = "/app-dist/index.html";

function parseAbsoluteUrl(rawUrl) {
  if (
    typeof rawUrl !== "string" ||
    !rawUrl ||
    rawUrl !== rawUrl.trim()
  ) {
    return null;
  }

  try {
    const parsed = new URL(rawUrl);
    if (parsed.username || parsed.password) return null;
    return parsed;
  } catch {
    return null;
  }
}

function canonicalFileIdentity(parsed) {
  if (parsed.protocol !== "file:" || parsed.hostname) return null;

  let decodedPath;
  try {
    decodedPath = decodeURIComponent(parsed.pathname);
  } catch {
    return null;
  }
  if (!decodedPath.startsWith("/") || decodedPath.includes("\0")) return null;

  const isWindowsPath = /^\/[a-zA-Z]:[\\/]/.test(decodedPath);
  if (isWindowsPath) {
    const windowsPath = decodedPath.slice(1).replaceAll("/", "\\");
    const normalized = path.win32.normalize(windowsPath).replaceAll("\\", "/");
    return `/${normalized.toLowerCase()}`;
  }

  return path.posix.normalize(decodedPath);
}

function normalizePackagedPolicy(policy) {
  if (
    !policy ||
    policy.version !== SHELL_DOCUMENT_POLICY_VERSION ||
    policy.mode !== "packaged"
  ) {
    return null;
  }

  const parsed = parseAbsoluteUrl(policy.documentUrl);
  if (parsed?.protocol === `${MOBILEWORK_SHELL_SCHEME}:`) {
    if (
      parsed.hostname !== MOBILEWORK_SHELL_HOST ||
      parsed.pathname !== MOBILEWORK_SHELL_INDEX_PATH ||
      parsed.username ||
      parsed.password ||
      parsed.port
    ) {
      return null;
    }
    parsed.search = "";
    parsed.hash = "";
    return Object.freeze({
      version: SHELL_DOCUMENT_POLICY_VERSION,
      mode: "packaged",
      documentUrl: parsed.href,
    });
  }

  const documentIdentity = parsed ? canonicalFileIdentity(parsed) : null;
  if (
    !documentIdentity ||
    !documentIdentity.endsWith(PACKAGED_DOCUMENT_SUFFIX)
  ) {
    return null;
  }

  parsed.search = "";
  parsed.hash = "";
  return Object.freeze({
    version: SHELL_DOCUMENT_POLICY_VERSION,
    mode: "packaged",
    documentUrl: parsed.href,
  });
}

function normalizeDevelopmentPolicy(policy) {
  if (
    !policy ||
    policy.version !== SHELL_DOCUMENT_POLICY_VERSION ||
    policy.mode !== "development" ||
    !DEVELOPMENT_PROTOCOLS.has(policy.protocol) ||
    typeof policy.hostname !== "string" ||
    !policy.hostname ||
    typeof policy.port !== "string"
  ) {
    return null;
  }

  const host = policy.hostname.includes(":")
    ? `[${policy.hostname.replace(/^\[|\]$/g, "")}]`
    : policy.hostname;
  const parsed = parseAbsoluteUrl(
    `${policy.protocol}//${host}${policy.port ? `:${policy.port}` : ""}`,
  );
  if (!parsed || !DEVELOPMENT_PROTOCOLS.has(parsed.protocol)) return null;

  return Object.freeze({
    version: SHELL_DOCUMENT_POLICY_VERSION,
    mode: "development",
    protocol: parsed.protocol,
    hostname: parsed.hostname,
    port: parsed.port,
  });
}

function normalizeLocalFilePolicy(policy) {
  if (
    !policy ||
    policy.version !== SHELL_DOCUMENT_POLICY_VERSION ||
    policy.mode !== "local-file"
  ) {
    return null;
  }

  const parsed = parseAbsoluteUrl(policy.documentUrl);
  if (!parsed || !canonicalFileIdentity(parsed)) return null;
  parsed.search = "";
  parsed.hash = "";
  return Object.freeze({
    version: SHELL_DOCUMENT_POLICY_VERSION,
    mode: "local-file",
    documentUrl: parsed.href,
  });
}

function normalizePolicy(policy) {
  if (policy?.mode === "packaged") return normalizePackagedPolicy(policy);
  if (policy?.mode === "development") return normalizeDevelopmentPolicy(policy);
  if (policy?.mode === "local-file") return normalizeLocalFilePolicy(policy);
  return null;
}

export function createPackagedShellDocumentPolicy(documentUrl) {
  const policy = normalizePackagedPolicy({
    version: SHELL_DOCUMENT_POLICY_VERSION,
    mode: "packaged",
    documentUrl,
  });
  if (!policy) {
    throw new TypeError(
      "Packaged shell document must be an exact file URL ending in app-dist/index.html or mobilework-shell://app/index.html",
    );
  }
  return policy;
}

export function createDevelopmentShellDocumentPolicy(documentUrl) {
  const parsed = parseAbsoluteUrl(documentUrl);
  if (!parsed || !DEVELOPMENT_PROTOCOLS.has(parsed.protocol) || !parsed.hostname) {
    throw new TypeError(
      "Development shell document must use an absolute http or https URL",
    );
  }

  const policy = normalizeDevelopmentPolicy({
    version: SHELL_DOCUMENT_POLICY_VERSION,
    mode: "development",
    protocol: parsed.protocol,
    hostname: parsed.hostname,
    port: parsed.port,
  });
  if (!policy) throw new TypeError("Invalid development shell document policy");
  return policy;
}

export function createLocalFileShellDocumentPolicy(documentUrl) {
  const policy = normalizeLocalFilePolicy({
    version: SHELL_DOCUMENT_POLICY_VERSION,
    mode: "local-file",
    documentUrl,
  });
  if (!policy) {
    throw new TypeError("Local shell document must be an exact file URL");
  }
  return policy;
}

export function createShellDocumentPolicy(options) {
  const {
    isPackaged,
    packagedDocumentUrl,
    developmentDocumentUrl,
    localFileDocumentUrl,
  } =
    options ?? {};
  if (typeof isPackaged !== "boolean") {
    throw new TypeError("isPackaged must be a boolean");
  }
  return isPackaged
    ? createPackagedShellDocumentPolicy(packagedDocumentUrl)
    : localFileDocumentUrl
      ? createLocalFileShellDocumentPolicy(localFileDocumentUrl)
      : createDevelopmentShellDocumentPolicy(developmentDocumentUrl);
}

export function isTrustedShellDocumentUrl(rawUrl, policy) {
  const normalizedPolicy = normalizePolicy(policy);
  const parsed = parseAbsoluteUrl(rawUrl);
  if (!normalizedPolicy || !parsed) return false;

  if (normalizedPolicy.mode === "packaged") {
    const trustedDocument = parseAbsoluteUrl(normalizedPolicy.documentUrl);
    if (trustedDocument?.protocol === `${MOBILEWORK_SHELL_SCHEME}:`) {
      return (
        parsed.protocol === trustedDocument.protocol &&
        parsed.hostname === trustedDocument.hostname &&
        parsed.pathname === trustedDocument.pathname &&
        !parsed.username &&
        !parsed.password &&
        !parsed.port
      );
    }
    return (
      canonicalFileIdentity(parsed) !== null &&
      canonicalFileIdentity(parsed) === canonicalFileIdentity(trustedDocument)
    );
  }

  if (normalizedPolicy.mode === "local-file") {
    const trustedDocument = parseAbsoluteUrl(normalizedPolicy.documentUrl);
    return (
      canonicalFileIdentity(parsed) !== null &&
      canonicalFileIdentity(parsed) === canonicalFileIdentity(trustedDocument)
    );
  }

  return (
    DEVELOPMENT_PROTOCOLS.has(parsed.protocol) &&
    parsed.protocol === normalizedPolicy.protocol &&
    parsed.hostname === normalizedPolicy.hostname &&
    parsed.port === normalizedPolicy.port
  );
}

export function isSameDocumentUrl(rawUrl, expectedUrl) {
  const parsed = parseAbsoluteUrl(rawUrl);
  const expected = parseAbsoluteUrl(expectedUrl);
  if (!parsed || !expected || parsed.protocol !== expected.protocol) return false;

  if (parsed.protocol === "file:") {
    const parsedIdentity = canonicalFileIdentity(parsed);
    const expectedIdentity = canonicalFileIdentity(expected);
    return parsedIdentity !== null && parsedIdentity === expectedIdentity;
  }

  parsed.search = "";
  parsed.hash = "";
  expected.search = "";
  expected.hash = "";
  return parsed.href === expected.href;
}

export function serializeShellDocumentPolicy(policy) {
  const normalizedPolicy = normalizePolicy(policy);
  if (!normalizedPolicy) throw new TypeError("Invalid shell document policy");
  return encodeURIComponent(JSON.stringify(normalizedPolicy));
}

export function deserializeShellDocumentPolicy(serializedPolicy) {
  if (typeof serializedPolicy !== "string" || !serializedPolicy) return null;
  try {
    return normalizePolicy(JSON.parse(decodeURIComponent(serializedPolicy)));
  } catch {
    return null;
  }
}

export function shellDocumentPolicyAdditionalArgument(policy) {
  return `${SHELL_DOCUMENT_POLICY_ARGUMENT_PREFIX}${serializeShellDocumentPolicy(policy)}`;
}

export function shellDocumentPolicyFromArgv(argv) {
  if (!Array.isArray(argv)) return null;
  const matches = argv.filter(
    (argument) =>
      typeof argument === "string" &&
      argument.startsWith(SHELL_DOCUMENT_POLICY_ARGUMENT_PREFIX),
  );
  if (matches.length !== 1) return null;
  return deserializeShellDocumentPolicy(
    matches[0].slice(SHELL_DOCUMENT_POLICY_ARGUMENT_PREFIX.length),
  );
}
