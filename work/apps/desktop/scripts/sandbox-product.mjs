import { normalizeEnvName } from './desktop-env-file.cjs';

// 公众版与政企版沙箱分端口。本分支只交付公众版：生产 34261，UAT 34262。
export function sandboxProduct(buildEnv) {
  const env = normalizeEnvName(buildEnv);
  const uat = env === 'uat';
  return {
    buildEnv: env,
    port: uat ? 34262 : 34261,
    marker: uat ? 'MOBILE_WORKUAT_PUB_PROC' : 'MOBILE_WORK_PUB_PROC',
    windows: uat ? 'MobileWorkUatSandPub' : 'MobileWorkSandPub',
    driver: uat ? 'MobileWorkUatSandPubMF' : 'MobileWorkSandPubMF',
    linux: uat ? 'MobileWorkUatSandPub' : 'MobileWorkSandPub',
    windowsSource: uat ? 'win-mobileworkpublicuat-sandbox' : 'win-mobileworkpublic-sandbox',
  };
}
