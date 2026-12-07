// Run with Node 20.19+, a local Chromium, and the optional puppeteer-core@24 package.
// npm install --no-save --package-lock=false puppeteer-core@24
// CHROME_PATH=/path/to/chrome node scripts/check-search-ui.mjs
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {extname} from 'node:path';
import {after, before, test} from 'node:test';
import {handleConditions} from '../api/conditions.js';
import {handleSearch} from '../api/search.js';
import {saveListings} from '../lib/listing-store.js';
import {FakeRedis} from '../test-support/fake-redis.js';

const puppeteer = createRequire(import.meta.url)('puppeteer-core');
const base = 'https://knu-room.invalid';
const mime = {'.html':'text/html; charset=utf-8', '.css':'text/css', '.js':'text/javascript',
  '.svg':'image/svg+xml', '.webp':'image/webp', '.woff2':'font/woff2'};
const search = '원주시 무실동 원룸, 관리비 포함 월 50만 원 이하';
let browser;

before(async () => {
  browser = await puppeteer.launch({
    ...(process.env.CHROME_PATH ? {executablePath:process.env.CHROME_PATH} : {channel:'chrome'}),
    args:['--no-sandbox', '--disable-dev-shm-usage']
  });
});
after(async () => { await browser?.close(); });

async function openHome(t, {signedIn=false, failSearchOnce=false, searchResults, commuteFixture}={}) {
  const context = await browser.createBrowserContext();
  t.after(() => context.close());
  const page = await context.newPage();
  await page.setViewport({width:390, height:844});
  const requests = [];
  const unexpected = [];
  const pageErrors = [];
  const savedWalks = new Map();
  const walkKey=(listingId,destinationId)=>JSON.stringify([listingId,destinationId]);
  let access = signedIn ? 'reader' : 'guest';
  const searchRoutes=[];
  const inventory=commuteFixture?.automatic?new FakeRedis():null;
  if(inventory)await saveListings(inventory,(searchResults?.(access)||[]).map(room=>({...room,roomType:'원룸'})),
    '강원특별자치도 원주시 무실동');
  page.on('pageerror', error => pageErrors.push(error.message));

  // Serve the real frontend from the repository, with every HTTP request intercepted
  // before DNS. Unexpected API paths are failures, including collection and routing.
  await page.setRequestInterception(true);
  page.on('request', async req => {
    const {origin, pathname} = new URL(req.url());
    if (origin !== base) { unexpected.push(req.url()); return req.abort(); }
    const send = data => req.respond({status:200, contentType:'application/json', body:JSON.stringify(data)});
    if (pathname.startsWith('/api/')) {
      const body = req.postData() ? JSON.parse(req.postData()) : {};
      requests.push({path:pathname, method:req.method(), body});
      if (pathname === '/api/status') return send({publicSavedListings:true, privateData:false, liveCollectionEnabled:false,
        ...(commuteFixture ? {defaultCommuteDestination:commuteFixture.place,
          walking:{enabled:true,keyConfigured:true,cacheAllowed:commuteFixture.persist===true},
          listingRoutes:{car:{enabled:true,keyConfigured:true},bus:{enabled:true,keyConfigured:true}}} : {})});
      if (commuteFixture) {
        const {place,minutes}=commuteFixture;
        if (pathname === '/api/routes/walking' && req.method() === 'GET') return send({
          origins:[{id:'station-wonju',name:'원주역',destinationIds:[place.id]}],destinations:[place]
        });
        if (pathname === '/api/destinations') return send({destinations:[commuteFixture.alternate || place]});
        if (pathname === '/api/routes/walking' && req.method() === 'POST') {
          const measured=new Date(Date.now()+(commuteFixture.serverClockOffset || 0)).toISOString();
          if(body.savedListingIds) {
            const routes=body.savedListingIds.map(id=>savedWalks.get(walkKey(id,body.destinationId))).filter(Boolean);
            const origins=(searchResults?.(access)||[]).filter(room=>body.savedListingIds.includes(room.id));
            return send({routes:routes.map(route=>({...route,serverTime:measured})),origins});
          }
          if(body.mode==='bus') unexpected.push('bus estimate requested in comparison');
          const provider=body.mode==='bus' ? 'kakao' : 'tmap';
          const durationMinutes=body.mode==='car' ? 4 : body.mode==='bus' ? 14 :
            body.publicOriginId ? 11 : minutes[body.listingId];
          const route={status:'success',mode:body.mode || 'walking',provider,listingId:body.listingId,destinationId:body.destinationId,
            durationMinutes,distanceMeters:body.mode==='car'?720:600,calculatedAt:measured,serverTime:measured};
          if(commuteFixture.persist&&body.listingId&&route.mode==='walking') {
            savedWalks.set(walkKey(body.listingId,body.destinationId),{...route,timeOnly:true,cacheHit:true,
              validation:'verified',distanceMeters:undefined});
          }
          return send(route);
        }
      }
      if (pathname === '/api/session' && ['GET','DELETE'].includes(req.method())) {
        if (req.method() === 'DELETE') access = 'guest';
        return send({authenticated:access !== 'guest', canCollect:access === 'operator', expiresAt:access === 'guest' ? 0 : Date.now() + 60000});
      }
      if (pathname === '/api/conditions') return send(await handleConditions(body, {env:{AI_PROVIDER:'local'}}));
      if (pathname === '/api/search') {
        if (failSearchOnce) { failSearchOnce = false; return req.abort('internetdisconnected'); }
        if(inventory){
          const {status,data}=await handleSearch(body,{req:{headers:{}},store:inventory,
            env:{PUBLIC_SAVED_LISTINGS:'true',ENABLE_WALKING_ROUTES:'true',TMAP_APP_KEY:'mock'},
            fetcher:()=>assert.fail('search fixture must stay offline'),
            calculateRoute:async(room,place,{mode})=>{
              searchRoutes.push([room.id,mode]);
              const time=new Date().toISOString();
              return {status:'success',mode,provider:'tmap',listingId:room.id,destinationId:place.id,
                durationMinutes:mode==='walking'?commuteFixture.minutes[room.id]:commuteFixture.carMinutes?.[room.id]??4,
                distanceMeters:mode==='walking'?600:720,calculatedAt:time,serverTime:time};
            }});
          return req.respond({status,contentType:'application/json',body:JSON.stringify(data)});
        }
        const routeDisplayPlace=commuteFixture?.persist ? commuteFixture.place : undefined;
        const results=(searchResults?.(access)||[]).map(room=>routeDisplayPlace ?
          {...room,walkingRoute:savedWalks.get(walkKey(room.id,routeDisplayPlace.id))} : room);
        return send({conditions:body.confirmedConditions,results,routeDisplayPlace,unverified:[],publicInventory:access !== 'operator',
          coverage:{state:results.length ? 'available' : 'empty',count:results.length}});
      }
      unexpected.push(pathname);
      return req.abort();
    }
    const asset = pathname === '/' ? '/index.html' : pathname;
    try {
      const bytes = await readFile(new URL('../public' + asset, import.meta.url));
      return req.respond({status:200, contentType:mime[extname(asset)], body:bytes});
    } catch {
      unexpected.push(pathname);
      return req.respond({status:404, body:'Not found'});
    }
  });
  t.after(() => {
    assert.deepEqual(unexpected, [], 'only expected local fixtures and repository assets are used');
    assert.deepEqual(pageErrors, [], 'frontend scripts complete without uncaught errors');
  });
  await page.goto(base, {waitUntil:'networkidle0'});
  const draft = () => page.$eval('#query', input => input.value);
  const type = text => page.$eval('#query', (input, text) => {
    input.focus(); input.value = text; input.dispatchEvent(new Event('input', {bubbles:true}));
  }, text);
  const result = state => page.waitForFunction(expected =>
    document.querySelector('#results').dataset.state === expected &&
      document.querySelector('#searchForm').getAttribute('aria-busy') === 'false', {}, state);
  const calls = path => requests.filter(request => request.path === '/api/' + path);
  const setAccess = async next => {
    access = next;
    const refreshed = page.waitForResponse(response => response.url() === base + '/api/session');
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await refreshed;
  };
  return {page, draft, type, result, calls, setAccess, searchRoutes};
}

