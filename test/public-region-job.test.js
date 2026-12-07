import assert from 'node:assert/strict';
import test from 'node:test';
import {ACTOR_ID,collectionStatus,ensurePublicRegionJob,pollPublicRegionJob,startCollection} from '../lib/collection.js';
import {buildConditions} from '../lib/conditions.js';
import {listingKey,listingRevisionKey,saveListings} from '../lib/listing-store.js';
import {FakeRedis} from '../test-support/fake-redis.js';

const wonju='강원특별자치도 원주시',area=wonju+' 단계동',other='서울특별시 관악구';
const types=['ONE_ROOM','TWO_ROOM','THREE_ROOM','FOUR_ROOM'];
function fixture({charge=0,limit=10,items=[{id:'local',rent:35,address:area},{id:'other',rent:30,address:other}]}={}){
 const env={PUBLIC_SAVED_LISTINGS:'true',ENABLE_LIVE_COLLECTION:'true',ADMIN_API_KEY:'offline-only-guest-test-site-credential',
  UPSTASH_REDIS_REST_URL:'https://redis.invalid',UPSTASH_REDIS_REST_TOKEN:'offline-redis',APIFY_TOKEN:'offline-apify'};
 const store=new FakeRedis(),calls=[],starts=[];
 const cycle={startAt:new Date(store.now-86400_000).toISOString(),endAt:new Date(store.now+86400_000).toISOString()};
 const remote={state:'RUNNING',loseStart:false};
 const fetcher=async(url,init)=>{
  const path=new URL(url).pathname;
  calls.push(path);
  if(path.endsWith('/users/me/limits'))return Response.json({data:{monthlyUsageCycle:cycle,limits:{maxMonthlyUsageUsd:limit},current:{monthlyUsageUsd:charge}}});
  if(init.method==='POST'){
   assert.equal(new URL(url).searchParams.get('maxTotalChargeUsd'),'0.51');
   starts.push(JSON.parse(init.body));
   if(remote.loseStart)throw Error('mock lost response');
   return Response.json({data:{id:'run'+starts.length,actId:ACTOR_ID,status:'RUNNING'}});
  }
  if(path.includes('/actor-runs/'))return Response.json({data:{id:path.split('/').at(-1),actId:ACTOR_ID,status:remote.state,defaultDatasetId:'ds1',usageTotalUsd:.2}});
  if(path.includes('/datasets/'))return Response.json(items);
  assert.fail('unexpected offline request: '+path);
 };
 return {opts:{env,store,fetcher,expectedListingRevision:'0'},starts,calls,remote};
}

test('one fixed regional run survives concurrent guests, saves results and reports only locally evidenced rows',async()=>{
 const {opts,starts,calls,remote}=fixture();
 assert.deepEqual(await pollPublicRegionJob(area,opts),{state:'idle'});
 const requests=await Promise.all(Array.from({length:5},()=>ensurePublicRegionJob(area,opts)));
 assert.ok(requests.every(r=>r.state==='pending'));
 assert.equal(starts.length,1);
 assert.deepEqual(starts[0],{scrapeMode:'detail',category:'one-two',place:area,sellingTypes:['MONTHLY_RENT'],roomTypes:types,maxResults:20,maxPages:1});
 opts.store.now+=4000;
 const before=calls.filter(p=>p.includes('/actor-runs/')).length;
 await Promise.all(Array.from({length:5},()=>pollPublicRegionJob(area,opts)));
 assert.equal(calls.filter(p=>p.includes('/actor-runs/')).length,before+1);
 opts.store.now+=4000;remote.state='SUCCEEDED';
 const disabled={...opts,env:{...opts.env,ENABLE_LIVE_COLLECTION:'false'}};
 assert.deepEqual(await pollPublicRegionJob(area,disabled),{state:'ready',persistedCount:1});
 assert.ok(await opts.store.get(listingKey('local')));assert.equal(await opts.store.command(['TTL',listingKey('local')]),-1);
 assert.equal(opts.store.read('knuroom:apify:active'),undefined);
 const reads=calls.length;
 assert.deepEqual(await ensurePublicRegionJob(area,opts),{state:'ready',persistedCount:1});
 assert.equal(calls.length,reads);
});

