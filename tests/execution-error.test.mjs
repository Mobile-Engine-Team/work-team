import test from 'node:test';
import assert from 'node:assert/strict';
import {executionErrorMessage} from '../packages/ui-workspace-shell/views/team/execution-error.ts';

test('余额与缺失完成事件显示明确的可操作提示，保留未知错误',()=>{
  assert.match(executionErrorMessage('Insufficient Balance (request_id: diagnostic)'),/模型服务余额不足/);
  assert.match(executionErrorMessage('insufficient_quota'),/补充额度/);
  assert.match(executionErrorMessage('Mobile Coder stream ended without a completed session step'),/重新启用本机执行端/);
  assert.equal(executionErrorMessage('unknown provider error'),'unknown provider error');
});