test('examples leave an editable draft; composing Enter, keyCode 229, and Shift+Enter do not submit', async t => {
  const {page, draft, type, result, calls} = await openHome(t);
  const buttons = await page.$$('button[data-prefill]');
  assert.deepEqual(await page.$$eval('button[data-prefill]', presets=>presets.map(preset=>preset.textContent)), [
    '월 총비용 50만 원 이하', '보증금 500만 원 이하'
  ]);
  for (const button of buttons) {
    const text = await button.evaluate(node => node.dataset.prefill);
    await button.click();
    assert.equal(await draft(), text);
    assert.equal(await page.evaluate(() => document.activeElement.id), 'query');
  }
  await type(search);
  for (const init of [{isComposing:true}, {keyCode:229}, {shiftKey:true}]) {
    const accepted = await page.$eval('#query', (input, init) => {
      const event = new KeyboardEvent('keydown', {key:'Enter', bubbles:true, cancelable:true, ...init});
      return input.dispatchEvent(event);
    }, init);
    assert.equal(accepted, true, 'IME and multiline events keep their native behavior');
  }
  assert.equal(calls('conditions').length, 0);
  assert.equal(calls('search').length, 0);
  await page.keyboard.press('Enter');
  await result('empty');
  assert.equal(calls('conditions').length, 1);
  assert.equal(calls('search').length, 1);
  assert.equal(await draft(), '');
  await page.click('#editConditions');
  await page.waitForFunction(() => location.hash === '#search' && document.activeElement.id === 'query');
});

