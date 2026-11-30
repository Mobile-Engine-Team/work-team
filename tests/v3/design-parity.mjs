// Compare the live prototype with the real host, using disposable demo data.
import assert from "node:assert/strict";
import {readFile,writeFile,mkdir} from "node:fs/promises";
import {resolve} from "node:path";
import {randomUUID} from "node:crypto";
import {chromium} from "playwright";
import {captureDirectoryGeometry,captureManagementGeometry,captureProjectControls,captureTaskDetail,captureRoomSettings} from "./layout-geometry.mjs";

const runtime=resolve(process.env.WORKBENCH_RUNTIME||".local/parity-review");
const out=resolve(process.env.MW_V3_EVIDENCE||".local/parity-review/parity");
await mkdir(out,{recursive:true});
const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH});
const contexts=[];
const button=(page,name)=>page.getByRole("button",{name,exact:true});
const shot=(page,name)=>page.screenshot({path:resolve(out,name+".png"),animations:"disabled"});
const report={home:[],directory:[],scenes:[],differences:[]};
async function ready(page){await page.evaluate(async()=>{await document.fonts.ready;await Promise.all([...document.images].map(img=>img.decode().catch(()=>{})));await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));await Promise.all(document.getAnimations().filter(a=>a.effect?.getComputedTiming().iterations!==Infinity).map(a=>a.finished.catch(()=>{})))});}
async function geometry(page,selectors){await ready(page);return page.evaluate(selectors=>Object.fromEntries(Object.entries(selectors).map(([name,selector])=>{const el=document.querySelector(selector);if(!el)throw Error("Missing "+selector);const r=el.getBoundingClientRect(),s=getComputedStyle(el);return [name,{rect:[r.x,r.y,r.width,r.height],font:s.font,spacing:s.letterSpacing,autospace:s.textAutospace,color:s.color,background:s.backgroundColor}]})),selectors);}
const homeSelectors={title:".wb-home-title",titleText:".wb-home-title h1",brand:".wb-home-title img",subtitle:".wb-welcome>p",composer:".wb-home .wb-composer",textarea:".wb-home .wb-composer textarea",toolbar:".wb-home .wb-composer-actions",scope:".wb-home .wb-composer-scope",guides:".wb-home-guides",robot:".wb-home-robot"};
const referenceHomeSelectors={title:".co-welcome-title",titleText:".co-welcome-title h1",brand:".co-welcome-title img",subtitle:".co-welcome>p",composer:".creation-conversation .composer",textarea:".creation-conversation textarea",toolbar:".creation-conversation .composer-tools",scope:".creation-conversation .composer-footer",guides:".co-welcome-guides",robot:".composer-robot"};
const compare=(actual,expected,label,tolerance=1)=>{if(actual.some((value,i)=>Math.abs(value-expected[i])>tolerance)){report.differences.push({label,expected,actual});console.error("DIFF",label,JSON.stringify({expected,actual}));}};
const compareStyle=(actual,expected,label)=>{if(JSON.stringify(actual)!==JSON.stringify(expected)){report.differences.push({label,expected,actual});console.error("DIFF",label,JSON.stringify({expected,actual}));}};
try {
  const refContext=await browser.newContext({viewport:{width:1440,height:900}});contexts.push(refContext);
  const ref=await refContext.newPage();ref.setDefaultTimeout(15000);await ref.goto("http://127.0.0.1:8086/");
  await ref.getByRole("button",{name:/^切换团队/}).click();await ref.getByRole("button",{name:/^新建演示工作区/}).click();
  await ref.getByRole("heading",{name:"移动端弱网上传",exact:true}).waitFor();
  const productContext=await browser.newContext({viewport:{width:1440,height:900}});contexts.push(productContext);
  const page=await productContext.newPage();page.setDefaultTimeout(15000);page.on("pageerror",error=>console.error("PAGE",error.message));
  await page.goto((await readFile(resolve(runtime,"a/entry.private"),"utf8")).trim());
  if(await button(page,"账户菜单").isVisible()){await button(page,"账户菜单").click();await button(page,"退出账号").click();}
  const account="parity"+randomUUID().slice(0,8),password=randomUUID();
  await button(page,"没有账号？注册账号").click();await page.getByRole("textbox",{name:"账号",exact:true}).fill(account);
  for(const field of await page.locator("input[type=password]").all())await field.fill(password);
  await page.locator("form button").click();await page.getByRole("combobox",{name:"工作区",exact:true}).click();await button(page,"新建演示工作区").click();
  await page.getByRole("heading",{name:"移动端弱网上传",exact:true}).waitFor();
  await productContext.storageState({path:resolve(out,"session.private.json")});
  for(const p of [ref,page])await button(p,"新建").click();
  // Proactive suggestions depend on live task state; close them before layout comparison.
  for(const p of [ref,page]){const close=p.getByRole("button",{name:/关闭.*提醒|关闭建议/});if(await close.count())await close.first().click();}
  for(const [width,height] of [[1440,900],[820,900],[390,844]]){
    for(const p of [ref,page])await p.setViewportSize({width,height});
    const reference=await geometry(ref,referenceHomeSelectors),actual=await geometry(page,homeSelectors);
    report.home.push({width,height,reference,actual});await writeFile(resolve(out,"geometry.json"),JSON.stringify(report,null,2));
    await shot(ref,"reference-home-"+width);await shot(page,"product-home-"+width);
    for(const [name,value] of Object.entries(reference))compare(actual[name].rect,value.rect,"home "+width+" "+name);
    assert.equal(await page.locator(".wb-home").evaluate(el=>el.scrollWidth<=el.clientWidth+1),true);
    console.log("CHECK live home geometry at",width,height);
  }
  for(const p of [ref,page]){await p.setViewportSize({width:1440,height:900});const expand=p.getByRole("button",{name:/展开侧/});if(await expand.count())await expand.first().click();}
  await ref.locator("aside").first().getByRole("link",{name:/浏览全部视图/}).click();await button(page,"浏览全部视图").click();
  const refRows=ref.locator(".wb-view-directory>div"),rows=page.locator(".v3-view-rows>article");
  await refRows.first().waitFor();await rows.first().waitFor();
  assert.equal(await rows.count(),await refRows.count());
  for(let i=0;i<await refRows.count();i++)compare(Object.values(await rows.nth(i).boundingBox()),Object.values(await refRows.nth(i).boundingBox()),"view row "+i);
  for(const [p,name] of [[ref,"reference"],[page,"product"]]){
    await shot(p,name+"-views");await button(p,"新建视图").first().click();await p.getByRole("dialog",{name:"保存视图",exact:true}).waitFor();await ready(p);
    report.directory.push({name,rect:await p.getByRole("dialog",{name:"保存视图",exact:true}).boundingBox()});await shot(p,name+"-view-create");
  }
  compare(Object.values(report.directory[1].rect),Object.values(report.directory[0].rect),"save view dialog");
  await ref.keyboard.press("Escape");await page.keyboard.press("Escape");
  await button(page,"新建视图").first().click();let dialog=page.getByRole("dialog",{name:"保存视图",exact:true});
  await dialog.getByLabel("视图名称",{exact:true}).fill("全部任务");await button(dialog,"保存视图").click();await dialog.getByText("已存在同名视图").waitFor();
  const view="验收视图 "+randomUUID().slice(0,8);await dialog.getByLabel("视图名称",{exact:true}).fill(view);await button(dialog,"保存视图").click();await dialog.waitFor({state:"hidden"});
  await page.reload();await page.getByRole("heading",{name:view,exact:true}).waitFor();await button(page,"浏览全部视图").click();
  const openMenu=async name=>button(page,name+"视图操作").click();await openMenu(view);await page.getByRole("menuitem",{name:"编辑视图"}).click();dialog=page.getByRole("dialog",{name:"编辑视图",exact:true});
  await dialog.getByLabel("视图名称",{exact:true}).fill("取消的标题");await button(dialog,"取消").click();await button(page,view+"视图操作").waitFor();
  await openMenu(view);await page.getByRole("menuitem",{name:"编辑视图"}).click();await dialog.getByLabel("视图名称",{exact:true}).fill(view+"已更新");await button(dialog,"保存视图").click();await dialog.waitFor({state:"hidden"});
  await page.reload();await page.getByRole("heading",{name:view+"已更新",exact:true}).waitFor();await button(page,"浏览全部视图").click();await button(page,view+"已更新视图操作").waitFor();await openMenu(view+"已更新");await page.getByRole("menuitem",{name:"删除视图"}).click();
  dialog=page.getByRole("dialog",{name:"删除视图",exact:true});await button(dialog,"取消").click();await button(page,view+"已更新视图操作").waitFor();
  await openMenu(view+"已更新");await page.getByRole("menuitem",{name:"删除视图"}).click();await button(dialog,"删除").click();await dialog.waitFor({state:"hidden"});await page.reload();await page.getByRole("heading",{name:"全部视图",exact:true}).waitFor();assert.equal(await button(page,view+"已更新视图操作").count(),0);
  console.log("PASS saved view create, duplicate validation, cancel, rename, delete and reload persistence");
  const referenceOut=resolve(out,"reference"),productOut=resolve(out,"product");await mkdir(referenceOut,{recursive:true});await mkdir(productOut,{recursive:true});
  const open=async(p,name,isReference)=>isReference?ref.locator("aside").first().getByRole("link",{name,exact:true}).click():button(p.locator(".wb-sidebar"),name).click();
  for(const [section,label] of [["agents","智能体"],["squads","智能体小队"]]){
    await open(ref,label,true);await open(page,label,false);
    const expected=await captureDirectoryGeometry(ref,section,referenceOut,true),actual=await captureDirectoryGeometry(page,section,productOut);
    for(const name of Object.keys(expected))compare(actual[name],expected[name],section+" "+name);
    compareStyle(JSON.parse(await readFile(resolve(productOut,"palette-"+section+".json"),"utf8")),JSON.parse(await readFile(resolve(referenceOut,"palette-"+section+".json"),"utf8")),section+" colors");
    await shot(ref,"reference-"+section);await shot(page,"product-"+section);report.scenes.push(section);
  }
  await open(ref,"协作空间",true);await open(page,"协作空间",false);
  for(const [p,name] of [[ref,"reference"],[page,"product"]]){await p.getByRole("heading",{name:"协作空间",exact:true}).waitFor();await shot(p,name+"-space");await button(p,"编辑空间资料").click();await p.getByRole("dialog",{name:"团队设置",exact:true}).waitFor();await ready(p);}
  for(const section of ["team-settings","members"]){
    if(section==="members")for(const p of [ref,page])await p.getByRole("dialog",{name:"团队设置",exact:true}).getByRole("button",{name:/成员管理/}).click();
    const expected=await captureManagementGeometry(ref,section,referenceOut),actual=await captureManagementGeometry(page,section,productOut);
    for(const name of Object.keys(expected))for(let i=0;i<expected[name].length;i++)compare(actual[name][i],expected[name][i],section+" "+name+" "+i);
    await shot(ref,"reference-"+section);await shot(page,"product-"+section);report.scenes.push(section);
  }
  for(const p of [ref,page])await p.keyboard.press("Escape");
  await open(ref,"全部项目",true);await open(page,"全部项目",false);
  for(const [p,name] of [[ref,"reference"],[page,"product"]]){await p.getByRole("heading",{name:"移动端弱网上传",exact:true}).waitFor();await shot(p,name+"-catalog");await p.getByRole("heading",{name:"移动端弱网上传",exact:true}).click();await p.locator(".pd-project-body").waitFor();await shot(p,name+"-overview");}
  for(const [scene,label] of [["blueprint","施工蓝图"],["project-tasks","任务"]]){
    for(const [p,name] of [[ref,"reference"],[page,"product"]]){await p.getByRole("navigation",{name:"项目页面"}).getByRole(name==="reference"?"link":"button",{name:new RegExp(label)}).click();await p.locator(scene==="blueprint"?".project-node":".project-task-list>button").first().waitFor();await ready(p);await captureProjectControls(p,scene,name==="reference"?referenceOut:productOut);await shot(p,name+"-"+scene);}
    const expected=JSON.parse(await readFile(resolve(referenceOut,"controls-"+scene+".json"),"utf8")),actual=JSON.parse(await readFile(resolve(productOut,"controls-"+scene+".json"),"utf8"));
    for(const name of Object.keys(expected)){compare(actual[name].边界,expected[name].边界,scene+" "+name);for(const key of Object.keys(expected[name]).filter(key=>key!=="边界"))compareStyle(actual[name][key],expected[name][key],scene+" "+name+" "+key);}
    report.scenes.push(scene);
  }
  console.log("CHECK agents, squads, team settings, members, projects and blueprint against the live prototype");
  for(const [p,name] of [[ref,"reference"],[page,"product"]]){await p.locator(".project-task-list").getByRole("button",{name:/实现上传重试去重/}).first().click();await p.getByRole("heading",{name:"实现上传重试去重",exact:true}).waitFor();await ready(p);await captureTaskDetail(p,name==="reference"?referenceOut:productOut,name==="reference");await shot(p,name+"-task-detail");}
  const expectedTask=JSON.parse(await readFile(resolve(referenceOut,"geometry-task-detail.json"),"utf8")),actualTask=JSON.parse(await readFile(resolve(productOut,"geometry-task-detail.json"),"utf8"));
  for(const name of Object.keys(expectedTask))compare(actualTask[name],expectedTask[name],"task detail "+name);
  report.scenes.push("task-detail");
  await ref.locator("aside").first().getByRole("link",{name:/弱网上传交付协作/}).first().click();
  await page.getByRole("region",{name:"最近会话"}).getByRole("button",{name:/弱网上传交付协作/}).first().click();
  await ref.locator(".co-messages .co-file").first().waitFor();await page.locator(".room-history .room-file").first().waitFor();
  const roomSelectors={header:".room-header",linked:".room-linked",composer:".room-composer",input:".room-composer textarea",toolbar:".room-actions",mine:".room-mine .team-prose"};
  const referenceRoomSelectors={header:".co-header",linked:".co-linked",composer:".co-composer-wrap .composer",input:".co-composer-wrap textarea",toolbar:".co-composer-wrap .composer-tools",mine:".co-mine .co-message-text"};
  const expectedRoom=await geometry(ref,referenceRoomSelectors),actualRoom=await geometry(page,roomSelectors);
  for(const name of Object.keys(expectedRoom))compare(actualRoom[name].rect,expectedRoom[name].rect,"group chat "+name);
  for(const [p,name] of [[ref,"reference"],[page,"product"]]){await shot(p,name+"-room");await button(p,"会话设置").click();await ready(p);await captureRoomSettings(p,name==="reference"?referenceOut:productOut,name==="reference");await shot(p,name+"-room-settings");}
  const expectedSettings=JSON.parse(await readFile(resolve(referenceOut,"geometry-room-settings.json"),"utf8")),actualSettings=JSON.parse(await readFile(resolve(productOut,"geometry-room-settings.json"),"utf8"));
  for(const name of Object.keys(expectedSettings))compare(actualSettings[name],expectedSettings[name],"group settings "+name);
  report.scenes.push("room","room-settings");
  await writeFile(resolve(out,"geometry.json"),JSON.stringify(report,null,2));
  assert.deepEqual(report.differences,[],"Live prototype geometry differs");
  console.log("PASS live prototype comparison: 3 viewport sizes,",report.scenes.length,"additional scenes, saved-view CRUD; 0 geometry/style differences within 1 CSS pixel");
}catch(error){for(const [i,ctx] of contexts.entries())for(const page of ctx.pages())await shot(page,"failed-"+i);await writeFile(resolve(out,"geometry.json"),JSON.stringify(report,null,2));throw error;}
finally{await browser.close();}
