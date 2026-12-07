import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import {buildConfirmedConditions,validateTurnConditions} from '../lib/search-turn.js';

const source=readFileSync(new URL('../public/condition-chips.js',import.meta.url),'utf8');
const {copySearchConditions,searchConditionChips,withoutSearchCondition}=vm.runInNewContext(source+
  '\n;({copySearchConditions,searchConditionChips,withoutSearchCondition})',{
  roomTypes:{ONE_ROOM:'원룸',TWO_ROOM:'투룸'},modes:{walk:'도보',car:'자동차',transit:'대중교통'},
  money:n=>n.toLocaleString('ko-KR')+'만 원'
});
const plain=value=>JSON.parse(JSON.stringify(value));
const city='강원특별자치도 원주시 우산동';
const current={
  location:city,destination:'원주역',maxDeposit:1000,maxRent:0,maxMonthlyTotal:55,maxCommuteMinutes:15,
  transportMode:'car',roomTypes:['ONE_ROOM','TWO_ROOM'],requiredOptions:['세탁기'],
  preferredOptions:['세탁기','에어컨'],weights:{cost:.7,commute:.15,options:.15}
};
test('copies only canonical API fields, including null location and independently owned nested values',()=>{
  const full={...current,region:{internal:'ignored'},destinationPlace:{id:'station'},
    maxWalk:15,weights:{...current.weights,extra:'ignored'}};
  const draft=copySearchConditions(full);
  assert.deepEqual(plain(draft),current);
  draft.weights.cost=0;draft.preferredOptions.push('냉장고');
  assert.equal(full.weights.cost,.7);assert.equal(full.preferredOptions.length,2);
  const missing=withoutSearchCondition(full,'location',city);
  assert.equal(missing.location,null);
  assert.ok(validateTurnConditions(missing,{allowMissingRegion:true}));
});
test('chips expose separate scalar conditions, each budget, and each explicitly requested preference',()=>{
  const byField=Object.fromEntries(searchConditionChips(current).map(chip=>[chip.field,chip]));
  assert.equal(byField.maxDeposit.label,'보증금 1,000만 원 이하');
  assert.equal(byField.maxRent.label,'월세 0만 원 이하');
  assert.equal(byField.maxMonthlyTotal.label,'관리비 포함 월 55만 원 이하');
  assert.equal(byField.transportMode.label,'자동차');
  assert.equal(byField.maxCommuteMinutes.label,'이동시간 15분 이내');
  assert.match(byField.weights.label,/비용 70%.*이동 15%.*옵션 15%/);
  assert.deepEqual(Array.from(searchConditionChips({location:city}),chip=>chip.field),['location']);
  for(const field of ['destination','transportMode','maxCommuteMinutes','maxRent','maxMonthlyTotal','maxDeposit']){
    const next=withoutSearchCondition(current,field,current[field]);
    assert.deepEqual(plain(next),{...current,[field]:null});
    assert.equal(buildConfirmedConditions(next)[field],null);
  }
  const budgetOnly={location:city,transportMode:'walk',maxRent:30};
  assert.ok(!searchConditionChips(budgetOnly).some(chip=>chip.field==='transportMode'));
  assert.ok(searchConditionChips({...budgetOnly,maxCommuteMinutes:15}).some(chip=>chip.field==='transportMode'));
});
test('removing one room type or option and resetting custom weights preserve unrelated filters',()=>{
  assert.deepEqual(plain(withoutSearchCondition(current,'roomTypes','ONE_ROOM').roomTypes),['TWO_ROOM']);
  const removed=withoutSearchCondition(current,'requiredOptions','세탁기');
  assert.deepEqual(plain(removed.preferredOptions),['에어컨']);
  assert.deepEqual(plain(removed.requiredOptions),[]);
  assert.deepEqual(plain(withoutSearchCondition(current,'preferredOptions','에어컨').requiredOptions),['세탁기']);
  const reset=withoutSearchCondition(current,'weights',null);
  assert.deepEqual(plain(reset.weights),{cost:.5,commute:.35,options:.15});
  assert.ok(!searchConditionChips(reset).some(chip=>chip.field==='weights'));
  assert.equal(searchConditionChips(current).filter(chip=>chip.value==='세탁기').length,1);
  assert.deepEqual(plain(withoutSearchCondition(current,'privateField',null)),current);
});
