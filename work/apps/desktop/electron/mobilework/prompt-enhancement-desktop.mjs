import { pathToFileURL } from "node:url";
import { promptEnhancementError } from "@openwork/types/prompt-enhancement";
import { resolveServerArtifact } from "../server-artifact.mjs";
import { createPromptEnhancementCoordinator } from "./prompt-enhancement.mjs";
import { completePromptText } from "./text-completion-adapter.mjs";
import * as store from "./store.mjs";
import { buildProviderEntry } from "./engine.mjs";
import * as maf from "./maf.mjs";

/** Desktop composition: trusted identity/configuration never cross the IPC payload. */
export function createDesktopPromptEnhancement({ readWorkspaces }) {
  const getIdentity = async () => (await store.currentSession())?.account?.id ?? null;
  return createPromptEnhancementCoordinator({
    getIdentity,
    async run(request, signal, identity) {
      let library;
      try {
        library = await import(pathToFileURL(resolveServerArtifact("service/prompt-enhancement-entry.js")).href);
      } catch {
        throw promptEnhancementError("model_unavailable", "Prompt enhancement library unavailable");
      }
      signal.throwIfAborted();
      const service = new library.PromptEnhancementService({
        listModels: store.listModels,
        async prepare(model, _request, requestSignal) {
          if (request.workspaceId) {
            const workspaces = await readWorkspaces();
            requestSignal.throwIfAborted();
            if (!workspaces?.some((workspace) => workspace.id === request.workspaceId)) throw promptEnhancementError("model_unavailable");
          }
          if (await getIdentity() !== identity) throw promptEnhancementError("authentication_required");
          requestSignal.throwIfAborted();
          const built = buildProviderEntry({ ...model, models: [model.modelId] });
          if (!built.ok || !built.entry.options.baseURL) throw promptEnhancementError("model_unavailable");
          const officialMaf = await store.getOfficialMaf();
          requestSignal.throwIfAborted();
          const audit = library.createPromptAudit({
            providerId: model.id,
            policy: { officialMaf, models: model.builtin ? [] : [model] },
            config: await maf.getMafConfig(store.configDir()),
            // provider 一并交给宿主：本机把该模型的开关关掉时，宿主在拉云端配置之前
            // 就放行——与 audit 自己的 enabled 判定同一口径，两层都不出网。
            transport: {
              moderate: (value, gate) =>
                maf.moderate(value, { signal: requestSignal, facet: gate?.facet, provider: model.id }),
            },
          });
          return {
            audit,
            async complete(messages, maxTokens, completionSignal) {
              if (await getIdentity() !== identity) throw promptEnhancementError("authentication_required");
              completionSignal.throwIfAborted();
              return completePromptText({
                connection: built.entry.options, modelId: model.modelId, messages, maxTokens,
                requestId: request.requestId, signal: completionSignal,
              });
            },
          };
        },
      });
      return service.enhance(request, signal);
    },
  });
}
