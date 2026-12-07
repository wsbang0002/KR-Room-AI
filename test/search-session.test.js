import assert from 'node:assert/strict';
import {createHash,randomBytes} from 'node:crypto';
import test from 'node:test';
import session from '../api/session.js';
import status from '../api/status.js';
import collect from '../api/collect.js';
import collectStatus from '../api/collect-status.js';
import listings from '../api/listings.js';
import integrations from '../api/integrations.js';
import inspectRedis from '../api/redis-inspect.js';
import {ACTOR_ID} from '../lib/collection.js';
import {handleConditions} from '../api/conditions.js';
import {handleSearch} from '../api/search.js';
import {handleWalking} from '../api/routes/walking.js';
import {searchDestinations} from '../lib/destinations.js';
import {inventoryOverview} from '../lib/inventory.js';
import {saveListings} from '../lib/listing-store.js';
import {issueSearchSession,searchSessionExpiry} from '../lib/search-session.js';
import {FakeRedis} from '../test-support/fake-redis.js';

const secret=()=>randomBytes(24).toString('base64url');
const cookieHeader=cookie=>cookie.split(';')[0];
const host='kr-room-ai.vercel.app';

async function call(handler,method,headers={},extra={}){
 const response={
  headers:{},setHeader(key,value){this.headers[key]=value;},
  status(code){this.code=code;return this;},json(value){this.body=value;}
 };
 await handler({method,headers:{host,...headers},...extra},response);
 return response;
}

test('session login authenticates once and gives the browser a private one-hour cookie, cleared on logout',async t=>{
 const key=secret();
 const before={ADMIN_API_KEY:process.env.ADMIN_API_KEY,VERCEL:process.env.VERCEL};
 Object.assign(process.env,{ADMIN_API_KEY:key,VERCEL:'1'});
 t.after(()=>{for(const [name,value] of Object.entries(before)){
  if(value===undefined)delete process.env[name];else process.env[name]=value;
 }});
 const sameOrigin={origin:'https://'+host,'sec-fetch-site':'same-origin'};
 const credentials={...sameOrigin,authorization:'Bearer '+key};
 assert.deepEqual((await call(session,'GET')).body,{authenticated:false});
 for(const authorization of ['Bearer '+secret(),key,undefined]){
  const rejected=await call(session,'POST',{...sameOrigin,authorization});
  assert.equal(rejected.code,401);
  assert.equal(rejected.headers['Set-Cookie'],undefined);
 }
 const foreign={origin:'https://another.vercel.app','sec-fetch-site':'same-site'};
 assert.equal((await call(session,'POST',{...credentials,...foreign})).code,403);
 const login=await call(session,'POST',credentials);
 assert.equal(login.code,200);
 assert.equal(login.headers['Cache-Control'],'no-store');
 assert.equal(login.body.authenticated,true);
 assert.ok(login.body.expiresAt<=Date.now()+3600_000&&login.body.expiresAt>Date.now()+3590_000);
 const issued=login.headers['Set-Cookie'];
 for(const attribute of ['__Host-knu_search=','; Path=/','; HttpOnly','; Secure','; SameSite=Strict','; Max-Age=3600']){
  assert.ok(issued.includes(attribute));
 }
 assert.ok(!JSON.stringify(login).includes(key));
 const headers={...sameOrigin,cookie:cookieHeader(issued)};
 assert.deepEqual((await call(session,'GET',headers)).body,login.body);
 assert.equal((await call(status,'GET',headers,{query:{scope:'admin'}})).code,401);
 assert.equal((await call(integrations,'POST',headers,{body:{service:'storage'}})).code,401);
 assert.equal((await call(inspectRedis,'GET',headers)).code,401);
 assert.equal((await call(collect,'POST',headers,{body:{}})).code,400);
 assert.equal((await call(session,'DELETE',{...headers,...foreign})).code,403);
 const logout=await call(session,'DELETE',headers);
 assert.equal(logout.code,200);
 assert.equal(logout.headers['Cache-Control'],'no-store');
 assert.deepEqual(logout.body,{authenticated:false});
 assert.ok(logout.headers['Set-Cookie'].includes('Max-Age=0'));
 assert.deepEqual((await call(session,'GET',{cookie:cookieHeader(logout.headers['Set-Cookie'])})).body,{authenticated:false});
 assert.equal((await call(collect,'POST',{...sameOrigin,cookie:cookieHeader(logout.headers['Set-Cookie'])},{body:{}})).code,401);
});

