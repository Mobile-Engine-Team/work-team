import type { ReactElement } from "react";
/** 原生资源组件的宿主边界，共享模块按各自的路径约定独立编译。 */
export type ResourcePageProps = {
  section: "skills" | "tools";
  scope: "market" | "personal";
  query: string;
  teamInstall?: {
    pending: boolean;
    skill: (load: () => Promise<File>) => void;
    tool: (load: () => Promise<{ name: string; url: string }>) => void;
  };
};
export declare function NativeResourcePage(props: ResourcePageProps): ReactElement;
