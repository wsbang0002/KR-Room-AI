import test from 'node:test';
import assert from 'node:assert/strict';
import '../public/room-workspace-model.js';

const {create,comparisonRows,commuteTradeoff,storageKey,regionLabel} = globalThis.roomWorkspaceModel;
const start = Date.parse('2026-08-01T06:00:00Z');
function room(id, changes = {}) {
  return {id,title:'매물 '+id,rent:40,fee:5,deposit:500,total:45,lat:37,lng:128,
    url:'https://www.dabangapp.com/room/'+id+'?token=private',collectedAt:new Date(start-10000).toISOString(),
    address:'세부 주소',roomType:'원룸',areaM2:23,options:['에어컨'],...changes};
}
function setup(initial = null) {
  let raw=initial, clock=start;
  const storage={getItem(key){assert.equal(key,storageKey);return raw;},setItem(key,value){assert.equal(key,storageKey);raw=value;}};
  const model=()=>create(()=>storage,()=>clock);
  return {storage,model,raw:()=>raw,advance(ms){clock+=ms;}};
}
const data = (...rooms)=>({results:rooms,unverified:[],conditions:{}});
function route(id, placeId, minutes, distance) {
  return {listingId:id,destinationId:placeId,mode:'walking',provider:'tmap',status:'success',
    durationMinutes:minutes,distanceMeters:distance,calculatedAt:new Date(start).toISOString(),
    geometry:'forbidden shape'};
}
const place={id:'school1',name:'원주캠퍼스',verified:true};

