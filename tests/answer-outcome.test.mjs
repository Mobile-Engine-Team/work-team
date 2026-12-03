import assert from 'node:assert/strict';
import test from 'node:test';
import {build} from 'esbuild';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';

test('Work failure shows the server reason as escaped text without hiding partial answers', async () => {
  const result=await build({entryPoints:['packages/ui-workspace-shell/views/workbench/answer-outcome.tsx'],bundle:true,platform:'node',format:'esm',write:false,jsx:'automatic'});
  const {AnswerOutcome}=await import('data:text/javascript;base64,'+Buffer.from(result.outputFiles[0].contents).toString('base64'));
  const props={failed:true,hasBody:false,notice:'生成失败',detail:'执行超时 <script>bad()</script>',retryLabel:'重新回答',onRetry(){},retryDisabled:false};
  const render=p=>renderToStaticMarkup(createElement(AnswerOutcome,p,createElement('span',null,'可保留的正文')));
  const failure=render(props);
  assert.match(failure,/执行超时 &lt;script&gt;bad\(\)&lt;\/script&gt;/);
  assert.match(failure,/role="alert"/);
  assert.doesNotMatch(failure,/<script>|可保留的正文/);
  assert.match(render({...props,hasBody:true}),/可保留的正文/);
  const completed=render({...props,failed:false,hasBody:true});
  assert.match(completed,/可保留的正文/);
  assert.doesNotMatch(completed,/生成失败|执行超时/);
});
