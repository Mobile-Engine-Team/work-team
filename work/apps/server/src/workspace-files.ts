import { join } from "node:path";
import { mobileCoderProjectDir, mobileworkWorkspaceConfigPath } from "@openwork/mobilework-paths";

export const openworkConfigPath = mobileworkWorkspaceConfigPath;

export function projectSkillsDir(workspaceRoot: string): string {
  return join(mobileCoderProjectDir(workspaceRoot), "skills");
}

export function projectCommandsDir(workspaceRoot: string): string {
  return join(mobileCoderProjectDir(workspaceRoot), "commands");
}
