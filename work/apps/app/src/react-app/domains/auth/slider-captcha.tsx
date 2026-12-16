/** @jsxImportSource react */
import { useEffect, useRef, useState } from "react";

import { useAuth } from "./auth-provider";
import { sliderFailureMessage } from "./oidc-error";
import type {
  SimGetPushResult,
  SmsGetAuthCodeResult,
  SmsSlideCaptchaData,
} from "./mobilework-client";
import "./slider-captcha.css";

// 复刻 mwc-platform-web plugins/login 的 tianai（TAC）滑块验证码交互：
// 取码经桌面 IPC（主进程 requestIntranet → rbacmgr），支持两条通道：
// 短信发码 /www/auth/getAuthCode 与 SIM 推送 /www/auth/login/sim（fetchCode
// 注入），轨迹（dog）结构与 WEB 端 TAC 回调完全一致，由 TAC 库生成。

const ASSET_BASE = (import.meta.env.BASE_URL || "/").replace(/\/?$/, "/");
const TAC_CSS_URL = `${ASSET_BASE}tac/css/tac.css`;
const TAC_JS_URL = `${ASSET_BASE}tac/js/tac.min.js`;

/** TAC validCaptcha 回调传入的滑动轨迹数据。 */
interface TrackData {
  bgImageWidth: number;
  bgImageHeight: number;
  templateImageWidth: number;
  templateImageHeight: number;
  startTime: Date;
  stopTime: Date;
  trackList: Array<{ x: number; y: number; type: string; t: number }>;
}

interface TacInstance {
  init: () => void;
  pushData: (data: SmsSlideCaptchaData) => Promise<void>;
  destroyWindow: () => void;
  btnRefreshFun: () => void;
}

interface TacConstructor {
  new(
    config: {
      bindEl: HTMLElement;
      validCaptcha: (
        id: string,
        data: unknown,
        c: { showTips: (msg: string, type: number) => void },
        tac: TacInstance,
      ) => void;
      btnRefreshFun: (tac: TacInstance) => void;
      btnCloseFun: () => void;
    },
    style?: Record<string, unknown>,
  ): TacInstance;
}

type TacGlobal = TacConstructor & { default?: TacConstructor };

/** tac.min.js 在 init 时把内部 SLIDER 实例挂到 window.currentCaptcha，
 *  拖拽 clamp 读取其 currentCaptchaData.end（可拖动位移上限，px）。 */
interface TacRuntimeCaptcha {
  currentCaptchaData?: { end: number };
}

declare global {
  interface Window {
    TAC?: TacGlobal;
    currentCaptcha?: TacRuntimeCaptcha;
  }
}

/** 幂等注入 TAC 样式与脚本（仅在首次弹窗时加载，不在应用启动时拖累 boot）。 */
function ensureTacAssets(): Promise<void> {
  if (!document.querySelector(`link[href="${TAC_CSS_URL}"]`)) {
    const link = document.createElement("link");
    link.rel = "stylesheet";
    link.href = TAC_CSS_URL;
    document.head.appendChild(link);
  }
  const existing = document.querySelector<HTMLScriptElement>(`script[src="${TAC_JS_URL}"]`);
  if (existing) {
    if (window.TAC) return Promise.resolve();
    return new Promise((resolve, reject) => {
      existing.addEventListener("load", () => resolve(), { once: true });
      existing.addEventListener("error", () => reject(new Error("验证码库加载失败")), { once: true });
    });
  }
  return new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = TAC_JS_URL;
    script.async = true;
    script.addEventListener("load", () => resolve(), { once: true });
    script.addEventListener("error", () => reject(new Error("验证码库加载失败")), { once: true });
    document.head.appendChild(script);
  });
}

/**
 * 取码响应联合：SMS 通道（/www/auth/getAuthCode，200=成功）与 SIM 通道
 * （/www/auth/login/sim，B 方案 302=成功）已分叉——共享滑块交互但成功码不同。
 * 形状对齐到联合类型，通道判定由 fetchCode 实现决定（详见 fetchCode 注入点）。
 */
type FetchCodeResult = SmsGetAuthCodeResult | SimGetPushResult;

/**
 * 用户定义类型守卫：SMS 通道走 200，SIM 通道走 302，命中后 res 必然带 state。
 * 用于替代两处 `res.code === 200` 旧判定，让 TS 自动窄化到 `{ok: true; state: string}`。
 */
function hasChannelSuccessState(
  res: FetchCodeResult,
): res is { ok: true; code: 200 | 302; state: string } {
  return res.ok && (res.code === 200 || res.code === 302);
}