test('structured filters keep edits local until Apply and clarify duplicate regions without losing the draft', async t => {
  const {page,result,calls}=await openHome(t);
  await page.click('#directFilters > summary');
  await page.type('#filterLocation','원주시 무실동');
  await page.type('[name=maxMonthlyTotal]','42.125');
  await page.type('[name=maxDeposit]','0');
  await page.click('.filter-more > summary');
  await page.click('#filterRoomTypes input[value=ONE_ROOM]');
  await page.click('#filterRequiredOptions input[value="세탁기"]');
  assert.deepEqual([calls('conditions').length,calls('search').length],[0,0]);
  await page.click('#applyFilters');
  await result('empty');
  let criteria=calls('search').at(-1).body.confirmedConditions;
  assert.match(criteria.location,/원주시 무실동$/);
  assert.deepEqual([criteria.maxMonthlyTotal,criteria.maxDeposit,criteria.roomTypes,criteria.requiredOptions],
    [42.125,0,['ONE_ROOM'],['세탁기']]);

  await page.click('#directFilters > summary');
  await page.type('[name=maxRent]','35');
  await page.click('#applyFilters');
  await result('empty');
  assert.equal(calls('conditions').length,1,'editing a confirmed region goes directly to inventory search');
  assert.equal(calls('search').at(-1).body.confirmedConditions.maxRent,35);

  await page.click('#directFilters > summary');
  await page.$eval('#filterLocation',field=>{field.value='중앙동';});
  await page.click('#applyFilters');
  await page.waitForSelector('#regionChoices button',{visible:true});
  assert.equal(calls('search').length,2);
  await page.evaluate(()=>[...document.querySelectorAll('#regionChoices button')].find(b=>b.textContent.includes('원주시')).click());
  await result('empty');
  criteria=calls('search').at(-1).body.confirmedConditions;
  assert.match(criteria.location,/원주시 중앙동$/);
  assert.deepEqual([criteria.maxMonthlyTotal,criteria.maxRent,criteria.maxDeposit],[42.125,35,0]);

  await page.click('#directFilters > summary');
  await page.waitForSelector('[name=maxCommuteMinutes]',{visible:true});
  await page.type('[name=maxCommuteMinutes]','15');
  await page.click('#applyFilters');
  await result('empty');
  criteria=calls('search').at(-1).body.confirmedConditions;
  assert.deepEqual([criteria.maxCommuteMinutes,criteria.transportMode],[15,'walk']);
});

test('map walking catalogue loads on expansion and only explicit submission calculates a route', async t => {
  const place={id:'knu-wonju',name:'강원대학교 원주캠퍼스',verified:true,lat:37.3052,lng:127.9229};
  const {page,calls}=await openHome(t,{commuteFixture:{place,minutes:{}}});
  assert.equal(calls('routes/walking').length,0);
  await page.click('#mapViewButton');
  await page.waitForSelector('#publicRoute',{visible:true});
  assert.equal(calls('routes/walking').length,0);
  const loaded=page.waitForResponse(response=>response.url()===base+'/api/routes/walking?places=public');
  await page.click('#publicRoute > summary');
  await loaded;
  await page.waitForSelector('#routeOrigin option[value="station-wonju"]');
  assert.deepEqual(calls('routes/walking').map(r=>r.method),['GET']);
  await page.select('#routeOrigin','station-wonju');
  await page.select('#routeDestination',place.id);
  assert.equal(calls('routes/walking').length,1);
  await page.click('#routeSubmit');
  await page.waitForFunction(()=>document.querySelector('#routeFeedback').textContent.includes('도보 예상 11분'));
  assert.deepEqual(calls('routes/walking').map(r=>[r.method,r.body.publicOriginId]),[['GET',undefined],['POST','station-wonju']]);
});

