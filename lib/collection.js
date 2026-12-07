import {createHash,randomUUID} from 'node:crypto';
import {collectionOwner,publicSavedListings,requireCollector,HttpError,jsonFetch} from './security.js';
import {redis} from './store.js';
import {resolveLocation} from './regions.js';
import {normalize} from './core.js';
import {apifyRunBudgetUsd,checkApifyBudget} from './apify-budget.js';
import {inspectMonthlyBudget,reserveMonthly,settleMonthly} from './monthly-budget.js';
import {findActiveCollection,findRecordedRunId} from './active-collection.js';
import {saveListings} from './listing-store.js';
import {buildConditions} from './conditions.js';
import {jobInventory,regionalSummary} from './inventory.js';
export const ACTOR='sian.agency~dabang-property-scraper';
export const ACTOR_ID='UyPwsTVMZiuXdTS6T';
export const MAX_COLLECTION_RESULTS=20;
export function actorInput(c){
 const r=resolveLocation(c.location);if(r.status!=='resolved')throw new HttpError(422,'지역 선택이 필요합니다.');
 const types=c.roomTypes?.length?c.roomTypes:['ONE_ROOM','TWO_ROOM'];
 if(types.some(x=>!['ONE_ROOM','TWO_ROOM','THREE_ROOM','FOUR_ROOM'].includes(x)))throw new HttpError(422,'현재 신규 수집은 원룸·투룸·다룸만 지원합니다.');
 const input={scrapeMode:'detail',category:'one-two',place:r.location,sellingTypes:['MONTHLY_RENT'],roomTypes:types,maxResults:MAX_COLLECTION_RESULTS,maxPages:1};
 if(c.maxDeposit!=null)input.depositMax=Math.floor(c.maxDeposit);
 if(c.maxRent!=null||c.maxMonthlyTotal!=null)input.rentMax=Math.floor(Math.min(c.maxRent??Infinity,c.maxMonthlyTotal??Infinity));
 return input;
}
export function collectionReady(env=process.env){return env.ENABLE_LIVE_COLLECTION==='true'&&Boolean(env.APIFY_TOKEN&&env.ADMIN_API_KEY?.length>=24&&env.UPSTASH_REDIS_REST_URL&&env.UPSTASH_REDIS_REST_TOKEN);}
function config(env){
 if(!collectionReady(env))throw new HttpError(403,'신규 유료 수집이 잠겨 있습니다. 관리자·영속 제한 설정이 필요합니다.');
 const max=apifyRunBudgetUsd(env),ttl=Number(env.CACHE_TTL_SECONDS||3600);
 if(max===null||!Number.isInteger(ttl)||ttl<600||ttl>86400)throw new HttpError(503,'비용 제한 설정이 유효하지 않습니다.');
 return {max,ttl};
}

export async function readCollectionBudget({req,env=process.env,fetcher=fetch,store,now}={}){
 requireCollector(req,env);
 const cfg=config(env);
 const budget=await checkApifyBudget({env,fetcher,estimatedRunUsd:cfg.max});
 if(!budget.allowed){
  const code=budget.code==='BUDGET_EXHAUSTED'?'MONTHLY_BUDGET_LIMIT':budget.code;
  return {allowed:false,code,message:budget.reason};
 }
 return inspectMonthlyBudget(store||redis(env,fetcher),{budget,cfg,now});
}

