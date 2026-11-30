import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { buildSync } from 'esbuild';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

await mkdir('.local', {recursive:true});
const directory = await mkdtemp(resolve('.local/markdown-unit-'));
async function component(path, name) {
  const built = buildSync({entryPoints:[path],bundle:true,write:false,format:'esm',platform:'node',packages:'external',jsx:'automatic'});
  const output = resolve(directory,name+'.mjs');
  await writeFile(output,built.outputFiles[0].text);
  return (await import(pathToFileURL(output).href))[name];
}
let TeamMarkdown, AnswerMarkdown, canPreviewAnswer, canPinAnswer;
try {
  TeamMarkdown = await component('packages/ui-workspace-shell/views/team/markdown.tsx', 'TeamMarkdown');
  AnswerMarkdown = await component('packages/ui-workspace-shell/views/workbench/answer-markdown.tsx', 'AnswerMarkdown');
  canPreviewAnswer = await component('packages/ui-workspace-shell/views/workbench/conversation-view-state.ts', 'canPreviewAnswer');
  canPinAnswer = await component('packages/ui-workspace-shell/views/workbench/conversation-view-state.ts', 'canPinAnswer');
} finally {
  await rm(directory, {recursive:true,force:true});
}
const render = (Component, content) => renderToStaticMarkup(React.createElement(Component,{content,images:false}));

test('主聊天和侧聊共享中文加粗、列表、表格、引用与代码块渲染', () => {
  const content = '**中文重点**，继续讨论\n\n- 一项\n- 二项\n\n| 标题 | 状态 |\n| --- | --- |\n| 任务 | 完成 |\n\n> 核对记录\n\n```js\nconst n = 1;\n```';
  const primary = render(TeamMarkdown,content);
  const secondary = render(AnswerMarkdown,content);
  assert.ok(secondary.includes(primary));
  for (const markup of ['<strong>中文重点</strong>','<ul>','<table>','<blockquote>','<pre>','language-js']) assert.ok(primary.includes(markup),markup);
});

test('消息链接可用，提及显示姓名；不执行 HTML，不加载模型远程图片或危险地址', () => {
  const output = render(AnswerMarkdown,'[文档](https://example.test/doc) [王明](mention://member/user-id) [危险](javascript:alert(1))\n\n![远程图](https://example.test/pixel.png)\n\n<script>alert(1)</script>');
  assert.match(output,/href="https:\/\/example.test\/doc"/);
  assert.match(output,/class="team-mention">王明<\/span>/);
  assert.doesNotMatch(output,/href="(?:mention:|javascript:)|<script|<img|pixel\.png/);
});

const boardMessage = (component = 'RecordList') => ({status:'running', result:{dynamic:{
  plan:{sections:[{id:'main'}]}, complete:false,
  datasets:{issues:{rows:[]}}, claims:{}, facts:{}, contents:{},
  sections:{main:{id:'main',sdk:'workbench-a2ui@1',dataRefs:['issues'],surface:{
    catalogId:'https://mobilework.local/catalog/answer/v1',
    components:[component === 'Prose' ? {id:'root',component:'Prose',text:'普通消息'} :
      {id:'root',component,rows:{'@path':'/collections/issues'},fields:['title','status']}],
  }}},
}}});

test('A2UI 已验证的流式数据面板即时预览，但完成前不能固定', () => {
  const message = boardMessage();
  assert.equal(canPreviewAnswer(message),true);
  assert.equal(canPinAnswer(message),false);
  message.status = 'completed';
  assert.equal(canPreviewAnswer(message),false,'incomplete attempts must not become the latest saved board');
  message.result.dynamic.complete = true;
  assert.equal(canPinAnswer(message),true);
  for (const status of ['failed','cancelled','interrupted','unavailable']) {
    message.status = status;
    assert.equal(canPreviewAnswer(message),false,status);
    assert.equal(canPinAnswer(message),false,status);
  }
});

test('普通 Markdown、Prose、无效绑定和业务操作不打开视图侧栏', () => {
  assert.equal(canPreviewAnswer({status:'completed',result:{markdown:'**普通消息**'}}),false);
  const prose = boardMessage('Prose');
  assert.equal(canPreviewAnswer(prose),false);
  const invalid = boardMessage();
  invalid.result.dynamic.sections.main.surface.components[0].rows = {'@path':'/collections/foreign'};
  assert.equal(canPreviewAnswer(invalid),false);
  const action = boardMessage();
  action.result.action = 'create_issue';
  assert.equal(canPreviewAnswer(action),false);
});
