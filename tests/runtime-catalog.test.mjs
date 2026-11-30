import test from 'node:test';
import assert from 'node:assert/strict';
import {RUNTIME_PROFILE_PROTOCOL_FAMILIES, RUNTIME_PROFILE_RUNTIME_TYPES} from '../desktop/renderer/vendor/multica-core/types/agent.ts';
import {providerDisplayName} from '../desktop/renderer/vendor/multica-core/runtimes/display.ts';

test('运行时选择复用 Multica 完整协议族，不用自造文本运行时替代', () => {
  assert.ok(RUNTIME_PROFILE_PROTOCOL_FAMILIES.length >= 29);
  assert.deepEqual(RUNTIME_PROFILE_RUNTIME_TYPES,[...RUNTIME_PROFILE_PROTOCOL_FAMILIES,'omp']);
  assert.equal(new Set(RUNTIME_PROFILE_RUNTIME_TYPES).size,RUNTIME_PROFILE_RUNTIME_TYPES.length);
  for (const runtime of ['mc','codex','claude','cursor','copilot','opencode','qwen','qoder','dsh','kiro','kimi','mcode','devin']) assert.ok(RUNTIME_PROFILE_RUNTIME_TYPES.includes(runtime),runtime);
  assert.ok(!RUNTIME_PROFILE_RUNTIME_TYPES.some(runtime=>/demo|mock|text/i.test(runtime)));
  assert.equal(providerDisplayName('mc'),'Mobile Coder');
  assert.equal(providerDisplayName('qwen'),'Qwen Code');
  assert.equal(providerDisplayName('dsh'),'DeepSeek Harness');
});
