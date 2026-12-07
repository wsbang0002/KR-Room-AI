import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import {regions} from '../lib/regions.js';

const source=readFileSync(new URL('../public/wonju-map.js',import.meta.url),'utf8');
const prefix='강원특별자치도 원주시 ';

function elements(root) {
 return [root,...root.children.filter(value=>typeof value!=='string').flatMap(elements)];
}
function element(tag) {
 const classes=new Set();
 return {
  tag,children:[],attributes:{},handlers:{},textContent:'',
  classList:{toggle(name,on){if(on)classes.add(name);else classes.delete(name);}},
  append(...items){this.children.push(...items);},
  replaceChildren(...items){this.children=items;},
  setAttribute(key,value){this.attributes[key]=String(value);},
  getAttribute(key){return this.attributes[key];},
  querySelector(selector){return elements(this).find(node=>node.tag===selector);},
  addEventListener(name,listener){this.handlers[name]=listener;}
 };
}
function map(onApply) {
 const window={};
 vm.runInNewContext(source,{window,document:{createElement:element,createElementNS:(_,tag)=>element(tag)}});
 const root=element('div');
 const widget=window.setupWonjuMap(root,{onApply});
 const nodes=elements(root);
 return {widget,nodes,select:nodes.find(n=>n.tag==='select'),svg:nodes.find(n=>n.tag==='svg'),
  button:name=>nodes.find(n=>n.tag==='button'&&n.textContent===name)};
}

test('all Wonju neighborhoods in the nationwide catalog have selectable boundary paths and list options',()=>{
 const {nodes}=map(()=>assert.fail('initializing the map must not search'));
 const paths=nodes.filter(n=>n.tag==='path');
 const expected=regions.filter(n=>n.startsWith(prefix)).map(n=>n.slice(prefix.length)).sort();
 assert.equal(paths.length,25);
 assert.deepEqual(paths.map(n=>n.attributes['data-district']).sort(),expected);
 assert.deepEqual(nodes.filter(n=>n.tag==='option'&&n.value).map(n=>n.value).sort(),expected);
 assert.ok(paths.every(n=>/^M[\d, MZ]+Z$/.test(n.attributes.d)));
 assert.ok(nodes.filter(n=>n.tag==='a').some(n=>n.href.includes('admdongkor')));
 assert.ok(nodes.filter(n=>n.tag==='a').some(n=>n.href.includes('licenses/by/4.0')));
});

test('map selection and external condition updates are passive until the chosen Wonju neighborhood is applied',async()=>{
 const calls=[];
 const {widget,select,svg,button}=map(location=>{calls.push(location);});
 const apply=button('이 동네로 검색');
 assert.equal(apply.disabled,true);
 select.value='단계동';select.handlers.change();
 assert.equal(svg.attributes['data-view'],'downtown');
 widget.setLocation(prefix+'무실동');
 assert.equal(select.value,'무실동');
 button('원주시 전체').handlers.click();
 button('도심 확대').handlers.click();
 button('원주캠퍼스 · 흥업면').handlers.click();
 assert.equal(select.value,'흥업면');
 assert.deepEqual(calls,[]);
 await apply.handlers.click();
 assert.deepEqual(calls,[prefix+'흥업면']);
 widget.setLocation('서울특별시 관악구');
 assert.equal(select.value,'');
 assert.equal(apply.disabled,true);
 await apply.handlers.click();
 assert.equal(calls.length,1);
});

test('repeated activation while a map search is pending keeps its button focusable and submits once',async()=>{
 let finish,requests=0;
 const {widget,button}=map(()=>{
  requests++;
  return new Promise(resolve=>{finish=resolve;});
 });
 widget.setLocation(prefix+'흥업면');
 const apply=button('이 동네로 검색');
 const pending=apply.handlers.click();
 assert.equal(apply.disabled,false);
 assert.equal(apply.getAttribute('aria-disabled'),'true');
 await apply.handlers.click();
 assert.equal(requests,1);
 finish();await pending;
 assert.equal(apply.getAttribute('aria-disabled'),'false');
});
