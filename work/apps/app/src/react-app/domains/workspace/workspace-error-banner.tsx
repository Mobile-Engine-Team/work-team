/** @jsxImportSource react */
import type { MobileWorkError } from "../shared/errors/mobilework-error";
import { MobileWorkErrorDisplay } from "../shared/errors/mobilework-error-display";
import { errorBannerClass } from "./modal-styles";

export function WorkspaceErrorBanner({
  error,
  className,
}: {
  error: MobileWorkError;
  className?: string;
}) {
  return (
    <div className={className ? `${errorBannerClass} ${className}` : errorBannerClass}>
      <MobileWorkErrorDisplay error={error} variant="standard" />
    </div>
  );
}
