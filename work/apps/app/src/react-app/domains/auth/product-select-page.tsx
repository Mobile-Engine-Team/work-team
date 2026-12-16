/** @jsxImportSource react */
import { useEffect } from "react";
import { useNavigate } from "react-router-dom";

import { PRODUCT_COPYRIGHT } from "../../shell/brand";
import { useStartupRouteWithoutTaskIndex } from "../../shell/app-startup-controller";
import { useAuth } from "./auth-provider";

type ProductCard = {
  to: string;
  icon: string;
  variant: "workstation" | "console";
  title: string;
  desc: string;
  features: string[];
};

const PRODUCTS: ProductCard[] = [
  {
    to: "/session",
    icon: "🤖",
    variant: "workstation",
    title: "进入AI工作台",
    desc: "AI驱动的智能对话与任务执行中心，多专家协作完成工作",
    features: ["💬 智能对话 · 🧑‍💼 专家协作", "🔧 Skills工具 · 📊 数据分析"],
  },
  {
    to: "/console",
    icon: "⚙️",
    variant: "console",
    title: "进入管理控制台",
    desc: "平台运营管理中心，专家配置、数据监控与系统管理",
    features: ["📈 数据看板 · 👥 用户管理", "🔧 专家配置 · 🔒 权限控制"],
  },
];

/**
 * Product-select screen shown after login (prototype index.html):
 * choose between the AI workspace (/session) and the ops console (/console).
 */
export function ProductSelectPage() {
  const auth = useAuth();
  const navigate = useNavigate();
  useStartupRouteWithoutTaskIndex();


  // Guard: only reachable when signed in.
  useEffect(() => {
    if (auth.status === "signed-out") {
      navigate("/login", { replace: true });
    }
  }, [auth.status, navigate]);

  return (
    <div
      className="relative flex min-h-screen w-screen items-center justify-center p-5"
      style={{ background: "linear-gradient(135deg, #003BA3 0%, #0052D9 40%, #1890FF 100%)" }}
    >
      {/* Top-right account + logout */}
      <div className="absolute right-5 top-5 flex items-center gap-3 text-white/90">
        {auth.account ? (
          <span className="text-sm">
            {auth.account.displayName}
            <span className="ml-1 text-xs text-white/60">
              {auth.account.role === "admin" ? "管理员" : "用户"}
            </span>
          </span>
        ) : null}
        <button
          type="button"
          onClick={() => void auth.logout()}
          className="rounded-lg border border-white/30 px-3 py-1.5 text-sm font-medium text-white transition-colors hover:bg-white/15"
        >
          退出登录
        </button>
      </div>

      <div className="flex w-full max-w-[860px] flex-col items-center gap-8">
        <div className="text-center">
          <div className="text-2xl font-semibold text-white">欢迎回来，选择您的工作空间</div>
          <div className="mt-1 text-sm text-white/70">选择进入不同的产品模块</div>
        </div>

        <div className="grid w-full grid-cols-1 gap-6 sm:grid-cols-2">
          {PRODUCTS.map((p) => (
            <button
              key={p.to}
              type="button"
              onClick={() => navigate(p.to)}
              className="group flex flex-col items-center rounded-2xl border-2 border-transparent bg-white/95 px-7 py-9 text-center backdrop-blur transition-all hover:-translate-y-1 hover:border-[#1890FF] hover:shadow-[0_16px_48px_rgba(0,0,0,0.2)] dark:bg-dls-surface dark:hover:border-dls-accent"
            >
              <div
                className="mb-4 flex size-[72px] items-center justify-center rounded-[20px] text-3xl text-white"
                style={{
                  background:
                    p.variant === "workstation"
                      ? "linear-gradient(135deg, #0052D9, #1890FF)"
                      : "linear-gradient(135deg, #1D2129, #4E5969)",
                  boxShadow:
                    p.variant === "workstation"
                      ? "0 8px 24px rgba(0,82,217,0.25)"
                      : "0 8px 24px rgba(29,33,41,0.25)",
                }}
              >
                {p.icon}
              </div>
              <div className="text-xl font-bold text-[#1D2129] dark:text-dls-text">{p.title}</div>
              <div className="mt-2 text-sm leading-relaxed text-[#86909C] dark:text-dls-secondary">{p.desc}</div>
              <div className="mt-4 flex flex-col gap-1.5">
                {p.features.map((f) => (
                  <div key={f} className="text-[13px] text-[#4E5969] dark:text-dls-secondary">
                    {f}
                  </div>
                ))}
              </div>
            </button>
          ))}
        </div>

        <div className="text-xs text-white/40">{PRODUCT_COPYRIGHT}</div>
      </div>
    </div>
  );
}
