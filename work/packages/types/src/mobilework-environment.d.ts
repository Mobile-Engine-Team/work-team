export function mobileworkEnvironmentFromGateway(gatewayBase: string): "uat" | "prod" | null;
export function mobileworkGatewayMatchesEnvironment(gatewayBase: string, environment: "uat" | "prod"): boolean;
