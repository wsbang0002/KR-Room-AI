import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const source = ['listing-walk.js', 'listing-view.js'].map(file =>
  readFileSync(new URL('../public/' + file, import.meta.url), 'utf8')).join('\n');
const campus = {id:'campus', name:'원주캠퍼스', verified:true};
const station = {id:'station', name:'원주역', verified:true};
const walk = (listingId, durationMinutes, place=campus) => ({
  listingId, destinationId:place.id, mode:'walking', provider:'tmap', status:'success', durationMinutes, distanceMeters:500
});

function container() {
  return {
    children:[],
    replaceChildren(...children) { this.children = children; },
    insertBefore(node, before) {
      assert.ok(this.children.includes(node) && this.children.includes(before));
      this.children.splice(this.children.indexOf(node), 1);
      this.children.splice(this.children.indexOf(before), 0, node);
    }
  };
}

function page(rows, pending=[], place=null, context={}) {
  const {createListingView} = vm.runInNewContext(source + '\n;({createListingView})', context);
  const sort = new EventTarget(), amenities = new EventTarget();
  const inputs = ['세탁기','에어컨'].map(value => ({value,checked:false}));
  const cards = container(), unknownCards = container(), controls = {}, summary = {}, unknownTitle = {}, count = {};
  const callbacks = new Map(), created = [];
  sort.value = 'recommended';
  amenities.querySelectorAll = () => inputs.filter(input => input.checked);
  const view = createListingView({sort,amenities,cards,unknownCards,controls,summary,unknownTitle,count});
  const show = (rows, pending=[], place=null) => view.show({
    results:rows, unverified:pending, conditions:{destinationPlace:place}
  }, (room, unknown, notify) => {
    callbacks.set(room.id,notify);
    created.push(room.id);
    return {id:room.id, unknown};
  });
  show(rows, pending, place);
  return {sort, controls, summary, unknownTitle, count, inputs, view, callbacks, cards, created, show,
    ids:(unknown=false) => (unknown?unknownCards:cards).children.filter(card=>!card.hidden).map(card=>card.id),
    choose(value) {sort.value=value;sort.dispatchEvent(new Event('change'));},
    filter(...values) {
      for(const input of inputs) input.checked=values.includes(input.value);
      amenities.dispatchEvent(new Event('change'));
    }
  };
}

test('sorts known monthly totals stably inside both groups, then restores the exact recommendation order', () => {
  const rows = [{id:'unknown',total:1,rent:1,fee:null},{id:'a',total:50,rent:45,fee:5},
    {id:'b',total:50,rent:49,fee:1},{id:'zero',total:0,rent:0,fee:0}];
  const ui = page(rows,[{id:'old',total:null},{id:'new',total:10,rent:10,fee:0}]);
  const originalCard = ui.cards.children[1];
  originalCard.expanded = true;
  ui.choose('cost');
  assert.deepEqual(ui.ids(), ['zero','a','b','unknown']);
  assert.deepEqual(ui.ids(true), ['new','old']);
  assert.match(ui.summary.textContent,/미확인/);
  assert.equal(ui.cards.children[1],originalCard);
  ui.choose('recommended');
  assert.deepEqual(ui.ids(), rows.map(row=>row.id));
  assert.deepEqual(ui.ids(true), ['old','new']);
  assert.equal(ui.cards.children[1].expanded,true);
  assert.equal(ui.created.length,6);
});

test('deposit sorting keeps zero valid, ties stable and unknown deposits last in each section', () => {
  const ui = page([{id:'noData',deposit:null},{id:'a',deposit:300},{id:'zero',deposit:0},
    {id:'string',deposit:''},{id:'b',deposit:300},{id:'bad',deposit:-10}],
  [{id:'pending',deposit:null},{id:'known',deposit:500}]);
  ui.choose('deposit');
  assert.deepEqual(ui.ids(),['zero','a','b','noData','string','bad']);
  assert.deepEqual(ui.ids(true),['known','pending']);
  assert.match(ui.summary.textContent,/보증금 미확인/);
  ui.choose('recommended');
  assert.deepEqual(ui.ids(),['noData','a','zero','string','b','bad']);
});

test('map tracks visible cards in their displayed order with the current search destination', () => {
  const updates = [];
  const propertyMap = {setRooms(rooms, conditions) {
    updates.push({ids:Array.from(rooms, room => room.id), destination:conditions?.destinationPlace});
  }};
  const rows = [{id:'a',deposit:300,options:['세탁기']},{id:'b',deposit:10}];
  const ui = page(rows,[{id:'pending',options:['세탁기']}],campus,{propertyMap});
  assert.deepEqual(updates.at(-1),{ids:['a','b','pending'], destination:campus});
  ui.choose('deposit');
  assert.deepEqual(updates.at(-1).ids,['b','a','pending']);
  ui.filter('세탁기');
  assert.deepEqual(updates.at(-1).ids,['a','pending']);
  ui.view.clear(true);
  assert.deepEqual(updates.at(-1),{ids:[], destination:undefined});
});

