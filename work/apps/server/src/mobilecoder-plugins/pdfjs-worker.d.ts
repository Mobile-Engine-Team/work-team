// pdfjs-dist 没有为 worker 入口提供类型声明（legacy/build 下只有 pdf.d.mts）。
// 这里只声明 fake-worker 注册用到的导出。
declare module "pdfjs-dist/legacy/build/pdf.worker.min.mjs" {
  export const WorkerMessageHandler: unknown;
}
