/** @jsxImportSource react */
import { Tooltip as TooltipPrimitive } from "@base-ui/react/tooltip";

/**
 * 表单标签旁的问号图标 + hover 提示(中移信息设计规范)。
 *
 * 没有复用 @/components/ui/tooltip：它的 Positioner 把 `isolate z-50` 写死了，而本
 * 组件用在 z-[60] 的设置类弹窗里——`isolate` 会让 Positioner 自成层叠上下文，里面的
 * popup 再怎么调 z 也escape不出去，提示会被弹窗整个盖住。这里直接用 Base UI 原语，
 * 把 positioner 提到 z-[70]（与 mw-confirm-dialog 直接用 DialogPrimitive 同一路数）。
 */
export function MwHelpTip(props: { label: string; text: string }) {
  return (
    // Provider 只为把 hover 延迟压到 0（delay 是 Provider 的属性，不是 Root 的）；
    // 应用里没有全局 TooltipProvider，所以就近提供一个。
    <TooltipPrimitive.Provider delay={0}>
      <TooltipPrimitive.Root>
        <TooltipPrimitive.Trigger
          // 纯提示，不是操作：type=button 免得在表单里触发提交；aria-label 让读屏能念出它说明的是谁。
          type="button"
          aria-label={props.label}
          className="inline-flex size-4 shrink-0 items-center justify-center rounded-full text-[var(--mw-gray-4)] outline-none transition-colors hover:text-[var(--mw-gray-3)] focus-visible:text-[var(--mw-gray-3)]"
        >
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
            <path
              d="M14.994140625,8.0000024C14.994141625,4.1340088999999995,11.860135625,1,7.994143025,1C4.128149725,0.9999978581429,0.994140625,4.1340046,0.994140625,7.9999981C0.9941384831429,11.865992,4.128145425,14.999999,7.994138725,15C11.860132625,15.000001,14.994139625,11.865995,14.994140625,8.0000024ZM13.994140625,8.0000019C13.994139625,11.31371,11.307846625,14.000001,7.994139225,14C4.680430425,13.999999,1.9941395549999998,11.313707,1.994140625,7.9999986C1.994141625,4.68629,4.680434225,1.9999989299999998,7.994142525,2C11.307850625,2.000001,13.994141625,4.6862938,13.994140625,8.0000019ZM5.569089925,6.4311018C5.569089925,5.0934591,6.656447425,4.0061014,7.994090125,4.0061014C9.331732725,4.0061014,10.419090225,5.0934591,10.419090225,6.4311018C10.419090225,7.4986944,9.599689525,8.3328867,8.772361725,8.669607599999999C8.609449425000001,8.7373128,8.494138725,8.8982763,8.494138725,9.0924988L8.494138725,9.9999981L7.494138725,9.9999981L7.494138725,9.0924988C7.494138725,8.484125599999999,7.862346625,7.9633546,8.391895325,7.7448111L8.394450225,7.7437649C8.974601725,7.5080776,9.419090225,6.9688492,9.419090225,6.4311018C9.419090225,5.6457438,8.779447525,5.0061016,7.994090125,5.0061016C7.208732125,5.0061016,6.569089925,5.6457438,6.569089925,6.4311018L5.569089925,6.4311018ZM7.394041025,11.599998C7.394041025,11.268627,7.662670125,10.9999981,7.994040925,10.9999981C8.325412225,10.9999981,8.594040825,11.268627,8.594040825,11.599998C8.594040825,11.931369,8.325412225,12.199998,7.994040925,12.199998C7.662670125,12.199998,7.394041025,11.931369,7.394041025,11.599998Z"
              fillRule="evenodd"
              fill="currentColor"
            />
          </svg>
        </TooltipPrimitive.Trigger>
        <TooltipPrimitive.Portal>
          <TooltipPrimitive.Positioner side="top" sideOffset={6} className="z-[70]">
            {/* max-w 要放得下文案里最长的一行：换行位置由文案自己的 \n 决定
                (whitespace-pre-line)，宽度不够就会在作者指定的断句之外再折一次。 */}
            <TooltipPrimitive.Popup className="max-w-[400px] whitespace-pre-line rounded-[6px] bg-[var(--mw-gray-1)] px-3 py-2 text-[13px] leading-5 text-[var(--mw-surface)] shadow-[var(--mw-account-dialog-shadow)]">
              {props.text}
            </TooltipPrimitive.Popup>
          </TooltipPrimitive.Positioner>
        </TooltipPrimitive.Portal>
      </TooltipPrimitive.Root>
    </TooltipPrimitive.Provider>
  );
}