test('result count tracks visible listings and excludes unknown coverage from a claimed zero', () => {
  const ui = page([{id:'match',options:['세탁기']},{id:'other'}],[{id:'partial',options:['에어컨']}]);
  assert.equal(ui.count.textContent,'3건 · 조건 확인 필요 1건');
  assert.equal(ui.count.hidden,false);
  ui.filter('세탁기');
  assert.equal(ui.count.textContent,'1건');
  ui.filter('세탁기','에어컨');
  assert.equal(ui.count.textContent,'0건');
  ui.view.clear();
  assert.equal(ui.count.hidden,true);
  assert.equal(ui.count.textContent,'');
  for (const state of ['unavailable','partial','unknown-region','empty']) {
    ui.view.show({conditions:{}, results:[], unverified:[], coverage:{state}}, () => assert.fail());
    assert.equal(ui.count.hidden,state !== 'empty');
    assert.equal(ui.count.textContent,state === 'empty' ? '0건' : '');
  }
});

test('all selected amenities must match exact source labels, including unknown and negative records', () => {
  const ui=page([
    {id:'both',options:[' 세탁기 ','에어컨']},{id:'washer',options:['세탁기']},
    {id:'absent',options:['세탁기 없음','에어컨']},{id:'missing'},
    {id:'partial',options:['세탁기 설치 가능']},{id:'legacy',options:{}}
  ],[{id:'u',options:['세탁기']}]);
  ui.choose('cost');
  ui.filter('세탁기');
  assert.deepEqual(ui.ids(),['both','washer']);
  assert.deepEqual(ui.ids(true),['u']);
  assert.match(ui.summary.textContent,/추천 2건 · 조건 확인 필요 1건/);
  ui.filter('세탁기','에어컨');
  assert.deepEqual(ui.ids(),['both']);
  assert.equal(ui.unknownTitle.hidden,true);
  ui.show([{id:'new',options:['세탁기']}]);
  assert.deepEqual(ui.ids(),[]);
  assert.match(ui.summary.textContent,/모두 갖춘 것으로 확인된 매물이 없어요/);
  assert.equal(ui.controls.hidden,false);
  assert.equal(ui.sort.value,'cost');
  ui.view.clear(true);
  assert.equal(ui.controls.hidden,true);
  assert.equal(ui.view.hasFilters(),false);
  assert.equal(ui.sort.value,'recommended');
});

test('walking sort accepts only measured TMAP routes for this listing and common verified destination', () => {
  const ui=page([
    {id:'wrong',walkingRoute:walk('different',1),commuteMinutes:0},
    {id:'otherPlace',walkingRoute:walk('otherPlace',1,station)},
    {id:'noData',walkMinutes:0},{id:'slow',walkingRoute:walk('slow',15)},
    {id:'fast',walkingRoute:walk('fast',3)},{id:'car',walkingRoute:{...walk('car',2),mode:'car'}}
  ],[],campus);
  ui.choose('walk');
  assert.deepEqual(ui.ids(),['fast','slow','wrong','otherPlace','noData','car']);
  assert.match(ui.summary.textContent,/원주캠퍼스까지 도보시간 확인 2건/);
  const refresh=ui.callbacks.get('noData');
  refresh(campus,walk('noData',0));
  assert.deepEqual(ui.ids().slice(0,3),['noData','fast','slow']);
  refresh(station,walk('noData',1,station));
  assert.deepEqual(ui.ids().slice(0,2),['fast','slow']);
  ui.show([{id:'fresh'}],[],campus);
  refresh(campus,walk('noData',0));
  assert.deepEqual(ui.ids(),['fresh']);
  assert.match(ui.summary.textContent,/확인된 도보시간이 없어요/);
});

test('with no search destination only one common measured place may be ranked', () => {
  const ui=page([{id:'a'},{id:'b'},{id:'c'}]);
  ui.choose('walk');
  ui.callbacks.get('b')(campus,walk('b',12));
  assert.deepEqual(ui.ids(),['b','a','c']);
  ui.callbacks.get('c')(station,walk('c',5,station));
  assert.deepEqual(ui.ids(),['a','b','c']);
  assert.match(ui.summary.textContent,/서로 다른 목적지/);
  ui.callbacks.get('b')(station,null);
  assert.deepEqual(ui.ids(),['c','a','b']);
  assert.match(ui.summary.textContent,/원주역까지 도보시간 확인 1건/);
  assert.equal(ui.created.length,3);
});
