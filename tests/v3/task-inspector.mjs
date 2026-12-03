import {captureTaskControls} from "./layout-geometry.mjs";
import { resolve } from "node:path";
import assert from "node:assert/strict";
import {readFile} from 'node:fs/promises';
import {waitSideAnswer,nativeDownload} from './windows-online.mjs';

export async function verifyTaskInspector(page,output,{nativeApp}={}) {
  const button = (scope,name) => scope.getByRole("button",{name,exact:true});
  const inspector = page.locator(".v3-issue-inspector");
  const due = button(inspector,"详情截止日期");
  const originalDue = await due.innerText();
  assert.match(originalDue,/^\d{4}-\d{2}-\d{2}$/);
  assert.equal(await inspector.getByRole("combobox",{name:"负责人"}).innerText().then(t=>t.includes("团队成员")),false);
  const calendar = page.locator(".v3-date-calendar");
  const enter = async (label,value) => {
    const input=calendar.getByRole("textbox",{name:"输入"+label});
    await input.fill(value);
    await input.press("Enter");
  };
  await due.click();
  await enter("详情截止日期","2097-02-29");
  await calendar.getByText("请输入有效日期 YYYY-MM-DD").waitFor();
  await page.keyboard.press("Escape");
  await calendar.waitFor({state:"hidden"});
  assert.equal(await due.innerText(),originalDue);
  await due.click();
  await enter("详情截止日期","2096-02-29");
  await due.filter({hasText:"2096-02-29"}).waitFor();
  await page.reload();
  await due.filter({hasText:"2096-02-29"}).waitFor();
  await button(inspector,"更多属性").click();
  const tags=inspector.getByRole("textbox",{name:"详情任务标签"});
  const originalTags=await tags.inputValue();
  await tags.fill("仅取消的标签");await tags.press("Escape");assert.equal(await tags.inputValue(),originalTags);
  await tags.fill("交付检查，现场记录");await tags.press("Enter");
  await page.waitForFunction(()=>document.querySelector('[aria-label="详情任务标签"]')?.value.includes(", "));
  await page.reload();await button(inspector,"更多属性").click();
  assert.deepEqual((await tags.inputValue()).split(", ").sort(),["交付检查","现场记录"].sort());
  await tags.fill(originalTags);await tags.press("Enter");
  await button(inspector,"详情开始日期").click();
  await enter("详情开始日期","2096-03-01");
  await calendar.getByText("截止日期不能早于开始日期").waitFor();
  await page.keyboard.press("Escape");
  await button(inspector,"收起属性").click();
  await due.click();
  await button(calendar,"下个月").click();
  await button(calendar,"上个月").click();
  await button(calendar,"2096-02-28").click();
  await due.filter({hasText:"2096-02-28"}).waitFor();
  await due.click();
  await button(calendar,"清除日期").click();
  await due.filter({hasText:"未设置"}).waitFor();
  await page.reload();
  await due.filter({hasText:"未设置"}).waitFor();
  await due.click();
  await enter("详情截止日期",originalDue);
  await due.filter({hasText:originalDue}).waitFor();
  assert.deepEqual(await inspector.locator(".v3-issue-fields>details>summary").allInnerTexts(),["唤醒与提醒","执行日志"]);
  const log = inspector.locator(".v3-inspector-log");
  assert.equal(await log.getAttribute("open"),null);
  await log.locator("summary").click();
  await inspector.getByRole("region",{name:"执行记录"}).waitFor();
  await inspector.getByRole("region",{name:"任务产物与输入材料"}).waitFor();

  await log.locator("summary").click();
  const address = page.url();
  await button(inspector,"发起会话").click();
  const side = inspector.getByRole("dialog",{name:"临时 Work 会话"});
  await side.getByText("实现上传重试去重",{exact:true}).waitFor();
  const rail=page.locator("#v3-task-detail-rail");
  const box=await rail.boundingBox();
  assert.deepEqual([box.x,box.y,box.width,box.height],[1020,88,420,812]);
  await captureTaskControls(page,output,"side-chat");
  await page.screenshot({path:resolve(output,"demo-side-chat.png"),animations:"disabled"});
  const handle=rail.getByRole("separator",{name:"调整任务聊天宽度"});
  await handle.press("ArrowLeft");
  assert.equal((await rail.boundingBox()).width,432);
  assert.equal(page.url(),address,'调整侧栏宽度不能导航到其他任务');
  const prompt = side.getByRole("textbox");
  if(nativeApp){
    const interrupted=url=>new URL(url).searchParams.get('path')==='/api/workbench/side-work';
    await page.route(url=>interrupted(url.href),route=>route.fulfill({status:503,contentType:'application/json',body:'{"error":"临时问答验收中断"}'}));
    await prompt.fill('失败后保留的侧聊草稿');await button(side,'发送').click();
    await side.getByRole('alert').waitFor();assert.equal(await prompt.inputValue(),'失败后保留的侧聊草稿');
    assert.equal(await side.locator('article').count(),0,'失败请求不能当作模型回答');
    await page.unrouteAll({behavior:'wait'});
  }
  await prompt.fill("侧聊口令青松");
  if(nativeApp)await waitSideAnswer(page,()=>prompt.press('Enter'));
  else {await prompt.press("Enter");await side.locator("article").first().getByText(/【Mock】/).waitFor();}
  await prompt.fill("刚才的口令是什么");
  if(nativeApp)await waitSideAnswer(page,()=>prompt.press('Enter'));
  else await prompt.press("Enter");
  await side.locator("article").nth(1).locator("p").filter({hasText:"青松"}).first().waitFor();
  const workspace=side.getByRole("combobox",{name:"工作空间"});
  await workspace.selectOption({label:"移动端弱网上传"});
  await side.getByRole("combobox",{name:"执行权限"}).selectOption("full");
  assert.equal(await button(side,'提及协作者').count(),0,'临时问答只与 Work 对话');
  const file={name:"临时测试.txt",mimeType:"text/plain",buffer:Buffer.from("独立侧聊天蓝材料")};
  const upload=side.getByLabel("选择临时附件");
  await upload.setInputFiles(file);
  await button(side,"移除 "+file.name).click();
  assert.equal(await button(side,"发送").isDisabled(),true);
  await upload.setInputFiles(file);
  if(nativeApp)await waitSideAnswer(page,()=>button(side,'发送').click());
  else await button(side,"发送").click();
  const fileTurn=side.locator("article").nth(2);
  await fileTurn.locator('.v3-side-answer').filter({hasText:"天蓝材料"}).waitFor();
  if(nativeApp){const path=await nativeDownload(nativeApp,resolve(output,'sidechat-file.txt'),()=>button(fileTurn,file.name).click());assert.deepEqual(await readFile(path),file.buffer)}
  else {const downloadPromise=page.waitForEvent("download");await button(fileTurn,file.name).click();const stream=await(await downloadPromise).createReadStream();const chunks=[];for await(const chunk of stream)chunks.push(chunk);assert.deepEqual(Buffer.concat(chunks),file.buffer);}
  assert.equal(page.url(),address);
  await button(side,"关闭临时 Work").click();
  await button(inspector,"发起会话").click();
  assert.equal((await rail.boundingBox()).width,432);
  assert.equal(await side.locator("article").count(),0);
  assert.equal(await workspace.inputValue(),"");
  assert.equal(await side.getByRole("combobox",{name:"执行权限"}).inputValue(),"default");
  await handle.press("ArrowRight");
  await button(side,"关闭临时 Work").click();
  assert.equal(page.url(),address);
}

