import {readdir,readFile} from 'node:fs/promises';
import {join} from 'node:path';

/** Only installed resources are attachable; marketplace assets must first be installed/configured. */
export async function readAgentResourceCatalog(skillRoot, registry) {
 const skills=[];
 for(const dir of await readdir(skillRoot,{withFileTypes:true}).catch(error=>{if(error.code==='ENOENT')return [];throw error})) {
  if(!dir.isDirectory()&&!dir.isSymbolicLink())continue;
  try{const content=await readFile(join(skillRoot,dir.name,'SKILL.md'),'utf8');
   const name=content.match(/^name:\s*["']?([^\n"']+)/m)?.[1]?.trim()||dir.name;
   const description=content.match(/^description:\s*["']?([^\n"']+)/m)?.[1]?.trim()||'';
   skills.push({id:dir.name,name,description});
  }catch(error){if(error.code!=='ENOENT')throw error;}
 }
 const tools=Object.entries(registry?.servers||{}).filter(([,entry])=>entry.server).map(([id,entry])=>({id,name:entry.custom?.name||id,server:entry.server}));
 return {skills,tools};
}
