/** @jsxImportSource react */
import { useCallback, useEffect, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { toast as sonnerToast } from "sonner";

import { AUTH_BRAND_MARK_SRC, PRODUCT_COPYRIGHT, PRODUCT_NAME, PRODUCT_VERSION } from "../../shell/brand";
import { t } from "@/i18n";
import { Button } from "@/components/ui/button";
import {
  officeNetworkCheck,
  openPortalLegalPage,
  openPortalRegisterPage,
  openSimLoginAgreementPage,
} from "@/app/lib/desktop";
import { isElectronRuntime } from "@/app/utils";
import { useAuth } from "./auth-provider";
import { SecureStorageToast } from "./secure-storage-toast";
import { cancelSimLogin } from "./mobilework-client";
import { resolveLoginConsentError } from "./login-consent";
import { loginErrorMessage } from "./oidc-error";
import { deriveSimResultStrip } from "./sim-result-strip";
import { SliderCaptcha } from "./slider-captcha";
import { MobileWorkErrorDisplay, MobileWorkErrorReporter } from "../shared/errors/mobilework-error-display";
import { resolveMobileWorkError } from "../shared/errors/mobilework-error";

const ASSET_BASE = (import.meta.env.BASE_URL || "/").replace(/\/?$/, "/");

/** 网络门禁 toast 的稳定 id:重复检测失败时更新同一条,成功时按 id 关闭。 */
const NETWORK_GATE_TOAST_ID = "mw-login-network-gate";

/** 短信登录表单校验（与 WEB 端 LoginPageV2 同一口径，后端为准）。 */
const SMS_PHONE_RE = /^\+?\d{8,15}$/;
const SMS_CODE_RE = /^\d{4,6}$/;
const SMS_COUNTDOWN_SECONDS = 60;//秒
/** SIM 登录「重新发送」冷却倒计时（60s 后可再次发送登录请求）。 */
const SIM_COUNTDOWN_SECONDS = 60;//秒（展示窗口比主进程 57s 等待略长：超时回包先到时被扣住不清状态，倒计时完整走完 60→0 后再由超时卡收尾）

/** 登录方式 Tab 按钮（选中：品牌蓝 + 下划线；未选：灰，hover 变蓝）。 */
function tabButtonClass(active: boolean): string {
  return `relative pb-1.5 text-[15px] leading-[22px] transition-colors ${
    active ? "font-medium text-[var(--mw-brand)]" : "text-[#7C8085] hover:text-[var(--mw-brand)]"
  }`;
}

function tabUnderlineClass(active: boolean): string {
  return `absolute inset-x-0 bottom-0 h-[2px] rounded-full ${active ? "bg-[var(--mw-brand)]" : "bg-transparent"}`;
}

/** 登录卡内协议勾选框的自绘样式（短信与 SIM 两处共用同一视觉）。 */
const CONSENT_CHECKBOX_CLASS =
  "size-[14px] shrink-0 cursor-pointer appearance-none rounded-[3px] border border-[#DCE1E6] bg-white bg-[length:10px_10px] bg-center bg-no-repeat checked:border-[var(--mw-brand)] checked:bg-[var(--mw-brand)] checked:[background-image:url('data:image/svg+xml;utf8,<svg%20xmlns=%22http://www.w3.org/2000/svg%22%20viewBox=%220%200%2012%2012%22><path%20d=%22M2.5%206.3%204.8%208.5%209.6%203.5%22%20fill=%22none%22%20stroke=%22%23fff%22%20stroke-width=%221.6%22%20stroke-linecap=%22round%22%20stroke-linejoin=%22round%22/></svg>')]";

/** 高保真「Message 全局提示」错误图标(MasterGo 19:07101,#E5616E 圆形感叹号)。 */
function NetworkGateIcon({ className }: { className?: string }) {
  return (
    <svg className={className} xmlns="http://www.w3.org/2000/svg" viewBox="1 1 14 14" fill="none">
      <path
        d="M15,8.0000024C15.000001,4.1340091,11.865995,1.0000011829168,8.0000024,1.0000000000010978C4.1340091,0.9999978581429,1.0000011829168,4.1340048,1.0000000000010978,7.9999981C0.9999978581429,11.865992,4.1340048,14.999999,7.9999981,15C11.865992,15.000001,14.999999,11.865995,15,8.0000024Z M8.4999981,4.000303000000001C8.4999981,4.000303000000001,8.4999981,9.4999943,8.4999981,9.4999943C8.4999981,9.4999943,7.4999981,9.4999943,7.4999981,9.4999943C7.4999981,9.4999943,7.4999981,4.000303000000001,7.4999981,4.000303000000001C7.4999981,4.000303000000001,8.4999981,4.000303000000001,8.4999981,4.000303000000001Z M7.3942852,10.9999943C7.3942852,10.9999943,8.594285,10.9999943,8.594285,10.9999943C8.594285,10.9999943,8.594285,12.199994,8.594285,12.199994C8.594285,12.199994,7.3942852,12.199994,7.3942852,12.199994C7.3942852,12.199994,7.3942852,10.9999943,7.3942852,10.9999943Z"
        fill="#E5616E"
        fillRule="evenodd"
      />
    </svg>
  );
}

/** 网络检测失败 toast —— 登录页使用紧凑错误契约:白底横条 + 红色错误图标
 *  + 标题单行文案（不附带产品错误码）,顶部居中,不自动消失(点击「重新检测」通过后关闭)。 */
function showNetworkGateToast() {
  const error = resolveMobileWorkError("authLoginNetwork");
  sonnerToast.custom(
    () => (
      <div className="flex w-[min(582px,92vw)] items-center gap-2 rounded-lg bg-[var(--mw-message-surface)] px-4 py-[13px] shadow-[var(--mw-message-shadow)] ring-1 ring-black/5 dark:ring-white/5">
        <NetworkGateIcon className="size-6 shrink-0" />
        <MobileWorkErrorDisplay
          error={error}
          variant="compact"
          showCode={false}
          className="text-[14px] leading-[22px] text-[var(--mw-gray-1)]"
        />
      </div>
    ),
    { id: NETWORK_GATE_TOAST_ID, duration: Infinity, position: "top-center" },
  );
}

type NetworkGateState = "checking" | "failed" | "ready";

/**
 * 办公网门禁（短信与 OIDC 登录共用）：进入登录页即检测办公网连通性
 * （rbacmgr 发码、OIDC 授权、令牌交换、用户信息都依赖内网端点）。
 * 非 Electron 端没有主进程探测桥，直接放行。
 */
function useOfficeNetworkGate() {
  const [networkGate, setNetworkGate] = useState<NetworkGateState>(() =>
    isElectronRuntime() ? "checking" : "ready",
  );

  const runNetworkCheck = useCallback(async (): Promise<boolean> => {
    setNetworkGate("checking");
    // Fail-closed:探测不可达(或 helper 自身异常导致无法完成校验)都视为不通,
    // 与调整前 boot 序列里的网络门禁语义一致。
    const network = await officeNetworkCheck().catch(() => ({
      reachable: false,
      skipped: false,
      target: null,
    }));
    if (network.skipped || network.reachable) {
      setNetworkGate("ready");
      sonnerToast.dismiss(NETWORK_GATE_TOAST_ID);
      return true;
    }
    setNetworkGate("failed");
    showNetworkGateToast();
    return false;
  }, []);

  useEffect(() => {
    if (isElectronRuntime()) void runNetworkCheck();
  }, [runNetworkCheck]);

  return { networkGate, runNetworkCheck };
}

/** 门户信息页外链（协议页与注册页共用）：门户地址由主进程从 env 派生，
 *  未配置时 openPortalLegalPage / openPortalRegisterPage 会抛错，这里兜住并提示。 */
function useOpenPortalPage() {
  return useCallback(async (target: "terms" | "privacy" | "register") => {
    try {
      if (target === "register") {
        await openPortalRegisterPage();
        return;
      }
      await openPortalLegalPage(target);
    } catch (error) {
      console.warn("[login] failed to open portal page", error);
      sonnerToast.error(resolveMobileWorkError("cloudPortalMissing").title);
    }
  }, []);
}

/** Frosted glass card shape (MasterGo 路径 2195) — gradient fill + white stroke.
 *  Rendered inline so the decorative tints resolve against the CSS token center. */
function CardShape({ className }: { className?: string }) {
  return (
    <svg
      className={className}
      xmlns="http://www.w3.org/2000/svg"
      viewBox="1154 356 444 330"
      width="444"
      height="330"
      preserveAspectRatio="none"
    >
      <defs>
        <linearGradient id="login-card-gradient" x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="5%" stopColor="var(--mw-login-card-start)" />
          <stop offset="55%" stopColor="var(--mw-login-card-end)" />
        </linearGradient>
      </defs>
      <path
        d="M1154,372.000002L1154,670C1154,678.83655,1161.1634426,686,1169.999995,686L1582,686C1590.83655,686,1598,678.83655,1598,670L1598,406.494385C1598,397.657829,1590.83655,390.494385,1582,390.494385L1456.8504,390.494385C1452.7803,390.494385,1448.86322,388.943272,1445.89651,386.156811L1418.4072,360.3375731C1415.44049,357.5511136,1411.52341,356,1407.4533099999999,356L1170,356C1161.1634426,356,1154,363.1634417,1154,372.000002Z"
        fill="url(#login-card-gradient)"
      />
      <path
        d="M1154,372.000002L1154,670C1154,678.83655,1161.1634426,686,1169.999995,686L1582,686C1590.83655,686,1598,678.83655,1598,670L1598,406.494385C1598,397.657829,1590.83655,390.494385,1582,390.494385L1456.8504,390.494385C1452.7803,390.494385,1448.86322,388.943272,1445.89651,386.156811L1418.4072,360.3375731C1415.44049,357.5511136,1411.52341,356,1407.4533099999999,356L1170,356C1161.1634426,356,1154,363.1634417,1154,372.000002ZM1156,372.000004L1156,670Q1156,675.79901,1160.1005049,679.89951Q1164.201007,684,1169.999995,684L1582,684Q1587.79901,684,1591.89951,679.89951Q1596,675.79901,1596,670L1596,406.494385Q1596,400.695396,1591.89951,396.594891Q1587.79901,392.494385,1582,392.494389L1456.8504,392.494385Q1449.72269,392.494385,1444.52728,387.614613L1417.03796,361.7953773Q1412.99707,358,1407.4533099999999,357.9999994L1170,358Q1164.20101,358,1160.1005058,362.1005049Q1156.0000007,366.201011,1156,372.000004Z"
        fill="white"
        fillRule="evenodd"
      />
    </svg>
  );
}

/** Decorative blurred glows (MasterGo 组 118773). */
function Glow({ className }: { className?: string }) {
  return (
    <svg
      className={className}
      xmlns="http://www.w3.org/2000/svg"
      viewBox="-55.782284 0 2139.782284 1516.9567299999999"
      width="2139.782284"
      height="1516.9567299999999"
      preserveAspectRatio="xMaxYMin meet"
    >
      <path
        d="M598.99988,1369.15375C598.99988,1516.9567299999999,271.46341,1506.8538800000001,107.84059,1506.8538800000001C-55.782284,1506.8538800000001,15.415906,1351.0101,15.415906,1203.20712C15.415906,1129.30566,34.602676,1034.33795,88.216156,985.908104C141.82964,937.478249,229.86987,915,311.6813,915C475.30423,915,598.99988,1221.3508299999999,598.99988,1369.15375Z"
        fill="var(--mw-login-glow-1)"
        filter="blur(173px)"
      />
      <path
        d="M720,298.70956C720,452.09915,537.5899,573,375.87766,573C214.16544,573,39,499.65201,39,346.26245C39,192.87289,214.16542,32,375.87766,32C537.5899,32,720,145.32002,720,298.70956Z"
        fill="var(--mw-login-glow-2)"
        filter="blur(200px)"
      />
      <path
        d="M2084,283.62204C2084,440.26212,1872.2813700000002,573,1670.72415,573C1469.1669200000001,573,1332,374.89615,1332,218.25601C1332,61.615887,1517.4911,0,1719.04834,0C1920.6055900000001,0,2084,126.9819,2084,283.62204Z"
        fill="var(--mw-login-glow-3)"
        filter="blur(200px)"
      />
    </svg>
  );
}

/** 输入框左侧装饰图标占位（MasterGo 391 系列）：手机号=手机，验证码=锁。 */
function PhoneInputIcon({ className }: { className?: string }) {
  return (
    <svg className={className} xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" width="20" height="20" fill="none">
      <path
        d="M14.5 2h-9A1.5 1.5 0 0 0 4 3.5v13A1.5 1.5 0 0 0 5.5 18h9a1.5 1.5 0 0 0 1.5-1.5v-13A1.5 1.5 0 0 0 14.5 2Zm-4.5 15a1 1 0 1 1 0-2 1 1 0 0 1 0 2Zm4.5-4H5.5V4.5h9V13Z"
        fill="#AAAEB2"
      />
    </svg>
  );
}

function LockInputIcon({ className }: { className?: string }) {
  return (
    <svg className={className} xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" width="20" height="20" fill="none">
      <path
        d="M5 9V7a5 5 0 1 1 10 0v2h.5A1.5 1.5 0 0 1 17 10.5v6A1.5 1.5 0 0 1 15.5 18h-11A1.5 1.5 0 0 1 3 16.5v-6A1.5 1.5 0 0 1 4.5 9H5Zm1.5 0h7V7a3.5 3.5 0 1 0-7 0v2Zm3.5 3a1.25 1.25 0 0 0-.75 2.25v1.25a.75.75 0 0 0 1.5 0V14.25A1.25 1.25 0 0 0 10 12Z"
        fill="#AAAEB2"
      />
    </svg>
  );
}

/** 高保真「复制登录链接」卡片图标(MasterGo 391:09045,#12A5FF 链接符号)。 */
function CopyLinkIcon() {
  return (
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" width="20" height="20">
      <path
        d="M10,20C4.477109,20,0,15.522891,0,10C0,4.4771099,4.477109,0,10,0C15.522891,0,20,4.477109,20,10C20,15.522891,15.522891,20,10,20Z M11.065333,8.9644527L11.030214,8.9300003C10.963099,8.8629742,10.891288,8.8008175,10.815332,8.7440033L10.122891,9.4362297C10.204453,9.4840031,10.280664,9.5415621,10.349551,9.6104488L10.385997,9.6448822C10.829522,10.089218,10.829522,10.80877,10.385997,11.253105L8.4933405,13.14533C8.0487518,13.588247,7.3297057,13.588247,6.8851171,13.14533L6.8493357,13.110215C6.4058995,12.666109,6.4058995,11.946781,6.8493357,11.502677L7.7051182,10.646661C7.5580249,10.282434,7.485846,9.8922968,7.4928913,9.4995527L6.1684384,10.822208C5.3513293,11.639103,5.3513293,12.975548,6.1684384,13.791994L6.2033405,13.82711C7.0204501,14.64332,8.3562317,14.64332,9.1731052,13.82711L11.065333,11.934219C11.8809,11.117323,11.8809,9.780899,11.065333,8.9644527Z M13.82666,6.20332L13.791114,6.1682229C12.974668,5.3513279,11.638223,5.3513279,10.821328,6.1682229L8.9291029,8.0611134C8.1122265,8.8773241,8.1122265,10.21377,8.9291029,11.030899L8.9642191,11.065333C9.0326757,11.132226,9.1053324,11.193769,9.1791019,11.251328L9.871563,10.558437C9.7890882,10.510166,9.7130709,10.451626,9.6453323,10.384219L9.6102161,10.349786C9.1666117,9.9052219,9.1666117,9.185462,9.6102161,8.7408991L11.502892,6.8486714C11.946743,6.405026,12.66615,6.405026,13.110001,6.8486714L13.145117,6.8837695C13.588643,7.328105,13.588643,8.0476561,13.145117,8.491992L12.29043,9.3480082C12.439101,9.7151165,12.509101,10.106015,12.502226,10.495781L13.826231,9.1724424C14.643104,8.3562298,14.643104,7.0197849,13.82666,6.2035542L13.82666,6.20332Z"
        fill="#12A5FF"
      />
    </svg>
  );
}

/** 「去注册」外链图标(设计稿:圆角方框 + 右上外链箭头,品牌蓝)。 */
function RegisterLinkIcon({ className }: { className?: string }) {
  return (
    <svg className={className} xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" fill="none">
      <path
        d="M9 3.5H5.5A2.5 2.5 0 0 0 3 6v8.5A2.5 2.5 0 0 0 5.5 17H14a2.5 2.5 0 0 0 2.5-2.5V11"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
      />
      <path
        d="M12.5 3H17v4.5"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path d="M17 3 10.5 9.5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
    </svg>
  );
}

/**
 * 登录页共享外壳（短信与 OIDC 两个登录入口复用）：极光背景、左侧品牌插画、
 * 右半区居中的磨砂玻璃卡片（MasterGo 路径 2195 + 蒙版组 1）与版权行。
 * children 为卡片标题块之后的内容（错误块 + 表单/按钮区）。
 */
function LoginShell({ cardMinHeight = 330, children }: {
  cardMinHeight?: number;
  children: React.ReactNode;
}) {
  return (
    <div
      className="relative min-h-screen w-full overflow-hidden bg-white"
      // 登录页是固定浅色视觉：钉死 color-scheme，避免全局深色主题
      // （html 上的 color-scheme: dark）把原生控件（协议勾选框等）
      // 按 UA 深色样式渲染成深色底。
      style={{ colorScheme: "light" }}
    >
      {/* Aurora background image (huaban-6687160687) */}
      <div
        className="pointer-events-none absolute inset-0 bg-cover bg-center bg-no-repeat"
        style={{ backgroundImage: `url("${ASSET_BASE}login-bg.png")`, backgroundSize: "100% 100%", backgroundRepeat: "no-repeat" }}
      />

      {/* Decorative blurred glows (组 118773) — top-right */}
      {/* <Glow className="pointer-events-none absolute right-[-10%] top-[-60%] h-[80vh] w-[60vw] opacity-90" /> */}

      {/* 登录页与启动页共用左上角品牌标识。 */}
      <img
        src={AUTH_BRAND_MARK_SRC}
        alt={PRODUCT_NAME}
        className="pointer-events-none absolute left-10 top-6 h-8 w-auto object-contain"
      />

      {/* Left brand illustration (去 (3)) */}
      <img
        src={`${ASSET_BASE}login-illustration.png`}
        alt=""
        aria-hidden
        className="pointer-events-none absolute left-7 top-[20vh] h-[68vh] max-h-[738px] w-auto max-w-[52vw] object-contain"
      />

      {/* Login card cluster — centered vertically on the right half.
          Card bbox in design: x=1154,y=356,w=444,h=330 (right-center). */}
      <div className="absolute inset-y-0 right-0 flex w-1/2 items-center justify-center pr-[6vw]">
        {/* Frosted glass card (路径 2195 + 蒙版组 1) */}
        <div
          className="relative flex flex-col items-center"
          style={{
            width: 444,
            minHeight: cardMinHeight,
            boxShadow: "0px 4px 62px 0px color-mix(in srgb, var(--mw-brand-light) 42%, transparent)",
            backdropFilter: "blur(10px)",
            WebkitBackdropFilter: "blur(10px)",
            borderRadius: "16px",
            padding: "44px 32px 36px",
          }}
        >
          <CardShape className="pointer-events-none absolute inset-0 z-0 h-full w-full rounded-[16px]" />
          {/* Decorative tilt element (06754) */}
          <img
            src={`${ASSET_BASE}login-decoration.png`}
            alt=""
            aria-hidden
            className="pointer-events-none absolute -right-3 -top-7 z-10 h-[100px] w-auto opacity-90"
            style={{ transform: "rotate(-17.61deg)" }}
          />

          <div className="relative z-10 flex w-full flex-1 flex-col items-center">
            {/* Title block (容器 119058) */}
            <div className="flex w-full flex-col items-start gap-6">
              <div
                className="text-[36px] font-bold leading-[40px] tracking-[0.02em]"
                style={{
                  fontFamily: '"Microsoft YaHei", "PingFang SC", sans-serif',
                  background: "linear-gradient(90deg, #1794FF 0%, #1794FF 50%, #39CCFD 100%)",
                  WebkitBackgroundClip: "text",
                  WebkitTextFillColor: "transparent",
                  backgroundClip: "text",
                  display: "inline-block",
                  isolation: "isolate",
                }}
              >
                {PRODUCT_NAME}
              </div>
              <div className="text-[17px] font-normal leading-[24px] text-[#7C8085]">
                {t("login.subtitle")}
              </div>
            </div>

            {children}
          </div>
        </div>
      </div>

      {/* 底部信息条：版权居中 + 版本号右下。用 fixed 贴视口——本壳所有主要子元素
          均为 absolute、文档流高度为 0，根容器高度完全依赖 min-h-screen，absolute
          定位在其上曾出现元素落到视口外不可见的问题；fixed 相对视口，彻底绕开。 */}
      <div className="pointer-events-none fixed inset-x-0 bottom-3 z-50 flex items-center px-6 text-xs text-[var(--mw-text-muted)]">
        <div style={{ visibility: "hidden" }} className="flex-1 text-center">{PRODUCT_COPYRIGHT}</div>
        <div className="absolute right-6 text-[var(--mw-text-version)]">版本号：{PRODUCT_NAME}~{PRODUCT_VERSION}</div>
      </div>
    </div>
  );
}

/**
 * MobileWork OIDC login card - MasterGo 登录跳转 hi-fi (Uc60QZIK).
 * Mirrors the design tokens (brand blue #1890FF, gradient 270deg #09C1FF→#1890FF).
 */
function OidcLoginPage({ onSwitchToSms }: { onSwitchToSms?: () => void }) {
  const auth = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  // 内网门禁:进入登录页即检测办公网连通性(OIDC 授权、令牌交换、用户信息
  // 都依赖内网端点)。短信与 OIDC 登录共用同一 hook。
  const { networkGate, runNetworkCheck } = useOfficeNetworkGate();
  const openPortalPage = useOpenPortalPage();

  useEffect(() => {
    if (auth.status === "signed-in") {
      const from = (location.state as { from?: string } | null)?.from;
      navigate(from && from !== "/login" ? from : "/session", { replace: true });
    }
  }, [auth.status, location.state, navigate]);

  // The login button doubles as a cancel button while a login is in
  // flight: clicking it again cancels the pending OIDC attempt instead of
  // starting a new one.
  const handleLoginButtonClick = () => {
    if (networkGate === "failed") {
      void runNetworkCheck();
      return;
    }
    if (auth.oidcWaiting) {
      void auth.cancelOidc();
      return;
    }
    void auth.loginWithOidc();
  };

  const [linkCopied, setLinkCopied] = useState(false);
  const copyResetTimer = useRef<number | null>(null);

  const handleCopyLoginLink = useCallback(async () => {
    if (!auth.oidcAuthorizeUrl) return;
    try {
      await navigator.clipboard.writeText(auth.oidcAuthorizeUrl);
      setLinkCopied(true);
      if (copyResetTimer.current !== null) {
        window.clearTimeout(copyResetTimer.current);
      }
      copyResetTimer.current = window.setTimeout(() => {
        setLinkCopied(false);
        copyResetTimer.current = null;
      }, 2_000);
    } catch {
      // ignore clipboard failures (non-secure context / permission denied)
    }
  }, [auth.oidcAuthorizeUrl]);

  const handleRestartLogin = useCallback(() => {
    void auth.loginWithOidc();
  }, [auth]);

  // 错误块只展示原因行：不展示「认证服务拒绝登录」这类标题与错误码。
  // 规则见 loginErrorMessage()。
  // SIM 卡超时由登录卡内专属红条承载，避免与紫色 banner 同义重复。
  const showTopBanner = auth.oidcError && auth.oidcError.id !== "authSimTimeout";

  return (
    <LoginShell>
      {/* Error message（showTopBanner 是普通布尔，不能窄化 auth.oidcError，此处需联合判空） */}
      {showTopBanner && auth.oidcError ? (
        <div className="mt-4 flex w-full items-center gap-2 rounded-lg bg-[var(--mw-danger)]/10 px-3 py-2 text-left text-[13px] leading-[20px] text-[#E5616E]">
          <NetworkGateIcon className="size-4 shrink-0" />
          <MobileWorkErrorReporter error={auth.oidcError} />
          <span className="break-words">{loginErrorMessage(auth.oidcError)}</span>
        </div>
      ) : null}

      {/* Button + terms (容器 119057) — design font: PingFang SC 22px / lh24 / ls8% */}
      <div className="mt-auto flex w-full flex-col items-center gap-6 pt-8">
        <button
          type="button"
          onClick={handleLoginButtonClick}
          disabled={networkGate === "checking" || auth.secureStorage?.state === "unavailable"}
          className="flex w-full items-center justify-center gap-2 rounded-[172px] py-[18px] text-[22px] font-normal leading-[24px] tracking-[0.08em] text-white transition-transform hover:-translate-y-px disabled:cursor-wait"
          style={{
            background: "linear-gradient(270deg, var(--mw-brand-light) 0%, var(--mw-brand) 100%)",
            boxShadow: "0px 4px 10px 0px color-mix(in srgb, var(--mw-brand-light) 30%, transparent)",
          }}
        >
          {auth.oidcWaiting || networkGate === "checking" ? (
            <>
              <svg
                className="h-[22px] w-[22px] animate-spin"
                viewBox="0 0 24 24"
                fill="none"
              >
                <circle
                  cx="12"
                  cy="12"
                  r="10"
                  stroke="rgba(255,255,255,0.3)"
                  strokeWidth="3"
                />
                <path
                  d="M12 2a10 10 0 0 1 10 10"
                  stroke="white"
                  strokeWidth="3"
                  strokeLinecap="round"
                />
              </svg>
              {auth.oidcWaiting ? t("login.logging_in") : t("login.network_checking")}
            </>
          ) : networkGate === "failed" ? (
            t("login.network_recheck")
          ) : (
            t("login.login_now")
          )}
        </button>

        <div className="flex items-center gap-2 text-[16px] leading-[22px] tracking-[0.08em]">
          <button
            type="button"
            className="text-[var(--mw-brand)] cursor-pointer hover:underline"
            onClick={() => {
              void openPortalPage("terms");
            }}
          >
            {t("login.terms_of_service")}
          </button>
          <span className="text-[var(--mw-gray-3)]">和</span>
          <button
            type="button"
            className="text-[var(--mw-brand)] cursor-pointer hover:underline"
            onClick={() => {
              void openPortalPage("privacy");
            }}
          >
            {t("login.privacy_policy")}
          </button>
        </div>

        {onSwitchToSms ? (
          <button
            type="button"
            onClick={onSwitchToSms}
            className="text-[13px] font-normal leading-[20px] text-[#7C8085] transition-colors hover:text-[var(--mw-brand)]"
          >
            使用手机号短信登录
          </button>
        ) : null}

        {auth.oidcWaiting ? (
          <div className="flex w-full flex-col items-center gap-4">
            <div className="flex w-full items-center gap-4">
              <span className="h-px flex-1 bg-[#E7EBF0]" />
              <span className="text-[12px] font-normal leading-[20px] text-[#7C8085]">
                {t("login.oidc_browser_not_opened")}
              </span>
              <span className="h-px flex-1 bg-[#E7EBF0]" />
            </div>
            <button
              type="button"
              onClick={() => void handleCopyLoginLink()}
              disabled={!auth.oidcAuthorizeUrl}
              className="flex w-[200px] flex-col items-center rounded-lg pt-3 pb-[11px] transition-transform hover:-translate-y-px disabled:cursor-wait"
              style={{
                background: "rgba(255, 255, 255, 0.5)",
                boxShadow: "0px 2px 12px 0px #DAEEFB",
                backdropFilter: "blur(16px)",
                WebkitBackdropFilter: "blur(16px)",
              }}
            >
              <CopyLinkIcon />
              <span className="mt-1 text-[14px] font-normal leading-[22px] text-[#3D3D3D]">
                {linkCopied ? t("login.oidc_copied") : t("login.oidc_copy_link")}
              </span>
              <span className="mt-0.5 text-[12px] font-normal leading-[20px] text-[#AAAEB2]">
                {t("login.oidc_manual_login_hint")}
              </span>
            </button>
            <button
              type="button"
              onClick={handleRestartLogin}
              className="text-[14px] font-normal leading-[22px] text-[var(--mw-brand)] transition-opacity hover:opacity-80"
            >
              {t("login.oidc_restart_login")}
            </button>
          </div>
        ) : null}
      </div>
    </LoginShell>
  );
}

/**
 * 手机号 + 短信验证码登录卡（主入口，交互复刻 WEB 端 LoginPageV2）：
 * 发码走 tianai 滑块（getAuthCode 200=已下发 / 4006=弹滑块），登录状态经
 * onOidcResult 统一通道回传（与 OIDC 同一出口）。协议沿用桌面端：卡内
 * 服务条款/隐私政策外链，不新增勾选门禁。
 */
function SmsLoginPage({ onSwitchToOidc }: { onSwitchToOidc?: () => void }) {
  const auth = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const { networkGate, runNetworkCheck } = useOfficeNetworkGate();
  const openPortalPage = useOpenPortalPage();

  const [phone, setPhone] = useState("");
  const [code, setCode] = useState("");
  const [phoneError, setPhoneError] = useState<string | null>(null);
  const [codeError, setCodeError] = useState<string | null>(null);
  const [countdown, setCountdown] = useState(0);
  const [captchaOpen, setCaptchaOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [agreedToTerms, setAgreedToTerms] = useState(false);
  /** SIM 登录专用：《中国移动手机号快捷登录协议》勾选（短信页签不展示）。 */
  const [agreedToSimAgreement, setAgreedToSimAgreement] = useState(false);
  /** 勾选未通过时在卡片顶部显示的错误条文案（与 oidcError 同一视觉位置）。 */
  const [termsError, setTermsError] = useState<string | null>(null);
  /** getAuthCode 下发的 state，登录时必须携带（WEB 端同为 useRef 持有）。 */
  const smsStateRef = useRef("");
  /** 登录方式 Tab：验证码登录（短信）| SIM登录（需规 §4.1，两方式互为备份）。 */
  const [loginTab, setLoginTab] = useState<"code" | "sim">("code");
  /** SIM：触发后「重新发送」冷却倒计时（秒），0 = 空闲/可发送。 */
  const [simCountdown, setSimCountdown] = useState(0);
  /** SIM：触发成功后卡内提示条「请在手机上授权登录」（超时/切 Tab 时清除）。 */
  const [simNotice, setSimNotice] = useState(false);
  /** SIM：触发请求在途（滑块通过 → IPC 返回）。 */
  const [simTriggering, setSimTriggering] = useState(false);
  /** 本次滑块验证的通道：sms=发短信验证码，sim=触发 SIM 卡登录。 */
  const captchaChannelRef = useRef<"sms" | "sim">("sms");

  useEffect(() => {
    if (auth.status === "signed-in") {
      const from = (location.state as { from?: string } | null)?.from;
      navigate(from && from !== "/login" ? from : "/session", { replace: true });
    }
  }, [auth.status, location.state, navigate]);

  useEffect(() => {
    if (countdown <= 0) return;
    const timer = setTimeout(() => setCountdown((c) => c - 1), 1000);
    return () => clearTimeout(timer);
  }, [countdown]);

  useEffect(() => {
    if (simCountdown <= 0) return;
    const timer = setTimeout(() => setSimCountdown((c) => c - 1), 1000);
    return () => clearTimeout(timer);
  }, [simCountdown]);

  // 卸载即放弃 SIM 等待：登录成功跳转 / 离开登录页后，迟到的手机确认不得
  // 再落一次会话（AUTH-35「切离 SIM 即放弃等待」的卸载面）。
  useEffect(() => () => void cancelSimLogin(), []);

  const validatePhone = (value: string): string | null => {
    const v = value.trim();
    if (!v || !SMS_PHONE_RE.test(v)) return "请输入正确的手机号";
    return null;
  };

  const handleGetCode = () => {
    const phoneErr = validatePhone(phone);
    setPhoneError(phoneErr);
    if (phoneErr) return;
    if (networkGate === "failed") {
      void runNetworkCheck();
      return;
    }
    captchaChannelRef.current = "sms";
    setCaptchaOpen(true);
  };

  /** SIM 登录等待结果（推送已在滑块通过时完成）：主进程轮询 /www/auth/login/sim/result
   *  等待手机端确认（最长 60s），成功由 onOidcResult 统一通道回传并经 auth.status
   *  跳转；失败/超时同步返回，oidcError 已由 provider 写入（超时为 authSimTimeout）。 */
  const triggerSimLogin = async (state: string) => {
    setSimTriggering(true);
    const res = await auth.loginWithSim({ phoneNumber: phone.trim(), state });
    setSimTriggering(false);
    if (!res.ok) {
      // 非超时失败：提示条与冷却立即让位给错误条（oidcError 已由 provider 写入），
      // 允许用户立即重试或切换其他登录方式。超时回包（主进程 57s deadline，最坏
      // ~59.5s 回包）早于 60s 冷却归零：扣住错误不清状态，让倒计时完整走完，
      // 结果条时序由 deriveSimResultStrip 统一裁定——避免倒计时中途夭折。
      if (res.errorId === "authSimTimeout") return;
      setSimNotice(false);
      setSimCountdown(0);
    }
  };

  /** Tab 切换：任何时刻都允许切换（含 SIM 倒计时/轮询在途），切换即清掉本卡
   *  全部报错——顶部红条（oidcError，SIM 超时红条也由它派生）、手机号/验证码
   *  字段错误、协议未勾选错误，避免上个 Tab 的错误残留。
   *  切离 SIM Tab 同时放弃本次「等待手机确认」（AUTH-35）：取消主进程在途轮询
   *  （迟到确认不再落会话，取消回包 SIM_LOGIN_CANCELLED 经 resolveOidcError
   *  静默处理），冷却与提示条立即清零。 */
  const switchLoginTab = (tab: "code" | "sim") => {
    if (tab === loginTab) return;
    setLoginTab(tab);
    auth.clearOidcError();
    setPhoneError(null);
    setCodeError(null);
    setTermsError(null);
    if (tab !== "sim") {
      void cancelSimLogin();
      setSimCountdown(0);
      setSimNotice(false);
    }
  };

  /** 滑块通过：短信通道 = 验证码已下发；SIM 通道 = 登录授权已推送到手机，
   *  立即展示「请在手机上授权登录」提示条与 60s 等待倒计时（与主进程轮询
   *  窗口对齐），同时启动结果轮询，不再等轮询返回（返回 ok 即登录成功跳转）。 */
  const handleCaptchaSuccess = (state: string) => {
    setCaptchaOpen(false);
    if (captchaChannelRef.current === "sim") {
      setSimNotice(true);
      setSimCountdown(SIM_COUNTDOWN_SECONDS);
      void triggerSimLogin(state);
      return;
    }
    smsStateRef.current = state;
    setCountdown(SMS_COUNTDOWN_SECONDS);
    setCodeError(null);
    sonnerToast.success("验证码已发送");
  };

  /** SIM 登录提交：手机号 → 协议勾选校验（服务条款/隐私政策 + SIM 快捷登录协议）
   *  后弹同一套滑块，滑块通过即触发 SIM 登录（需规 §4.1）。 */
  const handleSimSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (networkGate === "checking") return;
    if (simTriggering || simCountdown > 0) return;
    if (networkGate === "failed") {
      void runNetworkCheck();
      return;
    }
    const phoneErr = validatePhone(phone);
    setPhoneError(phoneErr);
    if (phoneErr) {
      setTermsError(null);
      return;
    }
    const consentError = resolveLoginConsentError("sim", {
      agreedTerms: agreedToTerms,
      agreedSimAgreement: agreedToSimAgreement,
    });
    if (consentError) {
      setPhoneError(null);
      setTermsError(t(consentError));
      return;
    }
    setTermsError(null);
    captchaChannelRef.current = "sim";
    setCaptchaOpen(true);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (networkGate === "checking") return;
    // 点击「重新检测」时，先调检测接口，再进行表单校验
    if (networkGate === "failed") {
      const ok = await runNetworkCheck();
      if (!ok) return;
    }
    // 校验顺序：手机号 → 验证码 → 协议勾选。
    // 校验失败时仅展示首个错误类别的红条（手机/验证码/协议互不同时出现），
    // 与现有 oidcError 走同一卡片顶部位置，避免堆叠占位。
    const phoneErr = validatePhone(phone);
    const trimmedCode = code.trim();
    const codeErr = !trimmedCode || !SMS_CODE_RE.test(trimmedCode) ? "请输入正确的验证码(4-6位数字)" : null;
    setPhoneError(phoneErr);
    setCodeError(codeErr);
    if (phoneErr) {
      setTermsError(null);
      return;
    }
    if (codeErr || !smsStateRef.current) {
      setCodeError(codeErr ?? "请先获取短信验证码");
      setTermsError(null);
      return;
    }
    // 最后校验协议：未勾选则在卡片顶部红条提示,允许点击登录。
    const consentError = resolveLoginConsentError("code", {
      agreedTerms: agreedToTerms,
      agreedSimAgreement: agreedToSimAgreement,
    });
    if (consentError) {
      setPhoneError(null);
      setCodeError(null);
      setTermsError(t(consentError));
      return;
    }
    setTermsError(null);

    setSubmitting(true);
    // 启动失败同步返回（context 已写入 oidcError）；成功后的最终结果经
    // onOidcResult 回传，由 auth.status 驱动跳转。
    await auth.loginWithSms({
      phoneNumber: phone.trim(),
      captcha: trimmedCode,
      state: smsStateRef.current,
    });
    setSubmitting(false);
  };

  // 登录卡是固定浅色视觉,主题相关样式必须钉死:输入框的 color 是 inherit,会继承
  // 主题文字色(var(--dls-text-primary)),深色主题(data-theme="dark")下是近白,
  // 在白底卡片上不可见;边框同理,--mw-divider 深色下翻转为 #444548,钉为卡内
  // 分隔线同款浅色 #E7EBF0。原生控件深色底由 LoginShell 的 color-scheme 钉死解决。
  const inputClassName =
    "w-full rounded-[10px] border border-[#E7EBF0] bg-white/60 px-4 py-3 text-[15px] text-[#121314] placeholder:text-[#AAAEB2] outline-none focus:border-[var(--mw-brand)]";

  return (
    <LoginShell cardMinHeight={430}>
      {/* Error message（与 OIDC 卡同一错误契约）
          authPackageBlocked（errors.auth.failed.package_blocked.title）在 SmsLoginPage
          顶部不展示，改由 useEffect 走顶部 toast；authSimTimeout 由 SIM Tab 内专属
          红条承载（避免与紫色 banner 同义重复）；其他身份照旧卡片红条。 */}
      {auth.oidcError && auth.oidcError.id !== "authPackageBlocked" && auth.oidcError.id !== "authSimTimeout" ? (
        <div className="mt-4 flex w-full items-center gap-2 rounded-lg bg-[var(--mw-danger)]/10 px-3 py-2 text-left text-[13px] leading-[20px] text-[#E5616E]">
          <NetworkGateIcon className="size-4 shrink-0" />
          <MobileWorkErrorReporter error={auth.oidcError} />
          {/* 只展示原因行，不展示错误标题与错误码（loginErrorMessage 规则见 oidc-error.ts，
              与 OIDC 卡同一契约 AUTH-19）。 */}
          <span className="break-words">{loginErrorMessage(auth.oidcError)}</span>
        </div>
      ) : null}

      {/* 协议未勾选错误条 —— 复用 NetworkGateIcon 的 #E5616E 红色感叹号。 */}
      {termsError ? (
        <div className="mt-4 flex w-full items-center gap-2 rounded-lg bg-[var(--mw-danger)]/10 px-3 py-2 text-[13px] leading-[20px] text-[#E5616E]">
          <NetworkGateIcon className="size-4 shrink-0" />
          <span>{termsError}</span>
        </div>
      ) : null}

      {/* 登录方式 Tab：手机号登录 | SIM登录（需规 §4.1，平级切换、互为备份）。
          任何时刻都可切换（含 SIM 倒计时）；切离 SIM 由 switchLoginTab 取消
          在途轮询并清零倒计时，避免迟到的手机确认落会话（AUTH-35）。 */}
      <div className="mt-5 flex w-full items-center justify-start gap-10">
        <button
          type="button"
          className={tabButtonClass(loginTab === "code")}
          onClick={() => switchLoginTab("code")}
        >
          {t("login.tab_code_login")}
          <span className={tabUnderlineClass(loginTab === "code")} />
        </button>
        <button
          type="button"
          className={tabButtonClass(loginTab === "sim")}
          onClick={() => switchLoginTab("sim")}
        >
          {t("login.tab_sim_login")}
          <span className={tabUnderlineClass(loginTab === "sim")} />
        </button>
      </div>

      {/* SIM 结果条（Tab 之下、表单之上，与设计稿一致）：等待/超时互斥，
          时序统一由 deriveSimResultStrip 派生——超时回包早于冷却归零到达时
          先扣住（60s 倒计时完整可见），归零且无在途轮询后才切换超时卡。 */}
      {(() => {
        const strip = deriveSimResultStrip({
          loginTab,
          simNotice,
          simTriggering,
          simCountdown,
          oidcErrorId: auth.oidcError?.id,
        });
        if (strip === "waiting") {
          return (
            <div className="mt-4 flex w-full items-center gap-2 rounded-lg bg-[#ECFCF4] px-3 py-2 text-[13px] leading-[20px] text-[#121314]">
              <svg className="size-4 shrink-0" viewBox="0 0 16 16" fill="none">
                <circle cx="8" cy="8" r="8" fill="#52C41A" />
                <path d="M4.5 8.2 7 10.5l4.5-5" stroke="white" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
              <span>{t("login.sim_waiting_confirm")}</span>
            </div>
          );
        }
        if (strip === "timeout" && auth.oidcError) {
          return (
            <div className="mt-4 flex w-full items-start gap-2 rounded-lg bg-[var(--mw-danger)]/10 px-3 py-2 text-left text-[13px] leading-[20px] text-[#E5616E]">
              <NetworkGateIcon className="mt-0.5 size-4 shrink-0" />
              <span>
                {loginErrorMessage(auth.oidcError)}
              </span>
            </div>
          );
        }
        return null;
      })()}

      <form className="mt-6 flex w-full flex-col gap-4" onSubmit={loginTab === "sim" ? handleSimSubmit : handleSubmit}>
        <div className="flex flex-col gap-1">
          <div className="relative">
            <PhoneInputIcon className="pointer-events-none absolute left-4 top-1/2 size-5 -translate-y-1/2" />
            <input
              type="tel"
              className={`${inputClassName} pl-11`}
              placeholder="请输入手机号"
              maxLength={15}
              inputMode="tel"
              value={phone}
              onChange={(e) => {
                setPhone(e.target.value);
                if (phoneError) setPhoneError(null);
                if (termsError) setTermsError(null);
              }}
            />
          </div>
          {phoneError ? <span className="text-[12px] leading-[18px] text-[#E5616E]">{phoneError}</span> : null}
        </div>

        {/* 验证码输入行仅验证码登录 Tab 展示；SIM Tab 无验证码可输。 */}
        {loginTab === "code" ? (
          <div className="flex flex-col gap-1">
            <div className="relative">
              <LockInputIcon className="pointer-events-none absolute left-4 top-1/2 size-5 -translate-y-1/2" />
              <input
                type="text"
                className={`${inputClassName} pl-11 pr-[112px]`}
                placeholder="请输入验证码"
                maxLength={6}
                inputMode="numeric"
                value={code}
                onChange={(e) => {
                  setCode(e.target.value.replace(/\D/g, ""));
                  if (codeError) setCodeError(null);
                  if (termsError) setTermsError(null);
                }}
              />
              <div className="absolute right-4 top-1/2 -translate-y-1/2">
                {countdown > 0 ? (
                  <span className="text-[13px] text-[var(--mw-gray-3)]">{countdown}s后重新获取</span>
                ) : (
                  <button
                    type="button"
                    className="text-[13px] text-[var(--mw-brand)] hover:underline disabled:cursor-wait disabled:opacity-60"
                    onClick={handleGetCode}
                    disabled={networkGate === "checking" || auth.secureStorage?.state === "unavailable"}
                  >
                    获取验证码
                  </button>
                )}
              </div>
            </div>
            {codeError ? <span className="text-[12px] leading-[18px] text-[#E5616E]">{codeError}</span> : null}
          </div>
        ) : null}

        <div className="mt-1 flex w-full flex-col gap-2">
          <label className="flex w-full items-center gap-2 text-[13px] leading-[20px] text-[#7C8085] select-none">
            <input
              type="checkbox"
              // 原生 checkbox 的未选中边框不受 accent-color 控制：appearance-none
              // 自绘——未选中边框 #DCE1E6，勾选态保持品牌蓝底白勾（白勾走 data URI
              // 背景图，input 元素不支持 ::after）。卡内浅色视觉，颜色一律钉死。
              className={CONSENT_CHECKBOX_CLASS}
              checked={agreedToTerms}
              onChange={(e) => {
                setAgreedToTerms(e.target.checked);
                if (e.target.checked) setTermsError(null);
              }}
            />
            <span>
              {t("login.agree_terms_prefix")}
              <button
                type="button"
                className="ml-1 cursor-pointer text-[var(--mw-brand)] hover:underline"
                onClick={() => {
                  void openPortalPage("terms");
                }}
              >
                {t("login.terms_of_service")}
              </button>
              <span className="mx-1 text-[#7C8085]">和</span>
              <button
                type="button"
                className="cursor-pointer text-[var(--mw-brand)] hover:underline"
                onClick={() => {
                  void openPortalPage("privacy");
                }}
              >
                {t("login.privacy_policy")}
              </button>
            </span>
          </label>

          {/* SIM 登录专用协议勾选：短信页签不展示，未勾选不允许发起 SIM 登录。 */}
          {loginTab === "sim" ? (
            <label className="flex w-full items-center gap-2 text-[13px] leading-[20px] text-[#7C8085] select-none">
              <input
                type="checkbox"
                className={CONSENT_CHECKBOX_CLASS}
                checked={agreedToSimAgreement}
                onChange={(e) => {
                  setAgreedToSimAgreement(e.target.checked);
                  if (e.target.checked) setTermsError(null);
                }}
              />
              <span>
                {t("login.agree_sim_prefix")}
                <button
                  type="button"
                  className="ml-1 cursor-pointer text-[var(--mw-brand)] hover:underline"
                  onClick={() => {
                    void openSimLoginAgreementPage().catch((error) => {
                      console.warn("[login] failed to open SIM agreement page", error);
                    });
                  }}
                >
                  {t("login.sim_agreement")}
                </button>
              </span>
            </label>
          ) : null}
        </div>

        {loginTab === "sim" ? (
          /* SIM 主按钮：首入为「登录」；推送后变「重新发送（Ns）」
             倒数 60s（与主进程轮询窗口对齐）并置灰，结束或失败后恢复可点。 */
          <button
            type="submit"
            disabled={simTriggering || simCountdown > 0 || networkGate === "checking" || auth.secureStorage?.state === "unavailable"}
            className="mt-2 flex w-full items-center justify-center gap-2 rounded-[10px] py-[16px] text-[20px] font-normal leading-[24px] tracking-[0.08em] text-white transition-transform  disabled:cursor-not-allowed disabled:opacity-50"
            style={{
              background: "linear-gradient(270deg, #09C1FF 0%, #1890FF 100%)",
              boxShadow: "0px 4px 10px 0px color-mix(in srgb, var(--mw-brand-light) 30%, transparent)",
            }}
          >
            {simCountdown > 0 ? (
              t("login.sim_resend", { seconds: simCountdown })
            ) : simTriggering || networkGate === "checking" ? (
              <>
                <svg className="h-[20px] w-[20px] animate-spin" viewBox="0 0 24 24" fill="none">
                  <circle cx="12" cy="12" r="10" stroke="rgba(255,255,255,0.3)" strokeWidth="3" />
                  <path d="M12 2a10 10 0 0 1 10 10" stroke="white" strokeWidth="3" strokeLinecap="round" />
                </svg>
                {t("login.logging_in")}
              </>
            ) : networkGate === "failed" ? (
              t("login.network_recheck")
            ) : (
              t("login.login_now")
            )}
          </button>
        ) : (
          <button
            type="submit"
            disabled={submitting || networkGate === "checking" || auth.secureStorage?.state === "unavailable"}
            className="mt-2 flex w-full items-center justify-center gap-2 rounded-[10px] py-[16px] text-[20px] font-normal leading-[24px] tracking-[0.08em] text-white transition-transform  disabled:cursor-not-allowed disabled:opacity-50"
            style={{
              background: "linear-gradient(270deg, #09C1FF 0%, #1890FF 100%)",
              boxShadow: "0px 4px 10px 0px color-mix(in srgb, var(--mw-brand-light) 30%, transparent)",
            }}
          >
            {submitting || auth.oidcWaiting ? (
              <>
                <svg className="h-[20px] w-[20px] animate-spin" viewBox="0 0 24 24" fill="none">
                  <circle cx="12" cy="12" r="10" stroke="rgba(255,255,255,0.3)" strokeWidth="3" />
                  <path d="M12 2a10 10 0 0 1 10 10" stroke="white" strokeWidth="3" strokeLinecap="round" />
                </svg>
                {t("login.logging_in")}
              </>
            ) : networkGate === "failed" ? (
              t("login.network_recheck")
            ) : (
              t("login.login_now")
            )}
          </button>
        )}

        {/* 「没有账号？去注册」：与协议页同一跳转方式（系统浏览器打开门户页，带 type=register）。 */}
        <div className="mt-1 flex items-center justify-center gap-2 text-[14px] leading-[22px] text-[#7C8085]">
          <span>{t("login.need_account")}</span>
          <button
            type="button"
            onClick={() => {
              void openPortalPage("register");
            }}
            className="flex items-center gap-1 text-[var(--mw-brand)] transition-opacity hover:opacity-80"
          >
            <RegisterLinkIcon className="size-[18px]" />
            <span>{t("login.go_register")}</span>
          </button>
        </div>
      </form>

      <SliderCaptcha
        open={captchaOpen}
        mobile={phone.trim()}
        onClose={() => setCaptchaOpen(false)}
        onSuccess={handleCaptchaSuccess}
        // SIM 通道滑块校验与推送同接口（/www/auth/login/sim，接口规范 §2）；
        // 缺省走短信发码 getAuthCode。
        fetchCode={
          captchaChannelRef.current === "sim"
            ? (params) => auth.triggerSimPush(params)
            : undefined
        }
      />
    </LoginShell>
  );
}

/**
 * Login entry: 手机号短信登录为主入口，统一身份认证（OIDC）为次要入口，卡内互相切换。
 * 账号密码登录已下线，不再有回落形态。
 */
export function LoginPage() {
  const [mode, setMode] = useState<"sms" | "oidc">("sms");
  const auth = useAuth();
  const [retrying, setRetrying] = useState(false);
  if (auth.identityState.phase !== "idle") {
    const failed = auth.identityState.phase === "failed";
    return <LoginShell>
      <div role={failed ? "alert" : "status"} className="space-y-4 text-sm text-slate-700">
        <p>{t(failed ? "login.identity.failed" : auth.identityState.phase === "committing" ? "login.identity.committing" : "login.identity.cleaning")}</p>
        {failed ? <Button disabled={retrying} onClick={() => {
          setRetrying(true);
          void auth.retryIdentityChange().catch(() => {}).finally(() => setRetrying(false));
        }}>{t("login.identity.retry")}</Button> : null}
      </div>
    </LoginShell>;
  }
  return (
    <>
      <SecureStorageToast />
      {mode === "sms" ? (
        <SmsLoginPage onSwitchToOidc={() => setMode("oidc")} />
      ) : (
        <OidcLoginPage onSwitchToSms={() => setMode("sms")} />
      )}
    </>
  );
}
