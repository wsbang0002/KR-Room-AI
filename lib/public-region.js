import {loadListings} from './apify.js';
import {collectionReady,ensurePublicRegionJob,pollPublicRegionJob} from './collection.js';
import {canonicalAddress} from './inventory.js';
import {allStoredListings,listingRevisionKey} from './listing-store.js';
import {locationMatch,regions} from './regions.js';
import {sameOriginRequest} from './search-session.js';
import {HttpError,publicSavedListings} from './security.js';
import {redis} from './store.js';

const districts=new Set(regions.filter(name=>name.includes(' ')));
function regionFromRequest(body,action,{req,env}){
 if(!publicSavedListings(env))throw new HttpError(403,'공개 지역 수집이 꺼져 있습니다.');
 if(!sameOriginRequest(req,env))throw new HttpError(403,'사이트에서 다시 시도해 주세요.');
 const location=action==='ensure'?body?.location:body?.region;
 const fields=action==='ensure'?['action','location']:['region'];
 if(!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).some(key=>!fields.includes(key))||
    (action==='ensure'&&body.action!=='ensure-region')||!districts.has(location)){
  throw new HttpError(400,'시·군·구 또는 읍·면·동의 전체 지역명을 선택해 주세요.');
 }
 return location;
}

function regionalEvidence(location,rows,snapshot=false){
 const matched=new Set();
 let unknown=false;
 for(const row of rows){
  const region=canonicalAddress(row,snapshot)||row.region;
  const match=locationMatch({...row,region},location);
  if(match==='match')matched.add(row.id);
  if(match==='unknown')unknown=true;
 }
 return {count:matched.size,unknown};
}
// A ranked result can be empty solely because of price, room type or commute.
// Check the complete unfiltered storage sources, including older and unlocated rows.
async function checkVacancy(location,options,{refresh=false}={}){
 const saved=regionalEvidence(location,await allStoredListings(options.store));
 if(saved.count)return {state:'saved',persistedCount:saved.count};
 const dataset=await loadListings({...options,refresh});
 if(dataset.failed||dataset.stale||dataset.partial)return unavailable();
 const existing=regionalEvidence(location,dataset.items,dataset.source==='snapshot');
 if(existing.count)return {state:'existing'};
 return saved.unknown||existing.unknown?unavailable():{state:'vacant'};
}

function publicState(job){
 switch(job.state){
  case 'ready':return {state:'saved',persistedCount:job.persistedCount};
  case 'empty':return {state:'empty',persistedCount:0};
  case 'pending':return {state:'pending'};
  case 'idle':return {state:'idle'};
  case 'waiting':return {state:'pending',retry:'ensure'};
  case 'unlocated':return {state:'unlocated'};
  case 'blocked':return {state:'blocked',message:'현재 수집 설정 또는 남은 예산으로 새 매물을 수집할 수 없어요.'};
  case 'busy':return {state:'blocked',message:'다른 수집 작업이 진행 중이에요. 잠시 후 다시 검색해 주세요.'};
  case 'failed':case 'uncertain':return {state:'failed',message:'수집 완료를 확인할 수 없어요. 저장된 매물은 계속 검색할 수 있어요.'};
  default:return {state:'unavailable',message:'이 지역의 수집 상태를 확인할 수 없어요.'};
 }
}

const unavailable=()=>({state:'unavailable',message:'이 지역의 저장 매물이나 수집 상태를 확인할 수 없어요.'});

export async function ensureEmptyRegion(body,{req,env=process.env,fetcher=fetch,store}={}){
 const location=regionFromRequest(body,'ensure',{req,env});
 if(!collectionReady(env))return publicState({state:'blocked'});
 try{
  const options={env,fetcher,store:store||redis(env,fetcher)};
  const revision=await options.store.command(['GET',listingRevisionKey]);
  if(revision!==null&&(typeof revision!=='string'||!/^(?:0|[1-9]\d*)$/.test(revision)||!Number.isSafeInteger(Number(revision))))return unavailable();
  options.expectedListingRevision=revision??'0';
  const vacancy=await checkVacancy(location,options,{refresh:true});
  if(vacancy.state!=='vacant')return vacancy;
  return publicState(await ensurePublicRegionJob(location,options));
 }catch{return unavailable();}
}

export async function pollEmptyRegion(query,{req,env=process.env,fetcher=fetch,store}={}){
 const location=regionFromRequest(query,'poll',{req,env});
 try{
  const options={env,fetcher,store:store||redis(env,fetcher)};
  const job=await pollPublicRegionJob(location,options);
  if(job.state==='idle'||job.state==='empty'){
   const vacancy=await checkVacancy(location,options);
   if(vacancy.state!=='vacant')return vacancy;
  }
  return publicState(job);
 }
 catch{return unavailable();}
}
