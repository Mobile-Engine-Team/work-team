export const directoryAvatarPalette = [
  ["蓝色", "#e8f4ff", "#2584e8"],
  ["紫色", "#f2edff", "#8661d7"],
  ["青色", "#e6f7fb", "#219bb2"],
  ["绿色", "#e9f8ee", "#37996b"],
  ["琥珀色", "#fff5e2", "#b78325"],
] as const;

export function directoryAvatarImage(index: number, kind: "agent" | "squad" = "agent") {
  const [, background, foreground] = directoryAvatarPalette[index];
  // Persist the selected artwork using the same raster data URI as uploaded avatars.
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 108;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("无法生成头像");
  ctx.fillStyle = background;
  ctx.fillRect(0, 0, 108, 108);
  ctx.translate(21, 21);
  ctx.scale(2.75, 2.75);
  ctx.strokeStyle = foreground;
  ctx.lineWidth = 2;
  ctx.lineCap = ctx.lineJoin = "round";
  ctx.stroke(new Path2D(kind === "squad"
    ? "M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2 M22 21v-2a4 4 0 0 0-3-3.87 M15 3.13a4 4 0 0 1 0 7.75 M13 7a4 4 0 1 1-8 0a4 4 0 0 1 8 0z"
    : "M12 8V4H8 M2 14h2 M20 14h2 M15 13v2 M9 13v2 M6 8h12a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2z"));
  return canvas.toDataURL("image/webp");
}
