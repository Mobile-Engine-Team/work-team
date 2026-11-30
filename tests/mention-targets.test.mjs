import test from "node:test";
import assert from "node:assert/strict";
import {mentionTargets} from "../packages/ui-workspace-shell/views/workbench/mention-targets.ts";

const member={kind:"member",id:"member",label:"person@example.test",aliases:["杨陈皓"]};
const agent={kind:"agent",id:"agent",label:"交付 Work 助手"};
const squad={kind:"squad",id:"squad",label:"移动端交付小队"};
const directory=[member,agent,squad];
test("草稿中的成员、含空格智能体、小队分别路由并去重",()=>{
  assert.deepEqual(mentionTargets("@交付 Work 助手 请核对 @移动端交付小队，协作。 @杨陈皓 @person@example.test",directory),[agent,squad,member]);
});
test("Work、邮件和普通正文不会误创建伙伴会话",()=>{
  assert.deepEqual(mentionTargets("@Work 联系 me@example.test",directory),[]);
  assert.deepEqual(mentionTargets("普通草稿",directory),[]);
});
test("删除或修改提及后不沿用旧目标，过期名称拒绝发送",()=>{
  assert.deepEqual(mentionTargets("请核对",directory),[]);
  assert.throws(()=>mentionTargets("@交付 Work 助手新版 请核对",directory),/伙伴菜单/);
});
test("跨类型同名须消除歧义，成员可通过账号精确选择",()=>{
  assert.throws(()=>mentionTargets("@杨陈皓 请核对",[...directory,{kind:"agent",id:"other",label:"杨陈皓"}]),/多个伙伴/);
  assert.deepEqual(mentionTargets("@person@example.test 请核对",[...directory,{kind:"agent",id:"other",label:"杨陈皓"}]),[member]);
});
