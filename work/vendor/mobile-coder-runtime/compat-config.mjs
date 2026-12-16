import {readFile,stat} from 'node:fs/promises';
import {isAbsolute,join} from 'node:path';
import {createRequire} from 'node:module';
import {pathToFileURL} from 'node:url';

const require=createRequire(import.meta.url);
const ENTRY_CONDITIONS=['import','default','node','require'];
const INDEX_CANDIDATES=['./index.js','./index.mjs','./index.cjs'];

function pluginEntrySpecifier(pkg){
 const exp=pkg?.exports;
 const dot=typeof exp==='string'?exp:exp?.['.'];
 if(typeof dot==='string')return dot;
 if(dot&&typeof dot==='object'){
  for(const key of ENTRY_CONDITIONS)if(typeof dot[key]==='string')return dot[key];
  return null;
 }
 if(typeof pkg?.main==='string'&&pkg.main.trim()){
  const main=pkg.main.trim();
  return isAbsolute(main)||main.startsWith('.')?main:`./${main}`;
 }
 return null;
}

// bun build --compile 后 createRequire(import.meta.url) 挂在虚拟盘上，require.resolve(目录) 会失败。
// 开发时 bun/node 仍走上面的 resolve；失败后再按插件自己的 package.json 解析入口。
export async function resolveDirectoryPluginEntry(directory){
 try{return require.resolve(directory);}
 catch(directoryError){
  const packagePath=join(directory,'package.json');
  let pkg=null;
  try{pkg=JSON.parse(await readFile(packagePath,'utf8'));}
  catch(readError){
   if(readError?.code!=='ENOENT')throw new Error(`受管插件目录缺少可用入口: ${directory}`,{cause:readError});
  }
  const declared=pkg?.exports!==undefined||(typeof pkg?.main==='string'&&Boolean(pkg.main.trim()));
  const relative=pkg?pluginEntrySpecifier(pkg):null;
  const candidates=relative?[relative]:declared?[]:INDEX_CANDIDATES;
  const fromPackage=createRequire(pathToFileURL(join(directory,pkg?'package.json':'_anchor.js')));
  let cause=directoryError;
  for(const candidate of candidates){
   try{return fromPackage.resolve(candidate);}
   catch(resolveError){cause=resolveError;}
  }
  throw new Error(`受管插件目录缺少可用入口: ${directory}`,{cause});
 }
}

export function configureRuntimeLogDirectory(env) {
 // 账号级 MOBILE_CODER_LOG_ROOT 优先：沙箱审计记录必须按账号分根，不能被共享 MAF_LOG_DIR 覆盖。
 if (env.MOBILE_CODER_LOG_ROOT?.trim()) return;
 const directory = env.MAF_LOG_DIR?.trim();
 if (!directory) return;
 if (!isAbsolute(directory)) throw new Error('引擎日志目录必须是绝对路径');
 // 使用供方日志入口，由 SandboxPaths.collect 提交专用目录，不扩大机器级白名单。
 env.MOBILE_CODER_LOG_ROOT = directory;
}

// 供方E02正式修复并通过原失败回归后退出这段临时规格转换。
export async function projectLegacyConfig(config){
 const projected=structuredClone(config),changes=[];
 if(config.plugin!==undefined){
  if(!Array.isArray(config.plugin))throw new Error('受管插件配置必须是数组');
  projected.plugin=await Promise.all(config.plugin.map(async entry=>{
   const spec=typeof entry==='string'?entry:entry?.[0];
   if(typeof spec!=='string')throw new Error('受管插件规格必须是字符串或规格/选项元组');
   if(!isAbsolute(spec))return entry;
   let pathKind;
   try{pathKind=(await stat(spec)).isDirectory()?'directory':'file';}
   catch(cause){throw new Error(`受管插件路径不可用: ${spec}`,{cause});}
   let resolved;
   try{resolved=pathKind==='directory'?await resolveDirectoryPluginEntry(spec):spec;}
   catch(cause){throw new Error(`受管插件目录缺少可用入口: ${spec}`,{cause});}
   const normalized=pathToFileURL(resolved).href;
   changes.push({kind:'plugin',original:spec,pathKind,resolved,normalized});
   return typeof entry==='string'?normalized:[normalized,entry[1]];
  }));
 }
 if(typeof config.shell==='string'&&config.shell.trim()){
  projected.shell=config.shell.trim();
  changes.push({kind:'shell',original:config.shell});
 }
 for(const [name,entry] of Object.entries(projected.mcp??{})){
  if(entry.type==='remote'&&entry.transport==='streamable-http'){
   entry.transport='http';changes.push({kind:'mcp-transport',name,original:'streamable-http',normalized:'http'});
  }
 }
 return {config:projected,changes};
}
