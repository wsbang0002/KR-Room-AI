import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const cardSource = readFileSync(new URL('../public/listing-walk.js', import.meta.url), 'utf8');
const campus = {id:'knu-wonju', name:'강원대학교 원주캠퍼스', verified:true, lat:37.3, lng:127.9};
const listing = {id:'listing-1', lat:37.31, lng:127.92, approximate:true};
const station = {id:'station',name:'원주역',verified:true,lat:37.32,lng:127.96};

// The public card is a plain DOM script. Capture visible labels, controls, and
// requests without requiring a browser binary on each Node CI runner.
function element(tag, className, textContent = '') {
  const attrs = {};
  const node = {
    tag, className, textContent, children:[], hidden:false, disabled:false,
    classList:{add() {}},
    append(...children) { this.children.push(...children); },
    replaceChildren(...children) { this.children = children; },
    setAttribute(key, value) { attrs[key] = value; },
    getAttribute(key) { return attrs[key]; }
  };
  return node;
}

function visibleNodes(node) {
  return node.hidden ? [] : [node, ...node.children.flatMap(visibleNodes)];
}

function visibleText(panel) {
  return visibleNodes(panel).map(node => node.textContent).join(' ');
}

function action(panel, label) {
  const selected = visibleNodes(panel).find(node => node.tag === 'button' && label.test(node.getAttribute('aria-label') || node.textContent));
  assert.ok(selected, 'missing ' + label + ' in ' + visibleText(panel));
  assert.equal(selected.disabled, false);
  return selected.click();
}

function makeCard({room = listing, conditions = {}, respond, globals = {}, onWalkChange} = {}) {
  const requests = [];
  const destinations = [];
  const context = vm.createContext({
    element, AbortController, setTimeout, clearTimeout,
    listingRoutes:{car:{enabled:true,keyConfigured:true},bus:{enabled:true,keyConfigured:true}},
    button:(label, cls, click) => Object.assign(element('button',cls,label),{click}),
    validPoint:point => Number.isFinite(point?.lat) && Number.isFinite(point?.lng),
    walkingEnabled:true,
    modes:{walk:'도보',car:'자동차',transit:'대중교통'},
    number:new Intl.NumberFormat('ko-KR'),
    dateLabel:()=>'',
    request:async(path, body, signal) => {
      requests.push({path, body:{...body}});
      return respond(path,body,signal);
    },
    ...globals
  });
  vm.runInContext(cardSource,context);
  // Destination search is covered separately. Exercise its selection callback.
  let destinationSelection;
  context.placeFinder = options => {
    destinationSelection = options.onSelect;
    return Object.assign(element('form','picker'), {querySelector:()=>({focus() {}})});
  };
  const lifetime = new AbortController();
  const panel = context.listingWalk(room, conditions, lifetime.signal, place => destinations.push(place.id), onWalkChange);
  return {panel,requests,destinations,selectPlace:place => destinationSelection(place),dispose:()=>lifetime.abort()};
}

function result(mode, minutes, destinationId = campus.id) {
  return {status:'success', mode, provider:'tmap', durationMinutes:minutes, distanceMeters:540,
    listingId:listing.id, destinationId};
}

function transitRows(panel) {
  return visibleNodes(panel).filter(node => node.className === 'listing-travel-row' &&
    node.children.some(child => child.tag === 'strong' && /버스|대중교통/.test(child.textContent)));
}

function checkTransitLink(panel, room, place) {
  const rows = transitRows(panel);
  assert.equal(rows.length,1);
  const contents = visibleNodes(rows[0]);
  assert.equal(contents.some(node => node.tag === 'button'),false);
  assert.equal(visibleText(rows[0]).replace(/\s+/g,' ').trim(),'버스 카카오맵 대중교통 ↗');
  const links = contents.filter(node => node.tag === 'a');
  assert.equal(links.length,1);
  const [link] = links;
  assert.match(link.textContent,/카카오맵/);
  assert.equal(link.target,'_blank');
  assert.ok(link.rel.split(' ').includes('noopener'));
  assert.ok(link.rel.split(' ').includes('noreferrer'));
  const url = new URL(link.href);
  assert.equal(url.origin,'https://map.kakao.com');
  assert.deepEqual(decodeURIComponent(url.pathname).split('/'),[
    '', 'link', 'by', 'traffic', ['매물', room.lat, room.lng].join(','), [place.name, place.lat, place.lng].join(',')
  ]);
  assert.equal(url.search,'');
  assert.equal(url.hash,'');
}