const collectionId=input=>createHash('sha256').update(JSON.stringify(input)).digest('hex');
export async function startCollection(c,options={}){
 const user=requireCollector(options.req,options.env||process.env);
 return startOwnedCollection(c,user,options);
}
async function startOwnedCollection(c,user,{env=process.env,fetcher=fetch,store,expectedListingRevision},publicRegion){
 const cfg=config(env),input=actorInput(c),db=store||redis(env,fetcher);
 const hash=collectionId(input),key=`knuroom:collect:${hash}`;
 const job={id:hash,user,conditions:c,input,requestId:randomUUID(),createdAt:new Date().toISOString(),state:'RESERVED',...(publicRegion?{publicRegion}:{})};
 const cached=await db.get(key);
 if(cached){if(cached.user!==user)throw new HttpError(403,'이전 관리자 수집 캐시입니다.');return {jobId:cached.id,runId:cached.runId||null,state:cached.state,cached:true,requestId:cached.requestId};}
 const budget=await checkApifyBudget({env,fetcher,estimatedRunUsd:cfg.max});
 if(!budget.allowed)throw new HttpError(402,`${budget.code}: ${budget.reason}`);
 const reserved=await reserveMonthly(db,{key,job,budget,cfg,expectedListingRevision});
 const old=reserved.previous;
 if(old){if(old.user!==user)throw new HttpError(403,'이전 관리자 수집 캐시입니다.');return {jobId:old.id,runId:old.runId||null,state:old.state,cached:true,requestId:old.requestId};}
 Object.assign(job,reserved.job);
 // Only the Actor POST can leave the remote outcome uncertain. Never repeat it.
 let run;
 try{
  run=(await jsonFetch(`https://api.apify.com/v2/acts/${ACTOR}/runs?build=1.0.12&waitForFinish=0&timeout=180&memory=1024&maxTotalChargeUsd=${cfg.max}`,{fetcher,method:'POST',headers:{Authorization:`Bearer ${env.APIFY_TOKEN}`,'Content-Type':'application/json'},body:JSON.stringify(input)})).data;
  if(!run?.id||run.actId!==ACTOR_ID)throw Error('Invalid run');
 }catch{
  await updateCollection(db,key,job,current=>current.runId?current:{...current,state:'START_UNCONFIRMED'});
  throw Object.assign(new HttpError(502,'수집 시작 결과 미확인. 자동 재시도하지 않습니다. Apify 실행 이력을 확인하세요.'),{code:'START_UNCONFIRMED'});
 }
 const recordStart=()=>updateCollection(db,key,job,current=>current.runId?current:{...current,runId:run.id,state:run.status||'READY'});
 let saved;
 try{saved=await recordStart();}catch{saved=await recordStart();}
 if(saved?.runId!==run.id)throw new HttpError(503,'실행 ID를 저장하지 못했습니다. 기존 수집 상태를 확인하세요.');
 return {jobId:hash,runId:run.id,state:saved.state,cached:false,requestId:job.requestId};
}
export async function activeCollectionStatus({req,env=process.env,fetcher=fetch,store}={}){
 const user=requireCollector(req,env);
 const db=store||redis(env,fetcher);
 const active=await findActiveCollection(db,user);
 if(!active.jobId)return active;
 return collectionStatus(active.jobId,{req,env,fetcher,store:db,includeItems:true,expectedRequestId:active.requestId});
}

// Compare the exact stored JSON. This preserves arrays in legacy jobs and prevents
// an expired or replaced receipt from being resurrected by an in-flight poll.
export const COMMIT_COLLECTION=`
if redis.call('GET',KEYS[1])~=ARGV[1] then return 0 end
redis.call('SET',KEYS[1],ARGV[2],'KEEPTTL')
if KEYS[2] then redis.call('SET',KEYS[2],ARGV[3],'EX',86400) end
return 1`;

const terminal=state=>['SUCCEEDED','FAILED','ABORTED','TIMED-OUT'].includes(state);
const confirmedCost=run=>typeof run?.usageTotalUsd==='number'&&Number.isFinite(run.usageTotalUsd)&&run.usageTotalUsd>=0;
function receiptChanged(recovering){
 if(recovering)return {state:'UNIDENTIFIED'};
 throw new HttpError(409,'조회 중 수집 작업이 바뀌었습니다. 이전 수집 상태를 확인하세요.');
}

function sameJob(current,job){
 return current?.id===job.id&&current.user===job.user&&current.requestId===job.requestId&&
  (!job.runId||current.runId===job.runId);
}

async function updateCollection(db,key,identity,update){
 for(let attempt=0;attempt<8;attempt++){
  const raw=await db.command(['GET',key]);
  const current=raw&&JSON.parse(raw);
  if(!sameJob(current,identity))return null;
  const next=update(current);
  if(next===current||!next)return next;
  const keys=[key],values=[raw,JSON.stringify(next)];
  if(next.runId&&(current.runId!==next.runId||current.state!==next.state)){
   keys.push('knuroom:apify:run:'+next.runId);
   values.push(JSON.stringify({requestId:next.requestId,jobId:next.id,state:next.state,createdAt:next.createdAt,updatedAt:new Date().toISOString()}));
  }
  if(await db.command(['EVAL',COMMIT_COLLECTION,keys.length,...keys,...values])===1)return next;
 }
 throw new HttpError(503,'수집 상태가 변경 중입니다. 다시 확인하세요.');
}

