/** 本地资格检查与公共 HTTP 使用同一工作区失效语义。 */
export class WorkspaceChangedError extends Error {
  readonly status = 409;
  readonly causeCode = "workspace_changed";

  constructor(message: string) {
    super(message);
    this.name = "WorkspaceChangedError";
  }
}
