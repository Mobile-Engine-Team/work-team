/** @jsxImportSource react */
import { useState, type DragEvent } from "react";
import { ChevronDown } from "lucide-react";

import { t } from "@/i18n";

export type QueuedMessageItem = {
  id: string;
  label: string;
};

export type QueuedMessagesPanelProps = {
  items: QueuedMessageItem[];
  onIntervene: (id: string) => Promise<void>;
  onEdit: (id: string) => void;
  onRemove: (id: string) => void;
  onMove: (sourceId: string, targetId: string) => void;
};

const ACTION_BUTTON_CLASS =
  "flex size-4 shrink-0 items-center justify-center text-[var(--mw-gray-3)] transition-colors hover:text-[var(--mw-gray-1)] disabled:cursor-wait disabled:opacity-40";

/** MasterGo 370:47713 / 370:47751 — rotated two-row dotted drag handle. */
function QueueDragIcon({ first }: { first: boolean }) {
  if (first) {
    return (
      <svg viewBox="0 0 16.458078 16.458078" aria-hidden="true" className="size-full fill-current">
        <g transform="rotate(90 8.229039 8.229039)">
          <path d="M2.8287353515625,10.28676993C2.8287353515625,10.78385495,3.2317019415625,11.18682115,3.7287865315625,11.18682115C4.2258710515625,11.18682115,4.6288377515625,10.78385495,4.6288377515625,10.28676993C4.6288377515625,9.78968534,4.2258710515625,9.38671875,3.7287865315625,9.38671875C3.2317019415625,9.38671875,2.8287353515625,9.78968534,2.8287353515625,10.28676993ZM7.3289909515625,10.28676993C7.3289909515625,10.78385495,7.7319579515625,11.18682115,8.2290425515625,11.18682115C8.726127151562501,11.18682115,9.1290936515625,10.78385495,9.1290936515625,10.28676993C9.1290936515625,9.78968534,8.726127151562501,9.38671875,8.2290425515625,9.38671875C7.7319579515625,9.38671875,7.3289909515625,9.78968534,7.3289909515625,10.28676993ZM11.8292465515625,10.28676993C11.8292465515625,10.78385495,12.2322130515625,11.18682115,12.7292985515625,11.18682115C13.2263833515625,11.18682115,13.6293493515625,10.78385495,13.6293493515625,10.28676993C13.6293493515625,9.78968534,13.2263833515625,9.38671875,12.7292985515625,9.38671875C12.2322130515625,9.38671875,11.8292465515625,9.78968534,11.8292465515625,10.28676993Z" />
          <path d="M2.8287353515625,6.171535555C2.8287353515625,6.668620575,3.2317019415625,7.071586775,3.7287865315625,7.071586775C4.2258710515625,7.071586775,4.6288377515625,6.668620575,4.6288377515625,6.171535555C4.6288377515625,5.674450965,4.2258710515625,5.271484375,3.7287865315625,5.271484375C3.2317019415625,5.271484375,2.8287353515625,5.674450965,2.8287353515625,6.171535555ZM7.3289909515625,6.171535555C7.3289909515625,6.668620575,7.7319579515625,7.071586775,8.2290425515625,7.071586775C8.726127151562501,7.071586775,9.1290936515625,6.668620575,9.1290936515625,6.171535555C9.1290936515625,5.674450965,8.726127151562501,5.271484375,8.2290425515625,5.271484375C7.7319579515625,5.271484375,7.3289909515625,5.674450965,7.3289909515625,6.171535555ZM11.8292465515625,6.171535555C11.8292465515625,6.668620575,12.2322130515625,7.071586775,12.7292985515625,7.071586775C13.2263833515625,7.071586775,13.6293493515625,6.668620575,13.6293493515625,6.171535555C13.6293493515625,5.674450965,13.2263833515625,5.271484375,12.7292985515625,5.271484375C12.2322130515625,5.271484375,11.8292465515625,5.674450965,11.8292465515625,6.171535555Z" />
        </g>
      </svg>
    );
  }

  return (
    <svg viewBox="0 0 16 16" aria-hidden="true" className="size-full fill-current">
      <g transform="rotate(90 8 8)">
        <path d="M2.75,10C2.75,10.4832497,3.14175081,10.875,3.625,10.875C4.1082491999999995,10.875,4.5,10.4832497,4.5,10C4.5,9.51675081,4.1082491999999995,9.125,3.625,9.125C3.14175081,9.125,2.75,9.51675081,2.75,10ZM7.125,10C7.125,10.4832497,7.5167508,10.875,8,10.875C8.4832497,10.875,8.875,10.4832497,8.875,10C8.875,9.51675081,8.4832497,9.125,8,9.125C7.5167508,9.125,7.125,9.51675081,7.125,10ZM11.5,10C11.5,10.4832497,11.8917503,10.875,12.375,10.875C12.85825,10.875,13.25,10.4832497,13.25,10C13.25,9.51675081,12.85825,9.125,12.375,9.125C11.8917503,9.125,11.5,9.51675081,11.5,10Z" />
        <path d="M2.75,6C2.75,6.4832497,3.14175081,6.875,3.625,6.875C4.1082491999999995,6.875,4.5,6.4832497,4.5,6C4.5,5.51675081,4.1082491999999995,5.125,3.625,5.125C3.14175081,5.125,2.75,5.51675081,2.75,6ZM7.125,6C7.125,6.4832497,7.5167508,6.875,8,6.875C8.4832497,6.875,8.875,6.4832497,8.875,6C8.875,5.51675081,8.4832497,5.125,8,5.125C7.5167508,5.125,7.125,5.51675081,7.125,6ZM11.5,6C11.5,6.4832497,11.8917503,6.875,12.375,6.875C12.85825,6.875,13.25,6.4832497,13.25,6C13.25,5.51675081,12.85825,5.125,12.375,5.125C11.8917503,5.125,11.5,5.51675081,11.5,6Z" />
      </g>
    </svg>
  );
}