test('an inventory network failure retains the submitted draft; retry keeps budget through a regional clarification', async t => {
  const {page, draft, type, result, calls} = await openHome(t, {failSearchOnce:true});
  await type(search);
  await page.click('#submit');
  await result('error');
  assert.equal(await draft(), search);
  assert.match(await page.$eval('#conversation', node => node.textContent), /네트워크 연결/);
  await page.click('#submit');
  await result('empty');
  assert.equal(await draft(), '');
  assert.equal(calls('search').length, 2);

  await type('중앙동으로 바꿔줘');
  await page.click('#submit');
  await result('clarify');
  assert.equal(calls('search').length, 2, 'asking for the city does not issue an inventory request');
  const previous = calls('conditions').at(-1).body.previous;
  assert.match(previous.location, /원주시 무실동$/);
  await type('원주시요');
  await page.click('#submit');
  await result('empty');
  const next = calls('search').at(-1).body.confirmedConditions;
  assert.match(next.location, /원주시 중앙동$/);
  assert.equal(next.maxMonthlyTotal, 50);
  assert.deepEqual(next.roomTypes, ['ONE_ROOM']);
  assert.match(await page.$eval('#resultConditions', node => node.textContent), /중앙동.*50/);

  await page.click('#resetSearch');
  await result('ready');
  assert.equal(await page.$eval('#conditions', node => node.childElementCount), 0);
  assert.equal(await page.evaluate(() => document.activeElement.id), 'query');
  await type('서울 관악구 투룸');
  await page.keyboard.press('Enter');
  await result('empty');
  assert.equal(Object.hasOwn(calls('conditions').at(-1).body, 'previous'), false);
});

test('mobile menu, fragment navigation and Back preserve a draft; an existing session can log out', async t => {
  const {page, draft, type, calls} = await openHome(t, {signedIn:true});
  const menuOpen = () => page.$eval('#menuToggle', node => node.getAttribute('aria-expanded') === 'true');
  assert.equal(await page.$eval('#logout-button', button => button.hidden), false);
  assert.equal(await menuOpen(), false);
  await type(search);
  await page.click('#menuToggle');
  assert.equal(await menuOpen(), true);
  await page.keyboard.press('Escape');
  assert.equal(await menuOpen(), false);
  assert.equal(await page.evaluate(() => document.activeElement.id), 'menuToggle');

  await page.click('#menuToggle');
  await page.click('#mainNav a[href="#guide"]');
  await page.waitForFunction(() => location.hash === '#guide' && document.activeElement.id === 'guide');
  assert.equal(await menuOpen(), false);
  await page.click('#menuToggle');
  await page.click('#mainNav a[href="#favorites"]');
  await page.waitForSelector('#favorites', {visible:true});
  assert.equal(await page.$eval('#mainNav a[href="#favorites"]', link => link.getAttribute('aria-current')), 'location');
  await page.goBack();
  await page.waitForFunction(() => location.hash === '#guide' && document.activeElement.id === 'guide');
  assert.equal(await page.$eval('#favorites', section => section.hidden), true);
  assert.equal(await draft(), search);
  await page.goForward();
  await page.waitForSelector('#favorites', {visible:true});
  await page.goBack();
  await page.click('#logout-button');
  await page.waitForSelector('#logout-button', {hidden:true});
  assert.equal(await page.evaluate(() => document.activeElement.id), 'query');
  assert.equal(await draft(), '');
  assert.equal(calls('session').filter(req => req.method === 'DELETE').length, 1);
  assert.equal(calls('search').length, 0);
});