test('an unrelated new search can save an abandoned public run, then recheck vacancy before spending again',async()=>{
 const {opts,starts,remote}=fixture();
 assert.deepEqual(await ensurePublicRegionJob(area,opts),{state:'pending'});
 assert.deepEqual(await ensurePublicRegionJob(other,opts),{state:'waiting'});
 remote.state='SUCCEEDED';opts.store.now+=4000;
 assert.deepEqual(await ensurePublicRegionJob(other,opts),{state:'waiting'});
 assert.equal(starts.length,1);assert.ok(await opts.store.get(listingKey('other')));
 assert.deepEqual(await pollPublicRegionJob(other,opts),{state:'idle'});
 // A separate admission after an independent empty-location check can start B.
 opts.expectedListingRevision=opts.store.read(listingRevisionKey);
 assert.deepEqual(await ensurePublicRegionJob(other+' 신림동',opts),{state:'pending'});
 assert.equal(starts.length,2);
});

test('a listing write during account lookup invalidates the earlier vacancy check before a paid POST',async()=>{
 const {opts,starts}=fixture();
 const provider=opts.fetcher;
 opts.fetcher=async(url,init)=>{
  if(url.endsWith('/users/me/limits'))await saveListings(opts.store,[{id:'concurrent',rent:20,address:area}],area);
  return provider(url,init);
 };
 assert.deepEqual(await ensurePublicRegionJob(area,opts),{state:'waiting'});
 assert.equal(starts.length,0);assert.equal(opts.store.read(listingRevisionKey),'1');
 assert.equal(opts.store.read('knuroom:apify:active'),undefined);
 const unlocated=fixture({items:[{id:'unknown',rent:30,address:'번지 미상'}]});
 unlocated.remote.state='SUCCEEDED';
 await ensurePublicRegionJob(area,unlocated.opts);
 assert.deepEqual(await pollPublicRegionJob(area,unlocated.opts),{state:'unlocated'});
});

test('private receipts never grant guest inspection or recovery, even for the same Actor input',async()=>{
 const {opts,starts,calls}=fixture();
 const req={headers:{authorization:'Bearer '+opts.env.ADMIN_API_KEY}};
 const input=buildConditions('',{roomTypes:types},{location:area});
 const job=await startCollection(input,{...opts,req});
 const before=calls.length;
 assert.deepEqual(await pollPublicRegionJob(area,opts),{state:'idle'});
 for(const location of [area,other])assert.deepEqual(await ensurePublicRegionJob(location,opts),{state:'busy'});
 await assert.rejects(collectionStatus(job.jobId,{...opts,req:{headers:{}}}),{status:401});
 assert.equal(starts.length,1);assert.equal(calls.length,before);
});

test('negative results are cached, and lack of budget, provenance or a confirmed start never leads to another Actor POST',async()=>{
 const empty=fixture({items:[]});empty.remote.state='SUCCEEDED';
 await ensurePublicRegionJob(area,empty.opts);
 assert.deepEqual(await pollPublicRegionJob(area,empty.opts),{state:'empty',persistedCount:0});
 assert.deepEqual(await ensurePublicRegionJob(area,empty.opts),{state:'empty',persistedCount:0});
 assert.equal(empty.starts.length,1);
 for(const fixtureOptions of [{charge:8.5},{limit:11}]){
  const {opts,starts}=fixture(fixtureOptions);
  assert.deepEqual(await ensurePublicRegionJob(area,opts),{state:'blocked'});assert.equal(starts.length,0);
 }
 const lost=fixture();lost.remote.loseStart=true;
 assert.deepEqual(await ensurePublicRegionJob(area,lost.opts),{state:'uncertain'});
 assert.deepEqual(await ensurePublicRegionJob(other,lost.opts),{state:'busy'});assert.equal(lost.starts.length,1);
 const disabled=fixture();disabled.opts.env.ENABLE_LIVE_COLLECTION='false';
 assert.deepEqual(await ensurePublicRegionJob(area,disabled.opts),{state:'blocked'});assert.equal(disabled.calls.length,0);
 for(const bad of ['강원특별자치도','원주시','중앙동',{},'']){
  await assert.rejects(ensurePublicRegionJob(bad,disabled.opts),{status:422});
 }
});
