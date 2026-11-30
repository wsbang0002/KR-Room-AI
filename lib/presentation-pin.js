import {createHmac} from 'node:crypto';
import {HttpError,visitorRateKey} from './security.js';
import {redis} from './store.js';

const pinKey='knuroom:presentation:pin';
const validitySeconds=24*60*60;

// Admission and the failure counter share a single Redis operation. Valid PINs
// from a classroom's shared address do not consume one another's attempts.
export const PIN_ATTEMPT=`
local failures=redis.call('GET',KEYS[1])
if failures then
 if not string.match(failures,'^[1-9]%d*$') then return {'UNAVAILABLE'} end
 if tonumber(failures)>=5 then return {'LIMIT'} end
end
local raw=redis.call('GET',KEYS[2])
if raw then
 local record=cjson.decode(raw)
 if type(record)~='table' or type(record.expiresAt)~='number' or type(record.digest)~='string'
    or string.len(record.digest)~=64 or not string.match(record.digest,'^[a-f0-9]+$') then return {'UNAVAILABLE'} end
 if record.expiresAt>tonumber(ARGV[2]) and record.digest==ARGV[1] then return {'OK',record.expiresAt} end
end
if redis.call('INCR',KEYS[1])==1 then redis.call('EXPIRE',KEYS[1],60) end
return {'DENIED'}`;

export function isPresentationPin(value){
 return typeof value==='string'&&value.length===4&&/^\d{4}$/.test(value);
}

function digest(pin,secret){
 return createHmac('sha256',secret).update('knu-room-ai/presentation-pin/v1\n'+pin).digest('hex');
}

function unavailable(){
 return new HttpError(503,'발표용 로그인을 확인할 수 없습니다. 잠시 후 다시 시도해 주세요.');
}

export async function activatePresentationPin(pin,env){
 if(!isPresentationPin(pin))throw new HttpError(400,'발표용 PIN은 숫자 4자리로 입력해 주세요.');
 const expiresAt=Date.now()+validitySeconds*1000;
 const record={digest:digest(pin,env.ADMIN_API_KEY),expiresAt};
 let saved;
 try{saved=await redis(env).set(pinKey,record,validitySeconds);}catch{throw unavailable();}
 if(saved!=='OK')throw unavailable();
 return {expiresAt};
}

export async function verifyPresentationPin(pin,req,env){
 if(!isPresentationPin(pin)||!env.ADMIN_API_KEY||env.ADMIN_API_KEY.length<24)return null;
 const key='knuroom:presentation:attempts:'+visitorRateKey(req,env);
 let reply;
 try{
  reply=await redis(env).command(['EVAL',PIN_ATTEMPT,2,key,pinKey,digest(pin,env.ADMIN_API_KEY),Date.now()]);
 }catch{throw unavailable();}
 if(!Array.isArray(reply))throw unavailable();
 if(reply[0]==='LIMIT')throw new HttpError(429,'로그인 시도가 많습니다. 잠시 후 다시 시도해 주세요.');
 if(reply[0]==='DENIED')return null;
 const expiresAt=reply[1];
 const now=Date.now();
 if(reply[0]!=='OK'||!Number.isSafeInteger(expiresAt)||expiresAt>now+validitySeconds*1000)throw unavailable();
 return expiresAt>now?expiresAt:null;
}