function mergeRun(job,run){
 if(job.runId&&job.runId!==run.id)return null;
 if(job.costSettled&&job.run)return job;
 if(terminal(job.state)&&job.state!==run.status)return job;
 if(job.state==='RUNNING'&&run.status==='READY')return job;
 if(terminal(job.run?.status)){
  // Final status is monotonic. A later receipt may fill in a missing cost or Dataset.
  const merged={...job.run};
  if(!confirmedCost(merged)&&confirmedCost(run))merged.usageTotalUsd=run.usageTotalUsd;
  if(!merged.defaultDatasetId&&run.defaultDatasetId)merged.defaultDatasetId=run.defaultDatasetId;
  if(!merged.finishedAt&&run.finishedAt)merged.finishedAt=run.finishedAt;
  if(JSON.stringify(merged)===JSON.stringify(job.run))return job;
  return {...job,run:merged};
 }
 return {...job,runId:run.id,state:run.status,run};
}

function resultLimit(job){return Math.min(job.input?.maxResults??MAX_COLLECTION_RESULTS,MAX_COLLECTION_RESULTS);}

function oversizedCharge(job){
 return Number.isSafeInteger(job.reservation?.costMicros)&&confirmedCost(job.run)&&
  Math.ceil(job.run.usageTotalUsd*1e6)>job.reservation.costMicros;
}

function statusResponse(job,includeItems){
 return {jobId:job.id,...(job.createdAt?{createdAt:job.createdAt}:{}),...(job.runId?{runId:job.runId,source:'apify-run',collectedAt:job.run?.finishedAt||null}:{}),
  state:job.state,conditions:job.conditions,maxResults:resultLimit(job),costSettled:job.costSettled===true,
  ...(!job.costSettled&&terminal(job.state)&&oversizedCharge(job)?{settlementIssue:'COST_EXCEEDS_RESERVATION'}:{}),
  ...(includeItems||!job.runId?{items:job.items||[]}:{})};
}

async function readExpectedJob(db,key,id,user,requestId){
 const [active,raw]=await db.command(['MGET','knuroom:apify:active',key]);
 if(active!==requestId||!raw)return null;
 let job;
 try{job=JSON.parse(raw);}catch{return null;}
 return job?.id===id&&job.user===user&&job.requestId===requestId?job:null;
}

