/** @jsxImportSource react */
import { ShieldCheck } from "lucide-react";

import { t } from "../../../../i18n";

/**
 * MasterGo 7:4274 / 7:4206 — green pill + DID hover card under the account name.
 *
 * DropdownMenuContent ships a `dark` class, and this app’s `dark:` variant
 * matches `.dark *`. Do not put `dark:` utilities on this card — they would
 * fire in light mode and swap the design shadow / fills.
 */
export function TrustedDigitalTwinBadge({ did }: { did: string }) {
  return (
    <div className="group/did relative z-50 inline-flex max-w-full">
      <span
        className="inline-flex h-6 max-w-full items-center gap-1 rounded-[20px] bg-[var(--mw-success-normal)] px-2 py-0.5"
        aria-label={t("sidebar.trusted_digital_twin")}
      >
        <ShieldCheck className="size-4 shrink-0 text-white" strokeWidth={2} aria-hidden />
        <span className="truncate text-[12px] leading-5 font-normal text-white">
          {t("sidebar.trusted_digital_twin")}
        </span>
      </span>
      <div
        role="tooltip"
        className="pointer-events-none invisible absolute top-full left-0 z-50 pt-2 group-hover/did:pointer-events-auto group-hover/did:visible"
      >
        <div className="flex w-[248px] flex-col gap-3 rounded-[8px] bg-white p-3 font-[var(--mw-font-family-cn)] shadow-[var(--mw-shadow-15)]">
          <p className="text-[14px] leading-[22px] font-medium text-[var(--mw-gray-1)]">
            {t("sidebar.trusted_digital_twin_did_title")}
          </p>
          <div className="rounded-[4px] bg-[var(--mw-gray-10)] p-2">
            <p className="break-all text-[12px] leading-5 font-normal text-[var(--mw-gray-2)]">
              {did}
            </p>
          </div>
          <div className="flex flex-col gap-1 rounded-[4px] bg-[var(--mw-success-normal-bg)] p-2">
            <div className="flex items-center gap-1">
              <ShieldCheck
                className="size-4 shrink-0 text-[var(--mw-success-normal)]"
                strokeWidth={2}
                aria-hidden
              />
              <span className="text-[12px] leading-5 font-medium text-[var(--mw-gray-1)]">
                {t("sidebar.trusted_digital_twin_verified")}
              </span>
            </div>
            <p className="text-[12px] leading-5 font-normal text-[var(--mw-gray-2)]">
              {t("sidebar.trusted_digital_twin_verified_detail")}
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