test('inventories, confirmed searches, conditions, and destinations accept a homepage session',async()=>{
 const env={ADMIN_API_KEY:secret(),AI_PROVIDER:'openrouter-free',OPENROUTER_API_KEY:'mock-only',DATA_RIGHTS_REVIEWED:'false'};
 const req={headers:{cookie:cookieHeader(issueSearchSession(env).cookie)}};
 const region='강원특별자치도 원주시 무실동',query='원주시 무실동 원룸';
 const store=new FakeRedis();
 await saveListings(store,[{id:'private-sample',rent:30,deposit:500,fee:4,room_type:'원룸',address:region}],region);
 const options={req,env,store,fetcher:()=>assert.fail('private inventory test must stay offline')};
 let generations=0;
 const conditions=await handleConditions({query},{...options,fetcher:async(url,init)=>{
  if(url==='https://openrouter.ai/api/v1/key')return Response.json({data:{is_free_tier:true}});
  assert.equal(url,'https://openrouter.ai/api/v1/chat/completions');
  assert.ok(JSON.parse(init.body).model.endsWith(':free'));
  generations++;
  return Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify({maxRent:40})}}]});
 }});
 assert.equal(conditions.interpretation.mode,'ai');
 assert.equal(generations,1);
 const result=await handleSearch({query,confirmedConditions:conditions.conditions},options);
 assert.deepEqual(result.data.results.map(room=>room.id),['private-sample']);
 assert.equal(result.data.publicInventory,false);
 const reader={headers:{cookie:cookieHeader(issueSearchSession(env,Date.now(),Date.now()+60_000).cookie)}};
 const shared=await handleSearch({query,confirmedConditions:conditions.conditions},
  {...options,req:reader,env:{...env,PUBLIC_SAVED_LISTINGS:'true'}});
 assert.equal(shared.data.publicInventory,true);
 const operator=await handleSearch({query,confirmedConditions:conditions.conditions},
  {...options,req:{headers:{authorization:'Bearer '+env.ADMIN_API_KEY}},env:{...env,PUBLIC_SAVED_LISTINGS:'true'}});
 assert.equal(operator.data.publicInventory,false);
 assert.equal((await inventoryOverview(req,options)).regions[0].count,1);
 assert.equal((await searchDestinations({query:'강원대 원주캠퍼스'},options)).destinations[0].id,'knu-wonju');
 assert.equal((await handleWalking({listingId:'private-sample',destinationId:'knu-wonju'},options)).reason,'disabled');
 await assert.rejects(handleWalking({listingId:'private-sample',destinationId:'knu-wonju',diagnostic:true},options),{status:401});
 const anonymous={headers:{}};
 assert.deepEqual(await inventoryOverview(anonymous,options),{state:'private',regions:[]});
 await assert.rejects(handleSearch({query,confirmedConditions:conditions.conditions},{...options,req:anonymous}),{status:401});
});