export async function collectionStatus(id,options={}){
 const user=requireCollector(options.req,options.env||process.env);
 return readOwnedCollectionStatus(id,user,options);
}
async function readOwnedCollectionStatus(id,user,{env=process.env,fetcher=fetch,store,includeItems=false,expectedRequestId},publicReceipt){
 if(!/^[a-f0-9]{64}$/.test(id||''))throw new HttpError(400,'잘못된 작업 ID');
 const db=store||redis(env,fetcher),key='knuroom:collect:'+id;
 const recovering=expectedRequestId!==undefined;
 let job;
 if(recovering){
  job=await readExpectedJob(db,key,id,user,expectedRequestId);
  if(!job)return receiptChanged(recovering);
 }else{
  job=await db.get(key);
  if(!job||job.id!==id||job.user!==user)throw new HttpError(404,'수집 작업이 없거나 캐시가 만료되었습니다.');
 }
 if(publicReceipt&&(!sameJob(job,publicReceipt)||job.publicRegion!==publicReceipt.publicRegion))return {state:'UNIDENTIFIED'};
 let runId=job.runId;
 if(!runId&&recovering){
  const recorded=await findRecordedRunId(db,job);
  // Traversing older run indexes can overlap settlement or a new receipt.
  job=await readExpectedJob(db,key,id,user,expectedRequestId);
  if(!job)return receiptChanged(recovering);
  runId=job.runId||recorded;
 }
 if(!runId)return statusResponse(job,includeItems);
 const headers={Authorization:`Bearer ${env.APIFY_TOKEN}`};
 const needsReceipt=!job.runId||!terminal(job.run?.status)||(!job.costSettled&&!confirmedCost(job.run))||
    (job.state==='SUCCEEDED'&&!job.run.defaultDatasetId&&!job.items&&!job.pendingItems);
 if(needsReceipt){
  let run;
  try{
   if(!env.APIFY_TOKEN)throw new HttpError(503,'Apify 인증이 필요합니다.');
   run=(await jsonFetch(`https://api.apify.com/v2/actor-runs/${encodeURIComponent(runId)}`,{fetcher,headers})).data;
   if(run?.actId!==ACTOR_ID||run.id!==runId||typeof run.status!=='string')throw new HttpError(502,'수집 실행 검증 실패');
  }catch(error){
   if(!job.runId||!terminal(job.run?.status))throw error;
   if(Array.isArray(job.items))return statusResponse(job,includeItems);
   if(!Array.isArray(job.pendingItems))throw error;
   run=null;
  }
  if(run){
   job=await updateCollection(db,key,job,current=>mergeRun(current,run));
   if(!job)return receiptChanged(recovering);
  }
 }
 // Save the bounded Dataset even on a status-only poll. Staging the payload on
 // its receipt lets another worker resume if listing persistence is interrupted.
 if(job.state==='SUCCEEDED'&&!Array.isArray(job.items)&&!Array.isArray(job.pendingItems)){
  const dataset=job.run?.defaultDatasetId;
  if(!/^[a-zA-Z0-9]+$/.test(dataset||''))throw new HttpError(502,'Dataset 검증 실패');
  if(!env.APIFY_TOKEN)throw new HttpError(503,'Apify 인증이 필요합니다.');
  const maxResults=resultLimit(job);
  const raw=await jsonFetch(`https://api.apify.com/v2/datasets/${dataset}/items?format=json&clean=true&limit=${maxResults}`,{fetcher,headers});
  if(!Array.isArray(raw))throw new HttpError(502,'Dataset 형식 오류');
  const items=[...new Map(raw.slice(0,maxResults).map(normalize).filter(r=>r.id&&r.rent!=null).map(r=>[r.id,r])).values()];
  job=await updateCollection(db,key,job,current=>current.items||current.pendingItems?current:
   {...current,pendingItems:items,datasetCollectedAt:current.run.finishedAt||new Date().toISOString()});
  if(!job)return receiptChanged(recovering);
 }
 if(Array.isArray(job.pendingItems)&&!Array.isArray(job.items)){
  const saved=await saveListings(db,job.pendingItems,job.conditions.location,{
   now:job.datasetCollectedAt,runId:job.runId,cacheTtl:Math.max(60,Math.min(86400,Number(env.SEARCH_CACHE_TTL_SECONDS)||86400)),
   receipt:{key,raw:JSON.stringify(job)}
  });
  job=await updateCollection(db,key,job,current=>{
   if(saved===false||current.items)return current;
   const {pendingItems,...rest}=current;
   return {...rest,items:pendingItems};
  });
  if(!job)return receiptChanged(recovering);
  if(!Array.isArray(job.items))throw new HttpError(503,'수집 결과를 저장 중입니다. 다시 확인하세요.');
 }
 if(terminal(job.state)&&!job.costSettled&&confirmedCost(job.run)&&!oversizedCharge(job)){
  try{
   await settleMonthly(db,job,job.run);
  }catch(error){
   if(error.code!=='INVALID_LEDGER')throw error;
   return {...statusResponse(job,includeItems),settlementIssue:'INVALID_LEDGER'};
  }
  const current=await db.get(key);
  if(!sameJob(current,job))return receiptChanged(recovering);
  job=current;
 }
 return statusResponse(job,includeItems);
}