export interface SliderCaptchaProps {
  open: boolean;
  /** 已通过格式校验的手机号（getAuthCode / sim push 的 cat）。 */
  mobile: string;
  onClose: () => void;
  /**
   * 滑块通过时回调，参数为登录要用的 state。短信通道：state 由 getAuthCode
   * 签发、短信已下发；SIM 通道：state 由 /www/auth/login/sim 推送接口签发、
   * 登录授权已推送到手机。
   */
  onSuccess: (state: string) => void;
  /**
   * 取码通道。缺省为短信发码（auth.getSmsAuthCode，成功码 200）；SIM 卡登录传
   * auth.triggerSimPush（成功码 302）——两者共享滑块交互但成功码不同（B 方案
   * 后 SIM 通道的成功码从 200 改为 302），故 fetchCode 返回 FetchCodeResult
   * 联合类型，调用方按 hasChannelSuccessState 判定成功。
   */
  fetchCode?: (params: { phone: string; ant?: string; dog?: unknown }) => Promise<FetchCodeResult>;
}

/**
 * 滑块拼图验证码弹窗（tianai TAC）。
 *
 * 关键设计（与 WEB 端同一套）：
 *  1. TAC 实例只在 open=true 时创建一次，不因 React 重渲染而重建；
 *  2. 回调通过 useRef 读取最新 props，避免依赖链导致的无限重建。
 */
