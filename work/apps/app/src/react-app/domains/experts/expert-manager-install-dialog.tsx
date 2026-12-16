/** @jsxImportSource react */
import { Check, Circle, LoaderCircle, TriangleAlert } from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Progress } from "@/components/ui/progress";
import { cn } from "@/lib/utils";
import { t } from "@/i18n";
import {
  formatMobileWorkErrorTitle,
  resolveMobileWorkExtensionError,
  type MobileWorkError,
} from "../shared/errors/mobilework-error";

import type { ExpertManagerPreparationStage } from "./expert-manager-preparation";

export type ExpertManagerDialogStage = "confirm" | ExpertManagerPreparationStage | "error";

const INSTALL_STEPS: Array<{ id: ExpertManagerPreparationStage; labelKey: string }> = [
  { id: "checking", labelKey: "experts.manager_install.step_checking" },
  { id: "copying", labelKey: "experts.manager_install.step_copying" },
  { id: "registering", labelKey: "experts.manager_install.step_registering" },
  { id: "complete", labelKey: "experts.manager_install.step_complete" },
];

export function expertManagerProgressValue(
  stage: ExpertManagerDialogStage,
  errorStage?: ExpertManagerPreparationStage,
): number {
  const effective = stage === "error" ? errorStage : stage;
  const index = INSTALL_STEPS.findIndex((step) => step.id === effective);
  return index < 0 ? 0 : (index + 1) * 25;
}

function isRunning(stage: ExpertManagerDialogStage): boolean {
  return stage !== "confirm" && stage !== "complete" && stage !== "error";
}

export function ExpertManagerInstallDialog({
  open,
  stage,
  presentation,
  errorStage,
  onInstall,
  onRetry,
  onOpenMarket,
  onClose,
  showMarketAction = true,
}: {
  open: boolean;
  stage: ExpertManagerDialogStage;
  presentation?: MobileWorkError;
  errorStage?: ExpertManagerPreparationStage;
  onInstall: () => void;
  onRetry: () => void;
  onOpenMarket: () => void;
  onClose: () => void;
  showMarketAction?: boolean;
}) {
  const running = isRunning(stage);
  const activeStage = stage === "error" ? errorStage : stage;
  const errorPresentation = presentation ?? resolveMobileWorkExtensionError("expertManagerFailed");
  const title = stage === "confirm"
    ? t("experts.manager_install.title_confirm")
    : stage === "error"
      ? formatMobileWorkErrorTitle(errorPresentation)
      : stage === "complete"
        ? t("experts.manager_install.title_complete")
        : t("experts.manager_install.title_installing");
  const description = stage === "confirm"
    ? t("experts.manager_install.desc_confirm")
    : stage === "error"
      ? errorPresentation.description
      : stage === "complete"
        ? t("experts.manager_install.desc_complete")
        : t("experts.manager_install.desc_installing");

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen && !running) onClose();
      }}
    >
      <DialogContent showCloseButton={!running} className="max-w-[460px]">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription className={stage === "error" ? "text-red-600" : undefined}>
            {description}
          </DialogDescription>
        </DialogHeader>

        {stage !== "confirm" ? (
          <div className="space-y-4">
            <Progress value={expertManagerProgressValue(stage, errorStage)} aria-label={t("experts.manager_install.progress_aria")} />
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              {INSTALL_STEPS.map((step, index) => {
                const activeIndex = INSTALL_STEPS.findIndex((item) => item.id === activeStage);
                const complete = stage === "complete" || index < activeIndex;
                const active = index === activeIndex;
                const failed = stage === "error" && active;
                const Icon = complete ? Check : failed ? TriangleAlert : active && running ? LoaderCircle : Circle;
                return (
                  <div
                    key={step.id}
                    className={cn(
                      "flex items-center gap-1.5 text-[12px] text-muted-foreground",
                      (complete || active) && "text-foreground",
                      failed && "text-red-600",
                    )}
                  >
                    <Icon className={cn("size-3.5 shrink-0", active && running && "animate-spin")} />
                    <span>{t(step.labelKey)}</span>
                  </div>
                );
              })}
            </div>
          </div>
        ) : null}

        {stage === "confirm" ? (
          <DialogFooter>
            <Button variant="outline" onClick={onClose}>{t("common.cancel")}</Button>
            <Button onClick={onInstall}>{t("experts.manager_install.action_install")}</Button>
          </DialogFooter>
        ) : stage === "error" ? (
          <DialogFooter>
            {showMarketAction ? <Button variant="outline" onClick={onOpenMarket}>{t("experts.manager_install.action_market")}</Button> : null}
            <Button onClick={onRetry}>{t("experts.manager_install.action_retry")}</Button>
          </DialogFooter>
        ) : stage === "complete" ? (
          <DialogFooter>
            <Button onClick={onClose}>{t("experts.manager_install.action_done")}</Button>
          </DialogFooter>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