test('guest and reader saves survive a private operator result for the same ID and logout', async t => {
  const shared = {id:'shared',title:'공개 매물',rent:40,fee:5,total:45,deposit:300};
  const later = {id:'later',title:'공개 열람 매물',rent:35,fee:5,total:40,deposit:200};
  const privateRoom = {id:'operator-only',title:'내부 매물',rent:72,fee:5,total:77,deposit:900};
  const {page,type,result,setAccess,calls} = await openHome(t,{searchResults:access => {
    if (access === 'operator') return [{...shared,title:'내부 자료 변경',rent:86,total:91},privateRoom];
    return access === 'reader' ? [shared,later] : [shared];
  }});
  async function find() {
    await type(search);
    await page.click('#submit');
    await result('results');
  }
  const action = (id,name) => page.click(`#cards button[data-ws-id="${id}"][data-ws-action="${name}"]`);
  const archive = async () => page.evaluate(() => JSON.stringify({...localStorage}));
  await find();
  await action('shared','favorite');
  await action('shared','compare');
  await setAccess('reader');
  await page.waitForSelector('#logout-button',{visible:true});
  await find();
  await action('later','favorite');
  await action('later','compare');
  await action('shared','cost');
  await page.waitForSelector('#lc-rent',{visible:true});
  await page.$eval('#lc-rent',input => {
    input.value = '410000';
    input.dispatchEvent(new InputEvent('input',{bubbles:true}));
  });
  await page.evaluate(() => { location.hash = 'search'; });
  await page.waitForSelector('#search',{visible:true});
  await setAccess('operator');
  await find();
  await action('operator-only','favorite');
  await action('shared','cost');
  await page.waitForSelector('#lc-rent',{visible:true});
  assert.equal(await page.$eval('#lc-rent',input => input.value),'860,000');
  assert.doesNotMatch(await archive(),/operator-only|내부|860000/);
  await page.click('#logout-button');
  await page.waitForSelector('#logout-button',{hidden:true});
  assert.equal(await page.$eval('#lc-rent',input => input.value),'410,000');
  assert.doesNotMatch(await page.$eval('#lc-listing',select=>select.textContent),/내부 자료|내부 매물/);
  await page.evaluate(() => { location.hash = 'favorites'; });
  await page.reload({waitUntil:'networkidle0'});
  const favorites = await page.$$eval('.ws-favorites > li',items => items.map(item => item.textContent));
  assert.equal(favorites.length,2);
  assert.ok(favorites.some(text => text.includes('공개 매물') && text.includes('45만 원') && text.includes('현재 조회 미확인')));
  assert.ok(favorites.some(text => text.includes('공개 열람 매물')));
  await page.evaluate(() => { location.hash = 'compare'; });
  await page.waitForSelector('.ws-table',{visible:true});
  assert.equal(await page.$$eval('.ws-col-title',titles => titles.length),2);
  assert.equal(calls('search').length,3);
});

test('calculator imports recent and saved listings without fetching data or replacing personal inputs',async t=>{
  const first={id:'terrace',title:'테라스 원룸',rent:33,fee:5,total:38,deposit:300};
  const second={id:'studio',title:'무실동 원룸',rent:45,fee:null,total:null,deposit:500};
  const {page,type,result,calls}=await openHome(t,{searchResults:()=>[first,second]});
  const input=field=>page.$eval('#lc-'+field,node=>node.value);
  const enter=(field,value)=>page.$eval('#lc-'+field,(node,value)=>{
    node.value=value;node.dispatchEvent(new InputEvent('input',{bubbles:true}));
  },value);
  const groups=()=>page.$$eval('#lc-listing optgroup',nodes=>nodes.map(node=>[node.label,node.childElementCount]));
  const navigate=async id=>{
    await page.evaluate(id=>location.hash=id,id);
    await page.waitForSelector('#'+id,{visible:true});
  };

  await navigate('calculator');
  await page.waitForSelector('.lc-find-listing',{visible:true});
  assert.equal(await input('rent'),'');
  await enter('food','270000');
  await enter('budget','950000');
  await page.click('.lc-find-listing');
  await type(search);
  await page.click('#submit');
  await result('results');
  await page.click('#cards button[data-ws-id="terrace"][data-ws-action="favorite"]');
  await navigate('calculator');
  assert.deepEqual(await groups(),[['검색 결과',2]]);
  assert.equal(await input('rent'),'');
  await page.select('#lc-listing','public:terrace');
  const amounts=()=>Promise.all(['rent','fee','deposit','firstRent','food','budget'].map(input));
  assert.deepEqual(await amounts(),['330,000','50,000','3,000,000','330,000','270,000','950,000']);
  await page.select('#lc-listing','public:studio');
  assert.deepEqual(await amounts(),['450,000','','5,000,000','450,000','270,000','950,000']);
  assert.match(await page.$eval('#lc-fee-hint',node=>node.textContent),/미확인/);
  await page.reload({waitUntil:'networkidle0'});
  await page.waitForSelector('#lc-listing',{visible:true});
  assert.deepEqual(await groups(),[['관심 매물',1]]);
  assert.equal(await input('rent'),'450,000');
  await page.select('#lc-listing','public:terrace');
  assert.deepEqual(await amounts(),['330,000','50,000','3,000,000','330,000','270,000','950,000']);
  await page.click('.lc-example-button');
  assert.deepEqual(await amounts(),['330,000','50,000','3,000,000','330,000','270,000','950,000']);
  assert.equal(await input('electricity'),'20,000');
  assert.equal(await input('transport'),'50,000');
  assert.equal(await page.$eval('#lc-transport-hint',node=>node.textContent),'예시 금액');
  assert.match(await page.$eval('.lc-report-note',node=>node.textContent),/예시 금액 7개/);
  assert.equal(await page.$eval('.lc-total',node=>node.textContent),'830,000원');
  await page.reload({waitUntil:'networkidle0'});
  await page.waitForSelector('.lc-example-button',{visible:true});
  assert.equal(await page.$eval('#lc-transport-hint',node=>node.textContent),'예시 금액');
  await page.select('#lc-listing','');
  assert.deepEqual(await amounts(),['','','','','270,000','950,000']);
  assert.deepEqual([calls('conditions').length,calls('search').length,calls('routes/walking').length],[1,1,0]);
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth===window.innerWidth),true);
});

