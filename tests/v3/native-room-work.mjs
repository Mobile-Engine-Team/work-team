import assert from 'node:assert/strict';
import {configureOnlineWork} from './windows-online.mjs';
const btn=(scope,name)=>scope.getByRole('button',{name,exact:true});

export async function verifyNativeRoomWork(page,stamp){
  await page.getByRole('combobox',{name:'工作区'}).click();await btn(page,'新建演示工作区').click();
  await page.getByRole('heading',{name:'移动端弱网上传',exact:true}).waitFor();
  await configureOnlineWork(page);
  await page.getByRole('region',{name:'最近会话'}).getByRole('button',{name:/弱网上传交付协作/}).click();
  await btn(page,'会话设置').click();const settings=page.getByRole('dialog',{name:'会话设置',exact:true});
  const acknowledgement=page.waitForResponse(r=>new URL(r.url()).searchParams.get('path')?.endsWith('/work')&&r.request().method()==='POST');
  await btn(settings,'带入我的 Work 助手').click();const response=await acknowledgement;
  assert.ok(response.ok(),'bring personal Work HTTP '+response.status());assert.equal((await response.json()).ok,true);
  await settings.locator('.room-member-list').getByText(/的 Work 助手/).waitFor();
  await btn(settings,'关闭会话设置').click();await page.reload();await btn(page,'会话设置').click();
  await settings.locator('.room-member-list').getByText(/的 Work 助手/).waitFor();
  assert.equal(await btn(settings,'带入我的 Work 助手').count(),0);
  await btn(settings,'关闭会话设置').click();
  const input=page.getByRole('textbox',{name:'会话消息',exact:true});
  const fact='ROOM_CONTEXT_'+stamp;
  await input.fill('本会话验收事实：'+fact);await btn(page,'发送消息').click();
  await page.locator('.room-history').getByText('本会话验收事实：'+fact,{exact:true}).waitFor();
  const receipt='HOSTED_WORK_'+stamp;await input.fill('@Work 请执行 workteam session messages 读取当前会话，找到上一条普通成员消息中的 ROOM_CONTEXT_ 开头验收事实；只回复该事实和回执 '+receipt+'。不要猜测事实。');
  await btn(page,'发送消息').click();await page.locator('.room-agent-reply .team-prose').filter({hasText:receipt}).waitFor({timeout:180000});
  await page.locator('.room-agent-reply .team-prose').filter({hasText:fact}).waitFor();
  console.log('PASS 显式带入个人 Work 使用实际 POST、成员名单刷新仍在、无重复加入按钮；真实 MC 经 CLI 读取群聊历史事实并返回回执');
}
