# packages/ui — `@openwork/ui`

共享界面基础组件，提供 `@openwork/ui/react` 和 `@openwork/ui/solid` 两个框架入口。详见 `README.md`，遵循根目录 `AGENTS.md`。

## 技术栈与目录

- TypeScript 与 tsup，配置分别为 `tsup.config.react.ts`、`tsup.config.solid.ts`；react / solid-js 是外部对等依赖。工作区内导出解析到 `src/`。
- `src/react/paper/`、`src/solid/paper/` 为框架实现，`src/common/paper.ts` 提供共享种子规则。已有 `PaperMeshGradient`、`PaperGrainGradient`，基于 `@paper-design/shaders`。

```bash
pnpm build    # 执行两份 tsup 配置
```

`apps/app` 的 `prebuild` / `pretypecheck` 会重建本包；

## 开发约定（与 README 一致）

- 两个框架入口的公开 API 必须一致；除非明确记录阻塞原因，否则同一次任务中完成两份实现。
- 组件接收类似 TypeID 字符串的 `seed`，颜色和着色器参数由其确定性派生。合并顺序为：1) OpenWork 默认值，2) 种子派生值，3) 显式属性。
- 默认 `fill={true}`，占满容器的 100%×100%；使用时必须给容器设置尺寸。
- 两个框架的属性名保持一致，优先扩展已有种子工具，避免每个应用各写一套着色器配置。