test('guests can obtain routes and compare recurring costs against yearly round-trip time',async t=>{
  const place={id:'knu-wonju',name:'강원대학교 원주캠퍼스',verified:true,lat:37.3052,lng:127.9229};
  const rooms=[40,43,50].map((total,i)=>({id:'room-'+i,title:'원룸 '+(i+1),rent:total-5,fee:5,total,
    region:'강원특별자치도 원주시 무실동',lat:37.32,lng:127.92,deposit:500}));
  const {page,type,result,calls}=await openHome(t,{
    searchResults:()=>rooms,commuteFixture:{place,minutes:{'room-0':22,'room-1':8,'room-2':5}}
  });
  await type(search);
  await page.click('#submit');
  await result('results');
  assert.equal(await page.$eval('#logout-button',el=>el.hidden),true);
  assert.equal(calls('routes/walking').filter(r=>r.method==='POST').length,0);
  const selector='#cards [data-room-id="room-0"]';
  await page.click(selector+' summary.listing-route-summary');
  await page.click(selector+' .listing-walk-actions button:first-child');
  await page.waitForSelector(selector+' .listing-transit-link');
  assert.match(await page.$eval(selector+' .listing-transit-link',a=>a.href),/map\.kakao\.com\/link\/by\/traffic\//);
  await page.click(selector+' .listing-walk button[aria-label$="자동차 시간 확인"]');
  await page.waitForFunction(card=>document.querySelector(card).innerText.includes('예상 4분'),{},selector);
  for(const room of rooms)await page.click('#cards [data-room-id="'+room.id+'"] [data-ws-action="compare"]');
  await page.click(selector+' [data-ws-action="cost"]');
  await page.waitForSelector('#lc-food',{visible:true});
  for (const [id,amount] of Object.entries({food:510000,electricity:0,water:0,gas:0,internet:0,transport:0,supplies:0,other:0})) {
    await page.$eval('#lc-'+id,(field,amount)=>{
      field.value=String(amount);
      field.dispatchEvent(new InputEvent('input',{bubbles:true}));
    },amount);
  }
  await page.evaluate(()=>location.hash='compare');
  await page.waitForSelector('.ws-decision-cards',{visible:true});
  const cards=await page.$$eval('.ws-decision-card',items=>items.map(item=>item.innerText));
  assert.match(cards[0],/91만 원[\s\S]*1,092만 원/);
  assert.match(cards[1],/94만 원[\s\S]*1,128만 원/);
  assert.match(cards[2],/101만 원[\s\S]*1,212만 원/);
  assert.equal(calls('routes/walking').filter(r=>r.method==='POST').length,1);
  for(const room of rooms){
    await page.click('#ws-route-'+room.id);
    await page.waitForSelector('#ws-route-'+room.id,{hidden:true});
  }
  const report=()=>page.$eval('.ws-tradeoff',el=>el.innerText);
  const annual=()=>page.$eval('.ws-annual-commute',el=>el.innerText);
  assert.match(await report(),/월 3만 원, 연 36만 원/);
  assert.match(await annual(),/A 자동차 → B 도보 · 연간 24시간 더 걸림/);
  await page.$eval('.ws-analysis-controls input',input=>{
    input.value='90';input.dispatchEvent(new InputEvent('input',{bubbles:true}));
  });
  assert.match(await annual(),/연간 12시간 더 걸림/);
  assert.equal(calls('routes/walking').filter(r=>r.method==='POST').length,4);
  assert.equal(calls('search').length,1);
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth===window.innerWidth),true);
});

