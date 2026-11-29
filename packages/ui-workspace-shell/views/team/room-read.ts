import {useEffect,type RefObject} from "react";
import {useQueryClient} from "@tanstack/react-query";
import {z} from "zod";
import {request} from "../workbench/api";
import {useTeam} from "./client";
import {inboxKey,useNotificationItems} from "./notification-center";

/** A room opened from a deep link must not mark the off-screen history read. */
export function useRoomRead(id:string, history:RefObject<HTMLDivElement|null>, authorized:boolean,lastMessage:string|undefined){
  const {workspace,user}=useTeam(),client=useQueryClient();
  const items=useNotificationItems();
  const ids=(items.data||[]).flatMap(item=>!item.read&&item.details?.room_id===id&&item.details?.message_id?[item.details.message_id]:[]).sort().join("|");
  useEffect(()=>{
    const root=history.current;
    if(!authorized||!root||!ids||!window.IntersectionObserver)return;
    const wanted=ids.split("|").map(key=>document.getElementById("msg-"+key)).filter((el):el is HTMLElement=>!!el&&root.contains(el));
    if(!wanted.length)return;
    const timers=new Map<HTMLElement,number>(),visible=new Map<HTMLElement,number>();
    const paused=()=>document.visibilityState!=="visible"||!document.hasFocus()||!!document.querySelector(".mw-notice-panel, .team-modal");
    let active=true,covered=paused();
    const save=(el:HTMLElement)=>{
      visible.delete(el);
      void request(workspace.id,"/rooms/"+id+"/read",z.object({count:z.number()}),{message_ids:[el.id.slice(4)]})
        .then(()=>{
          void client.invalidateQueries({queryKey:inboxKey(workspace.id,user.id),exact:true});
          void client.invalidateQueries({queryKey:["team",workspace.id,"navigation",user.id]});
        }).catch(()=>{if(active&&el.isConnected&&!paused())observer.observe(el)});
    };
    const update=(el:HTMLElement)=>{
      clearTimeout(timers.get(el));timers.delete(el);
      const height=el.getBoundingClientRect().height;
      if(!paused()&&height>0&&(visible.get(el)||0)>=Math.min(20,height)){
        timers.set(el,window.setTimeout(()=>{
          timers.delete(el);
          if(!paused()&&el.isConnected){observer.unobserve(el);save(el)}
        },800));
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
