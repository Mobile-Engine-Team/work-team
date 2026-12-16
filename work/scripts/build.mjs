import { execSync } from "node:child_process";

execSync("pnpm --filter @mobilework/desktop build", { stdio: "inherit" });
