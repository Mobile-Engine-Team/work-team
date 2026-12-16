export const RESPONSE_MODEL_TURN_HEADER: "x-mobilework-response-model-turn";
export function responseModelTurnId(agent: unknown, messageId: unknown): string;
export type ResponseModelStore = {
  write(sessionId: string, turnId: string, model: unknown): void;
  read(sessionId: string, turnId: string): string | null;
  remove(sessionId: string): void;
};
/** 指定数据目录以便测试和宿主隔离；默认入口使用本机配置数据根。 */
export function createResponseModelStore(directory: string): ResponseModelStore;
export function writeResponseModel(sessionId: string, turnId: string, model: unknown): void;
export function readResponseModel(sessionId: string, turnId: string): string | null;
export function removeResponseModels(sessionId: string): void;
