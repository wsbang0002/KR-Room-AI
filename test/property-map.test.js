import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import {project,fit,clusters,price,mapRoom,mapPlace,geometry} from '../public/property-map-view.js';
import {getDestination} from '../lib/destinations.js';

const load = file => JSON.parse(readFileSync(new URL('../public/maps/'+file+'.json',import.meta.url),'utf8'));
const example = {id:'wonju',lat:37.3052056,lng:127.9228972,rent:38,fee:4,total:42};

test('map uses the stored national coordinates and rejects incomplete or non-geographic data',()=>{
  const point=project(example);
  assert.equal(Math.round(point.x),34733);
  assert.equal(Math.round(point.y),18866);
  assert.ok(project({lat:33.4996,lng:126.5312}));
  for(const input of [null,{}, {...example,lat:null},{...example,lng:'127.9'},{lat:0,lng:0},{lat:37,lng:149}]){
    assert.equal(project(input),null);
  }
});

test('unknown management fees and incomplete totals never become a confirmed map price',()=>{
  assert.equal(price(example),'42만 원');
  for(const missing of [{fee:null},{rent:null},{total:-1},{total:null}]){
    assert.equal(price({...example,...missing}),'총액 미확인');
  }
  assert.equal(price({rent:0,fee:0,total:0}),'0만 원');
});

test('map presentation keeps independent positions and excludes provider output',()=>{
  const providerOutput={walkingRoute:{provider:'tmap',durationMinutes:10},distanceMeters:900,
    coordinates:[[127.9,37.3]],destinationVersion:'provider-coordinate-hash'};
  const room=mapRoom({...example,approximate:true,...providerOutput});
  const place=mapPlace({id:'knu-wonju',name:'강원대학교 원주캠퍼스',verified:true,
    lat:37.3052056,lng:127.9228972,sourceUrl:'https://ko.wikipedia.org/',...providerOutput});
  assert.equal(room.id,example.id);
  assert.equal(room.approximate,true);
  assert.deepEqual(project(room),project(example));
  assert.deepEqual(project(place),project(example));
  assert.equal(price(room),'42만 원');
  assert.equal(place.sourceUrl,'https://ko.wikipedia.org/');
  for(const key of Object.keys(providerOutput)) {
    assert.equal(Object.hasOwn(room,key),false);
    assert.equal(Object.hasOwn(place,key),false);
  }
  assert.equal(mapPlace({...example,verified:false}),null);
});

test('clusters retain every source record at its original position and separate distant points',()=>{
  const points=[{x:45,y:30,id:'one'},{x:45,y:30,id:'two'},{x:130,y:55,id:'three'},{x:290,y:180,id:'far'}];
  const before=structuredClone(points);
  assert.deepEqual(clusters(points).map(group=>group.map(p=>p.id)),[['one','two','three'],['far']]);
  assert.deepEqual(points,before);
});

test('fitting a single room or several regions stays finite and preserves coordinate order',()=>{
  const point=project(example), seoul=project({lat:37.5657,lng:126.9777});
  const small=fit([point],320,300),wide=fit([point,seoul],320,300);
  assert.equal(small.x,point.x);
  assert.equal(small.y,point.y);
  assert.ok(wide.scale>small.scale);
  assert.ok(Number.isFinite(fit([],320,300).scale));
});

test('offline Korean coverage has all 3558 administrative districts and catalog campus positions',async()=>{
  const atlas=load('korea');
  assert.equal(atlas.version,'2026-04-01');
  assert.equal(atlas.provinces.length,17);
  let n=0;
  for(const [code,name,x,y,bounds,outline] of atlas.provinces){
    assert.match(code,/^\d{2}$/);
    assert.ok(name&&Number.isFinite(x)&&Number.isFinite(y)&&bounds.length===4);
    assert.match(outline,/^M/);
    const rows=load(code);
    n+=rows.length;
    assert.ok(rows.every(([name,x,y,bounds,d])=>name&&Number.isFinite(x)&&Number.isFinite(y)&&bounds.length===4&&d.startsWith('M')));
  }
  assert.equal(n,3558);
  const gangwon=load('51');assert.ok(gangwon.some(([name])=>name==='흥업면'));
  assert.equal(atlas.campuses.length,6);
  for(const campus of atlas.campuses){
    const catalog=await getDestination(campus.id);
    for(const field of ['name','lat','lng','sourceUrl'])assert.equal(campus[field],catalog[field]);
  }
});

test('the lazy geometry loader coalesces requests and only reads same-origin map assets',async t=>{
  const seen=[];
  t.mock.method(globalThis,'fetch',async (url,options)=>{
    seen.push([url,options.credentials]);
    return Response.json(load('korea'));
  });
  const [first,next]=await Promise.all([geometry('korea'),geometry('korea')]);
  assert.equal(first,next);
  assert.equal(first.provinces.length,17);
  await assert.rejects(geometry('../api/search'),/Invalid region/);
  assert.deepEqual(seen,[['/maps/korea.json','omit']]);
});

test('unavailable and malformed boundaries fail closed without requesting a replacement map service',async t=>{
  const replies=[new Response(null,{status:503}),Response.json([['잘못된 경계']])];
  const seen=[];
  t.mock.method(globalThis,'fetch',async url=>{seen.push(url);return replies.shift();});
  await assert.rejects(geometry('41'),/unavailable/);
  await assert.rejects(geometry('26'),/Invalid geometry/);
  assert.deepEqual(seen,['/maps/41.json','/maps/26.json']);
});
