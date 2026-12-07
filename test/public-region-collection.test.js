import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import collect from '../api/collect.js';
import collectStatus from '../api/collect-status.js';
import {ensureEmptyRegion,pollEmptyRegion} from '../lib/public-region.js';
import {listingKey,saveListings} from '../lib/listing-store.js';
import {ACTOR_ID} from '../lib/collection.js';
import {FakeRedis} from '../test-support/fake-redis.js';

const location='서울특별시 관악구';
const body={action:'ensure-region',location};
const req={headers:{host:'example.test',origin:'https://example.test','sec-fetch-site':'same-origin'}};
const sample={id:'public-room',rent:91,room_type:'투룸',address:location+' 봉천동'};

function fixture({rows=[],pageTotal,spent=0,hard=10,offline=false,collected=[sample]}={}){
 const env={PUBLIC_SAVED_LISTINGS:'true',ENABLE_LIVE_COLLECTION:'true',VERCEL:'1',
  ADMIN_API_KEY:'private-test-credential-for-collection',APIFY_TOKEN:'mock-api-token',
  APIFY_DATASET_ID:'fixed'+randomUUID().replaceAll('-',''),UPSTASH_REDIS_REST_URL:'https://redis.invalid',
  UPSTASH_REDIS_REST_TOKEN:'mock-redis-token'};
 const store=new FakeRedis(),calls=[];
 const cycle={startAt:new Date(store.now-86400_000),endAt:new Date(store.now+86400_000)};
 const fetcher=async(url,init={})=>{
  const {pathname}=new URL(url);calls.push({path:pathname,method:init.method||'GET'});
  if(pathname==='/v2/datasets/'+env.APIFY_DATASET_ID+'/items'){
   return offline?new Response(null,{status:503}):Response.json(rows,{headers:pageTotal===undefined?{}:{'x-apify-pagination-total':String(pageTotal)}});
  }
  if(pathname==='/v2/users/me/limits')return Response.json({data:{current:{monthlyUsageUsd:spent},limits:{maxMonthlyUsageUsd:hard},monthlyUsageCycle:cycle}});
  if(pathname.includes('/acts/')&&init.method==='POST'){
   const fixed=JSON.parse(init.body);
   assert.equal(fixed.maxResults,20);assert.equal(fixed.place,location);
   assert.equal(fixed.rentMax,undefined);assert.equal(fixed.depositMax,undefined);
   assert.equal(new URL(url).searchParams.get('maxTotalChargeUsd'),'0.51');
   return Response.json({data:{id:'publicRun',actId:ACTOR_ID,status:'RUNNING'}});
  }
  if(pathname==='/v2/actor-runs/publicRun')return Response.json({data:{id:'publicRun',actId:ACTOR_ID,
   status:'SUCCEEDED',defaultDatasetId:'publicData',finishedAt:new Date().toISOString(),usageTotalUsd:.1}});
  if(pathname==='/v2/datasets/publicData/items')return Response.json(collected);
  throw Error('Unexpected mock request');
 };
 const starts=()=>calls.filter(call=>call.method==='POST').length;
 return {options:{req,env,store,fetcher},store,calls,starts};
}

test('anonymous HTTP ensure and poll share a bounded region-only Actor and persist its verified results',async t=>{
 const f=fixture();
 for(const [key,value] of Object.entries({...f.options.env,VERCEL_ENV:'production'})){
  const prior=process.env[key];process.env[key]=value;
  t.after(()=>{if(prior===undefined)delete process.env[key];else process.env[key]=prior;});
 }
 t.mock.method(globalThis,'fetch',async(url,init)=>{
  if(url===f.options.env.UPSTASH_REDIS_REST_URL)return Response.json({result:await f.store.command(JSON.parse(init.body))});
  return f.options.fetcher(url,init);
 });
 async function call(handler,method,input){
  const response={setHeader(){},status(code){this.code=code;return this;},json(data){this.data=data;}};
  await handler({...req,method,...input},response);return response;
 }
 const submissions=await Promise.all([call(collect,'POST',{body}),call(collect,'POST',{body})]);
 for(const submission of submissions){
  assert.ok([200,202].includes(submission.code));
  assert.ok(['pending','saved'].includes(submission.data.state));
 }
 f.store.now+=4000;
 const polled=await call(collectStatus,'GET',{query:{region:location}});
 assert.deepEqual(polled.data,{state:'saved',persistedCount:1});
 assert.equal((await f.store.get(listingKey(sample.id))).id,sample.id);
 assert.equal(await f.store.command(['TTL',listingKey(sample.id)]),-1);
 assert.equal(f.starts(),1);
 for(const denied of [{query:{region:location,jobId:'arbitrary'}},{query:{region:location,active:'1'}}]){
  assert.equal((await call(collectStatus,'GET',denied)).code,400);
 }
 assert.equal((await call(collectStatus,'GET',{query:{jobId:'arbitrary'}})).code,401);
 assert.equal((await call(collect,'POST',{body:{query:'서울 관악구'}})).code,401);
});

