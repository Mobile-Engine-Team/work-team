// Existing deployment identities, moved from mobilework-auth/environment.ts.
// They only detect environment conflicts; they never supply a fallback URL.
/** @type {Readonly<Record<string, "uat" | "prod">>} */
const KNOWN_GATEWAY_ENVIRONMENTS = Object.freeze({
  "172.21.159.16": "uat",
  "36.137.202.167": "prod",
  "172.16.251.159": "prod",
});

/** @param {string} gatewayBase @returns {"uat" | "prod" | null} */
export function mobileworkEnvironmentFromGateway(gatewayBase) {
  const hostname = new URL(gatewayBase).hostname;
  return KNOWN_GATEWAY_ENVIRONMENTS[hostname] ?? null;
}

/** @param {string} gatewayBase @param {"uat" | "prod"} environment */
export function mobileworkGatewayMatchesEnvironment(gatewayBase, environment) {
  const known = mobileworkEnvironmentFromGateway(gatewayBase);
  return known === null || known === environment;
}
