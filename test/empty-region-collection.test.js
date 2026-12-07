import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const source = readFileSync(new URL('../public/empty-region-collection.js',import.meta.url),'utf8');
const wonju = '강원특별자치도 원주시 흥업면';
const busan = '부산광역시 해운대구';
const empty = (location=wonju) => ({
  mode:'real', conditions:{location,region:{status:'resolved',location}},
  coverage:{location,state:'empty',count:0,unlocatedCount:0,stale:false}
});
const tick = () => new Promise(resolve => setImmediate(resolve));
function fixture(respond) {
  const feedback = {hidden:true,textContent:''}, calls = [], timers = new Map();
  let sequence = 0, now = 1000000;
  const vmGlobals = {AbortController,AbortSignal,Date:{now:()=>now},
    setTimeout(fn,ms) { const id=++sequence;timers.set(id,{fn,ms});return id; },
    clearTimeout(id) { timers.delete(id); },
    fetch:async(path,options) => {
      const method=options.method||'GET';
      const body=options.body?JSON.parse(options.body):null;
      calls.push({path,method,body});
      assert.equal(options.credentials,'omit');
      assert.equal(options.redirect,'error');
      return Response.json(await respond(path,options,body));
    }
  };
  const factory=vm.runInNewContext(source+'\n;createEmptyRegionCollection',vmGlobals);
  return {ui:factory(feedback),feedback,calls,advance(ms){now+=ms;},async fire(ms) {
    await tick();
    const entry=[...timers].find(([,timer])=>timer.ms===ms);
    assert.ok(entry,'no timer with delay '+ms);
    timers.delete(entry[0]);entry[1].fn();
    await tick();
  }};
}

test('public collection starts only for resolved, empty, complete, non-stale inventory', async()=>{
  const {ui,calls,feedback}=fixture(()=>assert.fail());
  for(const state of ['available','unknown-region','partial','unavailable','private']){
    const data=empty();data.coverage.state=state;await ui.consider(data,()=>assert.fail());
  }
  for(const edit of [d=>{d.coverage.count=1;},d=>{d.coverage.unlocatedCount=1;},d=>{d.coverage.stale=true;},
    d=>{d.conditions.region.isDefault=true;},d=>{d.conditions.region.status='ambiguous';},
    d=>{d.coverage.location=busan;},d=>{d.mode='demo';}]){
    const data=empty();edit(data);await ui.consider(data,()=>assert.fail());
  }
  assert.deepEqual(calls,[]);assert.equal(feedback.hidden,true);
});

test('unique region POST, anonymous status polls, one refresh after positive durable save',async()=>{
  const results=[{state:'pending'},{state:'pending'},{state:'saved',persistedCount:3,runId:'not-rendered'}];
  const visits=[];
  const {ui,calls,feedback,fire}=fixture(()=>results.shift());
  const refresh=async location=>{
    visits.push(location);
    await ui.consider(empty(location),()=>assert.fail('reentrant save must not refresh again'));
  };
  const pending=ui.consider(empty(),refresh);
  assert.equal(ui.consider(empty(),refresh),pending);
  await fire(4000);await fire(4000);await pending;
  assert.deepEqual(calls.map(c=>c.method),['POST','GET','GET']);
  assert.deepEqual(calls[0].body,{action:'ensure-region',location:wonju});
  assert.equal(calls[1].path,'/api/collect-status?region='+encodeURIComponent(wonju));
  assert.deepEqual(visits,[wonju]);
  assert.match(feedback.textContent,/3건의 저장/);assert.doesNotMatch(feedback.textContent,/not-rendered/);
});

test('blocked, failed, empty or unverifiable saves do not retry within the cooldown',async()=>{
  for(const reply of [{state:'empty'}, {state:'blocked'}, {state:'failed'}, {state:'unavailable'},
    {state:'saved',persistedCount:0},{state:'saved'},{state:'saved',persistedCount:-1}]){
    const {ui,calls}=fixture(()=>reply);
    await ui.consider(empty(),()=>assert.fail());
    ui.clear();
    await ui.consider(empty(),()=>assert.fail());
    assert.equal(calls.length,1);
  }
});

test('only the explicit queued state permits a delayed second ensure; local navigation interrupts polling',async()=>{
  const results=[{state:'pending',retry:'ensure'},{state:'pending'},{state:'empty'}];
  const {ui,calls,fire,feedback}=fixture(()=>results.shift());
  const pending=ui.consider(empty(),()=>assert.fail());
  await fire(8000);
  assert.deepEqual(calls.map(c=>c.method),['POST','POST']);
  ui.clear();
  await pending;
  assert.equal(feedback.hidden,true);
  const resumed=ui.consider(empty(),()=>assert.fail());
  await fire(4000);await resumed;
  assert.deepEqual(calls.map(c=>c.method),['POST','POST','GET']);
  assert.match(feedback.textContent,/새로 저장된 매물이 없어요/);
});

test('changing query while ensure is in flight cannot refresh the replacement region or submit duplicates',async()=>{
  let finish;
  const previous=new Promise(resolve=>{finish=resolve;});
  const {ui,calls,feedback}=fixture((path,options,body)=>body.location===wonju?previous:{state:'blocked'});
  const first=ui.consider(empty(),()=>assert.fail('old view refreshed'));
  await ui.consider(empty(busan),()=>assert.fail());
  finish({state:'saved',persistedCount:4});
  await first;
  assert.match(feedback.textContent,/해운대구/);
  const seen=[];
  await ui.consider(empty(),location=>seen.push(location));
  assert.deepEqual(seen,[wonju]);
  assert.equal(calls.length,2);
});

