import {useEffect,type RefObject} from "react";
import {useQueryClient} from "@tanstack/react-query";
import {z} from "zod";
import {request} from "../workbench/api";
import {useTeam} from "./client";
import {inboxKey,useNotificationItems} from "./notification-center";

const readAck=z.object({count:z.number()});

function refreshUnread(client:ReturnType<typeof useQueryClient>,workspace:string,user:string){
  void client.invalidateQueries({queryKey:inboxKey(workspace,user),exact:true});
  void client.invalidateQueries({queryKey:["team",workspace,"navigation",user]});
}

/** A room opened from a deep link must not mark the off-screen history read. */
export function useRoomRead(id:string, history:RefObject<HTMLDivElement|null>, authorized:boolean,lastMessage:string|undefined,markAllVisible=true){
  const {workspace,user}=useTeam(),client=useQueryClient();
  const items=useNotificationItems();
  const unreadIds=(items.data||[]).flatMap(item=>!item.read&&item.details?.room_id===id&&item.details?.message_id?[item.details.message_id]:[]);
  const ids=unreadIds.slice().sort().join("|");
  // Entering an open room should clear the left-rail badge even when Electron
  // focus / IntersectionObserver timing fails to observe every bubble.
  useEffect(()=>{
    if(!authorized||!markAllVisible||!lastMessage||!unreadIds.length)return;
    if(document.visibilityState!=="visible")return;
    let active=true;
    const timer=window.setTimeout(()=>{
      void request(workspace.id,"/rooms/"+id+"/read",readAck,{message_ids:unreadIds.slice(0,100)})
        .then(()=>{if(active)refreshUnread(client,workspace.id,user.id)})
        .catch(()=>{});
    },200);
    return ()=>{active=false;window.clearTimeout(timer)};
  },[authorized,client,id,ids,lastMessage,markAllVisible,workspace.id,user.id]);
  useEffect(()=>{
    const root=history.current;
    if(!authorized||!root||!ids||!window.IntersectionObserver)return;
    const wanted=ids.split("|").map(key=>document.getElementById("msg-"+key)).filter((el):el is HTMLElement=>!!el&&root.contains(el));
    if(!wanted.length)return;
    const timers=new Map<HTMLElement,number>(),visible=new Map<HTMLElement,number>();
    const paused=()=>document.visibilityState!=="visible"||!!document.querySelector(".mw-notice-panel, .team-modal");
    let active=true,covered=paused();
    const save=(el:HTMLElement)=>{
      visible.delete(el);
      void request(workspace.id,"/rooms/"+id+"/read",readAck,{message_ids:[el.id.slice(4)]})
        .then(()=>{if(active)refreshUnread(client,workspace.id,user.id)})
        .catch(()=>{if(active&&el.isConnected&&!paused())observer.observe(el)});
    };
    const update=(el:HTMLElement)=>{
      clearTimeout(timers.get(el));timers.delete(el);
      const height=el.getBoundingClientRect().height;
      if(!paused()&&height>0&&(visible.get(el)||0)>=Math.min(20,height)){
        timers.set(el,window.setTimeout(()=>{
          timers.delete(el);
          if(!paused()&&el.isConnected){observer.unobserve(el);save(el)}
        },400));
      }
    };
    const observer=new IntersectionObserver(entries=>{
      for(const entry of entries){const el=entry.target as HTMLElement;
        visible.set(el,entry.isIntersecting?entry.intersectionRect.height:0);update(el)}
    },{root,threshold:[0,.01,.1,.5,1]});
    const check=()=>{const now=paused();if(covered!==now){covered=now;visible.forEach((_,el)=>update(el))}};
    const mutations=new MutationObserver(check);
    mutations.observe(document.body,{childList:true,subtree:true});
    document.addEventListener("visibilitychange",check);
    window.addEventListener("focus",check);
    window.addEventListener("blur",check);
    wanted.forEach(el=>observer.observe(el));
    return ()=>{
      active=false;observer.disconnect();mutations.disconnect();timers.forEach(timer=>clearTimeout(timer));
      document.removeEventListener("visibilitychange",check);window.removeEventListener("focus",check);window.removeEventListener("blur",check);
    };
  },[authorized,client,history,id,ids,lastMessage,workspace.id,user.id]);
}