test('only signed same-origin sessions or admin bearer credentials can start and resume a shared collection',async t=>{
 const env={ADMIN_API_KEY:secret(),VERCEL:'1',PUBLIC_SAVED_LISTINGS:'true',DATA_RIGHTS_REVIEWED:'true',
  ENABLE_LIVE_COLLECTION:'true',APIFY_TOKEN:'mock-apify',APIFY_MONTHLY_BUDGET_USD:'10',APIFY_SOFT_STOP_USD:'9',APIFY_MAX_COST_USD:'0.51',
  UPSTASH_REDIS_REST_URL:'https://collection-session.invalid',UPSTASH_REDIS_REST_TOKEN:'mock-redis'};
 for(const [name,value] of Object.entries({...env,VERCEL_ENV:'production'})){
  const before=process.env[name];process.env[name]=value;
  t.after(()=>{if(before===undefined)delete process.env[name];else process.env[name]=before;});
 }
 const now=Date.now(),store=new FakeRedis(now);
 const cycle={startAt:new Date(now-86_400_000),endAt:new Date(now+86_400_000)};
 const calls=[];
 const run={id:'mockCollection',actId:ACTOR_ID,defaultDatasetId:'mockDataset',usageTotalUsd:.12};
 t.mock.method(globalThis,'fetch',async(url,init)=>{
  const path=new URL(url).pathname;
  calls.push({url,path,method:init.method||'GET'});
  if(url===env.UPSTASH_REDIS_REST_URL)return Response.json({result:await store.command(JSON.parse(init.body))});
  if(path==='/v2/users/me/limits')return Response.json({data:{
   limits:{maxMonthlyUsageUsd:10},current:{monthlyUsageUsd:0},monthlyUsageCycle:cycle}});
  if(path.includes('/acts/')&&init.method==='POST')return Response.json({data:{...run,status:'RUNNING'}});
  if(path==='/v2/actor-runs/mockCollection')return Response.json({data:{...run,status:'SUCCEEDED'}});
  if(path==='/v2/datasets/mockDataset/items')return Response.json([{id:'listing1',rent:32,address:'서울특별시 관악구 봉천동'}]);
  assert.fail('unexpected external service in mock: '+path);
 });
 const sameOrigin={origin:'https://'+host,'sec-fetch-site':'same-origin'};
 const cookie=cookieHeader(issueSearchSession(env).cookie);
 const signed={...sameOrigin,cookie};
 const expired=cookieHeader(issueSearchSession(env,now-7200_000).cookie);
 const rotated=cookieHeader(issueSearchSession({...env,ADMIN_API_KEY:secret()}).cookie);
 const invalid=cookie.slice(0,-1)+(cookie.endsWith('x')?'y':'x');
 for(const denied of [{},{cookie:expired},{cookie:invalid},{cookie:rotated},
   {...signed,origin:'https://unrelated.test'},{...signed,'sec-fetch-site':'same-site'},
   {...signed,'sec-fetch-site':'cross-site'},{...signed,authorization:'Bearer invalid'},
   {...signed,authorization:env.ADMIN_API_KEY}]){
  assert.equal((await call(collect,'POST',denied,{body:{}})).code,401);
  assert.equal((await call(collectStatus,'GET',denied)).code,401);
  assert.equal((await call(collectStatus,'GET',denied,{query:{active:'1'}})).code,401);
  assert.equal((await call(listings,'GET',denied)).code,401);
  assert.equal((await call(status,'GET',denied,{query:{scope:'collection-budget'}})).code,401);
 }
 assert.equal(calls.length,0);
 const budget=await call(status,'GET',signed,{query:{scope:'collection-budget'}});
 assert.equal(budget.code,200);assert.equal(budget.body.code,'AVAILABLE');
 const adminHeaders={authorization:'Bearer '+env.ADMIN_API_KEY};
 const query={body:{query:'서울 관악구 원룸'}};
 const started=await Promise.all([call(collect,'POST',adminHeaders,query),call(collect,'POST',signed,query)]);
 for(const reply of started)assert.equal(reply.code,202,JSON.stringify(reply.body));
 const {jobId,requestId}=started[0].body;
 assert.equal(started[1].body.jobId,jobId);assert.equal(started[1].body.requestId,requestId);
 assert.equal(started.filter(reply=>reply.body.cached).length,1);
 const legacyOwner=createHash('sha256').update(env.ADMIN_API_KEY).digest('hex').slice(0,20);
 assert.equal((await store.get('knuroom:collect:'+jobId)).user,legacyOwner);
 const active=await call(status,'GET',signed,{query:{scope:'collection-budget'}});
 assert.equal(active.body.code,'ACTIVE');
 // A fresh page only has its login cookie. Resume the old run without a receipt or search.
 const progress=await call(collectStatus,'GET',signed,{query:{active:'1'}});
 assert.equal(progress.code,200);assert.equal(progress.body.persistedCount,1);
 assert.equal(progress.body.jobId,jobId);
 assert.equal(progress.body.costSettled,true);
 assert.deepEqual((await call(collectStatus,'GET',adminHeaders,{query:{active:'1'}})).body,{state:'IDLE'});
 for(const access of [adminHeaders,signed]){
  const result=await call(listings,'GET',access,{query:{jobId}});
  assert.equal(result.code,200);
  assert.deepEqual(result.body.items.map(item=>item.id),['listing1']);
 }
 assert.equal(calls.filter(call=>call.path.includes('/acts/')&&call.method==='POST').length,1);
 assert.equal(calls.filter(call=>call.path.includes('/datasets/')).length,1);
});