test('comparison estimates editable living costs and shows travel modes at the 10-minute threshold',async t=>{
  const place={id:'knu-wonju',name:'강원대학교 원주캠퍼스',verified:true,lat:37.3052,lng:127.9229};
  const alternate={id:'alternate',name:'원주역',verified:true,lat:37.3161,lng:127.9217};
  const rooms=[45,49,38].map((total,i)=>({id:'option-'+i,title:'원룸 '+(i+1),rent:total-5,fee:5,total,
    region:'강원특별자치도 원주시 무실동',lat:37.32,lng:127.92}));
  const {page,type,result,calls}=await openHome(t,{
    searchResults:()=>rooms,commuteFixture:{place,alternate,persist:true,
      minutes:{'option-0':9,'option-1':10,'option-2':11},serverClockOffset:5*60000}
  });
  await type(search);
  await page.click('#submit');
  await result('results');
  for(const room of rooms) await page.click('#cards [data-room-id="'+room.id+'"] [data-ws-action="compare"]');
  await page.evaluate(()=>location.hash='compare');
  await page.waitForSelector('.ws-decision-cards',{visible:true});
  const cardTexts=()=>page.$$eval('.ws-decision-card',nodes=>nodes.map(card=>card.innerText));
  assert.match((await cardTexts())[0],/95\.8만 원[\s\S]*1,149\.6만 원/);
  assert.match((await cardTexts())[0],/편도 통학시간\s+도보시간 조회 필요/);
  const budget='#ws-living-allowance';
  const apply='.ws-cost-settings button[type=submit]';
  assert.equal(await page.$eval(budget,e=>e.value),'508,000');
  await page.$eval(budget,e=>{e.value='-1';});
  await page.click(apply);
  assert.match(await page.$eval('#ws-living-error',e=>e.innerText),/0 이상/);
  await page.$eval(budget,e=>{e.value='420,000';});
  await page.click(apply);
  assert.match((await cardTexts())[0],/87만 원[\s\S]*1,044만 원/);
  await page.reload({waitUntil:'networkidle0'});
  await page.waitForSelector(budget,{visible:true});
  assert.equal(await page.$eval(budget,e=>e.value),'420,000');
  await page.click('.ws-cost-settings button[type=button]');
  assert.equal(await page.$eval(budget,e=>e.value),'508,000');
  assert.match((await cardTexts())[0],/95\.8만 원/);

  assert.match(await page.$eval('.ws-route-compare p',p=>p.innerText),/강원대학교 원주캠퍼스/);
  await page.click('#ws-compare-destination');
  await page.$eval('.ws-route-compare input[type=search]',field=>{field.value='원주역';});
  await page.click('.ws-route-compare button[type=submit]');
  await page.waitForSelector('.ws-route-compare .destination-choices button',{visible:true});
  await page.click('.ws-route-compare .destination-choices button');
  assert.match(await page.$eval('.ws-route-compare p',p=>p.innerText),/원주역/);
  await page.evaluate(()=>[...document.querySelectorAll('.ws-route-compare button')]
    .find(button=>button.textContent==='원주캠퍼스로 되돌리기').click());
  assert.match(await page.$eval('.ws-route-compare p',p=>p.innerText),/강원대학교 원주캠퍼스/);
  const calculated=()=>calls('routes/walking').filter(r=>r.method==='POST'&&r.body.listingId);
  assert.deepEqual(calculated(),[]);
  for(const room of rooms){
    await page.click('#ws-route-'+room.id);
    await page.waitForSelector('#ws-route-'+room.id,{hidden:true});
  }
  assert.equal(calculated().length,3,'walking does not trigger other modes automatically');
  let cards=await cardTexts();
  assert.match(cards[0],/편도 도보 통학\s+9분/);
  for (const card of cards.slice(1)){
    assert.doesNotMatch(card,/편도 도보 통학/);
    assert.match(card,/편도 버스 통학[\s\S]*카카오맵 버스 시간 확인[\s\S]*편도 자동차 통학/);
  }
  assert.equal(await page.$('#ws-route-bus-option-1'),null);
  await page.click('#ws-route-car-option-1');
  await page.waitForSelector('#ws-route-car-option-1',{hidden:true});
  cards=await cardTexts();
  assert.match(cards[1],/예상 4분 · 720m/);
  assert.match(await page.$eval('.ws-annual-commute',el=>el.innerText),/A 도보 → B 자동차 · 연간 30시간 절약/);
  assert.deepEqual(calculated().map(x=>x.body.mode??'walking'),['walking','walking','walking','car']);
  const transit='.ws-decision-card .ws-transit-link';
  assert.equal(await page.$$eval(transit,links=>links.length),2);
  assert.equal(await page.$eval(transit,link=>link.target),'_blank');
  assert.equal(await page.$eval(transit,link=>decodeURIComponent(link.href)),
    'https://map.kakao.com/link/by/traffic/매물,37.32,127.92/강원대학교 원주캠퍼스,37.3052,127.9229');
  await page.reload({waitUntil:'networkidle0'});
  await page.waitForSelector(transit,{visible:true});
  assert.match((await cardTexts())[0],/편도 도보 통학\s+9분/);
  assert.equal(calculated().length,4);
  await page.evaluate(()=>location.hash='search');
  await page.waitForSelector('#query',{visible:true});
  await type(search);
  await page.click('#submit');
  await result('results');
  assert.match(await page.$eval('[data-room-id="option-0"]',card=>card.innerText),/원주캠퍼스까지 도보 예상 9분/);
  assert.match(await page.$eval('[data-room-id="option-1"]',card=>card.innerText),/원주캠퍼스까지 버스·자동차 확인/);
  assert.equal(calculated().length,4);
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth===window.innerWidth),true);
});