test('transit is a directions link with the selected coordinates regardless of provider configuration', () => {
  for (const bus of [undefined, {enabled:false,keyConfigured:false}, {enabled:true,keyConfigured:true,provider:'kakao'}, {enabled:true,keyConfigured:true,provider:'tmap'}]) {
    const room = {...listing, title:'개인 매물 이름', address:'비공개 매물 주소'};
    const {panel, requests, destinations, selectPlace} = makeCard({
      room, conditions:{destinationPlace:campus}, globals:{listingRoutes:{bus}}
    });
    checkTransitLink(panel,room,campus);
    action(panel,/다른 목적지 찾기/);
    selectPlace(station);
    checkTransitLink(panel,room,station);
    assert.deepEqual(destinations,[station.id]);
    assert.deepEqual(requests,[]);
  }
});

test('two listing cards keep separate directions when a destination changes on only one card', () => {
  const otherRoom = {...listing,id:'listing-2',lat:37.34,lng:127.95};
  const first = makeCard({conditions:{destinationPlace:campus}});
  const second = makeCard({room:otherRoom,conditions:{destinationPlace:campus}});
  action(first.panel,/다른 목적지 찾기/);
  first.selectPlace(station);
  checkTransitLink(first.panel,listing,station);
  checkTransitLink(second.panel,otherRoom,campus);
  assert.deepEqual(first.requests,[]);
  assert.deepEqual(second.requests,[]);
});

test('walking and car times still come from explicit per-mode listing requests', async () => {
  const {panel,requests} = makeCard({
    conditions:{destinationPlace:campus,transportMode:'walk',maxCommuteMinutes:20},
    respond:(_,body)=>body.mode === 'car' ? result('car',7) : result('walking',15)
  });
  assert.deepEqual(requests,[]);
  await action(panel,/도보 시간 확인/);
  await action(panel,/자동차 시간 확인/);
  assert.deepEqual(requests,[
    {path:'/api/routes/walking',body:{listingId:listing.id,destinationId:campus.id}},
    {path:'/api/routes/walking',body:{listingId:listing.id,destinationId:campus.id,mode:'car'}}
  ]);
  assert.match(visibleText(panel),/예상 15분 · 540m/);
  assert.match(visibleText(panel),/검색 조건 20분 이내/);
  assert.match(visibleText(panel),/예상 7분 · 540m/);
  checkTransitLink(panel,listing,campus);
});

test('changing destination updates the link, clears earlier times and discards a late route response', async () => {
  let finish, firstSignal;
  const oldResult = new Promise(resolve=>{finish=resolve;});
  const {panel,requests,selectPlace} = makeCard({
    room:{...listing,walkingRoute:result('walking',12)},conditions:{destinationPlace:campus},
    respond:(_,body,signal)=>{
      if (body.destinationId === campus.id) { firstSignal=signal; return oldResult; }
      return result(body.mode,6,body.destinationId);
    }
  });
  assert.match(visibleText(panel),/예상 12분/);
  const pending = action(panel,/자동차 시간 확인/);
  action(panel,/다른 목적지 찾기/);
  selectPlace(station);
  assert.equal(firstSignal.aborted,true);
  finish(result('car',18));
  await pending;
  checkTransitLink(panel,listing,station);
  assert.match(visibleText(panel),/원주역까지/);
  assert.doesNotMatch(visibleText(panel),/예상 (?:12|18)분/);
  await action(panel,/자동차 시간 확인/);
  assert.deepEqual(requests.map(({body})=>[body.destinationId,body.mode]),[[campus.id,'car'],[station.id,'car']]);
  assert.match(visibleText(panel),/예상 6분/);
});

