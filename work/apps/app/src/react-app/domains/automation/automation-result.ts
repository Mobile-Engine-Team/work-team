import { automationReceiptSchema, type AutomationReceipt } from "@openwork/types/automation-creation";
export type { AutomationReceipt } from "@openwork/types/automation-creation";
export function parseAutomationReceipt(output: unknown): AutomationReceipt | null {
    try {
        const value: unknown = typeof output === "string" ? JSON.parse(output) : output;
        if (!value || typeof value !== "object" || Reflect.get(value, "ok") !== true)
            return null;
        const result = automationReceiptSchema.safeParse(Reflect.get(value, "result"));
        return result.success ? result.data : null;
    }
    catch {
        return null;
    }
}
