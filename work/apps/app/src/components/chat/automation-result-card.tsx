import { useNavigate } from "react-router-dom";
import { CalendarDays } from "lucide-react";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/sonner";
import { t } from "@/i18n";
import { useAuth } from "@/react-app/domains/auth/auth-provider";
import { listAutomationJobs } from "@/react-app/domains/auth/mobilework-client";
import { runJobNow } from "@/react-app/domains/automation/automation-runner";
import type { AutomationReceipt } from "@/react-app/domains/automation/automation-result";

type ReceiptJob = AutomationReceipt["jobs"][number];

const pad2 = (value: number) => String(value).padStart(2, "0");

/** 任务卡片内的下次执行时刻:2026/10/16 09:00:00(设计稿 ③ 卡片副行口径)。 */
function formatClock(ts: number): string {
    const date = new Date(ts);
    return `${date.getFullYear()}/${pad2(date.getMonth() + 1)}/${pad2(date.getDate())} ${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}`;
}

/** 与自动化页 handleRunNow 同款反馈;receipt 只带摘要,执行前补拉完整任务。 */
function useRunReceiptJob() {
    const { account } = useAuth();
    return (job: ReceiptJob) => {
        if (!account) {
            toast.error(t("automation.chat.sign_in"));
            return;
        }
        toast.info(t("automation.run_triggered", { name: job.name }));
        void (async () => {
            const jobs = await listAutomationJobs(account.id);
            const full = jobs.find(item => item.id === job.id);
            if (!full) {
                toast.error(t("automation.task_deleted"));
                return;
            }
            await runJobNow(account.id, full);
        })().catch(error => {
            console.error(error);
            toast.error(t("automation.run_failed", { name: job.name }));
        });
    };
}

function ReceiptCard({ job }: { job: ReceiptJob }) {
    const navigate = useNavigate();
    const onRunNow = useRunReceiptJob();
    const buttonClass = "h-[26px] rounded-[4px] border-[var(--mw-gray-6)] bg-white px-4 py-0 text-xs text-[var(--mw-gray-2)]";
    return (
        <div className="space-y-3">
            <section className="flex items-center gap-4 rounded-lg bg-[var(--mw-gray-9)] p-3">
                <span className="flex size-6 shrink-0 items-center justify-center rounded-[4px] bg-[var(--mw-brand)]">
                    <CalendarDays className="size-4 text-white" />
                </span>
                <div className="min-w-0 flex-1">
                    <p className="truncate text-base font-medium leading-6 text-[var(--mw-gray-1)]">{job.name}</p>
                    <p className="text-sm leading-[22px] text-[var(--mw-gray-3)]">
                        {typeof job.nextRun === "number" ? formatClock(job.nextRun) : "—"}
                    </p>
                </div>
                <Button
                    type="button"
                    variant="outline"
                    className={buttonClass}
                    onClick={() => navigate("/automation?job=" + encodeURIComponent(job.id))}
                >
                    {t("automation.chat.open")}
                </Button>
                <Button type="button" variant="outline" className={buttonClass} onClick={() => onRunNow(job)}>
                    {t("automation.chat.run_now")}
                </Button>
            </section>
            <p className="line-clamp-2 break-words text-sm leading-[22px] text-[var(--mw-gray-2)]">{job.prompt}</p>
        </div>
    );
}

const WEEKDAY_KEYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"] as const;

function formatDay(ts: number): string {
    const date = new Date(ts);
    return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}(${t(`automation.weekday_${WEEKDAY_KEYS[date.getDay()]}`)})`;
}

function ReceiptTable({ jobs }: { jobs: ReceiptJob[] }) {
    return (
        <div className="overflow-hidden rounded-lg">
            <table className="w-full border-collapse text-sm">
                <thead>
                    <tr className="bg-[var(--mw-gray-10)] text-left text-[var(--mw-gray-1)]">
                        <th className="w-[14%] border border-[var(--mw-gray-7)] px-6 py-3.5 font-medium">{t("automation.receipt.col_task")}</th>
                        <th className="w-[28%] border border-[var(--mw-gray-7)] px-6 py-3.5 font-medium">{t("automation.receipt.col_schedule")}</th>
                        <th className="w-[58%] border border-[var(--mw-gray-7)] px-6 py-3.5 font-medium">{t("automation.receipt.col_next")}</th>
                    </tr>
                </thead>
                <tbody>
                    {jobs.map(job => (
                        <tr key={job.id} className="text-[var(--mw-gray-2)]">
                            <td className="border border-[var(--mw-gray-7)] px-6 py-3.5">{job.name}</td>
                            <td className="border border-[var(--mw-gray-7)] px-6 py-3.5">{job.schedule}</td>
                            <td className="border border-[var(--mw-gray-7)] px-6 py-3.5">
                                {typeof job.nextRun === "number" ? (
                                    <span className="flex items-center gap-1">
                                        <span className="size-1.5 shrink-0 rounded-full bg-[var(--mw-success-normal)]" />
                                        {formatDay(job.nextRun)}
                                    </span>
                                ) : "—"}
                            </td>
                        </tr>
                    ))}
                </tbody>
            </table>
        </div>
    );
}

export function AutomationResultCard({ receipt }: {
    receipt: AutomationReceipt;
}) {
    return (
        <div className="my-3 space-y-3">
            {receipt.jobs.length > 1 ? <ReceiptTable jobs={receipt.jobs} /> : null}
            {receipt.jobs.map(job => <ReceiptCard key={job.id} job={job} />)}
            {receipt.explanation ? (
                <p className="text-sm leading-[22px] text-[var(--mw-gray-3)]">
                    {t("automation.chat.explanation_prefix")}{receipt.explanation}
                </p>
            ) : null}
        </div>
    );
}
