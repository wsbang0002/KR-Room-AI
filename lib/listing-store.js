import {normalize} from './core.js';
import {locationMatch,resolveLocation} from './regions.js';
import {HttpError} from './security.js';
export const listingKey=id=>{if(typeof id!=='string'||!id||id.length>180)throw new HttpError(400,'잘못된 매물 ID');return `knuroom:listing:${encodeURIComponent(id)}`;};
export const regionKey=region=>`knuroom:region:${encodeURIComponent(region)}:listings`;
export const listingRevisionKey='knuroom:metadata:listing-revision';
const UPSERT=`
if KEYS[5] and redis.call('GET',KEYS[5])~=ARGV[3] then return 0 end
local old=redis.call('GET',KEYS[1]);local item=cjson.decode(ARGV[1]);
if old then
 local prev=cjson.decode(old)
 -- A delayed live recovery may finish after a newer Dataset observation was imported.
 if type(prev.sourceDatasetId)=='string' and type(prev.lastSeenAt)=='string' and prev.lastSeenAt>ARGV[4] then return 1 end
 if type(prev.firstCollectedAt)=='string' then item.firstCollectedAt=prev.firstCollectedAt end
end
redis.call('INCR',KEYS[4])
redis.call('SET',KEYS[1],cjson.encode(item))
redis.call('SADD',KEYS[2],KEYS[1]);redis.call('SET',KEYS[3],ARGV[2]);return 1`;
const GUARDED_CACHE=`
if redis.call('GET',KEYS[2])~=ARGV[1] then return 0 end
redis.call('SET',KEYS[1],ARGV[2],'EX',ARGV[3]);return 1`;
export async function saveListings(db,items,region,{now=new Date().toISOString(),runId=null,cacheTtl=86400,receipt}={}){
 const validRegion=resolveLocation(region);if(validRegion.status!=='resolved')throw new HttpError(422,'저장 지역 확인이 필요합니다.');
 const dedup=[...new Map(items.map(raw=>({...normalize(raw),firstCollectedAt:raw.firstCollectedAt||null})).filter(r=>r.id&&r.rent!=null).map(r=>[r.id,r])).values()];
 const observedMs=Date.parse(now),observedISO=Number.isFinite(observedMs)?new Date(observedMs).toISOString():'';
 for(const r of dedup){const record={...r,monthlyTotal:r.fee==null?null:r.rent+r.fee,searchRegion:validRegion.location,firstCollectedAt:r.firstCollectedAt||r.collectedAt||now,lastSeenAt:now,syncStatus:'current',runId,availability:'unverified'};
  const keys=[listingKey(r.id),regionKey(validRegion.location),'knuroom:metadata:last-sync',listingRevisionKey];
  if(receipt)keys.push(receipt.key);
  const written=await db.command(['EVAL',UPSERT,keys.length,...keys,JSON.stringify(record),now,receipt?.raw||'',observedISO]);
  if(written!==1)return false;
 }
 const key='knuroom:cache:region:'+encodeURIComponent(validRegion.location);
 const cache={ids:dedup.map(r=>r.id),updatedAt:now};
 if(receipt){
  const written=await db.command(['EVAL',GUARDED_CACHE,2,key,receipt.key,receipt.raw,JSON.stringify(cache),cacheTtl]);
  if(written!==1)return false;
 }else await db.set(key,cache,cacheTtl);
 return dedup.length;
}
export async function storedListings(db,region,{now=Date.now(),staleDays=7}={}){
 // A region set is an index, not evidence that a source listing matches that place.
 const names=region.split(' '),levels=names.map((_,i)=>names.slice(0,i+1).join(' '));
 // Search all saved regional indexes (bounded) to support broad and narrow searches.
 const indexes=await scanKeys(db,'knuroom:region:*:listings');
 const relevant=indexes.filter(k=>{const label=decodeURIComponent(k.slice('knuroom:region:'.length,-':listings'.length));return label===region||label.startsWith(region+' ')||levels.includes(label);});
 const keys=new Set();for(const key of relevant){const members=await db.command(['SMEMBERS',key]);for(const id of members||[])id.startsWith('knuroom:listing:')&&keys.add(id);}
 if(keys.size>5000)throw new HttpError(503,'저장 매물 범위를 더 좁혀 주세요.');
 return (await readListingKeys(db,[...keys],now,staleDays)).filter(item=>locationMatch(item,region)!=='mismatch');
}

async function readListingKeys(db,keys,now,staleDays){
 if(keys.length>5000){
  const error=new HttpError(503,'저장 매물 범위를 더 좁혀 주세요.');
  error.code='INVENTORY_TOO_LARGE';throw error;
 }
 const items=[];
 for(let start=0;start<keys.length;start+=100){
  const batch=keys.slice(start,start+100);
  const values=await db.command(['MGET',...batch]);
  if(!Array.isArray(values)||values.length!==batch.length)throw new HttpError(503,'저장 매물을 확인할 수 없습니다.');
  for(const value of values){
   if(value==null)continue;
   const item=JSON.parse(value);
   if(!item?.id)throw new HttpError(503,'매물 저장 형식을 확인할 수 없습니다.');
   const seen=Date.parse(item.lastSeenAt);
   items.push({...item,syncStatus:Number.isFinite(seen)?(now-seen>staleDays*86400000?'stale':'current'):'unknown'});
  }
 }
 return items;
}

export async function allStoredListings(db,{now=Date.now(),staleDays=7}={}){
 const keys=await scanKeys(db,'knuroom:listing:*');
 return readListingKeys(db,keys,now,staleDays);
}
export async function scanKeys(db,pattern='*',{maxPages=200}={}){
 let cursor='0';const keys=new Set();for(let i=0;i<maxPages;i++){const page=await db.command(['SCAN',cursor,'MATCH',pattern,'COUNT',100]);if(!Array.isArray(page)||!Array.isArray(page[1]))throw new HttpError(503,'Redis SCAN 응답 오류');cursor=String(page[0]);page[1].forEach(k=>keys.add(k));if(cursor==='0')return [...keys];}throw new HttpError(503,'SCAN 범위를 초과했습니다. 기존 키는 변경하지 않았습니다.');
}
export async function inspectRedis(db){
 if(await db.command(['PING'])!=='PONG')throw new HttpError(503,'Redis PING 실패');
 const keys=await scanKeys(db);return {connected:true,checkedAt:new Date().toISOString(),keyCount:keys.length,existingKeys:keys,knuKeys:keys.filter(k=>k.startsWith('knuroom:')).length,note:'기존 키의 값은 읽거나 삭제하지 않았습니다.'};
}
export async function backupListings(db){const keys=await scanKeys(db,'knuroom:listing:*');const listings=[];for(const key of keys){const item=await db.get(key);if(item)listings.push(item);}return {format:'knuroom-listings-v1',createdAt:new Date().toISOString(),listings};}
export async function restoreListings(db,backup){
 if(backup?.format!=='knuroom-listings-v1'||!Array.isArray(backup.listings)||backup.listings.length>5000)throw new HttpError(400,'백업 형식 오류');
 // Validate the entire document before any writes; never execute supplied Redis keys.
 for(const item of backup.listings){listingKey(item?.id);if(resolveLocation(item.searchRegion).status!=='resolved')throw new HttpError(400,'백업 매물 지역 오류');}
 let count=0;for(const item of backup.listings)count+=await saveListings(db,[item],item.searchRegion,{now:item.lastSeenAt||backup.createdAt});return {restored:count};
}