/** MasterGo 370:47828 — user silhouette with an intervention loop. */
function HumanInterventionIcon({ pending }: { pending: boolean }) {
  return (
    <svg
      viewBox="0 0 16 16"
      aria-hidden="true"
      className={`size-4 fill-current ${pending ? "animate-pulse" : ""}`}
    >
      <path d="M5.8779197,7.2360802C4.5394397,7.2360802,3.45416,6.1551204,3.45416,4.821680300000001C3.45416,3.4882402,4.5394397,2.40728015,5.878159800000001,2.40728015C7.21664,2.40728015,8.301679100000001,3.4882400000000002,8.301679100000001,4.821680300000001C8.301679100000001,6.1551204,7.21664,7.2360802,5.8779197,7.2360802ZM5.8779197,6.2703204C6.6811996,6.2703204,7.3323193,5.621840499999999,7.3323193,4.821680499999999C7.3323193,4.021520600000001,6.6811996,3.3730404,5.8779197,3.3730404C5.0748796,3.3730404,4.4237599,4.021520600000001,4.4237599,4.821680499999999C4.4237599,5.621840499999999,5.0748799,6.2703204,5.878159800000001,6.2703204L5.8779197,6.2703204ZM5.8779197,12.06488C3.7361599,12.06488,2,11.5320807,2,10.1753607C2,8.8186402,3.7361599,7.7189603,5.8779197,7.7189603C8.019679499999999,7.7189603,9.7560797,8.8186402,9.7560797,10.1753607C9.7560797,11.5320807,8.019679499999999,12.06488,5.8779197,12.06488ZM5.8779197,11.0991201C7.7909594,11.0991201,8.7867198,10.6695204,8.7867188,10.1753607C8.7867188,9.46736,7.5509596,8.684720500000001,5.8779192,8.684720500000001C4.2051194,8.684720500000001,2.96959966,9.467120600000001,2.96959966,10.1753607C2.96959966,10.6697607,3.9651194,11.0991201,5.8779197,11.0991201ZM4.8135202,13.62176C4.5745176999999995,13.499192,4.4826002,13.204366,4.609602199999999,12.96769C4.736604,12.731013,5.0330925,12.644609,5.2673597,12.776C6.0337873,13.187101,6.8902802,13.401513,7.7600002,13.400001C10.6759996,13.400001,13.04,11.0360003,13.04,8.1199999C13.04,5.6057599,11.2690392,3.4544001,8.8383193,2.95016015C8.5788054,2.8962031,8.4121342,2.64212656,8.4660015,2.38259405C8.5198693,2.12306135,8.7738881,1.956301995,9.033439600000001,2.010080157C11.9071989,2.60624015,14,5.1488001,14,8.1199999C14,11.5663996,11.206399,14.36,7.7600002,14.36C6.7318921,14.361453,5.7194867,14.107795,4.8135202,13.62176ZM11.4199991,9.2849603C11.3397045,9.5377245,11.0696526,9.6774831,10.8169289,9.5970645C10.5642042,9.5166459,10.4245777,9.2465253,10.5051193,8.993840200000001C10.5943985,8.714000200000001,10.6399994,8.4202404,10.6399994,8.1199999C10.6399994,7.0697598,10.0735998,6.1191201,9.1755195,5.6110399C8.950316,5.4779903999999995,8.8731008,5.1891243,9.0018806,4.961453000000001C9.130661,4.7337816,9.4180202,4.651134,9.6480789,4.7755997C10.8545885,5.4564579,11.600584,6.7346363,11.5999985,8.1199999C11.5999985,8.519360500000001,11.5387993,8.9112797,11.4199991,9.2849603Z" />
    </svg>
  );
}

