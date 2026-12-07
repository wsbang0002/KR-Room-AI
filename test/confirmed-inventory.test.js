import assert from 'node:assert/strict';
import test from 'node:test';
import {handleSearch} from '../api/search.js';
import {handleConditions} from '../api/conditions.js';
import {searchTurn} from '../lib/search-turn.js';
import {searchDestinations} from '../lib/destinations.js';
import {saveListings} from '../lib/listing-store.js';
import {FakeRedis} from '../test-support/fake-redis.js';

const city='강원특별자치도 원주시';
const publicEnv={
 DATA_RIGHTS_REVIEWED:'true',AI_PROVIDER:'openrouter-free',OPENROUTER_API_KEY:'mock',
 UPSTASH_REDIS_REST_URL:'https://redis.invalid',UPSTASH_REDIS_REST_TOKEN:'mock'
};
const req={headers:{},socket:{remoteAddress:'127.0.0.1'}};

test('a confirmed neighborhood reply searches the new neighborhood once with its previous filters',async()=>{
 const store=new FakeRedis();
 const listing=(id,area,rent)=>({id,rent,fee:4,maintenance_cost:40000,room_type:'원룸',address:city+' '+area,dong_name:area,options:['세탁기']});
 await saveListings(store,[listing('ok','중앙동',40),listing('too-much','중앙동',60),listing('old','무실동',30)],city);
 const first=searchTurn({query:'원주시 무실동, 관리비 포함 월 50만 원 이하, 세탁기 필수 원룸'});
 const clarify=searchTurn({query:'중앙동으로 바꿔줘',previous:first.conditions});
 assert.equal(clarify.state,'clarify');
 const ready=searchTurn({query:'원주시요',previous:first.conditions,pending:clarify.pending});
 const result=await handleSearch({query:'원주시요',confirmedConditions:ready.conditions},{
  env:publicEnv,req,store,fetcher:()=>assert.fail('confirmed searches must not re-run AI or contact providers')
 });
 assert.equal(result.data.conditions.location,city+' 중앙동');
 assert.equal(result.data.conditions.maxMonthlyTotal,50);
 assert.deepEqual(result.data.conditions.requiredOptions,['세탁기']);
 assert.deepEqual(result.data.results.map(room=>room.id),['ok']);
 assert.equal(result.data.unverified.length,0);
});

test('prepared conditions never grant inventory access or select an unknown region',async()=>{
 const request={query:'중앙동',confirmedConditions:{location:city}};
 const offline={req,fetcher:()=>assert.fail('unauthorized or malformed requests must stay offline')};
 await assert.rejects(handleSearch(request,{...offline,env:{}}),{status:401});
 for(const extra of [{location:'중앙동'},{verified:true},{maxMonthlyTotal:-1}]){
  await assert.rejects(handleSearch({...request,confirmedConditions:{location:city,...extra}},{...offline,env:publicEnv}),{status:400});
 }
 await assert.rejects(handleSearch({...request,edits:{location:city}},{...offline,env:publicEnv}),{status:400});
});

test('published initial search uses only the budgeted free model and confirmed turns skip generation',async()=>{
 let generated=0;
 const options={req,env:publicEnv,store:new FakeRedis(),fetcher:async(url,init)=>{
  if(url==='https://openrouter.ai/api/v1/key')return Response.json({data:{is_free_tier:true}});
  assert.equal(url,'https://openrouter.ai/api/v1/chat/completions');
  const payload=JSON.parse(init.body);
  assert.ok(payload.model.endsWith(':free'));
  assert.deepEqual(payload.provider.max_price,{prompt:'0',completion:'0',request:'0'});
  generated++;
  return Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify({maxRent:45})}}]});
 }};
 const budget=await handleConditions({query:'원주시 무실동, 월세 사십오만 원 이하'},options);
 assert.equal(budget.conditions.maxRent,45);
 const edit=await handleConditions({query:'중앙동으로',previous:budget.conditions},options);
 const answer=await handleConditions({query:'원주시요',pending:edit.pending,previous:budget.conditions},options);
 assert.equal(answer.conditions.maxRent,45);assert.equal(generated,1);
 await handleConditions({query:'서울 관악구',previous:null},{...options,env:{...publicEnv,DATA_RIGHTS_REVIEWED:'false'}});
 assert.equal(generated,1);
});

test('destination lookup opens with data publication and remains protected before it',async()=>{
 const body={query:'강원대 원주캠퍼스'};
 const opts={req,fetcher:()=>assert.fail('curated place needs no external calls')};
 assert.equal((await searchDestinations(body,{...opts,env:publicEnv})).destinations[0].id,'knu-wonju');
 await assert.rejects(searchDestinations(body,{...opts,env:{}}),{status:401});
});

