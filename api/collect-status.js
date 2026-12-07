import {endpoint} from '../lib/security.js';
import {activeCollectionStatus,collectionStatus} from '../lib/collection.js';
import {pollEmptyRegion} from '../lib/public-region.js';

export default endpoint('GET',async(req,res,env)=>{
 if(Object.hasOwn(req.query||{},'region'))return pollEmptyRegion(req.query,{req,env});
 const result=req.query?.active==='1'
  ? await activeCollectionStatus({req,env})
  : await collectionStatus(req.query?.jobId,{req,env,includeItems:true});
 const {items,...status}=result;
 return items ? {...status,persistedCount:items.length} : status;
});
