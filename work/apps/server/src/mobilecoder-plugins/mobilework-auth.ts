// mobilework_auth_request 的打包入口（薄壳）。逻辑主体位于
// packages/mobilework-auth，bun build 会将它打成自包含的 Node ESM 插件。

import { createMobileworkAuthPlugin } from "../../../../packages/mobilework-auth/src/opencode-plugin.ts";
import { stripSearchPrivateEnv } from "@openwork/types/search-contract";

export const MobileworkAuth = async () => {
  const plugin = await createMobileworkAuthPlugin()();
  return {
    ...plugin,
    "shell.env": async (...args: Parameters<typeof plugin["shell.env"]>) => {
      try { await plugin["shell.env"](...args); }
      finally { stripSearchPrivateEnv(args[1].env); }
    },
  };
};

export default MobileworkAuth;
