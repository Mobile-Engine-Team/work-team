import React, { useState, useRef, useLayoutEffect, useEffect, useCallback } from 'react';

import { ChevronDown } from 'lucide-react';

import { cn } from '@/lib/utils';

/** 展开时使用的“极大”行数 clamp：保留 -webkit-box 的文本块排版（否则子元素 float 失效），
 *  数值足够大即等效不裁剪（与原实现的 66666 一致）。 */
const UNLIMITED_LINES = 66666;

export type ExpandableTextProps = {
  /** 文本内容。 */
  text?: string;
  /** 收起状态最多显示的行数。 */
  collapsedLines?: number;
  /** 展开按钮文案。 */
  expandLabel?: string;
  /** 收起按钮文案。 */
  collapseLabel?: string;
  /** 外层容器样式（默认 flex）。 */
  containerClassName?: string;
  /** 文本容器样式。 */
  textClassName?: string;
  /** 展开/收起按钮样式。 */
  buttonClassName?: string;
};

const ExpandableText = ({
  text = '',
  collapsedLines = 3,
  expandLabel = '查看全部',
  collapseLabel = '收起',
  containerClassName = '',
  textClassName = '',
  buttonClassName = '',
}: ExpandableTextProps) => {
  const innerRef = useRef<HTMLDivElement>(null);          // 文本容器引用
  const spacerRef = useRef<HTMLDivElement>(null);         // 浮动撑高元素引用（测量时随按钮一起隐藏）
  const buttonRef = useRef<HTMLDivElement>(null);         // 展开/收起按钮引用
  const isExpandedRef = useRef(false);                    // 供 resize 回调读取最新展开状态
  const [isExpanded, setIsExpanded] = useState(false);   // 是否展开
  const [isOverflow, setIsOverflow] = useState(false);   // 是否溢出（需要显示按钮）
  const [buttonHeight, setButtonHeight] = useState(22);  // 按钮实际高度，供撑高元素计算

  // 同步最新展开状态。必须在下方溢出检测布局效果之前更新（useLayoutEffect 按声明顺序执行）
  useLayoutEffect(() => {
    isExpandedRef.current = isExpanded;
  });

  // 检测文本是否溢出：收起状态被 clamp 裁剪时 scrollHeight > clientHeight。
  // 展开态也参与检测：临时按收起行数测量，文本在收起行数内放得下时表示“无需再收起”，隐藏按钮。
  // 测量时必须临时隐藏浮动的按钮/撑高元素：它们位于最后一行右侧，会把 scrollHeight
  // 抬高几像素，导致文本刚好放得下时按钮“自己挡住自己”而永不隐藏。
  const checkOverflow = useCallback(() => {
    const el = innerRef.current;
    if (!el) return;
    let overflowing = false;
    const btn = buttonRef.current;
    const spacer = spacerRef.current;
    const isExpanded = isExpandedRef.current;
    try {
      if (btn) btn.style.display = 'none';
      if (spacer) spacer.style.display = 'none';
      if (isExpanded) el.style.setProperty('-webkit-line-clamp', String(collapsedLines));
      overflowing = el.scrollHeight > el.clientHeight;
    } finally {
      if (btn) btn.style.display = '';
      if (spacer) spacer.style.display = '';
      if (isExpanded) el.style.setProperty('-webkit-line-clamp', String(UNLIMITED_LINES));
    }
    setIsOverflow(overflowing);
  }, [collapsedLines]);

  // 测量按钮实际高度（隐藏时 offsetHeight 为 0，跳过以保留上次值）
  const measureButton = useCallback(() => {
    const btn = buttonRef.current;
    if (btn?.offsetHeight) setButtonHeight(btn.offsetHeight - 2);
  }, []);

  // 初始渲染后及展开/溢出状态切换后重新检测并测量按钮实际高度
  useLayoutEffect(() => {
    checkOverflow();
    measureButton();
  }, [isExpanded, isOverflow, checkOverflow, measureButton]);

  // 监听窗口大小变化，实时检测溢出状态与按钮高度
  useEffect(() => {
    const onResize = () => {
      checkOverflow();
      measureButton();
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [checkOverflow, measureButton]);

  // 切换展开/收起
  const handleToggle = () => {
    setIsExpanded((prev) => !prev);
  };

  return (
    <div className={cn('flex', containerClassName)}>
      <div
        ref={innerRef}
        className={cn(
          'relative overflow-hidden wrap-break-word text-ellipsis leading-[1.5] [display:-webkit-box] [-webkit-box-orient:vertical]',
          textClassName,
        )}
        style={{ WebkitLineClamp: isExpanded ? UNLIMITED_LINES : collapsedLines }}
      >
        {/* 浮动撑高元素，高度 = 容器高度 - 按钮实际高度，使按钮定位在最后一行右侧 */}
        <div
          ref={spacerRef}
          className={cn('float-right clear-both', isOverflow ? 'block' : 'hidden')}
          style={{ height: `calc(100% - ${buttonHeight}px)` }}
        />
        {/* 展开/收起按钮 */}
        <div
          ref={buttonRef}
          className={cn(
            'float-right clear-both ml-[7px] items-center gap-0.5 cursor-pointer text-[14px] text-[var(--staff-market-brand)] transition-colors duration-150 hover:text-[color-mix(in_srgb,var(--staff-market-brand),black_15%)]',
            isOverflow ? 'inline-flex' : 'hidden',
            buttonClassName,
          )}
          onClick={handleToggle}
          role="button"
          tabIndex={0}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') handleToggle();
          }}
        >
          {isExpanded ? collapseLabel : expandLabel}
          <ChevronDown className={cn('size-3.5 transition-transform', isExpanded && 'rotate-180')} />
        </div>
        {text}
      </div>
    </div>
  );
};

export default ExpandableText;