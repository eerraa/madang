import assert from 'node:assert/strict';
import {createHash,randomBytes} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';

const random=()=>randomBytes(32).toString('base64url');
const hash=s=>createHash('sha256').update(s).digest('hex');
export async function historySession(f,password=randomBytes(24).toString('base64url')){
  const {PC_KEY:root}=JSON.parse(readFileSync(join(f.home,'secrets.json'),'utf8'));
  const headers={'Content-Type':'application/json'};
  const token=random();
  const prepared=await fetch(f.base+'/console/admin',{method:'POST',
    headers:{...headers,Authorization:'Bearer '+root},body:JSON.stringify({op:'setup',hash:hash(token)})});
  assert.equal(prepared.status,200);
  const session={...headers,Origin:f.base};
  const call=async(op,body,status=200,auth=session)=>{
    const response=await fetch(f.base+'/console/api/'+op,{method:body?'POST':'GET',headers:auth,
      body:body?JSON.stringify(body):undefined});
    const data=await response.json();
    assert([status].flat().includes(response.status),op+' '+(data.error??response.status));
    if(data.csrf) Object.assign(session,{Cookie:response.headers.get('set-cookie').split(';')[0],'X-CSRF-Token':data.csrf});
    return data;
  };
  await call('history',null,401,{});
  await call('auth/master/setup',{token,mode:'generated',password,confirmation:password,saved:true});
  return {call,root,session};
}