test('same id once, two through four comparisons, individual removal, clear and reload',()=>{
  const db=setup(), s=db.model();
  s.observe(data(...['a','b','c','d','e'].map(id=>room(id))),true);
  assert.equal(s.addCompare('a'),'added');assert.equal(s.comparison().length,1);
  assert.equal(s.addCompare('a'),'duplicate');
  assert.equal(s.addFavorite('a'),true);assert.equal(s.addFavorite('a'),false);
  for(const id of ['b','c','d'])assert.equal(s.addCompare(id),'added');
  assert.equal(s.addCompare('e'),'full');assert.equal(s.addCompare('unknown'),'unknown');
  assert.deepEqual(db.model().comparison(),['a','b','c','d']);
  s.removeCompare('b');assert.equal(s.addCompare('e'),'added');assert.equal(s.comparison().length,4);
  s.resetCompare();assert.deepEqual(db.model().comparison(),[]);assert.deepEqual(db.model().favorites(),['a']);
  s.removeFavorite('a');assert.deepEqual(db.model().favorites(),[]);
});
test('re-observed price changes retain original prices, a missing search result retains last seen snapshot',()=>{
  const db=setup(), s=db.model();
  s.observe(data(room('a')),true);s.addFavorite('a');db.advance(60000);
  s.observe(data(room('a',{rent:44,total:49,deposit:null})),true);
  assert.deepEqual(s.changedPrices('a'),['rent','deposit']);assert.equal(s.favorite('a').prices.rent,40);
  const reloaded=db.model();assert.equal(reloaded.observed('a'),false);assert.equal(reloaded.entry('a').room.rent,44);
  assert.deepEqual(reloaded.changedPrices('a'),['rent','deposit']);
  s.observe(data(),true);assert.equal(s.observed('a'),false);assert.equal(s.entry('a').room.rent,44);
});
test('private entries, routes, coordinates, full addresses, query strings never enter snapshots',()=>{
  const db=setup(), s=db.model();
  s.observe(data(room('public')),true);
  s.addFavorite('public');s.recordRoute(room('public'),place,route('public',place.id,10,760));
  s.observe(data(room('secret')),false);s.addFavorite('secret');s.addCompare('secret');s.addCompare('public');
  assert.doesNotMatch(db.raw(),/secret|latitude|walkingRoute|세부 주소|forbidden|token=private|school1|distanceMeters|durationMinutes|"lat"|"lng"/);
  const reload=db.model();assert.deepEqual(reload.favorites(),['public']);assert.deepEqual(reload.comparison(),['public']);
  assert.equal(reload.routeFor('public'),null);
  s.clearPrivate();assert.equal(s.entry('secret'),undefined);assert.deepEqual(s.comparison(),['public']);assert.equal(s.routeFor('public'),null);
});
test('a private observation of a previously saved public ID cannot change its durable price or settings',()=>{
  const db=setup(),s=db.model();
  s.observe(data(room('shared'),room('seen')),true);
  s.addFavorite('shared');s.addCompare('shared');s.addCompare('seen');
  s.observe(data(room('shared',{rent:90,title:'private version'}),room('seen',{rent:90,title:'private version'})),false);
  s.addFavorite('seen');
  assert.equal(s.entry('shared').room.rent,90);
  assert.doesNotMatch(db.raw(),/private version|"rent":90/);
  const reopened=db.model();
  assert.deepEqual(reopened.favorites(),['shared']);assert.deepEqual(reopened.comparison(),['shared','seen']);
  assert.equal(reopened.entry('shared').room.rent,40);
  s.clearPrivate();
  assert.deepEqual(s.favorites(),['shared']);assert.deepEqual(s.comparison(),['shared','seen']);
  assert.equal(s.entry('shared').room.rent,40);assert.equal(s.observed('shared'),false);
});
test('broken, blocked and full local storage remain usable and report desired recovery',()=>{
  for(const broken of ['{','null','{"version":4}']) {
    const db=setup(broken), s=db.model();assert.match(s.issue(),/기록/);assert.deepEqual(s.favorites(),[]);
    s.observe(data(room('a')),true);s.addFavorite('a');assert.equal(s.issue(),'');assert.deepEqual(db.model().favorites(),['a']);
  }
  const blocked=create(()=>{throw new Error('blocked');});
  assert.match(blocked.issue(),/접근/);blocked.observe(data(room('a')));blocked.addFavorite('a');assert.deepEqual(blocked.favorites(),['a']);
  const db=setup();db.storage.setItem=()=>{throw new Error('quota');};
  const s=db.model();s.observe(data(room('a')),true);s.addCompare('a');assert.match(s.issue(),/저장하지/);assert.deepEqual(s.comparison(),['a']);
});
test('verified TMAP walking metrics for the exact room and place expire from memory, never extend cached measurements',()=>{
  const db=setup(),s=db.model(), a=room('a');s.observe(data(a),true);
  const ok=route('a',place.id,8,510);
  for(const invalid of [{...ok,provider:'other'},{...ok,mode:'bus'},{...ok,listingId:'b'},{...ok,destinationId:'b'},{...ok,calculatedAt:undefined}]) {
    s.recordRoute(a,place,invalid);assert.equal(s.routeFor('a'),null);
  }
  s.recordRoute(a,{...place,verified:false},ok);assert.equal(s.routeFor('a'),null);
  db.advance(22*3600000);s.recordRoute(a,place,ok);
  assert.equal(s.routeFor('a').minutes,8);assert.equal(s.expiresIn(),3600000);
  db.advance(3600000);assert.equal(s.expiresIn(),null);assert.equal(s.routeFor('a'),null);
});