/** MasterGo 370:47841 — queue item edit action. */
function QueueEditIcon() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true" className="size-4 fill-current opacity-90">
      <path d="M14.132145,4.9504852L10.8887663,1.7071068299999999L11.5958738,1L14.839252,4.2433786L14.132145,4.9504852ZM2.35900185,13.833391L5.9719634,13.110799L13.269566,5.8131971L10.0261869,2.5698181L2.72858489,9.8674202L2.0059926677,13.480382C1.964009009,13.690299,2.14908578,13.875374,2.35900185,13.833391ZM10.0261869,3.9840314L11.8553524,5.8131971L5.4789512,12.189597L3.1924949,12.646889L3.6497862000000003,10.3604326L10.0261869,3.9840314ZM14.999999,11L11,11L11,12L14.999999,12L14.999999,11ZM14.999999,13L8.5,13L8.5,14L14.999999,14L14.999999,13Z" />
    </svg>
  );
}

/** MasterGo 370:47843 — queue item delete action. */
function QueueDeleteIcon() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true" className="size-4 fill-current">
      <path d="M14,3L10.5,3L10.5,1.80000013C10.5,1.3581721500000001,10.1418276,1,9.6999998,1L6.3000002,1C5.8581722,1,5.499999799999999,1.35817304,5.499999799999999,1.80000073L5.5,3L2,3L2,4L3,4L3,14C3,14.552284,3.447715,15,4,15L12,15C12.552284,15,13,14.552285,13,14L13,4L14,4L14,3ZM9.5,3L6.5,3L6.5,2.0000007L9.499999500000001,2.0000004000000002L9.5,3ZM4,14L4,4L12,4L12,14L4,14ZM6,6L6,12L7,12L7,6L6,6ZM9,12L9,6L10,6L10,12L9,12Z" />
    </svg>
  );
}

