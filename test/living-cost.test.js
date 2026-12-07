import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import vm from 'node:vm';

const script=readFileSync(new URL('../public/living-cost.js',import.meta.url),'utf8');
function app(data=new Map()){
 const events=[];
 const window={location:{hash:''},localStorage:{getItem:k=>data.get(k)??null,setItem:(k,value)=>data.set(k,value)},dispatchEvent:event=>events.push(event.type)};
 vm.runInNewContext(script,{window,Event});
 return {api:window.livingCost,events,window};
}
const a={id:'room-a',title:'흥업면 원룸',deposit:500,rent:42,fee:4,total:46,includedUtilities:['water']};
const b={id:'room-b',title:'무실동 원룸',deposit:300,rent:51,fee:5,total:56};
const typical={electricity:22000,water:12000,gas:18000,internet:25000,food:280000,transport:50000,supplies:22000,other:15000,
 budget:1000000,brokerage:180000,moving:150000,furnishing:230000,initialOther:20000};
function apply(api,values){for(const [k,v] of Object.entries(values))api.setAmount(k,String(v));}

test('listing prices convert from 만 원 into integer won and verified included utilities are counted once',()=>{
 const {api,events}=app();api.open(a,{publicInventory:true});apply(api,typical);
 const r=api.snapshot();
 assert.equal(r.housing,525000);assert.equal(r.living,367000);assert.equal(r.monthly,892000);
 assert.equal(r.annual,10704000);assert.equal(r.housingShare,59);assert.equal(r.balance,108000);assert.equal(r.over,0);
 assert.equal(r.initial,6000000);
 api.setIncluded('water',false);assert.equal(api.snapshot().monthly,904000);
 api.setAmount('water','0');assert.equal(api.snapshot().monthly,892000);
 assert.ok(events.every(type=>type==='living-cost-change'));
});

test('move-in cash separates the deposit and first rent from monthly and yearly expenditures',()=>{
 const {api}=app();api.open(a,{publicInventory:true});apply(api,typical);
 api.setAmount('firstRent','210000');api.setAmount('deposit','2000000');
 const r=api.snapshot();assert.equal(r.initial,2790000);assert.equal(r.monthly,892000);assert.equal(r.annual,10704000);
 api.setAmount('budget','800000');assert.equal(api.snapshot().balance,-92000);assert.equal(api.snapshot().over,92000);
 api.setAmount('budget','0');assert.equal(api.snapshot().budgetShare,null);assert.equal(api.snapshot().over,892000);
});

test('estimates share personal inputs; per-room choices and initial costs survive switching and reloading',()=>{
 const data=new Map(),{api}=app(data);api.open(a,{publicInventory:true});apply(api,typical);api.setAmount('fee','30000');
 const estimatedA=api.estimate(a);assert.equal(estimatedA,882000);assert.equal(api.estimate(b),1004000);
 api.open(b,{publicInventory:true});assert.equal(api.snapshot().monthly,1004000);assert.equal(api.snapshot().initial,null);
 api.setIncluded('gas',true);api.setAmount('fee','0');assert.equal(api.snapshot().monthly,936000);
 assert.equal(api.estimate(a),882000);
 api.open(a,{publicInventory:true});assert.equal(api.snapshot().initial,6000000);
 const next=app(data).api;assert.equal(next.snapshot().monthly,882000);assert.equal(next.estimate(b),936000);
 next.setAmount('food','290000');assert.equal(next.estimate(a),892000);assert.equal(next.estimate(b),946000);
});

test('comparison allowance is added once and never supplies a missing listing price',()=>{
 const {api}=app();
 api.open(a,{publicInventory:true});
 apply(api,typical);
 assert.equal(api.estimate(a,{publicInventory:true,livingAllowance:508000}),968000);
 assert.equal(api.estimate(a,{publicInventory:true,livingAllowance:0}),460000);
 assert.equal(api.estimate({...a,id:'unknown-fee',fee:null,total:null},{livingAllowance:508000}),null);
 assert.equal(api.estimate(a,{livingAllowance:-1}),null);
 assert.equal(api.snapshot().monthly,892000);
});

test('blank fields and missing maintenance or utilities stay unknown; confirmed 0 won participates in totals',()=>{
 const {api}=app();const noFee={...a,fee:null,total:null};api.open(noFee);apply(api,typical);
 assert.equal(api.snapshot().monthly,null);assert.ok(api.snapshot().missing.includes('fee'));
 assert.equal(api.snapshot().enteredMonthly,852000);
 api.setAmount('fee','0');assert.equal(api.snapshot().monthly,852000);
 api.setAmount('electricity','');assert.equal(api.estimate(noFee),null);
 api.setAmount('electricity','0');assert.equal(api.snapshot().monthly,830000);
 for(const [field] of Object.entries(typical))api.setAmount(field,'0');
 apply(api,{rent:0,fee:0,deposit:0});assert.equal(api.snapshot().monthly,0);assert.equal(api.snapshot().annual,0);
 assert.equal(api.snapshot().housingShare,null);
 const orphan={...a,id:'unverified',fee:0,total:null};
 assert.equal(api.estimate(orphan),null);
});