test('a bounded pending view times out without starting another collection',async()=>{
  const {ui,calls,fire,feedback}=fixture(()=>({state:'pending'}));
  const pending=ui.consider(empty(),()=>assert.fail());
  await fire(210000);await pending;
  assert.equal(calls.length,1);assert.match(feedback.textContent,/아직 확인하지 못했어요/);
});

test('a province-only search explains the supported district scope without sending a request',async()=>{
  const {ui,calls,feedback}=fixture(()=>assert.fail());
  await ui.consider(empty('강원특별자치도'),()=>assert.fail());
  assert.deepEqual(calls,[]);assert.match(feedback.textContent,/시·군·구나 동네/);
});

test('lost start response immediately checks status read-only and refreshes if another tab already saved',async()=>{
  let count=0;
  const visits=[];
  const {ui,calls}=fixture(()=>{
    if(++count===1)throw new TypeError('network interrupted');
    return {state:'saved',persistedCount:2};
  });
  await ui.consider(empty(),location=>visits.push(location));
  assert.deepEqual(calls.map(c=>c.method),['POST','GET']);
  assert.deepEqual(visits,[wonju]);
});

test('uncertain POST with no receipt: only a later explicit new search after the cooldown may restart',async()=>{
  const responses=[new TypeError('lost response'),{state:'idle'},{state:'idle'},{state:'saved',persistedCount:1}];
  const {ui,calls,advance}=fixture(()=>{
    const next=responses.shift();if(next instanceof Error)throw next;return next;
  });
  const visits=[],refresh=location=>visits.push(location), original=empty();
  await ui.consider(original,refresh);
  assert.deepEqual(calls.map(c=>c.method),['POST','GET']);
  await ui.consider(empty(),refresh,{explicit:false});
  advance(60001);
  await ui.consider(original,refresh);
  await ui.consider(empty(),refresh,{explicit:false});
  assert.deepEqual(calls.map(c=>c.method),['POST','GET']);
  await ui.consider(empty(),refresh);
  assert.deepEqual(calls.map(c=>c.method),['POST','GET','GET','POST']);
  assert.deepEqual(visits,[wonju]);
});

test('a cached empty receipt prevents spending until a later explicit search is confirmed idle by the server',async()=>{
  const next=[{state:'empty'},{state:'empty'},{state:'idle'},{state:'empty'}];
  const {ui,calls,advance}=fixture(()=>next.shift());
  const submit=()=>ui.consider(empty(),()=>assert.fail());
  await submit();
  advance(60001);await submit();
  assert.deepEqual(calls.map(c=>c.method),['POST','GET']);
  advance(3600000);await submit();
  assert.deepEqual(calls.map(c=>c.method),['POST','GET','GET','POST']);
});

test('data arriving from another region or source triggers one re-read and no new paid start',async()=>{
  for(const proof of [{state:'existing'}, {state:'saved',persistedCount:3}]){
    const replies=[{state:'blocked'},proof,proof];
    const visits=[];
    const {ui,calls,advance,feedback}=fixture(()=>replies.shift());
    const submit=()=>ui.consider(empty(),region=>visits.push(region));
    await submit();
    advance(60001);await submit();
    assert.deepEqual(visits,[wonju]);
    assert.deepEqual(calls.map(c=>c.method),['POST','GET']);
    assert.match(feedback.textContent,proof.state==='saved'?/3건의 저장/:/조회할 수 있는 매물/);
    advance(60001);await submit();
    assert.deepEqual(visits,[wonju]);
  }
});

test('a failing status read never grants a new attempt, even after a later explicit search',async()=>{
  const {ui,calls,advance}=fixture((path,options)=>{
    if(options.method==='POST')throw new TypeError('service interruption');
    return {state:'unavailable'};
  });
  await ui.consider(empty(),()=>assert.fail());
  advance(60001);
  await ui.consider(empty(),()=>assert.fail());
  assert.deepEqual(calls.map(c=>c.method),['POST','GET','GET']);
});

test('unlocated receipt refreshes stored candidates once, preserving the location caveat until navigation',async()=>{
  const replies=[{state:'pending'},{state:'unlocated',persistedCount:99}];
  const {ui,feedback,calls,fire}=fixture(()=>replies.shift());
  const refreshed=[];
  const refresh=location=>{
    refreshed.push(location);
    ui.clear(); // starting the normal stored search clears the previous search
  };
  const first=ui.consider(empty(),refresh);
  await fire(4000);await first;
  assert.deepEqual(refreshed,[wonju]);
  assert.deepEqual(calls.map(c=>c.method),['POST','GET']);
  assert.equal(feedback.hidden,false);
  assert.match(feedback.textContent,/매물을 저장했지만 주소만으로 이 지역에 있는지 확인할 수 없어요/);
  assert.doesNotMatch(feedback.textContent,/99|건의 저장|수집 상태를 확인할 수 없어요/);
  await ui.consider(empty(),refresh);
  assert.equal(refreshed.length,1);
  ui.clear();
  assert.equal(feedback.hidden,true);
  assert.equal(feedback.textContent,'');
});

test('if a later explicit search confirms the locality of previously unlocated rows, refresh the new proof once',async()=>{
  const replies=[{state:'unlocated'},{state:'saved',persistedCount:2}];
  const {ui,advance,feedback}=fixture(()=>replies.shift());
  let reads=0;
  const search=()=>ui.consider(empty(),()=>{reads++;});
  await search();
  advance(60001);await search();
  assert.equal(reads,2);assert.match(feedback.textContent,/2건의 저장/);
});
