import { randomUUID } from 'node:crypto';
import {
    resolveBrowserInteraction,
} from '@openwork/types/inner-browser-display';

// 渲染层输入确认的默认等待上限，单位毫秒。
const CONTROL_TIMEOUT_MS = 10000;

/** 为展示与控制流程创建带稳定错误码的异常。
 * @param code 供调用方识别的稳定错误码。
 * @param message 面向调用方的结果或错误说明。
 */
export function browserDisplayError(code, message) {
    return Object.assign(new Error(message), { code: `inner_browser_${code}` });
}

/** 会话的展示、连接策略和人工接管只在这里保存，renderer 消费完整快照。 */
export class BrowserDisplayState {
    // 当前会话浏览器实例的唯一标识，隔离同一 windowId 关闭重建后的旧请求。
    instanceId = randomUUID();
    // 完整展示快照的递增版本，供输入确认与过期操作校验使用。
    revision = 0;
    /** 当前输入控制阶段；人工接管期间不会因连接数量变化而自动退出。
     * @type {import('@openwork/types/inner-browser-display').BrowserControlPhase}
     */
    phase = 'idle';
    // 最近一次完成人工接管进入或退出握手的标识；尚未完成迁移时为 null。
    transitionId = null;
    // 外部连接 id -> 交互策略；合并后派生输入拦截和接管按钮状态。
    connections = new Map();
    // 内部工具持有的控制令牌；不计入外部连接数量，但参与自动化状态推导。
    internalControls = new Set();
    // 尚未释放的在途命令令牌，独占截图前据此判断是否存在其他操作。
    commands = new Set();
    // 外壳已确认应用的最高输入版本；-1 表示尚未确认或已作废。
    ackRevision = -1;
    // 等待输入确认的记录集合，每项包含目标 revision 和完成、失败回调。
    ackWaiters = new Set();
    // 是否已经释放；置为 true 后禁止新控制操作，并停止发布状态。
    disposed = false;
    // 是否存在独占内部操作；为 true 时拒绝其他命令与人工接管迁移。
    exclusiveControl = false;
    // 状态迁移串行队列的尾部；单次失败会被吸收，以便后续迁移继续执行。
    operation = Promise.resolve();

