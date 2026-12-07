import {buildConfirmedConditions,conditionFields,destinationTurn,mentionedDestination,missingRegionTurn,needsWalkingDestination,searchTurn} from '../lib/search-turn.js';
import {jobInventory,loadRegionInventory,publicListing,regionalSummary} from '../lib/inventory.js';
import {buildConditions,commuteCaps} from '../lib/conditions.js';
import {analyzeSearch} from '../lib/gemini.js';
import {recommend} from '../lib/recommend.js';
import {curatedCampusChoices,defaultCommuteDestination,getDestination,identifyDestination} from '../lib/destinations.js';
import {resolveLocation} from '../lib/regions.js';
import {cachedListingWalks,unconfirmedRoute,WALKING_COMMUTE_LIMIT,walkingRoute,walkingSettings,validWalkingPoint} from '../lib/walking.js';
import {collectionStatus} from '../lib/collection.js';
import {sameOriginRequest} from '../lib/search-session.js';
import {readerAccess,endpoint,HttpError,inventoryReader,publicSavedListings,requireCollector} from '../lib/security.js';
async function searchDestination(id,name,options){
 if(id!=null){
  if(typeof id!=='string'||!id.trim()||id.length>180)throw new HttpError(400,'목적지 선택 값을 확인해 주세요.');
  const place=await getDestination(id,options);
  if(!place?.verified)throw new HttpError(422,'선택한 목적지 주소를 다시 확인해 주세요.');
  if(name&&name!==place.name){
   const identified=identifyDestination(name);
   const matching=identified.destination?.id===id||
    (identified.status==='ambiguous'&&curatedCampusChoices(name).some(choice=>choice.id===id));
   if(!matching)throw new HttpError(422,'입력한 목적지와 선택한 장소가 다릅니다. 주소를 다시 확인해 주세요.');
  }
  return {destination:place,status:'resolved',explicit:true};
 }
 if(!name)return {destination:null,status:'not-requested',explicit:false};
 const identified=identifyDestination(name);
 return {...identified,status:identified.status==='missing'?'unresolved':identified.status,explicit:true};
}

function clarification(turn,region){
 return {status:422,data:{...turn,error:turn.question,...(region?{region}:{})}};
}

async function rankWithRoutes(items,conditions,selection,options,{publicVisitor,automaticRoutes,cachedOnly},calculateRoute){
 const settings=walkingSettings(options.env);
 const walkingRoutes=new Map(),carRoutes=new Map();
 const walking={status:'not-requested',selectedCount:0,successCount:0};
 const caps=commuteCaps(conditions);
 const needWalk=selection.explicit&&(caps.walk!=null||(conditions.transportMode==='walk'&&!publicVisitor));
 const needCar=automaticRoutes&&(caps.car!=null||caps.transit!=null);
 const rank=()=>recommend(items,conditions,{walkingRoutes,carRoutes,requireDestinationTime:needWalk});
 if(!needWalk&&!needCar){
  return {...rank(),walking};
 }
 if(!selection.destination?.verified){
  walking.status=selection.status==='ambiguous'?'destination-ambiguous':'destination-unverified';
  return {...rank(),walking};
 }
 if(!settings.enabled){
  walking.status='disabled';
  return {...rank(),walking};
 }
 if(!cachedOnly)inventoryReader(options.req,options.env);
 // Rank on cost and options first. Only candidates with confirmed non-commute
 // filters can spend a route slot. No inferred straight-line times participate.
 const eligible=recommend(items,{...conditions,maxCommuteMinutes:null,commuteLimits:undefined},{walkingRoutes,carRoutes}).results
  .filter(item=>item.id&&validWalkingPoint(item));
 const reserveCar=needWalk&&needCar;
 if(needWalk&&(automaticRoutes||cachedOnly)){
  for(const [id,route] of await cachedListingWalks(eligible,selection.destination,options))walkingRoutes.set(id,route);
 }
 const maximum=settings.maxPerSearch-(reserveCar?Math.floor(settings.maxPerSearch/2):0);
 async function measure(rooms,mode,routes){
  walking.selectedCount+=rooms.length;
  await Promise.all(rooms.map(async room=>{
   try{routes.set(room.id,await calculateRoute(room,selection.destination,{...options,mode}));}
   catch{routes.set(room.id,unconfirmedRoute('unavailable',mode));}
  }));
 }
 if(needWalk&&!cachedOnly)await measure(eligible.filter(room=>!walkingRoutes.has(room.id)).slice(0,maximum),'walking',walkingRoutes);
 if(needCar&&!Array.from(walkingRoutes.values()).some(route=>routeStopReasons.has(route.reason))){
  const candidates=needWalk?eligible.filter(room=>{
   const walk=walkingRoutes.get(room.id);
   return walk?.status==='success'&&(caps.walk==null||walk.durationMinutes<=caps.walk);
  }):eligible;
  await measure(candidates.slice(0,settings.maxPerSearch-walking.selectedCount),'car',carRoutes);
 }
 walking.successCount=[...walkingRoutes.values(),...carRoutes.values()].filter(route=>route.status==='success').length;
 walking.status=!eligible.length?'no-eligible-listings':walking.successCount?'calculated':'unconfirmed';
 return {...rank(),walking};
}

