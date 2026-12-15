import { DevicePanel } from "../../team/device-preferences";

/**
 * 模型与供应商 — work 侧在设置弹窗里；资源这里直接铺开团队工作区的
 * 模型目录（供应商 + 模型），数据与设置「模型」同源。
 */
export function LibraryModelsPage() {
  return (
    <div className="lib-page">
      <header className="lib-page-header">
        <div className="lib-page-tabs">
          <button type="button" aria-current="page">
            模型与供应商
          </button>
        </div>
      </header>
      <div className="lib-page-body">
        <div className="lib-panel">
          <div className="res-page-intro"><h2>为工作选择合适的模型</h2><p>统一管理供应商连接与可用模型，配置会同步到工作区设置。添加供应商后，即可添加模型并控制启用状态。</p></div>
          <DevicePanel tab="模型" />
        </div>
      </div>
    </div>
  );
}
