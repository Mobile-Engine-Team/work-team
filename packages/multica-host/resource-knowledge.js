import {readFile,writeFile,mkdir,rename} from 'node:fs/promises'
import {createHash,randomUUID} from 'node:crypto'
import {join} from 'node:path'
import {WorkbenchError} from './upstream.js'
const queues=new Map()

export function validateKnowledge(state) {
  if(!state || !Number.isInteger(state.version) || state.version<0 || !Array.isArray(state.collections) || state.collections.length>50) throw new WorkbenchError(422,'知识库数据无效')
  const ids=new Set()
  for(const c of state.collections){
    if(!c || typeof c!=='object'||typeof c.id!=='string'||!c.id||c.id.length>100||ids.has(c.id)||typeof c.name!=='string'||!c.name.trim()||[...c.name].length>64||typeof c.description!=='string'||[...c.description].length>500||typeof c.updatedAt!=='string'||c.updatedAt.length>40||!Array.isArray(c.documents)||c.documents.length>100) throw new WorkbenchError(422,'知识库名称或文档数量无效')
    ids.add(c.id);const docs=new Set()
    for(const d of c.documents){
      if(!d || typeof d!=='object'||typeof d.id!=='string'||!d.id||d.id.length>100||docs.has(d.id)||typeof d.name!=='string'||!d.name.trim()||[...d.name].length>255||typeof d.content!=='string'||Buffer.byteLength(d.content)>1024*1024||typeof d.updatedAt!=='string'||d.updatedAt.length>40) throw new WorkbenchError(422,'文档内容无效或超过 1 MB')
      docs.add(d.id)
    }
  }
  if(Buffer.byteLength(JSON.stringify(state))>6*1024*1024) throw new WorkbenchError(413,'知识库总内容超过 6 MB')
}

/** 私有知识库的本机兼容存储，服务端已有资料或本机已有资料均不被静默替换。 */
export function localKnowledge(directory,userId,workspaceId){
  const key=createHash('sha256').update(userId+'\0'+workspaceId).digest('hex')
  const folder=join(directory,'knowledge'),file=join(folder,key+'.json')
  const read=async()=>{
    try {
      const value=JSON.parse(await readFile(file,'utf8'))
      validateKnowledge(value)
      return {...value,exists:true}
    }catch(error){
      if(error.code==='ENOENT')return{collections:[],version:0,exists:false}
      throw new WorkbenchError(500,'本机知识数据无法读取，请保留文件并重试')
    }
  }
  const save=async(state)=>{
    validateKnowledge(state)
    const previous=queues.get(file)||Promise.resolve()
    const next=previous.catch(()=>{}).then(async()=>{
      const current=await read()
      if(current.version!==state.version)throw new WorkbenchError(409,'知识库已在其他窗口更新，请重新读取后再保存')
      const saved={collections:state.collections,version:state.version+1}
      await mkdir(folder,{recursive:true,mode:0o700})
      const temp=file+'.'+randomUUID()+'.tmp'
      await writeFile(temp,JSON.stringify(saved),{mode:0o600})
      await rename(temp,file)
      return {...saved,exists:true}
    })
    queues.set(file,next)
    try{return await next}finally{if(queues.get(file)===next)queues.delete(file)}
  }
  return {read,save}
}
