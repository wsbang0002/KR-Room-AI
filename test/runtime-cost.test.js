import assert from 'node:assert/strict';
import https from 'node:https';
import test from 'node:test';
import collect from '../api/collect.js';
import collectStatus from '../api/collect-status.js';
import conditions from '../api/conditions.js';
import destinations from '../api/destinations.js';
import integrations from '../api/integrations.js';
import listings from '../api/listings.js';
import inspect from '../api/redis-inspect.js';
import walking from '../api/routes/walking.js';
import search from '../api/search.js';
import session from '../api/session.js';
import status from '../api/status.js';
import {httpEnvironment} from '../lib/runtime-env.js';
import {FakeRedis} from '../test-support/fake-redis.js';

const configured = {
  ADMIN_API_KEY:'test-operator-key-for-cost-verification', AI_PROVIDER:'gemini',
  APIFY_TOKEN:'test', APIFY_DATASET_ID:'test', ENABLE_LIVE_COLLECTION:'true',
  GEMINI_API_KEY:'test', OPENROUTER_API_KEY:'test', TMAP_APP_KEY:'test',
  TMAP_TRANSIT_APP_KEY:'test', KAKAO_REST_API_KEY:'test', ENABLE_WALKING_ROUTES:'true',
  ENABLE_TMAP_DIAGNOSTICS:'true', TMAP_ROUTE_CACHE_ALLOWED:'true',
  DATA_RIGHTS_REVIEWED:'true', PUBLIC_SAVED_LISTINGS:'true',
  UPSTASH_REDIS_REST_URL:'https://fixture.invalid', UPSTASH_REDIS_REST_TOKEN:'test',
  VERCEL:'1', VERCEL_ENV:'production', NODE_ENV:'production'
};

function applyEnv(t,values) {
  for (const [key,value] of Object.entries(values)) {
    const old = process.env[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
    t.after(() => {
      if (old === undefined) delete process.env[key];
      else process.env[key] = old;
    });
  }
}

const deploymentModes = [
  {label:'local npm start, even with a copied production environment', localDevServer:true},
  {label:'Vercel Preview', VERCEL_ENV:'preview'},
  {label:'Vercel Development', VERCEL_ENV:'development'},
  {label:'unmarked Node process', VERCEL:undefined, VERCEL_ENV:undefined}
];

for (const {label,localDevServer,...vars} of deploymentModes) {
  test(label + ' never sends a provider or Redis request from the HTTP API',async t=>{
    applyEnv(t,{...configured,...vars});
    const attempts = [];
    const unexpected = url => {
      attempts.push(String(url));
      throw new Error('Unexpected outbound request');
    };
    t.mock.method(globalThis,'fetch',unexpected);
    t.mock.method(https,'request',unexpected);
    const headers = {authorization:'Bearer '+configured.ADMIN_API_KEY,host:'room.test',
      origin:'https://room.test','content-type':'application/json','sec-fetch-site':'same-origin'};
    async function call(handler,method,body={},query={}) {
      const response = {setHeader(){},status(code){this.code=code;return this;},json(data){this.data=data;}};
      await handler({method,headers,body,query,localDevServer},response);
      return response;
    }
    const state = (await call(status,'GET')).data;
    for (const name of ['redisConfigured','apifyConfigured','geminiConfigured','openrouterConfigured','liveCollectionEnabled']) {
      assert.equal(state[name],false,name);
    }
    assert.equal(state.walking.enabled,false);
    assert.equal(state.walking.oneShotAllowed,false);
    assert.equal(state.walking.cacheAllowed,false);
    assert.equal(state.analysisProvider,'local');
    const q={query:'원주시 흥업면 월세 50만원 원룸'};
    const parsed = await call(conditions,'POST',q);
    assert.equal(parsed.data.interpretation.mode,'local');
    assert.equal((await call(search,'POST',q)).code,200);
    assert.equal((await call(collect,'POST',q)).code,403);
    await call(collect,'POST',{action:'ensure-region',location:'강원특별자치도 원주시 흥업면'});
    await call(collect,'POST',{action:'sync-existing'});
    await call(collectStatus,'GET',{}, {active:'1'});
    await call(collectStatus,'GET',{}, {region:'강원특별자치도 원주시 흥업면'});
    await call(status,'GET',{}, {scope:'collection-budget'});
    await call(status,'GET',{}, {scope:'coverage'});
    await call(listings,'GET',{}, {jobId:'a'.repeat(64)});
    await call(inspect,'GET');
    await call(session,'PUT',{pin:'1234'});
    await call(destinations,'POST',{query:'원주시청'});
    for(const mode of ['walking','car','bus']){
      await call(walking,'POST',{mode,listingId:'test-listing',destinationId:'knu-wonju'});
    }
    await call(walking,'POST',{listingId:'test-listing',destinationId:'knu-wonju',diagnostic:true,confirmFreePlan:true});
    for(const service of ['storage','openrouter','gemini','gemini-model','gemini-interactions','gemini-smoke','gemini-network']) {
      await call(integrations,'POST',{service});
    }
    assert.deepEqual(attempts,[]);
  });
}

test('only hosted Production passes its existing provider configuration to the HTTP API',()=>{
  assert.equal(httpEnvironment({},configured),configured);
  assert.equal(httpEnvironment({headers:{'x-vercel-env':'production'}},{...configured,VERCEL_ENV:'preview'}).APIFY_TOKEN,undefined);
  assert.equal(httpEnvironment({headers:{}},{...configured,VERCEL:'0'}).GEMINI_API_KEY,undefined);
});

test('hosted Production shares Gemini quota and its ten-minute result with approved free usage',async t=>{
  applyEnv(t,{...configured,GEMINI_PRIMARY_MODEL:'gemini-3.6-flash',GEMINI_API_METHOD:undefined,
    GEMINI_PUBLIC_FREE_TIER_VERIFIED:'true'});
  const store = new FakeRedis();
  const calls = [];
  t.mock.method(globalThis,'fetch',async (url,init)=>{
    if (url === configured.UPSTASH_REDIS_REST_URL) {
      return Response.json({result:await store.command(JSON.parse(init.body))});
    }
    calls.push(url);
    assert.equal(init.headers['x-goog-api-key'],configured.GEMINI_API_KEY);
    return Response.json({candidates:[{finishReason:'STOP',content:{parts:[{
      text:'{"location":"원주시 무실동","maxMonthlyTotal":45}'
    }]}}]});
  });
  t.mock.method(https,'request',()=>assert.fail('Unexpected HTTPS request'));
  for (const headers of [{},{authorization:'Bearer '+configured.ADMIN_API_KEY}]) {
    const req = {method:'POST',headers,body:{query:'원주시 무실동 원룸 관리비 포함 월 45만원'}};
    const response = {setHeader(){},status(code){this.code=code;return this;},json(data){this.data=data;}};
    await conditions(req,response);
    assert.equal(response.code,200);
    assert.equal(response.data.interpretation.mode,'ai');
    assert.equal(response.data.conditions.maxMonthlyTotal,45);
  }
  assert.deepEqual(calls,['https://generativelanguage.googleapis.com/v1beta/models/gemini-3.6-flash:generateContent']);
  const writes = store.calls.filter(([command])=>command==='SET');
  assert.equal(writes.length,1);
  assert.deepEqual(writes[0].slice(-2),['EX',600]);
});
