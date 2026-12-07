import {publicWalking,publicWalkingPlaces} from '../../lib/public-walking.js';
import {loadListings} from '../../lib/apify.js';
import {listingOrigin,normalize} from '../../lib/core.js';
import {getDestination} from '../../lib/destinations.js';
import {withDatasetOrigin} from '../../lib/inventory.js';
import {listingKey} from '../../lib/listing-store.js';
import {sameOriginRequest} from '../../lib/search-session.js';
import {admin,endpoint,HttpError,inventoryReader,publicSavedListings,readerAccess,requireReader} from '../../lib/security.js';
import {redis} from '../../lib/store.js';
import {listingRouteSettings,unconfirmedRoute,validWalkingPoint,walkingRoute} from '../../lib/walking.js';

const fields=new Set(['listingId','destinationId','diagnostic','confirmFreePlan','mode']);

export async function handleWalking(body,{req,env=process.env,store,fetcher=fetch}={}){
 if(body&&Object.hasOwn(body,'publicOriginId')){
  if(!sameOriginRequest(req,env))throw new HttpError(403,'사이트에서 다시 시도해 주세요.');
  return publicWalking(body,{req,env,store,fetcher});
 }
 if(body?.diagnostic===true)admin(req,env);
 else inventoryReader(req,env);
 if(!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).some(key=>!fields.has(key))||
    ('diagnostic' in body&&typeof body.diagnostic!=='boolean')||
    ('confirmFreePlan' in body&&(body.diagnostic!==true||typeof body.confirmFreePlan!=='boolean'))){
  throw new HttpError(400,'매물 ID와 목적지 ID를 입력하세요.');
 }
 const {listingId,destinationId,diagnostic=false,confirmFreePlan=false,mode='walking'}=body;
 if(!['walking','car','bus'].includes(mode)||(mode!=='walking'&&(diagnostic||'confirmFreePlan' in body))){
  throw new HttpError(400,'매물에서 조회할 이동수단을 확인하세요.');
 }
 // Public clients open KakaoMap directions without spending a transit API request.
 if(mode==='bus'&&publicSavedListings(env))requireReader(req,env);
 const key=listingKey(listingId);
 if(typeof destinationId!=='string'||!destinationId.trim()||destinationId.length>180){
  throw new HttpError(400,'목적지 ID를 확인하세요.');
 }
 const settings=listingRouteSettings(mode,env);
 const unavailable=reason=>unconfirmedRoute(reason,mode,settings.provider);
 const manualApproval=diagnostic&&confirmFreePlan&&settings.oneShotAllowed;
 if(!(diagnostic?settings.diagnosticEnabled||manualApproval:settings.enabled))return unavailable('disabled');
 if(!settings.keyConfigured)return unavailable('missing-key');

 let db,listing,destination;
 try{
  db=store||redis(env,fetcher);
  listing=await db.get(key);
  destination=await getDestination(destinationId,{store:db,env,fetcher});
 }catch{return unavailable('redis-unavailable');}
 if(!destination?.verified)throw new HttpError(404,'좌표가 확인된 목적지를 선택하세요.');
 if(listing?.id===listingId)listing={...listing,...listingOrigin(listing)};
 if(!validWalkingPoint(listing)){
  const loaded=await loadListings({env,fetcher});
  listing=withDatasetOrigin(listing,loaded.items.find(item=>item.id===listingId));
 }
 if(listing?.id!==listingId)throw new HttpError(404,'매물을 찾을 수 없습니다.');
 if(!readerAccess(req,env)){
  const published=normalize(listing);
  if(published.rent==null||(published.priceType&&!['월세','MONTHLY_RENT'].includes(published.priceType))){
   throw new HttpError(404,'공개 매물을 찾을 수 없습니다.');
  }
 }
 return walkingRoute(listing,destination,{req,env,store:db,fetcher,diagnostic,confirmFreePlan,mode});
}

// A route's string status is application data. Only the endpoint wrapper sets HTTP status.
const calculate=endpoint('POST',async(req,res,env)=>({data:await handleWalking(req.body,{req,env})}));
const places=endpoint('GET',(req,res,env)=>{
 if(publicSavedListings(env))inventoryReader(req,env);
 if(req.query?.places!=='public')throw new HttpError(400,'공개 장소 목록을 선택해 주세요.');
 return publicWalkingPlaces();
});
export default function walking(req,res){return (req.method==='GET'?places:calculate)(req,res);}
