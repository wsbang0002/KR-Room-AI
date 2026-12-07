import {endpoint} from '../lib/security.js';
import {collectionStatus} from '../lib/collection.js';
import {recommend} from '../lib/recommend.js';
export default endpoint('GET',async(req,res,env)=>{const job=await collectionStatus(req.query?.jobId,{req,env,includeItems:true});return {...job,...recommend(job.items,job.conditions)};});
