import { DevicePanel } from "../../team/device-preferences";

/**
 * 模型与供应商 — work 侧在设置弹窗里；能力库这里直接铺开团队工作区的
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
          <DevicePanel tab="模型" />
        </div>
      </div>
    </div>
  );
}
