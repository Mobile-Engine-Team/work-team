/** @jsxImportSource react */
import filesEmptyDarkImg from "@/assets/workbench/files-empty-dark.svg";
import filesEmptyImg from "@/assets/workbench/files-empty.png";
import { cn } from "@/lib/utils";

type FilesEmptyIllustrationProps = {
  className?: string;
  width?: number;
  height?: number;
};

/** 浅色用原插画；深色用设计稿灰色「暂无数据」图标。 */
export function FilesEmptyIllustration({
  className,
  width = 140,
  height = 152,
}: FilesEmptyIllustrationProps) {
  return (
    <span
      className={cn("relative inline-block shrink-0", className)}
      style={{ width, height }}
      aria-hidden
    >
      <img
        src={filesEmptyImg}
        alt=""
        className="absolute inset-0 h-full w-full object-contain dark:hidden"
      />
      <img
        src={filesEmptyDarkImg}
        alt=""
        className="absolute inset-0 hidden h-full w-full object-contain dark:block"
      />
    </span>
  );
}