test('expired, altered, cross-origin, or key-rotated session cookies cannot unlock searches',()=>{
 const now=Date.now(),env={ADMIN_API_KEY:secret(),VERCEL:'1'};
 const session=issueSearchSession(env,now);
 const cookie=cookieHeader(session.cookie);
 const req={headers:{cookie,host,origin:'https://'+host}};
 assert.equal(searchSessionExpiry(req,env,now),session.expiresAt);
 assert.equal(searchSessionExpiry(req,env,session.expiresAt),null);
 assert.equal(searchSessionExpiry(req,{...env,ADMIN_API_KEY:secret()},now),null);
 const altered=cookie.slice(0,-1)+(cookie.endsWith('a')?'b':'a');
 for(const headers of [{cookie:altered},{origin:'https://unrelated.test'},{'sec-fetch-site':'cross-site'}]){
  assert.equal(searchSessionExpiry({headers:{...req.headers,...headers}},env,now),null);
 }
});

function presentationSetup(t){
 const key=secret();
 const env={ADMIN_API_KEY:key,VERCEL:'1',PUBLIC_SAVED_LISTINGS:'false',DATA_RIGHTS_REVIEWED:'false',
  UPSTASH_REDIS_REST_URL:'https://pin-test.invalid',UPSTASH_REDIS_REST_TOKEN:'mock-token'};
 for(const [name,value] of Object.entries({...env,VERCEL_ENV:'production'})){
  const previous=process.env[name];
  process.env[name]=value;
  t.after(()=>{if(previous===undefined)delete process.env[name];else process.env[name]=previous;});
 }
 const store=new FakeRedis(Date.UTC(2026,10,30,12,0,0));
 t.mock.method(Date,'now',()=>store.now);
 t.mock.method(globalThis,'fetch',async(url,init)=>{
  assert.equal(url,env.UPSTASH_REDIS_REST_URL,'PIN tests only use the mock Redis endpoint');
  return Response.json({result:await store.command(JSON.parse(init.body))});
 });
 const headers={host,origin:'https://'+host,'sec-fetch-site':'same-origin','content-type':'application/json'};
 const adminHeaders={...headers,authorization:'Bearer '+key};
 return {env,store,headers,adminHeaders,
  configure:pin=>call(session,'PUT',adminHeaders,{body:{pin}}),
  login:pin=>call(session,'POST',{...headers,authorization:'Bearer '+pin})};
}

