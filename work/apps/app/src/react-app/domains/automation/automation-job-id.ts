/** 自动任务存储主键的本地时间戳；实际工作目录由服务端分配。 */
function fmtAutomationStamp(now: Date): string {
    const p = (n: number) => String(n).padStart(2, "0");
    return `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}-${p(now.getHours())}-${p(now.getMinutes())}-${p(now.getSeconds())}`;
}
/** 新建任务 id：automation-<创建时刻>；同一秒撞 id 时依次追加 -2/-3… 保证唯一（id 是存储主键）。 */
export function buildAutomationJobId(existingIds: ReadonlySet<string>): string {
    const base = `automation-${fmtAutomationStamp(new Date())}`;
    let id = base;
    for (let n = 2; existingIds.has(id) && n <= 999; n++)
        id = `${base}-${n}`;
    return id;
}
/**
 * 解析一次新建提交的任务 id：编辑用原 id；新建时首次提交生成一次并缓存，
 * 之后的重试/重复提交复用同一 id（服务端按 id upsert，不会多出一条）。
 *
 * 背景：此前每次提交都按「当前列表」重新生成 id——第二次提交若在第一次写盘之后
 * 读到列表，就会生成 `-2` 新 id，同一个任务被存成两条（防连点/重试缺失导致）。
 */
export function resolveAutomationJobId(input: {
    existingId?: string;
    cachedId?: string | null;
    existingIds: ReadonlySet<string>;
}): string {
    if (input.existingId) return input.existingId;
    if (input.cachedId) return input.cachedId;
    return buildAutomationJobId(input.existingIds);
}
