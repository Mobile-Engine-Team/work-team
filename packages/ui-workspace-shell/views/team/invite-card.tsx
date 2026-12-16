import {TriangleAlert, Users, X} from 'lucide-react';
import type {ReactNode} from 'react';

export function InviteCard({names, mode, pending, blocked, onCancel, onNew, onConfirm, children}: {
  names: string; mode: 'create'|'upgrade'|'invite'; pending: boolean; blocked?: boolean;
  onCancel: () => void; onNew: () => void; onConfirm: () => void; children?: ReactNode;
}) {
  const create = mode === 'create', upgrade = mode === 'upgrade';
  const title = create ? '确认创建群聊' : upgrade ? '升级为协作群' : '邀请加入协作群';
  return <div role="dialog" aria-label={title} className="v4-privacy-card" onKeyDown={e=>{if(e.key==='Escape'&&!pending)onCancel()}}>
    <header><strong><Users size={15}/>{title}</strong><button type="button" aria-label="关闭邀请确认" disabled={pending} onClick={onCancel}><X size={15}/></button></header>
    {!create && <div className="v4-privacy-alert-box"><TriangleAlert size={15}/><strong>新拉入群的成员，可看到本对话的全部历史消息</strong></div>}
    <p>即将邀请 <strong>{names}</strong> {create ? '一起创建群聊。' : upgrade ? '加入当前对话并原地升级为协作群：' : '加入当前群聊：'}</p>
    {!create && <ul>
      {upgrade && <li>确认后原对话直接升级为群聊（不产生重复会话），并自动附带<strong>前文背景摘要</strong>，方便新成员马上接上讨论；</li>}
      <li>若前序对话包含不便公开的内容，可点击下方「另开新群」开启全新群聊。</li>
    </ul>}
    {children}
    <div className="v4-privacy-actions">
      <button type="button" disabled={pending} onClick={onCancel}>取消</button>
      {!create && <button type="button" disabled={pending} onClick={onNew}>另开新群</button>}
      <button type="button" disabled={pending || blocked} onClick={create ? onNew : onConfirm}>{create ? '确认创建' : upgrade ? '确认升级' : '确认邀请'}</button>
    </div>
  </div>;
}