// Use a task assigned to a person (or unassigned), so this path never starts an agent.
export async function verifyPersonalReminder(page, instruction) {
  const button = (scope,name) => scope.getByRole("button",{name,exact:true});
  const section = page.locator(".v3-issue-fields>details").filter({
    has: page.locator("summary",{hasText:"唤醒与提醒"}),
  });
  const summary = section.locator(":scope>summary");
  const record = section.locator(".v3-wakeup").filter({hasText:instruction});
  const picker = page.getByRole("dialog",{name:"添加唤醒"});
  const future = new Date(Date.now()+864e5);
  const dateValue = new Date(future.getTime()-future.getTimezoneOffset()*60e3).toISOString().slice(0,16);
  await summary.click();
  await button(section,"添加唤醒").click();
  await picker.getByLabel("唤醒时间",{exact:true}).fill("2000-01-01T10:30");
  await picker.getByLabel("唤醒提醒内容",{exact:true}).fill(instruction);
  await button(picker,"保存").click();
  await picker.getByText("请选择将来的时间",{exact:true}).waitFor();
  assert.equal(await record.count(),0);
  await picker.getByLabel("唤醒时间",{exact:true}).fill(dateValue);
  await button(picker,"保存").click();
  await picker.waitFor({state:"hidden"});
  await record.waitFor();
  await page.reload();
  await summary.click();
  await record.waitFor();
  const menu = async (name) => {
    await button(record,`提醒操作：${instruction}`).click();
    await page.getByRole("menuitem",{name,exact:true}).click();
  };
  await menu("暂停提醒");
  await record.filter({hasText:"已暂停"}).waitFor();
  await page.reload();
  await summary.click();
  await record.filter({hasText:"已暂停"}).waitFor();
  await menu("恢复提醒");
  await record.filter({hasNotText:"已暂停"}).waitFor();
  await menu("删除提醒");
  const deletion = page.getByRole("dialog",{name:"删除提醒"});
  await button(deletion,"取消").click();
  await record.waitFor();
  await menu("删除提醒");
  await button(deletion,"确认删除").click();
  await deletion.waitFor({state:"hidden"});
  await record.waitFor({state:"hidden"});
  await page.reload();
  await summary.click();
  await section.getByRole("heading",{name:"唤醒 0",exact:true}).waitFor();
  assert.equal(await record.count(),0);
  await summary.click();
}
