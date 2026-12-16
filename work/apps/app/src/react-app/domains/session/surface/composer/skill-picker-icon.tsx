/** @jsxImportSource react */

import { useAssetImageSrc } from "../../../shared/use-asset-image";
import {
  getSkillPickerDisplayName,
  getSkillPickerFallbackIconLabel,
  resolveSkillPickerIconUrl,
  skillPickerIconImageClassName,
  skillPickerIconTileClassName,
  skillPickerSlashIconTileClassName,
} from "./skill-picker-dialog.presentation";

/**
 * 技能选择器图标：与专家工作区-技能相同，
 * iconDownloadUrl 鉴权拉图转 blob；失败/无图时用首字渐变砖。
 */
export function SkillPickerIcon(props: {
  name: string;
  displayName?: string;
  displayIcon?: string;
  iconDownloadUrl?: string;
  /** `/` 菜单更小；弹窗用默认 md。 */
  size?: "sm" | "md";
  toneClassName?: string;
}) {
  const url = resolveSkillPickerIconUrl({
    displayIcon: props.displayIcon,
    iconDownloadUrl: props.iconDownloadUrl,
  });
  const { src, broken, markBroken } = useAssetImageSrc(url);
  const showImage = Boolean(src && !broken);
  const label = getSkillPickerFallbackIconLabel(props.name, props.displayName);
  const alt = getSkillPickerDisplayName(props.name, props.displayName);
  const tileClass = `${props.size === "sm" ? skillPickerSlashIconTileClassName : skillPickerIconTileClassName} ${props.toneClassName ?? ""}`;

  return (
    // 技能图标自带圆角背景：有图时底色转透明，避免四角漏出 tone 底色
    //（与专家工作区 AvatarTile 的 bareImage 同一语义）；首字回退砖仍保留 tone 底色。
    <span className={tileClass} style={showImage ? { background: "transparent" } : undefined}>
      {showImage ? (
        <img
          src={src}
          alt={alt}
          className={skillPickerIconImageClassName}
          draggable={false}
          onError={markBroken}
        />
      ) : (
        label
      )}
    </span>
  );
}