test('a missing origin, unverified destination or missing coordinates never expose a transit row', () => {
  for (const options of [
    {room:{...listing,lat:null},conditions:{destinationPlace:campus}},
    {conditions:{}},
    {conditions:{destinationPlace:{...campus,verified:false}}},
    {conditions:{destinationPlace:{...campus,lng:null}}}
  ]) {
    const {panel,requests} = makeCard(options);
    assert.equal(transitRows(panel).length,0);
    assert.equal(visibleNodes(panel).some(node=>node.tag === 'a'),false);
    assert.deepEqual(requests,[]);
  }
});

test('an explicit Wonju campus selection renders the link without requesting a route', async () => {
  const {panel,requests,destinations} = makeCard({
    conditions:{location:'원주시 무실동'},respond:() => ({destinations:[campus]})
  });
  assert.equal(transitRows(panel).length,0);
  assert.deepEqual(requests,[]);
  await action(panel,/원주캠퍼스 선택/);
  assert.deepEqual(requests,[{path:'/api/destinations',body:{query:'강원대학교 원주캠퍼스'}}]);
  assert.deepEqual(destinations,[campus.id]);
  checkTransitLink(panel,listing,campus);
});

test('discarding a card ignores an outstanding campus lookup and never requests a route', async () => {
  let finish, lookupSignal;
  const {panel,requests,destinations,dispose} = makeCard({
    conditions:{location:'원주시 무실동'},
    respond:(_,__,signal)=>{lookupSignal=signal;return new Promise(resolve=>{finish=resolve;});}
  });
  const lookup = action(panel,/원주캠퍼스 선택/);
  dispose();
  assert.equal(lookupSignal.aborted,true);
  finish({destinations:[campus]});
  await lookup;
  assert.deepEqual(destinations,[]);
  assert.equal(transitRows(panel).length,0);
  assert.deepEqual(requests.map(({path})=>path),['/api/destinations']);
});

test('invalid walking and car route responses cannot replace the external transit directions', async () => {
  for (const override of [{provider:'kakao'}, {listingId:'other-listing'}, {destinationId:'other-place'}, {mode:'bus'}]) {
    const {panel,requests} = makeCard({
      conditions:{destinationPlace:campus},room:{...listing,walkingRoute:{...result('walking',16),...override}},
      respond:()=>({...result('car',5),...override})
    });
    await action(panel,/자동차 시간 확인/);
    assert.doesNotMatch(visibleText(panel),/예상 (?:16|5)분/);
    checkTransitLink(panel,listing,campus);
    assert.deepEqual(requests.map(({body})=>body.mode),['car']);
  }
});


test('publishes only current walking measurements and invalidates them when the card destination changes', async () => {
  const changes = [];
  const {panel,selectPlace} = makeCard({
    conditions:{destinationPlace:campus},
    respond:(_,body)=>result(body.mode || 'walking',12,body.destinationId),
    onWalkChange:(place,route)=>changes.push([place.id,route?.durationMinutes ?? null])
  });
  await action(panel,/자동차 시간 확인/);
  await action(panel,/도보 시간 확인/);
  action(panel,/다른 목적지 찾기/);
  selectPlace(station);
  assert.deepEqual(changes,[[campus.id,12],[station.id,null]]);
});

test('a listing card stops displaying cached walking minutes at the original expiration time',()=>{
  const changes=[];
  let expire;
  const walkingRoute={...result('walking',8),distanceMeters:undefined,cacheHit:true,timeOnly:true,validation:'verified',
    calculatedAt:'2026-12-07T00:00:00Z',serverTime:'2026-12-07T22:00:00Z'};
  const {panel,requests}=makeCard({room:{...listing,walkingRoute},conditions:{destinationPlace:campus},
    onWalkChange:(place,route)=>changes.push([place.id,route]),
    globals:{setTimeout(callback,delay){assert.equal(delay,3600000);expire=callback;}}
  });
  assert.match(visibleText(panel),/예상 8분/);
  expire();
  assert.doesNotMatch(visibleText(panel),/예상 8분/);
  assert.deepEqual(changes,[[campus.id,null]]);
  assert.deepEqual(requests,[]);
});