test('a saved unfiltered or stale listing, an unknown address, partial pages and provider or Redis failures cannot start an Actor',async()=>{
 for(const [params,stored,expected='unavailable'] of [
  [{},sample,'saved'],[{}, {...sample,priceType:'LEASE',lastSeenAt:'2020-01-01T00:00:00Z'},'saved'],
  [{rows:[sample]},null,'existing'],[{rows:[{...sample,address:'미확인'}]}],
  [{rows:[],pageTotal:200}],[{rows:[],pageTotal:'invalid'}],[{offline:true}],
  [{rows:[{...sample,address:'부산광역시 금정구 구서동'},{id:'missing-data'}]}]
 ]){
  const f=fixture(params);
  if(stored)f.store.write(listingKey(stored.id),JSON.stringify(stored));
  const result=await ensureEmptyRegion(body,f.options);
  assert.equal(result.state,expected);
  assert.equal((await pollEmptyRegion({region:location},f.options)).state,expected);
  if(expected==='saved')assert.equal(result.persistedCount,1);
  assert.equal(f.starts(),0);assert.ok(!f.calls.some(call=>call.path.endsWith('/limits')));
  if(stored&&expected==='saved')assert.equal(f.calls.length,0);
 }
 const f=fixture();
 const broken={command(){throw Error('private Redis detail');}};
 assert.equal((await ensureEmptyRegion(body,{...f.options,store:broken})).state,'unavailable');
 assert.equal(f.starts(),0);
});

test('unsupported scopes, arbitrary job fields, cross-origin requests and unavailable budget reject pre-admission',async()=>{
 const f=fixture();
 for(const invalid of [{...body,location:'서울특별시'},{...body,location:'중앙동'},{...body,location:'관악구'},
   {...body,jobId:'foreign'},{...body,maxRent:5},{...body,roomTypes:['ONE_ROOM']},
   {...body,actorId:'arbitrary'},{...body,location:['서울특별시 관악구']}]){
  await assert.rejects(ensureEmptyRegion(invalid,f.options),{status:400});
 }
 await assert.rejects(ensureEmptyRegion(body,{...f.options,req:{headers:{...req.headers,origin:'https://other.example'}}}),{status:403});
 await assert.rejects(pollEmptyRegion({region:location},{...f.options,env:{...f.options.env,PUBLIC_SAVED_LISTINGS:'false'}}),{status:403});
 assert.equal((await ensureEmptyRegion(body,{...f.options,env:{...f.options.env,ENABLE_LIVE_COLLECTION:'false'}})).state,'blocked');
 assert.equal(f.calls.length,0);
 for(const settings of [{spent:8.5},{spent:4.1,hard:5},{hard:11}]){
  const limited=fixture(settings),result=await ensureEmptyRegion(body,limited.options);
  assert.equal(result.state,'blocked');assert.equal(limited.starts(),0);
  assert.ok(!JSON.stringify(result).includes(limited.options.env.APIFY_TOKEN));
 }
});

test('a completed empty Dataset suppresses another Actor for repeated anonymous searches within its receipt lifetime',async()=>{
 const f=fixture({collected:[]});
 assert.equal((await ensureEmptyRegion(body,f.options)).state,'pending');
 assert.deepEqual(await pollEmptyRegion({region:location},f.options),{state:'empty',persistedCount:0});
 assert.deepEqual(await ensureEmptyRegion(body,f.options),{state:'empty',persistedCount:0});
 assert.equal(f.starts(),1);
});

test('an import between vacancy inspection and reservation triggers a fresh inventory read without starting an Actor',async()=>{
 const f=fixture();
 const options={...f.options,fetcher:async(url,init)=>{
  if(new URL(url).pathname==='/v2/users/me/limits')await saveListings(f.store,[sample],location);
  return f.options.fetcher(url,init);
 }};
 assert.deepEqual(await ensureEmptyRegion(body,options),{state:'pending',retry:'ensure'});
 assert.deepEqual(await ensureEmptyRegion(body,options),{state:'saved',persistedCount:1});
 assert.equal(f.starts(),0);
});

test('a cached empty Dataset from an earlier search cannot authorize a new paid run after an upstream change',async()=>{
 const f=fixture();
 assert.deepEqual(await pollEmptyRegion({region:location},f.options),{state:'idle'});
 for(const response of [Response.json([sample]),new Response(null,{status:503})]){
  const options={...f.options,fetcher:(url,init)=>url.includes('/datasets/')?Promise.resolve(response):f.options.fetcher(url,init)};
  assert.ok(['existing','unavailable'].includes((await ensureEmptyRegion(body,options)).state));
 }
 assert.equal(f.starts(),0);
});

test('another search can finish an abandoned public receipt and reuse newly saved inventory in the overlapping area',async()=>{
 const neighborhood=location+' 중앙동',inNeighborhood={...sample,address:neighborhood};
 const f=fixture({collected:[inNeighborhood]});
 assert.equal((await ensureEmptyRegion(body,f.options)).state,'pending');
 const next={...body,location:neighborhood};
 assert.deepEqual(await ensureEmptyRegion(next,f.options),{state:'pending',retry:'ensure'});
 assert.deepEqual(await ensureEmptyRegion(next,f.options),{state:'saved',persistedCount:1});
 assert.deepEqual(await pollEmptyRegion({region:neighborhood},f.options),{state:'saved',persistedCount:1});
 assert.equal(f.starts(),1);
});

test('a genuinely unknown region on the persisted Actor item is reported as unverified instead of empty',async()=>{
 const f=fixture({collected:[{...sample,address:'중앙동'}]});
 assert.equal((await ensureEmptyRegion(body,f.options)).state,'pending');
 assert.deepEqual(await pollEmptyRegion({region:location},f.options),{state:'unlocated'});
 assert.ok(await f.store.get(listingKey(sample.id)));assert.equal(f.starts(),1);
});
