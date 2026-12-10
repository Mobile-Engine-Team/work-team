import { downloadAssetInstallPackage } from "../shared/assets-api";
import {
  engineInstallPresetZipPackage,
  engineInstallSkillZipPackage,
} from "../auth/mobilework-client";

export const assetPackageBridge = {
  downloadAssetInstallPackage,
  engineInstallPresetZipPackage,
  engineInstallSkillZipPackage,
};
