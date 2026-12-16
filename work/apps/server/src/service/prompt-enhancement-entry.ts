// Bundled with the existing server build, like the MAF plugin. Electron loads
// this library directly; no HTTP server or additional route is started.
import { ModerateClient } from "../../../../packages/maf-shield/src/client.ts";
import { buildExtensions } from "../../../../packages/maf-shield/src/extensions.ts";
import { parseMafModelPolicy, isMafEnabledForProvider } from "../../../../packages/maf-shield/src/model-policy.ts";
import { mockTransport, type ModerateTransport } from "../../../../packages/maf-shield/src/transport.ts";
import { resolveDisposition } from "../../../../packages/maf-shield/src/verdict.ts";
import { ContentType, UseStream, type BlockAction } from "../../../../packages/maf-shield/src/types.ts";
import { promptEnhancementError } from "@openwork/types/prompt-enhancement";
export { PromptEnhancementService } from "./prompt-enhancement-service.ts";

export function createPromptAudit(options: {
  providerId: string;
  policy: unknown;
  config: {
    enabled: boolean; mock: boolean; failMode: "open" | "close"; scene: string;
    facets: { input: boolean; output: boolean };
    blockActions: { input: BlockAction; output: BlockAction };
    identity: { username: string; clientIp: string };
  };
  transport: ModerateTransport;
}) {
  const { config } = options;
  const enabled = config.enabled && isMafEnabledForProvider(parseMafModelPolicy(options.policy), options.providerId);
  const client = new ModerateClient({
    transport: config.mock ? mockTransport() : options.transport,
    failMode: config.failMode,
  });
  return async (text: string, facet: "input" | "output", signal: AbortSignal): Promise<string> => {
    signal.throwIfAborted();
    if (!enabled || !config.facets[facet]) return text;
    const verdict = await client.moderate({
      Message: { Role: facet === "input" ? "user" : "assistant", Content: text, ContentType: ContentType.TEXT },
      UseStream: UseStream.NONE,
      ...(config.scene ? { Scene: config.scene } : {}),
      Extensions: buildExtensions({ username: config.identity.username, ip: config.identity.clientIp }),
    });
    signal.throwIfAborted();
    const result = resolveDisposition(text, verdict, config.blockActions[facet]);
    if (result.text === null) throw promptEnhancementError("policy_blocked");
    return result.text;
  };
}