test('clearing the region preserves the editable draft and supports a city-wide or nationwide replacement',async()=>{
 const previous=searchTurn({query:'원주시 무실동 원룸 월세 40만원 보증금 500만원 에어컨 필수'}).conditions;
 const draft={...previous,location:null};
 const options={req,env:publicEnv,store:new FakeRedis(),fetcher:()=>assert.fail('cleared region must not contact any provider')};
 const response=await handleSearch({query:'원주시 무실동 원룸 월세 40만원',confirmedConditions:draft,destinationId:'stale-id'},options);
 assert.equal(response.status,422);assert.equal(response.data.kind,'region');
 assert.deepEqual(response.data.conditions,draft);assert.deepEqual(response.data.pending.conditions,draft);
 assert.equal(options.store.calls.length,0);
 for(const [query,location] of [['원주시 전체',city],['부산 금정구','부산광역시 금정구']]){
  const typed=searchTurn({query,previous:draft});
  const answer=searchTurn({query,pending:response.data.pending});
  assert.deepEqual(typed.conditions,{...draft,location});assert.deepEqual(answer.conditions,typed.conditions);
 }
 const absent=searchTurn({query:'월세 35만원으로',previous:draft});
 assert.equal(absent.kind,'region');assert.deepEqual(absent.conditions,{...draft,maxRent:35});
 const ambiguous=await handleConditions({query:'중앙동 월세 40만원'},options);
 assert.equal(ambiguous.kind,'region');assert.equal(ambiguous.conditions.location,null);assert.equal(ambiguous.conditions.maxRent,40);
 const picked=await handleSearch({query:'중앙동 월세 40만원',confirmedConditions:{...ambiguous.conditions,location:city+' 단계동'}},options);
 assert.equal(picked.data.conditions.location,city+' 단계동');assert.equal(picked.data.conditions.maxRent,40);
});

test('an explicit empty room type and cleared mode, destination and commute override old words and place IDs',async()=>{
 const query='원주시 원룸 강원대 원주캠퍼스까지 도보 10분, 월세 50만원';
 const previous=searchTurn({query}).conditions;
 const draft={...previous,roomTypes:[],transportMode:null,destination:null,maxCommuteMinutes:null};
 const store=new FakeRedis();
 await saveListings(store,[{id:'two-room',room_type:'투룸',rent:40,fee:3,address:city+' 무실동'}],city);
 const offline=()=>assert.fail('cleared destination or mode may not request routes or a provider');
 const options={req,env:publicEnv,store,fetcher:offline,calculateRoute:offline};
 const result=await handleSearch({query,confirmedConditions:draft,destinationId:'osm-N-stale'},options);
 assert.equal(result.status,200);assert.equal(result.data.walking.status,'not-requested');
 assert.deepEqual(result.data.results.map(item=>item.id),['two-room']);
 for(const field of ['roomTypes','transportMode','destination','maxCommuteMinutes'])assert.deepEqual(result.data.conditions[field],draft[field]);
 assert.equal(result.data.conditions.maxWalk,null);assert.equal(result.data.conditions.maxRent,50);
 const follow=searchTurn({query:'월세 45만원으로',previous:draft});
 assert.deepEqual(follow.conditions,{...draft,maxRent:45});
 const before=store.calls.length;
 const ask=await handleSearch({query,confirmedConditions:{...draft,maxCommuteMinutes:10},destinationId:'osm-N-stale'},options);
 assert.equal(ask.status,422);assert.equal(ask.data.kind,'destination');
 assert.equal(ask.data.conditions.destination,null);assert.equal(ask.data.conditions.transportMode,null);
 assert.equal(store.calls.length,before);
});

test('a canonical map selection applies the remaining typed or pending filters locally',async()=>{
 const locationOverride=city+' 단계동';
 let analyzes=0;
 const options={req,env:publicEnv,analyze:async()=>{analyzes++;return {ai:{maxRent:99}};}};
 const edited=await handleConditions({query:'중앙동 월세 45만원 보증금 300만원 투룸',locationOverride},options);
 assert.equal(edited.state,'ready');assert.equal(edited.interpretation.mode,'local');
 assert.equal(edited.conditions.location,locationOverride);assert.equal(edited.conditions.maxRent,45);
 assert.equal(edited.conditions.maxDeposit,300);assert.deepEqual(edited.conditions.roomTypes,['TWO_ROOM']);
 const before=searchTurn({query:'원주시 원룸 월세 40만원'}).conditions;
 for(const change of ['원룸 대신 투룸','원룸 말고 투룸']){
  const replacement=await handleConditions({query:change+', 보증금만 200만 원 이하로 바꿔줘',previous:before,locationOverride},options);
  assert.deepEqual(replacement.conditions,{...before,roomTypes:['TWO_ROOM'],location:locationOverride,maxDeposit:200});
 }
 for(const query of ['',undefined]){
  const usingPrevious=await handleConditions({query,previous:edited.conditions,locationOverride:city},options);
  assert.deepEqual(usingPrevious.conditions,{...edited.conditions,location:city});
 }
 const pending=searchTurn({query:'중앙동으로 바꾸고 월세 35만원',previous:edited.conditions}).pending;
 const usingPending=await handleConditions({query:'에어컨 필수',pending,locationOverride:city},options);
 assert.deepEqual(usingPending.conditions,{...edited.conditions,location:city,maxRent:35,preferredOptions:['에어컨'],requiredOptions:['에어컨']});
 const needPlace=await handleConditions({query:'도보 20분 이내 원룸',locationOverride},options);
 assert.equal(needPlace.kind,'destination');assert.equal(needPlace.conditions.location,locationOverride);
 const pickedAgain=await handleConditions({pending:needPlace.pending,locationOverride:city},options);
 assert.equal(pickedAgain.kind,'destination');assert.equal(pickedAgain.conditions.maxCommuteMinutes,20);
 assert.equal(pickedAgain.conditions.location,city);
 for(const location of ['중앙동','원주시 단계동',null,{}]){
  await assert.rejects(handleConditions({query:'원룸',locationOverride:location},options),{status:400});
 }
 assert.equal(analyzes,0);
});