test('input rejects negative, fractional, unsafe or malformed amounts without losing other saved settings',()=>{
 const data=new Map(),{api}=app(data);api.open(a,{publicInventory:true});apply(api,typical);
 for(const raw of ['-1','-0','12.3','1e5','3만원','12,34','Infinity','99999999999999999']){
  assert.ok(api.setAmount('food',raw).error);assert.equal(api.snapshot().monthly,null);
  assert.equal(api.snapshot().housing,525000);
 }
 assert.equal(app(data).api.snapshot().monthly,892000);
 api.setAmount('food','280,000');assert.equal(api.snapshot().monthly,892000);
 api.setAmount('food','  ');assert.ok(api.snapshot().missing.includes('food'));
 assert.equal(api.parseAmount('0').value,0);assert.equal(api.parseAmount('  ').value,null);
});

test('example amounts only fill blanks and retain their provenance until manually edited',()=>{
 const storage=new Map(),{api,events}=app(storage);
 api.open(a,{publicInventory:true});
 api.setAmount('food','280000');
 api.setAmount('electricity','0');
 api.setAmount('gas','invalid');
 api.setAmount('budget','900000');
 api.fillExamples();
 let result=api.snapshot();
 assert.deepEqual(Array.from(result.missing),['gas']);
 assert.equal(result.exampleCount,4);
 assert.equal(result.enteredMonthly,870000);
 assert.equal(result.budget,900000);
 const latest=events.length;
 api.fillExamples();
 assert.equal(events.length,latest);
 api.setAmount('gas','');
 api.fillExamples();
 result=api.snapshot();
 assert.equal(result.monthly,890000);
 assert.equal(result.balance,10000);
 assert.equal(result.exampleCount,5);
 const restored=app(storage).api;
 assert.equal(restored.snapshot().exampleCount,5);
 restored.setAmount('internet','30000');
 restored.setIncluded('gas',true);
 assert.equal(restored.snapshot().exampleCount,3);
 assert.equal(restored.snapshot().monthly,870000);
});

test('operator-only housing never reaches storage; logout discards the room, its overrides and invalid drafts',()=>{
 const storage=new Map(),{api,window}=app(storage);
 const hidden={id:'sensitive-room-44',title:'private-title',rent:37.4321,fee:4.3211,total:41.7532,deposit:772.3456,
   lat:37.536703,lng:127.793835,route:{secret:'private-route-value'}};
 api.open(hidden,{publicInventory:false});apply(api,typical);api.setAmount('fee','55555');
 assert.equal(window.location.hash,'calculator');
 assert.ok(api.estimate(hidden)>0);
 const saved=()=>[...storage.values()].join(' ');
 for(const word of ['sensitive-room-44','private-title','374321','43211','7723456','55555','private-route-value','37.536703'])assert.ok(!saved().includes(word));
 assert.ok(saved().includes('280000'));
 assert.equal(app(storage).api.snapshot().monthly,null);
 api.setAmount('fee','bad');assert.equal(api.estimate(hidden),null);
 api.clearPrivate();assert.equal(api.snapshot().monthly,null);
 api.open(hidden);assert.equal(api.snapshot().monthly,861532);
 assert.ok(!saved().includes(hidden.id));
});

test('a private draft for a public ID cannot replace a persisted public draft',()=>{
 const storage=new Map(),{api}=app(storage);
 api.open(a,{publicInventory:true});apply(api,typical);api.setAmount('fee','40000');
 assert.ok([...storage.values()][0].includes(a.id));
 const hidden={...a,title:'restricted listing'};
 api.open(hidden,{publicInventory:false});const written=[...storage.values()][0];
 assert.ok(written.includes(a.id));assert.ok(written.includes(a.title));assert.ok(!written.includes(hidden.title));
 api.setAmount('fee','90000');
 assert.equal(api.estimate(hidden,{publicInventory:false}),942000);
 assert.equal(api.estimate(a,{publicInventory:true}),892000);
 assert.equal(app(storage).api.snapshot().monthly,892000);
 api.clearPrivate();
 assert.equal(api.snapshot().monthly,892000);
 assert.ok(![...storage.values()][0].includes('90000'));
});
