import { GlobalBus } from "@mobile-coder/engine/bus/global";
import { Config } from "@mobile-coder/engine/config/config";
import { Provider } from "@mobile-coder/engine/provider/provider";

// ConfigWatch 已负责全局文件与项目配置的失效；Provider 是独立缓存，须随配置失效。
// 同一 preload 装配到主进程和会话 Worker，不释放实例，也不触碰在途请求。
GlobalBus.on("event", event => {
  if (event.payload.type === Config.UpdatedEvent.type) {
    Provider.invalidateAll();
    void Provider.publishChanged({ reason: "refreshed" });
  }
});