test('route ages come from the server, with independent modes and no reuse when the listing coordinates change',()=>{
  const db=setup(), s=db.model(), a=room('a');
  s.observe(data(a),true);s.addCompare('a');
  const measured=new Date(start+10*60000).toISOString();
  const serverTime=new Date(start+11*60000).toISOString();
  const walking={...route('a',place.id,11,720),calculatedAt:measured,serverTime};
  const car={...walking,mode:'car',durationMinutes:4,distanceMeters:1900};
  const bus={...walking,mode:'bus',provider:'kakao',durationMinutes:14};
  assert.equal(s.recordRoute(a,place,walking),true);
  assert.equal(s.recordRoute(a,place,car,'car'),true);
  assert.equal(s.recordRoute(a,place,bus,'bus'),true);
  assert.equal(s.routeFor('a').minutes,11);
  assert.equal(s.routeFor('a','car').distance,1900);
  assert.equal(s.routeFor('a','bus').minutes,14);
  assert.equal(s.expiresIn(),23*3600000-60000);
  assert.doesNotMatch(db.raw(),/serverTime|durationMinutes|kakao/);
  assert.equal(s.recordRoute(a,place,{...bus,serverTime:new Date(start).toISOString()},'bus'),false);
  assert.equal(s.recordRoute(a,place,{...bus,serverTime:new Date(start+24*3600000).toISOString()},'bus'),false);
  assert.equal(s.routeFor('a').minutes,11);
  s.observe(data({...a,lng:128.01}),true);
  assert.equal(s.routeFor('a'),null);
  assert.equal(s.routeFor('a','car'),null);
  assert.equal(s.routeFor('a','bus'),null);
});
test('comparisons distinguish tied known zero, unknown fees, mixed campuses and comparable estimates',()=>{
  const db=setup(),s=db.model(),ids=['a','b','c'];
  const rooms=[room('a',{fee:0,total:40}),room('b',{fee:0,total:40}),room('c',{fee:null,total:null,areaM2:0})];
  s.observe(data(...rooms),true);
  rooms.forEach((r,i)=>s.recordRoute(r,place,route(r.id,place.id,10+i,500+i)));
  let rows=comparisonRows(s,ids,r=>r.id==='c' ? 100000 : null);
  const get=label=>rows.find(r=>r.label===label);
  assert.deepEqual(get('월 총비용').cells.map(c=>c.badge),['공동 최저','공동 최저','']);
  assert.equal(get('월 총비용').different,true);assert.equal(get('보증금').different,false);
  assert.equal(get('관리비').cells[0].label,'0만 원');assert.equal(get('월 총비용').cells[2].label,'확인 필요');
  assert.equal(get('예상 월 총생활비').cells[2].badge,'');assert.equal(get('예상 월 총생활비').cells[2].label,'10만 원');
  assert.equal(get('연간 주거비').cells[0].raw,480);assert.equal(get('전용면적').cells[2].raw,null);
  assert.equal(get('도보 통학시간').cells[0].badge,'최단');
  s.recordRoute(rooms[2],{...place,id:'school2'},route('c','school2',1,20));
  rows=comparisonRows(s,ids);assert.ok(get('도보 통학시간').cells.every(c=>c.badge===''));
  assert.equal(get('도보 통학거리').different,true);
  assert.equal(regionLabel({region:'원주시',observedRegion:null}), '');
  assert.equal(regionLabel({observedRegion:'원주시 무실동',dong:'무실동'}),'원주시 무실동');
});

test('shared costs and the same campus produce the monthly, annual and round-trip comparison',()=>{
  const s=setup().model();
  const ids=['a','b','c'];
  const rooms=[room('a',{rent:35,total:40}),room('b',{rent:38,total:43}),room('c',{rent:45,total:50})];
  s.observe(data(...rooms),true);
  rooms.forEach((r,i)=>s.recordRoute(r,place,route(r.id,place.id,[22,8,5][i],700)));
  const monthly=r=>r.total*10000+510000;
  const rows=comparisonRows(s,ids,monthly);
  assert.deepEqual(rows.find(row=>row.label==='연간 예상 생활비').cells.map(cell=>cell.label),
    ['1,092만 원','1,128만 원','1,212만 원']);
  const [a,b]=rooms.map(r=>({monthly:monthly(r),route:s.routeFor(r.id)}));
  assert.deepEqual(commuteTradeoff(a,b,180),{monthly:30000,annual:360000,minutes:14,annualMinutes:84*60});
  assert.deepEqual(commuteTradeoff(b,a,180),{monthly:-30000,annual:-360000,minutes:-14,annualMinutes:-84*60});
  assert.equal(commuteTradeoff(a,b,90).annualMinutes,42*60);
  assert.equal(commuteTradeoff(a,b,0).annualMinutes,0);
  assert.equal(commuteTradeoff(a,b,367).annualMinutes,null);
  assert.equal(commuteTradeoff(a,{...b,route:{id:'other',minutes:8}},180).annualMinutes,null);
  assert.equal(commuteTradeoff(a,{...b,monthly:null},180).annual,null);
});
