import { describe, expect, test } from "bun:test";
import { PassThrough, Writable } from "node:stream";
import { createServerLogger } from "./server.js";
import type { ServerConfig } from "./types.js";

class DisconnectedOutput extends Writable {
  constructor(private readonly code: string) {
    super();
  }

  _write(
    _chunk: Buffer,
    _encoding: BufferEncoding,
    callback: (error?: Error | null) => void,
  ): void {
    callback(Object.assign(new Error(`write ${this.code}`), { code: this.code }));
  }
}

function createTestConfig(): ServerConfig {
  return {
    host: "127.0.0.1",
    port: 8787,
    token: "test-client-token",
    hostToken: "test-host-token",
    corsOrigins: ["*"],
    workspaces: [],
    authorizedRoots: [],
    readOnly: false,
    startedAt: Date.now(),
    tokenSource: "generated",
    hostTokenSource: "generated",
    logFormat: "pretty",
    logRequests: true,
  };
}

describe("createServerLogger", () => {
  test.each(["EIO", "EPIPE"])("ignores a disconnected output stream (%s)", async (code) => {
    const output = new DisconnectedOutput(code);
    const logger = createServerLogger(createTestConfig(), output);
    const emittedError = new Promise<NodeJS.ErrnoException>((resolve) => {
      output.once("error", resolve);
    });

    logger.log("info", "GET /health 200 1ms");

    expect((await emittedError).code).toBe(code);
  });

  test("does not install duplicate output error handlers", () => {
    const output = new PassThrough();

    createServerLogger(createTestConfig(), output);
    createServerLogger(createTestConfig(), output);

    expect(output.listenerCount("error")).toBe(1);
  });

  test("does not hide unexpected output errors", () => {
    const output = new PassThrough();
    createServerLogger(createTestConfig(), output);
    const error = Object.assign(new Error("write ENOSPC"), { code: "ENOSPC" });

    expect(() => output.emit("error", error)).toThrow(error);
  });
});