test('automatic search routes populate commute summaries and compare before any route button is pressed',async t=>{
  const place={id:'knu-wonju',name:'강원대학교 원주캠퍼스',verified:true,lat:37.3052,lng:127.9229};
  const rooms=[{id:'near',title:'도보 매물',rent:30},{id:'far',title:'차량 매물',rent:35}].map(room=>({...room,fee:5,
    region:'강원특별자치도 원주시 무실동',lat:37.32,lng:127.92}));
  const {page,type,result,calls,searchRoutes}=await openHome(t,{searchResults:()=>rooms,
    commuteFixture:{place,automatic:true,minutes:{near:9,far:10},carMinutes:{near:15,far:18}}});
  await type(search);
  await page.click('#submit');
  await result('results');
  const near='[data-room-id="near"]';
  const far='[data-room-id="far"]';
  const summary=selector=>page.$eval(selector+' .listing-route-value',el=>el.innerText);
  assert.match(await summary(near),/도보 예상 9분 · 600m/);
  assert.match(await summary(far),/자동차 예상 18분 · 720m/);
  assert.deepEqual(searchRoutes,[['near','walking'],['far','walking'],['far','car']]);
  for(const selector of [near,far])await page.click(selector+' [data-ws-action=compare]');
  await page.evaluate(()=>location.hash='compare');
  await page.waitForSelector('.ws-annual-commute',{visible:true});
  assert.match(await page.$eval('.ws-annual-commute',el=>el.innerText),/A 도보 → B 자동차 · 연간 54시간 더 걸림/);
  assert.equal(calls('routes/walking').filter(r=>r.method==='POST').length,0);

  await page.evaluate(()=>location.hash='search');
  await page.waitForSelector('#query',{visible:true});
  await type('원주시 무실동 원룸, 대중교통(버스) 30분 이내');
  await page.click('#submit');
  await result('results');
  assert.match(await summary(near),/대중교통 통학시간 23분$/);
  assert.match(await summary(far),/대중교통 통학시간 27분$/);
  await page.click(near+' .listing-route-summary');
  assert.match(await page.$eval(near+' .listing-walk',el=>el.innerText),/대중교통 통학시간 23분/);
  assert.doesNotMatch(await page.$eval(near+' .listing-walk',el=>el.innerText),/×|22\.5분/);
  assert.deepEqual(searchRoutes.slice(3),[['near','car'],['far','car']]);
  await page.evaluate(()=>location.hash='compare');
  await page.waitForSelector('.ws-annual-commute',{visible:true});
  assert.match(await page.$eval('.ws-annual-commute',el=>el.innerText),/A 대중교통 → B 대중교통 · 연간 24시간 더 걸림/);
  const transitCard=await page.$eval('.ws-decision-card',el=>el.innerText);
  assert.match(transitCard,/대중교통 통학시간\s+23분\s+카카오맵/);
  assert.doesNotMatch(transitCard,/×|22\.5분/);
  assert.equal(calls('routes/walking').filter(r=>r.method==='POST').length,0);
});
