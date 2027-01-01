// An open Console page asks for the rooms and for its room every few seconds, each time with the mark of its last answer, and
// hears that the last one still holds when nothing was written since (`answerMark` in src/console-api/state.mts). Writes that no answer
// is made of are left out there by hand, with `heartbeat`. So whatever a test does with a server: two answers that the page would
// have taken for the same have to be the same. Only what a worker does on the PC may differ, because nothing is written for it: it
// comes with the short answer too (src/dot/activity.mts).
import assert from 'node:assert/strict';

const PAGE=/\/console\/api\/(?:rooms|room\?job=[^&]+)$/,HOLDS=30_000;
const apart={mark:'',activity:undefined};
const [whose,at]=[0,1].map(part=>answer=>answer.mark.split('.')[part]);
let checked;
export const seen={same:0};
/** The clock alone has changed what there is to see, as when an approval runs out. The page hears of that within HOLDS. */
export const timePassed=()=>checked?.clear();
// The clock alone also calls a PC or an agent away that has not asked for a while, as the ones of a test do on a slow
// computer. One that comes back is news: false that turns true still has to change the mark.
const wentAway=(was,is)=>{
  for(const key in was)
    if(key==='online' && was[key]===true && is?.[key]===false)was[key]=false;
    else if(was[key] && typeof was[key]==='object')wentAway(was[key],is?.[key]);
  return was;
};
export function checkOpenPage(){
  if(checked)return;
  checked=new Map();
  const plain=globalThis.fetch;
  globalThis.fetch=async(input,init)=>{
    const response=await plain(input,init),url=String(input?.url??input);
    if((init?.method??input?.method??'GET')!=='GET' || !PAGE.test(url) || !response.ok)return response;
    const now=await response.clone().json(),key=url+'\n'+new Headers(init?.headers??input?.headers).get('Cookie'),before=checked.get(key);
    if(!now.mark)return response;
    checked.set(key,now);
    if(before && whose(before)===whose(now) && at(now)-at(before)<HOLDS){
      seen.same++;
      assert.deepEqual({...now,...apart},{...wentAway(before,now),...apart},'an open page would have been told that nothing is new: '+url);
    }
    return response;
  };
}
