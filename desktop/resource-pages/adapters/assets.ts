const files = import.meta.glob<string>("../../../../work/apps/app/public/{connector-icons,connector_img,expert-workspace-icons}/**/*.{svg,png,jpg,webp}", { eager: true, query: "?url", import: "default" });
export const resourceAssets = new Map(Object.entries(files).map(([path, url]) => ["/" + path.split("/public/")[1], url]));
