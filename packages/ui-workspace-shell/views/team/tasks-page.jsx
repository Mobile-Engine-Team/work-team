import { useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { TaskBoard } from './task-board'
import { NewTask, TaskDetail } from './tasks'

export function Tasks({ issueId, onOpen }) {
  const [params]=useSearchParams()
  const [create, setCreate] = useState(params.get("create")==="1" ? {} : null)
  if (issueId) return <TaskDetail key={issueId} id={issueId}/>
  return <>
    <TaskBoard onCreate={(fields={})=>setCreate(fields)}/>
    {create && <NewTask initialFields={create} initialOwner={params.get("owner") || undefined} onClose={() => setCreate(null)} onCreated={id => { setCreate(null); onOpen(id) }}/>}
  </>
}
