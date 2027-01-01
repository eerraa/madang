import {iso,type Row} from '../mail/core';
import {one} from '../storage/rows';

type Agent={path:string;status:string};
type List={at:number;agents:Agent[]};
export const listOf=(value:SqlStorageValue):List|undefined=>typeof value==='string'?JSON.parse(value):undefined;
export const fresh=(list:List|undefined,now:number):list is List=>!!list && list.at>now-10*60_000;

// The last observation remains useful on the worker even when too old to say who occupies a seat now.
export function helpersOf(a:Row){
  const list=a.retired_at==null && listOf(a.agent_list);
  if(!list)return;
  const agents=list.agents.filter(h=>h.path.startsWith(a.path+'/')).map(h=>({name:h.path.slice(h.path.lastIndexOf('/')+1),status:h.status}));
  if(agents.length)return {at:iso(list.at),agents};
}

// The first component is the task name from createAgent. Verify the full worker path on this root too.
// Looking up the ID avoids reading the Dot's history of ended workers for each reported name.
export function runningOn(sql:SqlStorage,root:SqlStorageValue,agents:Agent[]){
  const running=new Map<string,number>();
  for(const h of agents)if(h.status==='running'){
    const path=h.path.split('/',3).join('/');
    running.set(path,(running.get(path)??0)+1);
  }
  return [...running].map(([path,total])=>{
    const id=/_([a-f0-9]{24})$/.exec(path)?.[1];
    const worker=id?one(sql,'SELECT agent_id,job,alias,controller,retired_at FROM dot_agents WHERE agent_id=? AND root_id=? AND path=?','dw'+id,root,path):undefined;
    return {path,worker,total,helpers:total-Number(agents.some(h=>h.path===path && h.status==='running'))};
  });
}
export function otherSeats(sql:SqlStorage,root:SqlStorageValue,value:SqlStorageValue,visible:(a:Row)=>boolean){
  const list=listOf(value);
  if(!fresh(list,Date.now()))return {};
  const of:{worker:SqlStorageValue;alias:SqlStorageValue;running:number}[]=[];
  let ended=0,outside=0,elsewhere=0;
  for(const {worker:a,total,helpers} of runningOn(sql,root,list.agents)){
    if(!a)outside+=total;
    else if(a.retired_at!=null){ended+=total-helpers;outside+=helpers;}
    else if(helpers && visible(a))of.push({worker:a.agent_id,alias:a.alias,running:helpers});
    else elsewhere+=helpers;
  }
  return {at:iso(list.at),of,ended,outside,elsewhere};
}