export function SliderCaptcha({ open, mobile, onClose, onSuccess, fetchCode }: SliderCaptchaProps) {
  const auth = useAuth();
  const containerRef = useRef<HTMLDivElement>(null);
  const tacRef = useRef<TacInstance | null>(null);
  const captchaDataRef = useRef<SmsSlideCaptchaData["captcha"] | null>(null);

  // 取码通道经 ref 读取，避免通道切换（sms/sim Tab 切换）触发 TAC 重建。
  // 缺省为短信发码，SIM 通道注入 triggerSimPush。
  const fetchCodeFn = fetchCode ?? auth.getSmsAuthCode;
  const fetchCodeRef = useRef(fetchCodeFn);
  fetchCodeRef.current = fetchCodeFn;
  const propsRef = useRef({ mobile, onSuccess, onClose });
  propsRef.current = { mobile, onSuccess, onClose };

  const [errMsg, setErrMsg] = useState("");

  /**
   * 重算滑块可拖动上限。TAC 把上限硬编码为 end=242px（tac.min.js 里
   * h(..., 242)，按其默认 63px 宽按钮 + 300px 轨道设计，242+63 恰好滑到轨道
   * 右端）；本弹窗把按钮改为 34px（slider-captcha.css .slider-move-btn），
   * 242 距轨道右端还差 300 − 34 − 242 = 24px，表现为「滑块滑不到头」。
   *
   * 以 capture 方式挂在容器 onMouseDown/onTouchStart 上，在每次按下拖拽前
   * 惰性重算——TAC 的 clamp 每次 mousemove 都实时读 currentCaptchaData.end，
   * 此刻读到的一定是当前图的数据。不能改成 pushData 后挂 bg 图 load 事件：
   * 验证码图是 base64 data URL，img.complete 在 src 赋值后同步变 true 而
   * load 事件仍是异步任务，快速路径会写到 TAC 尚未替换的旧 currentCaptchaData
   * 上，随后被 TAC 的 load 回调（重建 end=242）整个冲掉。
   */
  const syncSlideRange = () => {
    const container = containerRef.current;
    const data = window.currentCaptcha?.currentCaptchaData;
    if (!container || !data) return;
    const track = container.querySelector<HTMLElement>(".slider-move-track");
    const btn = container.querySelector<HTMLElement>(".slider-move-btn");
    if (!track || !btn) return;
    data.end = track.clientWidth - btn.offsetWidth;
  };

  /** 提交滑动轨迹进行校验（带 ant + dog 二次发码）。 */
  const verifySlide = async (
    id: string,
    data: unknown,
    c: { showTips: (msg: string, type: number) => void },
    tac: TacInstance,
  ) => {
    const { mobile: phone, onSuccess: onOk } = propsRef.current;
    try {
      const trackData = data as TrackData;
      // TAC 回调里的模板尺寸偶尔缺省，用首次下发滑块图的尺寸兜底（与 WEB 端一致）。
      const dog: TrackData = {
        ...trackData,
        templateImageHeight: captchaDataRef.current?.templateImageHeight ?? trackData.templateImageHeight,
        templateImageWidth: captchaDataRef.current?.templateImageWidth ?? trackData.templateImageWidth,
      };
      const res = await fetchCodeRef.current({ phone, ant: id, dog });
      console.log("[auth] fetchCode raw result", res);
      if (hasChannelSuccessState(res)) {
        c.showTips("验证成功", 1);
        setTimeout(() => {
          tac.destroyWindow();
          onOk(res.state);
        }, 1000);
        return;
      }
      if (res.ok && res.code === 4006) {
        // 校验未过，后端下发新图重试。
        captchaDataRef.current = res.slider.captcha;
        void tac.pushData(res.slider);
        return;
      }
      c.showTips(res.ok ? "验证错误，请重新尝试!" : sliderFailureMessage(res), 0);
      setTimeout(() => tac.btnRefreshFun(), 1000);
    } catch {
      c.showTips("验证错误，请重新尝试!", 0);
      setTimeout(() => tac.btnRefreshFun(), 1000);
    }
  };

  /** 刷新滑块（不带轨迹重新取图）。 */
  const handleRefresh = async (tac: TacInstance) => {
    const { mobile: phone } = propsRef.current;
    try {
      const res = await fetchCodeRef.current({ phone });
      if (res.ok && res.code === 4006) {
        captchaDataRef.current = res.slider.captcha;
        void tac.pushData(res.slider);
      }
    } catch {
      /* 刷新失败保持当前图 */
    }
  };

  const createTacInstance = (): TacInstance | null => {
    if (!containerRef.current) return null;
    // TAC 全局既可能是构造函数本身，也可能是带 default 的 ESM 模块对象。
    const tacModule = window.TAC;
    const tacClass = tacModule?.default ?? tacModule;
    if (!tacClass) {
      setErrMsg("验证码库未加载，请重试");
      return null;
    }
    const instance = new tacClass(
      {
        bindEl: containerRef.current,
        validCaptcha: verifySlide,
        btnRefreshFun: handleRefresh,
        btnCloseFun: () => propsRef.current.onClose(),
      },
      { bgUrl: null, logoUrl: null },
    );
    tacRef.current = instance;
    return instance;
  };

  const initCaptcha = async () => {
    const { mobile: phone, onSuccess: onOk } = propsRef.current;
    try {
      await ensureTacAssets();
      if (!tacRef.current) createTacInstance();
      if (!tacRef.current) {
        setErrMsg("验证码初始化失败");
        return;
      }

      const res = await fetchCodeRef.current({ phone });
      console.log("[auth] initCaptcha fetchCode raw result", res);
      if (hasChannelSuccessState(res)) {
        tacRef.current.destroyWindow();
        onOk(res.state);
        return;
      }
      if (!(res.ok && res.code === 4006)) {
        setErrMsg(res.ok ? "初始化验证码失败" : sliderFailureMessage(res));
        return;
      }
      tacRef.current.init();
      captchaDataRef.current = res.slider.captcha;
      void tacRef.current.pushData(res.slider);
    } catch (e) {
      setErrMsg(e instanceof Error ? e.message : "初始化验证码失败");
    }
  };

  useEffect(() => {
    if (open) {
      void initCaptcha();
    } else {
      if (tacRef.current) {
        try {
          tacRef.current.destroyWindow();
        } catch {
          /* ignore */
        }
        tacRef.current = null;
      }
      if (containerRef.current) containerRef.current.innerHTML = "";
      captchaDataRef.current = null;
      setErrMsg("");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  useEffect(() => {
    return () => {
      if (tacRef.current) {
        try {
          tacRef.current.destroyWindow();
        } catch {
          /* ignore */
        }
        tacRef.current = null;
      }
    };
  }, []);

  if (!open) return null;

  return (
    <div className="slider-captcha-overlay">
      <div className="slider-captcha-box">
        <button type="button" className="slider-captcha-close" onClick={() => propsRef.current.onClose()}>
          <svg
            width="16"
            height="16"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <line x1="18" y1="6" x2="6" y2="18" />
            <line x1="6" y1="6" x2="18" y2="18" />
          </svg>
        </button>
        <h4 style={{ textAlign: "left",fontWeight: "bold",marginBottom: "22px" }}>安全验证</h4>
        {/* <p className="slider-captcha-sub">请拖动滑块完成拼图验证</p> */}

        {/* TAC 库挂载点；capture 拖拽前重算可拖动上限（见 syncSlideRange 注释） */}
        <div
          ref={containerRef}
          className="slider-captcha-tac-container"
          onMouseDownCapture={syncSlideRange}
          onTouchStartCapture={syncSlideRange}
        />

        {errMsg && <p className="slider-captcha-error">{errMsg}</p>}
      </div>
    </div>
  );
}