const needsCar=room=>room.walkingRoute?.status==='success'&&room.walkingRoute.durationMinutes>=WALKING_COMMUTE_LIMIT;
const routeStopReasons=new Set(['daily-limit','user-rate-limit','redis-unavailable','upstream-rate-limit','authentication','unauthorized']);

async function loadSearchCommutes(rooms,destination,options,calculateRoute,remaining){
 const pending=rooms.filter(room=>room.id&&validWalkingPoint(room)&&(!room.walkingRoute||needsCar(room)));
 let cursor=0, stopped=false;
 async function measure(room,mode){
  remaining--;
  let route;
  try{route=await calculateRoute(room,destination,{...options,mode});}
  catch{route=unconfirmedRoute('unavailable',mode);}
  room[mode==='car'?'carRoute':'walkingRoute']=route;
  stopped ||= routeStopReasons.has(route.reason);
 }
 while(remaining>0&&cursor<pending.length&&!stopped){
  if(remaining===1){
   const room=pending.slice(cursor).find(needsCar)||pending[cursor];
   await measure(room,needsCar(room)?'car':'walking');
   break;
  }
  const batch=[];
  let planned=0;
  while(cursor<pending.length){
   const room=pending[cursor];
   // Reserve a possible car lookup for higher-ranked rooms before taking more walks.
   const calls=room.walkingRoute?1:2;
   if(planned+calls>remaining)break;
   batch.push(room);
   planned+=calls;
   cursor++;
  }
  await Promise.all(batch.filter(room=>!room.walkingRoute).map(room=>measure(room,'walking')));
  if(!stopped)await Promise.all(batch.filter(needsCar).slice(0,remaining).map(room=>measure(room,'car')));
 }
}