// Public callers can select only a region. The server constructs the entire Actor
// input; budget settings, receipt identities and upstream data stay server-side.
function publicRegionContext(location,{env=process.env,fetcher=fetch,store}){
 const region=typeof location==='string'&&location.length<=120&&resolveLocation(location);
 if(!region||region.location!==location||!location.includes(' '))throw new HttpError(422,'시·군·구 또는 읍·면·동을 선택해 주세요.');
 if(!publicSavedListings(env)||!env.ADMIN_API_KEY||env.ADMIN_API_KEY.length<24)return null;
 const conditions=buildConditions('',{roomTypes:['ONE_ROOM','TWO_ROOM','THREE_ROOM','FOUR_ROOM']},{location});
 const id=collectionId(actorInput(conditions));
 return {location,id,conditions,user:collectionOwner(env.ADMIN_API_KEY),env,store:store||redis(env,fetcher),fetcher};
}
function matchesPublicJob(job,context){
 return job?.id===context.id&&job.user===context.user&&job.publicRegion===context.location&&
  job.conditions?.location===context.location&&typeof job.requestId==='string'&&job.input&&collectionId(job.input)===context.id;
}
function publicResult(job,location){
 if(job.state==='SUCCEEDED'){
  if(!Array.isArray(job.items))return {state:'pending'};
  const {count:persistedCount,unlocatedCount}=regionalSummary(jobInventory(job.items),location);
  if(!persistedCount&&unlocatedCount)return {state:'unlocated'};
  return {state:persistedCount?'ready':'empty',persistedCount};
 }
 if(terminal(job.state))return {state:'failed'};
 if(job.state==='START_UNCONFIRMED'||job.state==='UNIDENTIFIED')return {state:'uncertain'};
 if(!job.runId&&Date.now()-Date.parse(job.createdAt)>240_000)return {state:'uncertain'};
 return {state:'pending'};
}
async function pollPublicReceipt(context,job){
 if(!matchesPublicJob(job,context))return {state:'idle'};
 if(!job.runId||job.costSettled)return publicResult(job,context.location);
 const key='knuroom:public-region:poll:'+job.requestId;
 const slot=await context.store.command(['SET',key,'1','EX',3,'NX']);
 if(slot===null)return publicResult(job,context.location);
 if(slot!=='OK')throw new HttpError(503,'수집 조회 상태를 확인할 수 없습니다.');
 const status=await readOwnedCollectionStatus(context.id,context.user,{...context,includeItems:true},job);
 return publicResult(status,context.location);
}
export async function pollPublicRegionJob(location,options={}){
 const context=publicRegionContext(location,options);
 if(!context)return {state:'blocked'};
 const job=await context.store.get('knuroom:collect:'+context.id);
 return pollPublicReceipt(context,job);
}
async function finishPriorPublicJob(context,active){
 if(!active.jobId)return active.state==='IDLE'?null:{state:'busy'};
 const job=await context.store.get('knuroom:collect:'+active.jobId);
 if(!job?.publicRegion||job.requestId!==active.requestId)return {state:'busy'};
 const previous=publicRegionContext(job.publicRegion,context);
 if(!previous||!matchesPublicJob(job,previous)||previous.id!==active.jobId)return {state:'busy'};
 const progress=await pollPublicReceipt(previous,job);
 if(previous.id===context.id)return progress;
 // Saving A may have populated B. Recheck B's inventory on a new ensure before spending.
 if(await context.store.command(['GET','knuroom:apify:active'])===null)return {state:'waiting'};
 return {state:progress.state==='pending'?'waiting':'busy'};
}
export async function ensurePublicRegionJob(location,options={}){
 const context=publicRegionContext(location,options);
 if(!context)return {state:'blocked'};
 const {id,user,store,env}=context;
 const cached=await store.get('knuroom:collect:'+id);
 if(cached)return matchesPublicJob(cached,context)?pollPublicReceipt(context,cached):{state:'busy'};
 const active=await findActiveCollection(store,user,{indexedOnly:true});
 const previous=await finishPriorPublicJob(context,active);
 if(previous)return previous;
 if(!collectionReady(env))return {state:'blocked'};
 let submitted;
 try{
  submitted=await startOwnedCollection(context.conditions,user,{...context,expectedListingRevision:options.expectedListingRevision},location);
 }catch(error){
  if(error.code==='START_UNCONFIRMED')return {state:'uncertain'};
  if(error.code==='INVENTORY_CHANGED')return {state:'waiting'};
  if(error.code==='ACTIVE'){
   const current=await findActiveCollection(store,user,{indexedOnly:true});
   return await finishPriorPublicJob(context,current)||{state:'waiting'};
  }
  if(error instanceof HttpError&&[402,403,429,503].includes(error.status))return {state:'blocked'};
  throw error;
 }
 if(submitted.cached||terminal(submitted.state))return pollPublicRegionJob(location,context);
 return {state:'pending'};
}
