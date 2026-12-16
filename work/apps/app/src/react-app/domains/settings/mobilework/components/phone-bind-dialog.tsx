/** @jsxImportSource react */
import { useState } from "react";

import { MwButton, MwInput } from "../kit";
import { writeBoundPhone } from "../lib/account-storage";

export function PhoneBindDialog(props: {
  open: boolean;
  currentPhone: string | null;
  onClose: () => void;
  onSaved: (phone: string | null) => void;
}) {
  const [phone, setPhone] = useState(props.currentPhone ?? "");
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);

  if (!props.open) return null;

  const save = () => {
    const trimmed = phone.trim();
    if (!trimmed) {
      setError("请输入手机号");
      return;
    }
    if (!/^\d{11}$/.test(trimmed)) {
      setError("请输入 11 位手机号");
      return;
    }
    if (!code.trim()) {
      setError("请输入验证码（演示环境可填 000000）");
      return;
    }
    writeBoundPhone(trimmed);
    props.onSaved(trimmed);
    props.onClose();
  };

  const clear = () => {
    writeBoundPhone(null);
    props.onSaved(null);
    props.onClose();
  };

  return (
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center bg-black/30 p-4"
      role="dialog"
      aria-modal="true"
      aria-label="绑定手机号"
    >
      <div className="w-full max-w-[400px] rounded-[10px] bg-[var(--mw-surface)] p-5 shadow-lg">
        <h2 className="text-[18px] font-semibold text-[var(--mw-gray-1)]">绑定手机号</h2>
        <p className="mt-1 text-[13px] text-[var(--mw-gray-3)]">
          用于登录验证与安全提醒。当前为本地账户绑定，后续将接入短信验证。
        </p>
        <div className="mt-4 flex flex-col gap-3">
          <MwInput aria-label="手机号" value={phone} onChange={setPhone} placeholder="11 位手机号" />
          <MwInput aria-label="验证码" value={code} onChange={setCode} placeholder="验证码" />
          {error ? <p className="text-[13px] text-[var(--mw-danger)]">{error}</p> : null}
        </div>
        <div className="mt-5 flex justify-end gap-2">
          {props.currentPhone ? (
            <MwButton variant="ghost" size="sm" onClick={clear}>
              解除绑定
            </MwButton>
          ) : null}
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
