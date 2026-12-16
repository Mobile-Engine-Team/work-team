import { ENGINE_SESSION_WORKERS_ENV } from "@openwork/mobilework-paths/constants";

/** 引擎按 argv 标记识别 Worker，避免继承环境变量的普通子进程误认身份。 */
export function isSessionWorkerProcess(argv: readonly string[] = process.argv): boolean {
  return argv.includes("__session-worker");
}

/** 宿主声明使用 Worker，且没有显式回退到单进程时，主进程只持有镜像事件。 */
export function engineRunsSessionsInWorkers(env: NodeJS.ProcessEnv = process.env): boolean {
  if (env[ENGINE_SESSION_WORKERS_ENV]?.trim() !== "1") return false;
  return env.MULTI_PROCESS_ENABLED !== "false" && env.MULTI_PROCESS_ENABLED !== "0";
}
