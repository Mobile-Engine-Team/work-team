/** @jsxImportSource react */
import { useState } from "react";
import { ChevronDown, ChevronUp } from "lucide-react";

import { useLocal } from "@/react-app/kernel/local-provider";
import {
  DEFAULT_FEATURED_SCENE_ORDER,
  featuredSceneLabel,
} from "@/react-app/domains/experts/featured-scenes";
import { MwButton } from "../kit";

export function SceneOrderDialog(props: { open: boolean; onClose: () => void }) {
  const local = useLocal();
  const [order, setOrder] = useState<string[]>(() => {
    const stored = local.prefs.homeSceneOrder;
    return stored.length > 0 ? stored : DEFAULT_FEATURED_SCENE_ORDER;
  });

  if (!props.open) return null;

  const move = (index: number, delta: -1 | 1) => {
    const next = [...order];
    const target = index + delta;
    if (target < 0 || target >= next.length) return;
    const tmp = next[index];
    next[index] = next[target];
    next[target] = tmp;
    setOrder(next);
  };

  const save = () => {
    local.setPrefs((previous) => ({ ...previous, homeSceneOrder: order }));
    props.onClose();
  };

  return (
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center bg-black/30 p-4"
      role="dialog"
      aria-modal="true"
      aria-label="首页场景排序"
    >
      <div className="w-full max-w-[420px] rounded-[10px] bg-[var(--mw-surface)] p-5 shadow-lg">
        <h2 className="text-[18px] font-semibold text-[var(--mw-gray-1)]">首页场景排序</h2>
        <p className="mt-1 text-[13px] text-[var(--mw-gray-3)]">调整专家首页推荐场景的展示顺序。</p>
        <ul className="mt-4 flex flex-col gap-2">
          {order.map((id, index) => (
            <li
              key={id}
              className="flex items-center justify-between rounded-[8px] border border-[var(--mw-gray-6)] px-3 py-2"
            >
              <span className="text-[14px] text-[var(--mw-gray-1)]">
                {featuredSceneLabel(id)}
              </span>
              <div className="flex gap-1">
                <button
                  type="button"
                  aria-label="上移"
                  disabled={index === 0}
                  onClick={() => move(index, -1)}
                  className="flex size-8 items-center justify-center rounded-md text-[var(--mw-gray-3)] hover:bg-[var(--mw-hover)] disabled:opacity-40"
                >
                  <ChevronUp className="size-4" />
                </button>
                <button
                  type="button"
                  aria-label="下移"
                  disabled={index === order.length - 1}
                  onClick={() => move(index, 1)}
                  className="flex size-8 items-center justify-center rounded-md text-[var(--mw-gray-3)] hover:bg-[var(--mw-hover)] disabled:opacity-40"
                >
                  <ChevronDown className="size-4" />
                </button>
              </div>
            </li>
          ))}
        </ul>
        <div className="mt-5 flex justify-end gap-2">
          <MwButton variant="secondary" size="sm" onClick={props.onClose}>
            取消
          </MwButton>
          <MwButton variant="primary" size="sm" onClick={save}>
            保存
          </MwButton>
        </div>
      </div>
    </div>
  );
}
