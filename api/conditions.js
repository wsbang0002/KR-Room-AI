import {isFreshTurn,searchTurn} from '../lib/search-turn.js';
import {unsupportedConditions,validateAI} from '../lib/conditions.js';
import {analyzeSearch,selectedProvider} from '../lib/gemini.js';
import {authenticatedReader,endpoint,publicSavedListings} from '../lib/security.js';

import {fallbackReason} from '../lib/analysis-status.js';

export async function handleConditions(body,{req,env=process.env,fetcher=fetch,store,analyze=analyzeSearch}={}){
 const authenticated=Boolean(authenticatedReader(req,env));
 const local=searchTurn(body);
 const fresh=isFreshTurn(body.query);
 const picked=Object.hasOwn(body,'locationOverride');
 const input=picked?(body.query||body.pending?.query||''):!fresh&&body.pending?.query?body.pending.query:body.query;
 const unsupported=unsupportedConditions(input);
 const report=(turn,mode,reason)=>({...turn,interpretation:{mode,unsupported,...(reason?{reason}:{})}});
 const provider=selectedProvider(env);
 const continuation=!fresh&&(body.previous||body.pending);
 if(picked||local.state!=='ready'||continuation||provider==='local')return report(local,'local');
 if(!authenticated&&(publicSavedListings(env)||env.DATA_RIGHTS_REVIEWED!=='true'||provider!=='openrouter-free'))return report(local,'local');
 try{
  const result=await analyze(body.query,{req,env,fetcher,store,publicFree:!authenticated});
  if(validateAI(result.ai)&&Object.values(result.ai).some(value=>value!=null)){
   return report(searchTurn(body,{ai:result.ai}),'ai');
  }
  return report(local,'fallback',fallbackReason(result,provider));
 }catch{
  return report(local,'fallback','unavailable');
 }
}
export default endpoint('POST',(req,res,env)=>handleConditions(req.body,{req,env}));