test('administrator provisions one 24-hour presentation PIN; an existing homepage cookie cannot provision it',async t=>{
 const {store,headers,adminHeaders,configure,login,env}=presentationSetup(t);
 const pin='0371';
 const ordinary=await login(env.ADMIN_API_KEY);
 assert.equal(ordinary.code,200);
 assert.equal((await call(collect,'POST',{...headers,cookie:cookieHeader(ordinary.headers['Set-Cookie'])},{body:{}})).code,400);
 for(const denied of [headers,{...headers,authorization:'Bearer '+pin},
  {...headers,cookie:cookieHeader(ordinary.headers['Set-Cookie'])}]){
  assert.equal((await call(session,'PUT',denied,{body:{pin}})).code,401);
 }
 assert.equal((await call(session,'PUT',{...adminHeaders,origin:'https://unrelated.test'},{body:{pin}})).code,403);
 for(const invalid of ['371','Ab13',371]){
  assert.equal((await configure(invalid)).code,400);
 }
 assert.equal(store.data.size,0);
 const setup=await configure(pin);
 assert.equal(setup.code,200);
 assert.equal(setup.body.expiresAt,store.now+86_400_000);
 assert.equal(setup.headers['Cache-Control'],'no-store');
 assert.equal(setup.headers['Set-Cookie'],undefined);
 assert.equal(await store.command(['TTL','knuroom:presentation:pin']),86_400);
 assert.ok(!JSON.stringify(setup.body).includes(JSON.stringify(pin)));
 assert.ok(!store.read('knuroom:presentation:pin').includes(JSON.stringify(pin)));
});

test('presentation login grants private saved-listing access with a signed one-hour reader cookie',async t=>{
 const {env,store,headers,configure,login}=presentationSetup(t);
 const pin='0371';
 await configure(pin);
 const foreign=await call(session,'POST',{...headers,origin:'https://unrelated.test',authorization:'Bearer '+pin});
 assert.equal(foreign.code,403);
 assert.equal(foreign.headers['Set-Cookie'],undefined);
 const result=await login(pin);
 assert.equal(result.code,200);
 assert.equal(result.body.authenticated,true);
 assert.equal(result.body.canCollect,false);
 assert.equal(result.body.expiresAt,store.now+3_600_000);
 const issued=result.headers['Set-Cookie'];
 for(const flag of ['__Host-knu_search=','; HttpOnly','; SameSite=Strict','; Secure','; Max-Age=3600']){
  assert.ok(issued.includes(flag));
 }
 const access={...headers,cookie:cookieHeader(issued)};
 assert.deepEqual((await call(session,'GET',access)).body,result.body);
 const region='강원특별자치도 원주시 무실동';
 await saveListings(store,[{id:'presentation-room',address:region,rent:40,deposit:100,fee:3}],region);
 const options={env,store,fetcher:()=>assert.fail('private inventory must be read from test Redis')};
 assert.deepEqual(await inventoryOverview({headers:{}},options),{state:'private',regions:[]});
 const overview=await inventoryOverview({headers:access},options);
 assert.ok(overview.regions.some(item=>item.count===1));
 assert.equal((await call(collect,'POST',access,{body:{query:'서울 관악구 원룸'}})).code,401);
 assert.equal((await call(collect,'POST',access,{body:{action:'sync-existing'}})).code,401);
 assert.equal((await call(status,'GET',access,{query:{scope:'admin'}})).code,401);
 assert.equal((await call(inspectRedis,'GET',access)).code,401);
 const altered=access.cookie.slice(0,-1)+(access.cookie.endsWith('X')?'Y':'X');
 const promoted=access.cookie.replace('=reader.','=');
 assert.notEqual(promoted,access.cookie);
 for(const denied of [{...access,cookie:promoted},{...access,cookie:altered},{...access,origin:'https://unrelated.test'}]){
  assert.equal((await call(session,'GET',denied)).body.authenticated,false);
 }
 process.env.ADMIN_API_KEY=secret();
 assert.equal((await call(session,'GET',access)).body.authenticated,false);
 process.env.ADMIN_API_KEY=env.ADMIN_API_KEY;
 store.now=result.body.expiresAt;
 assert.equal((await call(session,'GET',access)).body.authenticated,false);
});

