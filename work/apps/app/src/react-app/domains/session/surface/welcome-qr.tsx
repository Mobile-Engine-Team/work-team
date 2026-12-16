/** @jsxImportSource react */
import { ScanLine } from "lucide-react";

/** 拍照即懂 QR card content (DeepLens). */
export type WelcomeQr = { title: string; subtitle: string; image: string; cta: string };

/** 拍照即懂 (DeepLens) QR content — rendered by the 左侧栏「更多」 entry. */
export const DEEPLENS_QR: WelcomeQr = {
  title: "DeepLens 拍照即懂",
  subtitle: "拍照或上传会议 PPT、海报、学术资料，AI 秒级提取结构化洞见，支持深度追问互动",
  image: "deeplens-qr.png",
  cta: "手机扫一扫",
};

/** Resolve a `public/` asset under the Vite/Electron base (web + file:// safe). */
export const ASSET_BASE = (import.meta.env.BASE_URL || "/").replace(/\/?$/, "/");

/**
 * 拍照即懂 (DeepLens) QR card, shown inside a dialog from the left sidebar entry.
 * Lives in its own module so the shell sidebar can import it without a
 * shell↔domain import cycle.
 */
export function QrCard({ qr }: { qr: WelcomeQr }) {
  return (
    <div className="flex flex-col items-center gap-5 rounded-2xl border border-[color:var(--mw-card-line)] bg-[var(--mw-surface)] px-12 py-9 shadow-[0_4px_15px_rgba(172,179,185,0.13)] dark:shadow-[0_4px_15px_rgba(0,0,0,0.25)]">
      <div className="flex flex-col items-center gap-2">
        <h2 className="text-xl font-semibold text-[color:var(--mw-gray-1)]">{qr.title}</h2>
        <p className="max-w-[440px] text-center text-sm leading-relaxed text-[color:var(--mw-gray-3)]">
          {qr.subtitle}
        </p>
      </div>
      <div className="rounded-2xl border border-[color:var(--mw-card-line)] bg-[var(--mw-surface)] p-4">
        <img
          src={`${ASSET_BASE}${qr.image}`}
          alt={qr.title}
          className="h-[200px] w-[200px] object-contain"
          decoding="async"
          draggable={false}
        />
      </div>
      <div className="flex items-center gap-2 rounded-full bg-[image:var(--mw-gradient)] px-8 py-3 text-sm font-medium text-white shadow-[0_6px_18px_rgba(24,144,255,0.30)]">
        <ScanLine size={16} strokeWidth={1.6} aria-hidden="true" />
        {qr.cta}
      </div>
    </div>
  );
}