    /** 为一个会话创建控制状态，状态变更统一交给注入的发布回调。
     * @param windowId 所属会话的浏览器标识。
     * @param publish 展示状态变化后接收新快照的通知回调。
     */
    constructor(windowId, publish) {
        // 所属会话标识，每份对外快照均携带它以路由到对应界面。
        this.windowId = windowId;
        // 完整状态快照的发布回调，由上层同步给浏览器外壳与主窗口。
        this.publish = publish;
    }
    /** 判断控制器是否已经关闭，调用方据此停止延迟到达的展示操作。
     * 无入参。
     */
    isClosed() {
        return this.disposed;
    }
    /** 判断请求是否属于当前控制器实例，隔离同会话重建前的请求。
     * @param instanceId 调用方持有的浏览器实例标识。
     */
    matchesInstance(instanceId) {
        return instanceId === this.instanceId;
    }
    /** 应用外壳输入确认，并返回是否已确认当前状态版本。
     * @param instanceId 外壳确认的浏览器实例标识。
     * @param revision 外壳已应用的输入状态版本。
     */
    confirmInput(instanceId, revision) {
        this.ack(instanceId, revision);
        return this.ackRevision >= this.revision;
    }
    /** 等待调用时的当前版本，不要求上层先读取内部版本字段。
     * 无入参。
     */
    waitForCurrentAck() {
        return this.waitForAck(this.revision);
    }
    /** 从当前连接策略派生完整展示快照，不暴露内部集合。
     * 无入参。
     */
    getState() {
        const policies = [...this.connections.values()];
        return {
            // 所属会话标识，与实例标识共同定位状态来源。
            windowId: this.windowId,
            // 本次浏览器实例标识，避免重建后的 ACK 串用。
            instanceId: this.instanceId,
            // 此快照对应的输入状态版本。
            revision: this.revision,
            // 当前控制阶段，具体交互规则由下方策略合并结果派生。
            controlPhase: this.phase,
            // 已登记外部连接数，不包含内部工具令牌。
            connectionCount: this.connections.size,
            ...resolveBrowserInteraction(policies, this.connections.size > 0, this.phase),
            // 最近一次接管迁移完成标识，供界面识别完成事件。
            transitionId: this.transitionId,
        };
    }
    /** 递增版本并发布同一份完整快照，关闭后只返回快照。
     * 无入参。
     */
    changed() {
        this.revision += 1;
        const state = this.getState();
        if (!this.disposed) this.publish(state);
        return state;
    }
    /** 根据控制持有者刷新闲置或自动化阶段，保留人工接管阶段。
     * 无入参。
     */
    refreshPhase() {
        if (this.phase !== 'manual' && this.phase !== 'requesting-manual') {
            this.phase = this.connections.size || this.internalControls.size ? 'automation' : 'idle';
        }
    }
    /** 串行执行状态迁移，前一次失败不会阻断后续任务。
     * @param action 轮到本次迁移时执行的无参异步动作。
     */
    exclusive(action) {
        // 只串行化状态迁移；外部通知由 publish 回调接收，不在这里反向启动新的迁移。
        const result = this.operation.then(() => {
            if (this.disposed) throw browserDisplayError('closed', '浏览器已关闭。');
            return action();
        });
        this.operation = result.catch(() => {});
        return result;
    }
    /** 拒绝基于旧快照发起的展示操作。
     * @param revision 调用方持有的状态版本，用于拒绝过期操作。
     */
    checkRevision(revision) {
        if (revision !== this.revision) throw browserDisplayError('state_stale', '浏览器状态已变化，请重新操作。');
    }
    /** 串行登记连接策略，并发布由全部连接共同决定的交互状态。
     * @param id 要登记或释放的自动化连接标识。
     * @param policy 连接声明的人工接管与自动化交互策略。
     */
    registerConnection(id, policy) {
        return this.exclusive(() => {
            this.connections.set(id, policy);
            this.refreshPhase();
            return this.changed();
        });
    }
    /** 移除指定连接并刷新控制状态，重复释放不重复发布。
     * @param id 要登记或释放的自动化连接标识。
     */
    unregisterConnection(id) {
        if (!this.connections.delete(id) || this.disposed) return;
        this.refreshPhase();
        this.changed();
    }
    /** 接收同实例的输入确认，唤醒不高于已确认版本的等待者。
     * @param instanceId 浏览器实例标识，用于隔离关闭后重新创建的同名会话。
     * @param revision 调用方持有的状态版本，用于拒绝过期操作。
     */
    ack(instanceId, revision) {
        if (instanceId !== this.instanceId || !Number.isSafeInteger(revision) || revision > this.revision) {
            throw browserDisplayError('invalid_ack', '无效的浏览器输入状态确认。');
        }
        this.ackRevision = Math.max(this.ackRevision, revision);
        for (const waiter of [...this.ackWaiters]) {
            if (waiter.revision <= this.ackRevision) waiter.resolve();
        }
    }
    /** 视图迁移后作废旧输入确认，并发布需要重新确认的版本。
     * 无入参。
     */
    resetInput() {
        this.ackRevision = -1;
        this.changed();
    }
    /** 等待渲染层确认指定输入版本，关闭或超时均明确失败。
     * @param revision 调用方持有的状态版本，用于拒绝过期操作。
     */
    waitForAck(revision) {
        if (this.disposed) return Promise.reject(browserDisplayError('closed', '浏览器已关闭。'));
        if (this.ackRevision >= revision) return Promise.resolve();
        return this.wait(this.ackWaiters, { revision }, 'input_not_ready', '浏览器输入状态尚未就绪。');
    }
    /** 登记带超时的等待者，成功、失败及关闭都通过同一出口清理。
     * @returns {Promise<void>}
     * @param collection 登记当前等待者并在完成时移除它的集合。
     * @param values 登记到等待者上的目标状态或版本信息。
     * @param code 供调用方识别的稳定错误码。
     * @param message 面向调用方的结果或错误说明。
     * @param timeoutMs 等待完成的最长时间，单位毫秒。
     */
    wait(collection, values, code, message, timeoutMs = CONTROL_TIMEOUT_MS) {
        return new Promise((resolve, reject) => {
            /** 先删除等待者再完成 Promise，避免后续确认或关闭重复处理。
             * @param error 本次失败的原始异常或错误说明。
             */
            const finish = error => {
                clearTimeout(timer);
                collection.delete(waiter);
                if (error) reject(error);
                else resolve();
            };
            const waiter = {
                // 调用方提供的匹配条件；输入确认等待使用其中的 revision。
                ...values,
                // 正常完成时释放定时器并移除本记录。
                resolve: () => finish(),
                // 超时、销毁或上层取消时用同一清理路径拒绝等待。
                reject: error => finish(error)
            };
            const timer = setTimeout(() => finish(browserDisplayError(code, message)), timeoutMs);
            collection.add(waiter);
        });
    }
    /** 登记一个在途命令，并返回仅释放该命令的幂等回调。
     * @param _method 正在开始的 CDP 方法名，当前计数逻辑不区分方法。
     */
    beginCommand(_method) {
        if (this.disposed) throw browserDisplayError('closed', '浏览器已关闭。');
        if (this.exclusiveControl) throw browserDisplayError('control_busy', '浏览器正在截图，请稍后操作。');
        const token = Symbol('browser-command');
        this.commands.add(token);
        return () => {
            this.commands.delete(token);
        };
    }
    /** 获取内部操作控制权，输入确认完成后才允许执行页面命令。
     * 参数对象：exclusive 指定是否等待并独占其他自动化操作，默认为 false。
     */
    async acquireInternalControl({ exclusive = false } = {}) {
        if (exclusive && (this.phase === 'requesting-manual' || this.commands.size)) {
            throw browserDisplayError('control_busy', '浏览器正在执行操作，请稍后截图。');
        }
        const id = Symbol('internal-control');
        const finish = this.beginCommand('internal');
        this.exclusiveControl = exclusive;
        this.internalControls.add(id);
        this.refreshPhase();
        const state = this.changed();
        /** 正常完成和握手失败都释放控制令牌，集合删除保证重复调用无副作用。
         * 无入参。
         */
        const release = () => {
            finish();
            if (exclusive) this.exclusiveControl = false;
            if (!this.internalControls.delete(id) || this.disposed) return;
            this.refreshPhase();
            this.changed();
        };
        try {
            await this.waitForAck(state.revision);
            return release;
        }
        catch (error) {
            release();
            throw error;
        }
    }
    /** 串行进入人工接管，准备或确认失败时恢复连接所决定的控制阶段。
     * @param onReady 人工接管迁移就绪前执行的布局恢复回调。
     */
    beginManual(onReady) {
        return this.exclusive(async () => {
            if (this.exclusiveControl) throw browserDisplayError('control_busy', '浏览器正在截图，请稍后接管。');
            if (this.phase === 'manual') return this.getState();
            if (!this.getState().takeoverButtonVisible) throw browserDisplayError('takeover_unavailable', '当前没有人工接管请求。');
            this.phase = 'requesting-manual';
            this.changed();
            try {
                await onReady();
                this.phase = 'manual';
                const state = this.changed();
                await this.waitForAck(state.revision);
                this.transitionId = randomUUID();
                return this.changed();
            }
            catch (error) {
                this.phase = 'idle';
                this.refreshPhase();
                this.changed();
                throw error;
            }
        });
    }
    /** 串行结束人工接管，在输入确认完成后发布新的迁移标识。
     * 无入参。
     */
    endManual() {
        return this.exclusive(async () => {
            if (this.exclusiveControl) throw browserDisplayError('control_busy', '浏览器正在截图，请稍后结束接管。');
            if (this.phase !== 'manual') return this.getState();
            this.phase = 'idle';
            this.refreshPhase();
            const state = this.changed();
            await this.waitForAck(state.revision);
            this.transitionId = randomUUID();
            return this.changed();
        });
    }
    /** 关闭控制器、清理连接并拒绝全部尚未完成的输入等待。
     * 无入参。
     */
    dispose() {
        this.disposed = true;
        this.connections.clear();
        this.internalControls.clear();
        const error = browserDisplayError('closed', '浏览器已关闭。');
        for (const waiter of [...this.ackWaiters]) waiter.reject(error);
    }
}