/** High-fidelity FIFO queue shown above the composer while a task is running. */
export function QueuedMessagesPanel(props: QueuedMessagesPanelProps) {
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [interveningId, setInterveningId] = useState<string | null>(null);
  const [collapsed, setCollapsed] = useState(false);

  if (props.items.length === 0) return null;

  const handleDrop = (event: DragEvent<HTMLDivElement>, targetId: string) => {
    event.preventDefault();
    const sourceId = event.dataTransfer.getData("text/plain") || draggingId;
    setDraggingId(null);
    if (sourceId) props.onMove(sourceId, targetId);
  };

  const handleIntervene = async (id: string) => {
    if (interveningId) return;
    setInterveningId(id);
    try {
      await props.onIntervene(id);
    } finally {
      setInterveningId(null);
    }
  };

  return (
    <section className="overflow-hidden rounded-[8px] bg-[var(--mw-surface)] [font-family:var(--mw-font-family-cn)] shadow-[0_12px_20px_0_rgba(159, 179, 216, 0.4)] border border-[#BBE5FF] dark:shadow-[0_12px_28px_0_rgba(0,0,0,0.6)]">
      <button
        type="button"
        onClick={() => setCollapsed((prev) => !prev)}
        aria-expanded={!collapsed}
        title={collapsed ? t("composer.queue_expand") : t("composer.queue_collapse")}
        className="flex h-[54px] w-full items-center justify-between gap-3 px-4 text-left text-[14px] leading-[22px] text-[var(--mw-gray-3)] bg-[#F1F9FF] dark:bg-dls-hover/45 dark:bg-dls-surface-dark dark:text-dls-text"
      >
        <span className="flex min-w-0 items-center gap-2">
          <h2 className="shrink-0 font-normal">{t("composer.queue_panel_title")}</h2>
          {collapsed ? (
            <>
              <span className="size-1 shrink-0 rounded-full bg-[var(--mw-brand)]" aria-hidden="true" />
              <span className="min-w-0 truncate" title={props.items[0].label}>{props.items[0].label}</span>
            </>
          ) : null}
        </span>
        <span className="flex shrink-0 items-center gap-1.5">
          {t("composer.queue_count", { count: props.items.length })}
          <ChevronDown
            size={16}
            className={`transition-transform ${collapsed ? "" : "rotate-180"}`}
            aria-hidden="true"
          />
        </span>
      </button>
      {!collapsed ? (
        <>
          <div className="mx-4 h-px bg-[var(--mw-gray-9)]" />
          {/* 语义明示（产品决策：不做入队快照）：队列条目只存 draft，drain 发送时现读
              当时的模型/agent 配置（session-send-controller 与首发同路径）。 */}
          <p className="px-4 pt-1.5 text-[12px] leading-[18px] text-[var(--mw-gray-3)]">
            {t("composer.queue_send_time_config_hint")}
          </p>

          <div className="max-h-[176px] space-y-4 overflow-y-auto px-4 pb-[25px] pt-[15px]" role="list">
        {props.items.map((item, index) => {
          const pending = interveningId === item.id;
          return (
            <div
              key={item.id}
              role="listitem"
              draggable={!interveningId}
              onDragStart={(event) => {
                setDraggingId(item.id);
                event.dataTransfer.effectAllowed = "move";
                event.dataTransfer.setData("text/plain", item.id);
              }}
              onDragEnd={() => setDraggingId(null)}
              onDragOver={(event) => {
                event.preventDefault();
                event.dataTransfer.dropEffect = "move";
              }}
              onDrop={(event) => handleDrop(event, item.id)}
              className={`flex h-[22px] items-center gap-2 text-[14px] leading-[22px] text-[var(--mw-gray-1)] transition-opacity ${
                draggingId === item.id ? "opacity-40" : ""
              }`}
            >
              <span
                className={`flex shrink-0 cursor-grab items-center justify-center text-[var(--mw-queue-drag-handle)] active:cursor-grabbing ${
                  index === 0 ? "size-[16.458078px]" : "size-4"
                }`}
                aria-label={t("composer.queue_drag")}
              >
                <QueueDragIcon first={index === 0} />
              </span>
              <span className="min-w-0 flex-1 truncate" title={item.label}>{item.label}</span>
              <div className="flex w-[72px] shrink-0 items-center justify-between">
                <button
                  type="button"
                  className={ACTION_BUTTON_CLASS}
                  disabled={Boolean(interveningId)}
                  onClick={() => { void handleIntervene(item.id); }}
                  aria-label={t("composer.queue_intervene")}
                  title={t("composer.queue_intervene")}
                >
                  <HumanInterventionIcon pending={pending} />
                </button>
                <button
                  type="button"
                  className={ACTION_BUTTON_CLASS}
                  disabled={Boolean(interveningId)}
                  onClick={() => props.onEdit(item.id)}
                  aria-label={t("composer.queue_edit")}
                  title={t("composer.queue_edit")}
                >
                  <QueueEditIcon />
                </button>
                <button
                  type="button"
                  className={ACTION_BUTTON_CLASS}
                  disabled={Boolean(interveningId)}
                  onClick={() => props.onRemove(item.id)}
                  aria-label={t("composer.queue_remove")}
                  title={t("composer.queue_remove")}
                >
                  <QueueDeleteIcon />
                </button>
              </div>
            </div>
          );
        })}
          </div>
        </>
      ) : null}
    </section>
  );
}
