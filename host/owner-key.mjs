// The key that makes this PC the owner PC of its servers: made once, kept in a file only this Windows user can read, and used
// to sign what only the owner PC may ask.
import {createPrivateKey, createPublicKey, generateKeyPairSync, sign} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {linkSync, lstatSync, readFileSync, readdirSync, rmSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {PlaceError, ensure, random, told} from './platform.mjs';

// One key for each PC, for every server it owns. A server knows the public half from its deployment (OWNER_KEY).
const ownerKeyFile=dir=>{
  const path=join(dir,'owner.pk8');
  const stat=lstatSync(path,{bigint:true,throwIfNoEntry:false});
  if (!stat) createManagementKey(path);
  // Making the key was cut off before its first name was gone. Any other second name is refused when the key is read.
  else if (stat.nlink>1n) for (const name of readdirSync(dir)) if (name.startsWith('owner.pk8.') &&
    lstatSync(join(dir,name),{bigint:true}).ino===stat.ino) rmSync(join(dir,name));
  return path;
};
export const ownerKey=dir=>createPublicKey(managementKey(ownerKeyFile(dir))).export({format:'jwk'}).x;
// Publish only a complete private key, never replacing a key from another
// request. On Windows the numeric mode alone does not restrict NTFS access.
function createManagementKey(path) {
  const tmp=path+'.'+random();
  writeFileSync(tmp,'',{flag:'wx',mode:0o600});
  try {
    if (process.platform==='win32') {
      const system=join(process.env.SystemRoot || 'C:\\Windows','System32');
      const opts={windowsHide:true,timeout:5000,encoding:'utf8',stdio:['ignore','pipe','ignore']};
      const user=execFileSync(join(system,'whoami.exe'),['/user','/fo','csv','/nh'],opts);
      const sid=user.match(/"(S-1-[0-9-]+)"\s*$/)?.[1];
      ensure(sid,'Windows 사용자 계정을 확인하세요.');
      execFileSync(join(system,'icacls.exe'),[tmp,'/inheritance:r','/grant:r','*'+sid+':(F)'],opts);
    }
    const {privateKey}=generateKeyPairSync('ed25519');
    writeFileSync(tmp,privateKey.export({format:'der',type:'pkcs8'}),{flag:'r+',flush:true});
    try {linkSync(tmp,path);} catch (e) {if(e.code!=='EEXIST') throw e;}
  } finally {rmSync(tmp,{force:true});}
}

function managementKey(path) {
  const file=lstatSync(path);
  ensure(file.isFile() && file.nlink===1 && file.size<256 &&
    (process.platform==='win32' || (file.uid===process.getuid() && (file.mode&0o077)===0)),
    'PC 보안 키 파일의 권한을 확인하세요.');
  let privateKey;
  try {privateKey=createPrivateKey({key:readFileSync(path),type:'pkcs8',format:'der'});} catch (e) {if (e.path) throw told(e) ?? e;}
  // Never made anew by itself: a server on Cloudflare knows only the key that was here.
  if (privateKey?.asymmetricKeyType!=='ed25519') throw new PlaceError(
    `이 PC의 보안 키가 손상되어 읽을 수 없습니다: ${path}\n백업한 파일이 있으면 되돌리세요. 없으면 이 파일의 이름을 바꾸고 Madang.exe를 다시 실행하세요. Cloudflare 서버를 쓴다면 그다음 ‘보안과 기기’에서 이 PC를 주인 PC로 다시 등록하세요.`,
    `The security key of this PC is damaged and cannot be read: ${path}\nPut a backup of it back. Without one, rename this file and run Madang.exe again. With a server on Cloudflare, then make this PC its owner PC again under ‘Security and devices’.`);
  return privateKey;
}
/** Signs a command of the owner PC for one server. */
export function managementProof(dir,origin,payload) {
  const privateKey=managementKey(ownerKeyFile(dir));
  const key=createPublicKey(privateKey).export({format:'jwk'}).x;
  const time=Date.now(),nonce=random();
  const signature=sign(null,Buffer.from(JSON.stringify([origin,time,nonce,payload])),privateKey).toString('base64url');
  return {key,time,nonce,signature};
}