test('rotating the PIN rejects its predecessor and a late login is capped at PIN expiry',async t=>{
 const {store,headers,configure,login}=presentationSetup(t);
 await configure('0371');
 const rotated=await configure('6285');
 assert.equal((await login('0371')).code,401);
 store.now=rotated.body.expiresAt-11_000;
 const late=await login('6285');
 assert.equal(late.code,200);
 assert.equal(late.body.expiresAt,rotated.body.expiresAt);
 assert.match(late.headers['Set-Cookie'],/; Max-Age=11(?:;|$)/);
 store.now=rotated.body.expiresAt;
 const expired=await login('6285');
 assert.equal(expired.code,401);
 assert.equal(expired.headers['Set-Cookie'],undefined);
 assert.equal((await call(session,'GET',{...headers,cookie:cookieHeader(late.headers['Set-Cookie'])})).body.authenticated,false);
});

test('five bad presentation PINs block even a correct PIN for the rest of the minute',async t=>{
 const {store,configure,login,env}=presentationSetup(t);
 await configure('0371');
 for(let student=0;student<7;student++){
  const reply=await login('0371');
  assert.equal(reply.code,200,'students sharing a network may reuse a valid presentation PIN');
 }
 const wrong=await Promise.all(Array.from({length:5},()=>login('9999')));
 for(const reply of wrong){assert.equal(reply.code,401);assert.equal(reply.headers['Set-Cookie'],undefined);}
 const limited=await login('0371');
 assert.equal(limited.code,429);
 assert.equal(limited.headers['Set-Cookie'],undefined);
 assert.equal((await login(env.ADMIN_API_KEY)).code,200,'the administrator key uses the regular login path');
 store.now+=60_001;
 assert.equal((await login('0371')).code,200);
});

test('presentation PIN login fails closed on Redis errors while operator login remains available',async t=>{
 const {configure,login,env}=presentationSetup(t);
 assert.equal((await configure('0371')).code,200);
 t.mock.method(globalThis,'fetch',async()=>{throw Error('mock Redis unavailable');});
 const blocked=await login('0371');
 assert.equal(blocked.code,503);
 assert.equal(blocked.headers['Set-Cookie'],undefined);
 assert.equal((await login(env.ADMIN_API_KEY)).code,200);
});

test('presentation searches return public fields for matching rooms and candidates with unknown fees',async t=>{
 const {store,env,headers,adminHeaders,configure,login}=presentationSetup(t);
 await configure('0371');
 const sessionCookie=cookieHeader((await login('0371')).headers['Set-Cookie']);
 const query='원주시 무실동 관리비 포함 월 50만원 이하 원룸';
 for(const [id,fee] of [['matched',5],['candidate',null]]){
  const record={id,fee,roomType:'원룸',rent:35,deposit:100,address:'강원특별자치도 원주시 무실동',
   runId:'private-run',sourceDatasetId:'private-dataset',privateNote:'private-contact',
   url:'https://www.dabangapp.com/room/'+id+'?internal=private-query#private-fragment'};
  store.write('knuroom:listing:'+id,JSON.stringify(record));
 }
 const searchWith=access=>handleSearch({query},{env,store,req:{headers:access},
  fetcher:()=>assert.fail('saved rooms need no network request')});
 const {data}=await searchWith({...headers,cookie:sessionCookie});
 assert.deepEqual(data.results.map(room=>room.id),['matched']);
 assert.deepEqual(data.unverified.map(room=>room.id),['candidate']);
 for(const room of [...data.results,...data.unverified]){
  assert.equal(room.url,'https://www.dabangapp.com/room/'+room.id);
  for(const key of ['runId','sourceDatasetId','privateNote'])assert.ok(!Object.hasOwn(room,key));
 }
 const operator=await searchWith(adminHeaders);
 assert.equal(operator.data.results[0].runId,'private-run');
 assert.equal(operator.data.unverified[0].runId,'private-run');
});