export async function handleSearch(body,{req,env=process.env,fetcher=fetch,store,calculateRoute=walkingRoute}={}){
 const text=typeof body?.query==='string'?body.query.trim():'';
 if(!text||text.length>1200)return {status:400,data:{error:'검색 조건은 1~1200자로 입력해 주세요.'}};
 if(body.demo===true)throw new HttpError(410,'가상 매물 검색은 종료되었습니다.');
 const hasJob=Object.hasOwn(body,'jobId');
 if(hasJob)requireCollector(req,env);
 const reader=readerAccess(req,env);
 const sharingEnabled=publicSavedListings(env);
 const savedOnly=!reader&&sharingEnabled;
 if(!reader&&!savedOnly&&env.DATA_RIGHTS_REVIEWED!=='true')throw new HttpError(401,'로그인이 필요합니다.');
 const hasConfirmed=Object.hasOwn(body,'confirmedConditions');
 const confirmed=body.confirmedConditions;
 if(hasConfirmed&&body.edits!=null){
  throw new HttpError(400,'확정한 검색 조건을 확인해 주세요.');
 }
 if(hasConfirmed&&confirmed?.location===null)return clarification(missingRegionTurn(confirmed),{status:'missing',candidates:[]});
 const fromTurn=hasConfirmed?buildConfirmedConditions(confirmed):null;
 const options={req,env,fetcher,store};
 const build=ai=>{
  try{return fromTurn||buildConditions(text,ai,body.edits,{resolveDestinationLater:true});}
  catch{throw new HttpError(400,'검색 조건의 값과 범위를 확인해 주세요.');}
 };
 let conditions=build(null);
 const name=hasConfirmed?confirmed.destination:body.edits?.destination||mentionedDestination(text);
 const destinationId=hasConfirmed&&confirmed.destination===null?null:body.destinationId;
 const wonju=location=>/(?:^|\s)원주시(?:\s|$)/u.test(location);
 const defaultForLimit=body.automaticRoutes===true&&!name&&conditions.maxCommuteMinutes!=null&&wonju(conditions.location);
 const selection=await searchDestination(destinationId||(defaultForLimit?defaultCommuteDestination.id:null),name,options);
 const place=selection.destination;
 // Resolve required inputs before AI reservations, inventory reads or route work.
 if(!hasConfirmed&&!body.edits?.location&&!place){
  const local=searchTurn({query:text});
  if(local.state==='clarify'&&local.kind==='region')return clarification(local,conditions.region);
 }
 // After clarification the original sentence may still mention a walking request the user removed.
 const needsDestination=()=>!place?.verified&&needsWalkingDestination(hasConfirmed?'':text,{...conditions,destination:name||null});
 const askDestination=()=>clarification(destinationTurn(text,conditionFields(conditions),{name:name||null,awaitingDestination:true}));
 if(needsDestination())return askDestination();
 // An ordinary location/price query can overlap its inventory read with AI.
 // Timing or destination language must finish clarification first.
 const initialLocation=conditions.location;
 const mayPrefetch=!savedOnly&&!hasConfirmed&&!hasJob&&!selection.explicit&&conditions.maxCommuteMinutes==null&&
  conditions.region.status==='resolved'&&!/(?:도보|걸어|통근|통학|출퇴근|직장|학교|캠퍼스|대중교통|자동차|시간|목적지|도착|까지|분)/.test(text);
 const pendingInventory=mayPrefetch?loadRegionInventory(initialLocation,options).catch(()=>null):null;
 let parsed;
 if(hasConfirmed)parsed={ai:null,parser:'confirmed',parserReason:'confirmed-search-conditions'};
 else if(savedOnly)parsed={ai:null,parser:'local',parserReason:'saved-listings'};
 else parsed=await analyzeSearch(text,options);
 if(parsed.ai)conditions=build(parsed.ai);
 if(needsDestination())return askDestination();
 conditions.destination=place?.name||name||null;
 conditions.destinationPlace=place;
 conditions.destinationStatus=selection.status;
 conditions.destinationVerified=Boolean(place?.verified);
 if(place&&(conditions.region.isDefault||conditions.region.status==='unsupported')&&place.region&&!hasConfirmed&&!body.edits?.location&&!parsed.ai?.location){
  const region=resolveLocation(place.region);
  if(region.status==='resolved'){conditions.region=region;conditions.location=region.location;}
 }
 if(!place&&selection.explicit)conditions.warnings.push('목적지 좌표를 확인할 수 없습니다. 주소를 선택해 주세요.');
 if(conditions.region.status!=='resolved')return {status:422,data:{error:'검색할 시·군·구와 동 이름을 확인해 주세요.',region:conditions.region}};
 let loaded;
 if(hasJob){const job=await collectionStatus(body.jobId,{req,env,fetcher,store,includeItems:true});if(job.state!=='SUCCEEDED')throw new HttpError(409,`수집 상태: ${job.state}`);loaded=jobInventory(job.items);}
 else {
  if(pendingInventory&&initialLocation===conditions.location)loaded=await pendingInventory;
  if(!loaded)loaded=await loadRegionInventory(conditions.location,options);
 }
 const coverage=regionalSummary(loaded,conditions.location);
 const automaticRoutes=body.automaticRoutes===true&&!hasJob&&(reader||sharingEnabled&&sameOriginRequest(req,env));
 const ranked=await rankWithRoutes(loaded.items,conditions,selection,options,
  {publicVisitor:!reader,automaticRoutes,cachedOnly:body.automaticRoutes===false},calculateRoute);
 // The default campus supplies display metrics without changing the search filters or ranking.
 const routeDisplayPlace=place||(!selection.explicit&&wonju(conditions.location)?defaultCommuteDestination:null);
 if(routeDisplayPlace&&(ranked.walking.status==='not-requested'||ranked.walking.status==='calculated')){
  const rooms=[...ranked.results,...ranked.unverified].filter(room=>!room.walkingRoute);
  const cached=await cachedListingWalks(rooms,routeDisplayPlace,options);
  for(const room of rooms){
   const route=cached.get(room.id);
   if(route)room.walkingRoute=route;
  }
  const settings=walkingSettings(env);
  const remaining=settings.maxPerSearch-ranked.walking.selectedCount;
  const caps=commuteCaps(conditions);
  if(automaticRoutes&&caps.car==null&&caps.transit==null&&conditions.transportMode!=='transit'&&settings.enabled&&
     settings.keyConfigured&&settings.dailyLimit>0&&remaining>0&&ranked.results.length){
   await loadSearchCommutes(ranked.results,routeDisplayPlace,options,calculateRoute,remaining);
  }
 }
 if(!reader?.canCollect){
  ranked.results=ranked.results.map(publicListing);
  ranked.unverified=ranked.unverified.map(publicListing);
 }
 const pendingRoute=ranked.unverified.some(item=>item.missingConditions.includes('이동시간'));
 const publicInventory=!reader?.canCollect&&(sharingEnabled||env.DATA_RIGHTS_REVIEWED==='true');
 return {status:200,data:{mode:'real',...parsed,ai:undefined,publicInventory,dataSource:loaded.source,coverage,conditions,routeDisplayPlace,count:loaded.items.length,nearCampusVerifiedCount:loaded.items.filter(x=>x.nearCampusVerified).length,...ranked,collectionNeeded:!ranked.results.length&&!pendingRoute&&['available','empty'].includes(coverage.state),notice:loaded.notice}};
}
export default endpoint('POST',(req,res,env)=>handleSearch(req.body,{req,env}));
