// 只引 bun-types 的 `bun:test` 模块声明，**不引 index.d.ts 全家桶**。
//
// 用 `"types": ["bun-types"]` 会把 fetch.d.ts / globals.d.ts 等一并拉进类型环境，
// 把全局 fetch 换成 Bun 的形状（多出 preconnect 等），于是被测试 import 的**生产
// 代码**也会按 Bun 而非 DOM 被检查——apps/app 是浏览器代码，那是错的环境。
// 实测污染点：src/app/lib/opencode.ts 传自定义 fetch 处会报 3 处 TS2741/TS2345。
//
// test.d.ts 是自足的（JestMock 也定义在它内部，无 /// reference 外链），单引安全。
/// <reference path="./node_modules/bun-types/test.d.ts" />

// bun-types 的 globals.d.ts 同样带一批全局覆盖，同理不整包引入。测试里实际用到的
// 只有 import.meta.dir（Bun 版的 import.meta.dirname），在此单独补声明。
// 新增其它 Bun 专有 API 时按需往下加，不要改成引 globals.d.ts。
interface ImportMeta {
  /** Bun：当前文件所在目录的绝对路径。 */
  readonly dir: string;
}

// 测试里实际用到的 Bun 专有全局 API。按需补充，不要改成引 globals.d.ts。
declare const Bun: {
  /** 让出事件循环指定毫秒（测试里替代 sleep 工具函数）。 */
  sleep(ms: number): Promise<void>;
  /** 起子进程跑探针；stdout/stderr 固定 pipe 以便断言输出。 */
  spawn(command: string[], options?: {
    stdout?: "pipe" | "inherit" | "ignore";
    stderr?: "pipe" | "inherit" | "ignore";
  }): {
    stdout: ReadableStream<Uint8Array>;
    stderr: ReadableStream<Uint8Array>;
    exited: Promise<number>;
  };
};
