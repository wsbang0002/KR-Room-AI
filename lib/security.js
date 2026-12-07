import {timingSafeEqual,createHash} from 'node:crypto';
import {readSearchSession,sameOriginRequest} from './search-session.js';
import {httpEnvironment} from './runtime-env.js';
export class HttpError extends Error { constructor(status,message){super(message);this.status=status;} }
export const collectionOwner=credential=>createHash('sha256').update(credential).digest('hex').slice(0,20);
export function admin(req,env=process.env){
 const expected=env.ADMIN_API_KEY;
 const received=String(req?.headers?.authorization||'').replace(/^Bearer /,'');
 if(!expected||expected.length<24||!timingSafeEqual(createHash('sha256').update(received).digest(),createHash('sha256').update(expected).digest()))throw new HttpError(401,'관리자 인증이 필요합니다.');
 return collectionOwner(expected);
}
export function requireCollector(req,env=process.env){
 const authorization=req?.headers?.authorization;
 if(authorization!==undefined){
  if(typeof authorization!=='string'||!authorization.startsWith('Bearer '))throw new HttpError(401,'수집하려면 로그인해 주세요.');
  return admin(req,env);
 }
 if(!readSearchSession(req,env)?.canCollect)throw new HttpError(401,'수집하려면 로그인해 주세요.');
 // Sessions issued by this credential share its existing jobs, cache and reservations.
 return collectionOwner(env.ADMIN_API_KEY);
}
export function readerAccess(req,env){
 if(req?.headers?.authorization)return {user:admin(req,env),canCollect:true};
 const session=readSearchSession(req,env);
 return session?{user:visitorRateKey(req,env),canCollect:session.canCollect}:null;
}
export function authenticatedReader(req,env){
 return readerAccess(req,env)?.user??null;
}
export function requireReader(req,env){
 const user=authenticatedReader(req,env);
 if(!user)throw new HttpError(401,'로그인이 필요합니다.');
 return user;
}
export function privateData(req,env=process.env){if(env.DATA_RIGHTS_REVIEWED!=='true')requireReader(req,env);}
export function publicSavedListings(env=process.env){
 if(env.PUBLIC_SAVED_LISTINGS!=='true')return false;
 const host=env.PUBLIC_SAVED_LISTINGS_PRODUCTION_HOST;
 return !host||(env.VERCEL_ENV==='production'&&env.VERCEL_PROJECT_PRODUCTION_URL===host);
}
// Public readers share the same global budgets. Only trust the platform's IP header on Vercel.
export function inventoryReader(req,env=process.env){
 const reader=authenticatedReader(req,env);
 if(reader)return reader;
 if(!publicSavedListings(env)&&env.DATA_RIGHTS_REVIEWED!=='true')throw new HttpError(401,'로그인이 필요합니다.');
 if(!sameOriginRequest(req,env))throw new HttpError(403,'사이트에서 다시 시도해 주세요.');
 return visitorRateKey(req,env);
}
export function visitorRateKey(req,env){
 const platformIp=env.VERCEL==='1'?req?.headers?.['x-vercel-forwarded-for']:null;
 const address=String(platformIp||req?.socket?.remoteAddress||'public');
 return 'reader-'+createHash('sha256').update(address).digest('hex').slice(0,24);
}
export async function jsonFetch(url,{fetcher=fetch,timeoutMs=8000,timings,classifyError,...init}={}){
 const started=performance.now();let phase='response-headers';
 const ms=()=>Math.round(performance.now()-started);
 try{
  const r=await fetcher(url,{...init,signal:AbortSignal.timeout(timeoutMs)});
  if(timings)timings.headersMs=ms();
  if(!r.ok){
   const error=new HttpError(502,'외부 서비스 요청 실패');error.upstreamStatus=r.status;
   if(classifyError&&timings){
    try{timings.providerReason=classifyError(await r.json());}catch{}
   }
   throw error;
  }
  phase='response-body';const bodyStarted=performance.now();
  const data=await r.json();
  if(timings){timings.bodyMs=Math.round(performance.now()-bodyStarted);timings.phase='complete';}
  return data;
 }catch(e){if(timings)timings.phase=phase;throw e;}
 finally{if(timings)timings.totalMs=ms();}
}
export function endpoint(method,fn){return async(req,res)=>{
 res.setHeader('Cache-Control','no-store');res.setHeader('X-Content-Type-Options','nosniff');
 if(req.method!==method)return res.status(405).json({error:`${method}만 허용`});
 try {const result=await fn(req,res,httpEnvironment(req));return res.status(result.status||200).json(result.data??result);}
 catch(e){return res.status(e instanceof HttpError?e.status:500).json({error:e instanceof HttpError?e.message:'요청 처리 중 오류가 발생했습니다.'});}
};}
