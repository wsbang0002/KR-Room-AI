const ns = 'http://www.w3.org/2000/svg';
const country = [2000, 1200, 69700, 72100];
const minScale = .15;
const maxScale = 330;
const clamp = (n, low, high) => Math.max(low, Math.min(high, n));
const same = (a,b) => a?.id != null && b?.id != null && String(a.id) === String(b.id);
const number = new Intl.NumberFormat('ko-KR', {maximumFractionDigits:2});

export function mapRoom(room) {
  if (room?.id == null) return null;
  const {id,title,rent,fee,total,address,observedRegion,region,lat,lng,approximate} = room;
  return {id,title,rent,fee,total,address,observedRegion,region,lat,lng,approximate};
}

export function mapPlace(place) {
  if (!validPlace(place)) return null;
  const {id,name,lat,lng,verified,sourceUrl} = place;
  return {id,name,lat,lng,verified,sourceUrl};
}

export function project(point) {
  if (!Number.isFinite(point?.lat) || point.lat < 32 || point.lat > 39 ||
      !Number.isFinite(point?.lng) || point.lng < 124 || point.lng > 132) return null;
  return {x:(point.lng - 124)*8854, y:(39 - point.lat)*11132};
}

export function price(room) {
  const total = globalThis.listingMonthlyTotal ? globalThis.listingMonthlyTotal(room)
    : [room.rent,room.fee,room.total].every(value => Number.isFinite(value) && value >= 0) ? room.total : null;
  return total === null ? '총액 미확인' : number.format(total) + '만 원';
}

function inside(box, rect) {
  return box[2] >= rect[0] && box[0] <= rect[2] && box[3] >= rect[1] && box[1] <= rect[3];
}

export function fit(points, width, height) {
  const xs=points.map(p=>p.x), ys=points.map(p=>p.y);
  const [l,t,r,b]=points.length ? [Math.min(...xs),Math.min(...ys),Math.max(...xs),Math.max(...ys)] : country;
  return {x:(l+r)/2,y:(t+b)/2,scale:clamp(Math.max((r-l+110)/Math.max(100,width-100),(b-t+110)/Math.max(100,height-100)),minScale,maxScale)};
}

// Pairwise screen-space collision, including selected points and identical coordinates.
// The cluster menu lists every member without moving their actual geographic locations.
export function clusters(points) {
  const groups=[];
  for (const p of points) {
    const overlaps=groups.filter(group => group.some(item => Math.abs(p.x-item.x)<96 && Math.abs(p.y-item.y)<47));
    if (!overlaps.length) groups.push([p]);
    else {
      const first=overlaps[0];
      first.push(p);
      for (const other of overlaps.slice(1)) { first.push(...other); groups.splice(groups.indexOf(other),1); }
    }
  }
  return groups;
}

function html(tag, cls, text) {
  const e=document.createElement(tag);
  if (cls) e.className=cls;
  if (text != null) e.textContent=text;
  return e;
}
function button(text, cls, action) {
  const e=html('button',cls,text);e.type='button';e.addEventListener('click',action);return e;
}
function svg(tag, attrs) {
  const e=document.createElementNS(ns,tag);
  for (const [key,value] of Object.entries(attrs)) e.setAttribute(key,String(value));
  return e;
}
function source(text,href) {
  const a=html('a','',text);a.href=href;a.target='_blank';a.rel='noopener noreferrer';return a;
}
function path(d, cls) {return svg('path',{d,class:cls,'fill-rule':'evenodd'});}
function validPlace(place) {return place?.verified === true && project(place) && typeof place.name === 'string';}

const assets=new Map();
export function geometry(file) {
  if (file !== 'korea' && !/^\d{2}$/.test(file)) return Promise.reject(new Error('Invalid region'));
  if (!assets.has(file)) {
    const req=fetch('/maps/'+file+'.json',{credentials:'omit',signal:AbortSignal.timeout(7000)}).then(async r=>{
      if (!r.ok) throw new Error('Geometry unavailable');
      const data=await r.json();
      const rows=file==='korea'?data?.provinces:data;
      const offset=file==='korea'?1:0;
      if(!Array.isArray(rows)||!rows.length||!rows.every(row=>Array.isArray(row)&&
        typeof row[offset]==='string'&&Number.isFinite(row[offset+1])&&Number.isFinite(row[offset+2])&&Array.isArray(row[offset+3])&&row[offset+3].length===4&&
        row[offset+3].every(Number.isFinite)&&typeof row[offset+4]==='string'))throw new Error('Invalid geometry');
      if(file==='korea'&&(!Array.isArray(data.campuses)||!data.campuses.every(place=>project(place))))throw new Error('Invalid campuses');
      return data;
    });
    assets.set(file,req);
  }
  return assets.get(file);
}

export function createPropertyMap(panel,{onList,onSelect}) {
  const layout=html('div','pm-layout'), sidebar=html('div','pm-sidebar'), rail=html('div','pm-rail');
  const heading=html('h3','pm-heading','매물 지도'), count=html('p','pm-count'), rows=html('div','pm-rooms');
  sidebar.append(heading,count,rows);
  const tool=html('div','pm-toolbar'), plus=button('+','pm-tool',()=>zoom(.62)), minus=button('−','pm-tool',()=>zoom(1/.62));
  plus.setAttribute('aria-label','확대');minus.setAttribute('aria-label','축소');
  const reset=button('전체 위치','pm-fit',()=>{ fitAll(); draw(); });
  const back=button('목록 보기','pm-back',()=>onList(selected));
  const move=html('details','pm-pan'), arrows=html('div','pm-pan-keys');
  for (const [mark,label,x,y] of [['←','서쪽',-80,0],['↑','북쪽',0,-80],['↓','남쪽',0,80],['→','동쪽',80,0]]) {
    const key=button(mark,'',()=>pan(x,y)); key.setAttribute('aria-label',label+'으로 이동');arrows.append(key);
  }
  move.append(html('summary','','이동'),arrows);
  tool.append(reset,plus,minus,move,back);
  const canvas=html('div','pm-map-canvas');
  canvas.tabIndex=0;canvas.setAttribute('role','group');canvas.setAttribute('aria-label','매물 위치 지도. 방향키로 이동하고 더하기와 빼기로 확대하거나 축소하세요.');
  const drawing=svg('svg',{'aria-hidden':'true',focusable:'false',class:'pm-geography',preserveAspectRatio:'none'});
  const land=svg('g',{}),districtLayer=svg('g',{}),labels=svg('g',{});drawing.append(land,districtLayer,labels);
  const overlay=html('div','pm-overlay'),picker=html('div','pm-cluster-menu'),status=html('p','pm-location-status');
  picker.hidden=true;picker.setAttribute('aria-label','겹친 매물 선택');picker.setAttribute('role','group');
  status.setAttribute('role','status');status.setAttribute('aria-live','polite');
  const legend=html('div','pm-legend'), north=html('span','pm-north','↑ 북'), scaleText=html('span','pm-scale');
  const locality=html('span','pm-locality');
  legend.append(north,scaleText);
  const summary=html('section','pm-summary');summary.setAttribute('aria-label','선택한 매물');summary.setAttribute('aria-live','polite');
  const credit=html('details','pm-credit'),license=html('p');
  license.append('행정경계 · ',source('통계청 SGIS','https://sgis.kostat.go.kr/'),' (',source('공공누리 제1유형','https://www.kogl.or.kr/info/licenseType1.do'),
    '), 가공 ',source('vuski/admdongkor','https://github.com/vuski/admdongkor/tree/master/ver20260401'),' (',source('CC BY 4.0','https://creativecommons.org/licenses/by/4.0/'),
    '). 2026년 4월 1일 경계를 단순화했습니다. 도로·건물은 표시하지 않습니다. ');
  const campusSources=html('span');license.append(campusSources);credit.append(html('summary','','지도 출처'),license);
  canvas.append(drawing,overlay,locality,legend,picker);
  rail.append(tool,canvas,status,summary,credit);layout.append(sidebar,rail);panel.replaceChildren(layout);

  let live=false, atlas=null, waiting=false, failed=false, rooms=[], filters={}, selected=null, individualPlace=null;
  let camera=null, frame=0, lastLand='', lastDetail='', drag=null;
  const shards=new Map(), pending=new Set(), bad=new Set();
  const activeRooms=()=>selected&&!rooms.some(r=>same(r,selected))?[...rooms,selected]:rooms;
  const coords=()=>activeRooms().filter(r=>r.id!=null&&project(r));
  const size=()=>({w:Math.max(1,canvas.clientWidth),h:Math.max(1,canvas.clientHeight)});
  function noteRooms() {
    const total=activeRooms().length, known=coords().length;
    count.textContent=known+'건 위치 확인'+(total>known?' · '+(total-known)+'건 좌표 미확인':'');
  }
  function independentPlace(place) {
    if (!validPlace(place)) return null;
    const campus=atlas?.campuses.find(item=>same(item,place));
    if(campus)return {...campus,verified:true};
    try {
      const origin=new URL(place.sourceUrl).origin;
      return ['https://www.openstreetmap.org','https://ko.wikipedia.org'].includes(origin)?place:null;
    } catch { return null; }
  }
  function campuses() {
    const result=(atlas?.campuses||[]).map(p=>({...p,verified:true}));
    const current=individualPlace||independentPlace(filters?.destinationPlace);
    if(validPlace(current)&&!result.some(p=>same(p,current)))result.push(current);
    return result;
  }
  function fitAll() {
    const {w,h}=size(), points=coords().map(project);
    const dest=individualPlace||independentPlace(filters?.destinationPlace);
    if(validPlace(dest))points.push(project(dest));
    else if(points.length){
      const center=fit(points,w,h);
      for(const p of campuses()){
        const at=project(p);if(at&&Math.hypot(at.x-center.x,at.y-center.y)<900)points.push(at);
      }
    }
    camera=fit(points,w,h);
  }
  function pan(dx,dy) {
    if(!camera)return;
    camera.x=clamp(camera.x+dx*camera.scale,-4000,76000);
    camera.y=clamp(camera.y+dy*camera.scale,-4000,86000);
    picker.hidden=true;draw();
  }
  function zoom(factor) {if(camera){camera.scale=clamp(camera.scale*factor,minScale,maxScale);picker.hidden=true;draw();}}
  function highlight() {
    for(const card of document.querySelectorAll('.listing-card[data-room-id]')){
      card.classList.toggle('pm-selected-card',Boolean(selected&&card.dataset.roomId===String(selected.id)));
    }
    for(const item of rows.children)item.setAttribute('aria-pressed',String(Boolean(selected&&item.dataset.roomId===String(selected.id))));
  }
  function summaryCard() {
    summary.replaceChildren();
    if(!selected){
      summary.append(html('p','',rooms.length?'지도나 목록에서 매물을 선택하세요.':'검색 결과가 있으면 매물 위치를 표시해요.'));
      return;
    }
    const line=html('div','pm-summary-line');
    line.append(html('h3','',selected.title||'선택한 매물'),html('strong','',price(selected)));
    const address=[selected.address||selected.observedRegion||selected.region,project(selected) ? selected.approximate===false?'등록 좌표 기준':'대략적인 위치':'좌표 미확인'].filter(Boolean).join(' · ');
    summary.append(line,html('p','',address));
    if(rooms.some(r=>same(r,selected))) summary.append(button('목록에서 매물 정보 보기','pm-summary-link',()=>onList(selected)));
  }
  function select(sourceRoom,{center=true,fromMarker=false}={}) {
    const room=mapRoom(sourceRoom);
    if(!room)return;
    if(!same(selected,room))individualPlace=null;
    selected=room;onSelect(room);
    const point=project(room);
    if(center&&point&&camera){
      camera.x=point.x;camera.y=point.y;camera.scale=Math.min(camera.scale,2.5);
    }
    picker.hidden=true;highlight();summaryCard();draw();
    if(fromMarker){
      const mobile=matchMedia('(max-width:760px)').matches;
      const target=mobile?summary:[...rows.children].find(item=>item.dataset.roomId===String(room.id));
      if(target){
        const bounds=target.getBoundingClientRect();
        if(bounds.top<70||bounds.bottom>innerHeight)target.scrollIntoView({block:'nearest',behavior:'instant'});
      }
    }
  }
  function renderList() {
    rows.replaceChildren();
    for(const room of activeRooms()){
      const item=button('','pm-room',()=>select(room));item.dataset.roomId=String(room.id);
      item.append(html('span','pm-room-title',room.title||'매물'),html('strong','',price(room)),
        html('span','pm-room-address',(room.address||room.observedRegion||room.region||'주소 미확인')+(!project(room)?' · 좌표 미확인':'')));
      rows.append(item);
    }
    highlight();noteRooms();summaryCard();
  }
  function showCluster(group,trigger) {
    picker.replaceChildren();
    const top=html('div','pm-cluster-top'),done=button('닫기','pm-close',()=>{picker.hidden=true;trigger.focus();});
    top.append(html('strong','',group.length+'건 중 선택'),done);picker.append(top);
    for(const p of group)picker.append(button((p.room.title||'매물')+' · '+price(p.room),'pm-cluster-choice',()=>{
      select(p.room,{fromMarker:true});summary.tabIndex=-1;summary.focus({preventScroll:true});
    }));
    picker.hidden=false;picker.querySelector('.pm-cluster-choice')?.focus({preventScroll:true});
  }
  function placeMarker(e,x,y) { e.style.left=x+'px'; e.style.top=y+'px'; overlay.append(e); }
  function pin(room,x,y) {
    const e=button(price(room),'pm-marker',()=>select(room,{center:false,fromMarker:true}));e.dataset.roomId=String(room.id);
    e.setAttribute('aria-label',(room.title||'매물')+' · '+price(room));
    e.setAttribute('aria-pressed',String(same(selected,room)));placeMarker(e,x,y);
  }
  function showStatus(text,retry=false) {
    if(status.dataset.message===text)return;
    status.dataset.message=text;status.replaceChildren(document.createTextNode(text));
    if(retry)status.append(button('다시 시도','pm-retry',()=>{
      for(const code of bad)assets.delete(code);bad.clear();
      if(failed){assets.delete('korea');failed=false;ensureAtlas();}else draw();
    }));
  }
  async function ensureAtlas() {
    if(atlas||waiting||failed)return;
    waiting=true;showStatus('행정경계를 불러오는 중이에요.');
    try{
      atlas=await geometry('korea');
      if(live){fitAll();if(selected && project(selected)){const at=project(selected);camera.x=at.x;camera.y=at.y;}draw();}
    }catch{failed=true;if(live){showStatus('행정경계를 불러오지 못했어요. 목록에서 매물을 확인할 수 있어요.',true);canvas.hidden=true;}}
    finally{waiting=false;}
  }
  function fetchDistrict(code) {
    if(shards.has(code)||pending.has(code)||bad.has(code))return;
    pending.add(code);
    geometry(code).then(data=>{shards.set(code,data);},()=>{bad.add(code);}).finally(()=>{pending.delete(code);if(live)draw();});
  }
  function labelsAt(list,rect,scale,w,h) {
    labels.replaceChildren();
    const occupied=[];
    for(const [,name,x,y] of list){
      const sx=(x-rect[0])/scale,sy=(y-rect[1])/scale,half=Math.max(16,name.length*6);
      if(sx<half+5||sx>w-half-5||sy<14||sy>h-10||occupied.some(p=>Math.abs(sy-p[1])<17&&Math.abs(sx-p[0])<half+p[2]+6))continue;
      const label=svg('text',{x,y,'font-size':12*scale,'stroke-width':2.4*scale,'text-anchor':'middle'});label.textContent=name;labels.append(label);occupied.push([sx,sy,half]);
    }
  }
  function background(rect,scale,w,h) {
    const provinces=atlas.provinces.filter(row=>inside(row[4],rect) && (!Array.isArray(row[6])||row[6].some(island=>inside(island,rect))));
    const landKey=provinces.map(p=>p[0]).join('-');
    if(lastLand!==landKey||!land.childElementCount){land.replaceChildren(...provinces.map(prov=>path(prov[5],'pm-province')));lastLand=landKey;}
    const detail=scale*w<6300;
    if(detail)for(const [code] of provinces)fetchDistrict(code);
    const visible=[];
    if(detail)for(const [code] of provinces){
      const shard=shards.get(code)||[];
      for(const [index,row] of shard.entries())if(inside(row[3],rect))visible.push([code+'-'+index,...row]);
    }
    const detailKey=visible.map(row=>row[0]).join(',');
    if(detailKey!==lastDetail){
      districtLayer.replaceChildren(...visible.map(row=>{
        const shape=path(row[5],'pm-district');shape.dataset.label=row[1];return shape;
      }));
      lastDetail=detailKey;
    }
    // At street-level zoom, the district's label anchor can be outside the viewport.
    // Identify the center through the actual boundary, without substituting a nearby centroid.
    const middle=new DOMPoint(camera.x,camera.y);
    const area=Array.from(districtLayer.children).find(shape=>shape.isPointInFill(middle));
    locality.textContent=area ? area.dataset.label+' · 행정경계 지도' : '대한민국 행정경계 지도';
    labelsAt(visible.length?visible:provinces,rect,scale,w,h);
    const missing=provinces.some(([code])=>bad.has(code));
    if(missing&&detail)showStatus('세부 경계를 불러오지 못해 시·도 경계를 표시합니다.',true);
    else if(!coords().length)showStatus(rooms.length?'확인된 매물 좌표가 없어요. 목록에서 매물을 확인하세요.':'검색 결과가 있으면 좌표가 확인된 매물을 여기에 표시해요.');
    else {const missingCount=activeRooms().length-coords().length;showStatus(missingCount ? '좌표가 없는 '+missingCount+'건은 목록에서 확인할 수 있어요.' : '');}
  }
  function drawNow() {
    frame=0;if(!live||!atlas)return;
    canvas.hidden=false;if(!camera)fitAll();
    const {w,h}=size(),z=camera.scale, left=camera.x-z*w/2, top=camera.y-z*h/2;
    const rect=[left,top,left+z*w,top+z*h];
    drawing.setAttribute('viewBox',[left,top,z*w,z*h].join(' '));background(rect,z,w,h);
    const point=p=>{const v=project(p);return v?{x:(v.x-left)/z,y:(v.y-top)/z}:null;};
    const shown=p=>p&&p.x>=0&&p.y>=0&&p.x<=w&&p.y<=h;
    const previousFocus=overlay.contains(document.activeElement)?document.activeElement:null;
    overlay.replaceChildren();const sources=[];
    for(const place of campuses()){
      const at=point(place);if(!shown(at))continue;
      const marker=html('span','pm-campus',place.name);marker.title=place.name+' · 대표 위치';
      placeMarker(marker,at.x,at.y);sources.push(place);
    }
    campusSources.replaceChildren();
    for(const place of sources){
      if(place.sourceUrl?.startsWith('https://'))campusSources.append(source(place.name+' 위치 출처',place.sourceUrl),' ');
    }
    const points=coords().map(room=>({...point(room),room})).filter(shown);
    for(const group of clusters(points)){
      const chosen=group.find(p=>same(p.room,selected));
      if(group.length===1){pin(group[0].room,group[0].x,group[0].y);continue;}
      const x=chosen?.x??group.reduce((s,p)=>s+p.x,0)/group.length;
      const y=chosen?.y??group.reduce((s,p)=>s+p.y,0)/group.length;
      const cluster=button((chosen?price(chosen.room)+' · ':'')+group.length+'건','pm-cluster',()=>showCluster(group,cluster));
      cluster.dataset.cluster=group.map(p=>String(p.room.id)).join(',');
      cluster.setAttribute('aria-label',group.length+'개 매물 위치 겹침 · 매물 선택');
      cluster.classList.toggle('pm-has-selected',Boolean(chosen));placeMarker(cluster,x,y);
    }
    if(previousFocus){
      const replacement=[...overlay.querySelectorAll('button')].find(e=>previousFocus.dataset.roomId?e.dataset.roomId===previousFocus.dataset.roomId:e.dataset.cluster===previousFocus.dataset.cluster);
      replacement?.focus({preventScroll:true});
    }
    const scaleMeters=z*50*10;scaleText.textContent=scaleMeters>=1000?(scaleMeters/1000).toFixed(1)+' km':Math.round(scaleMeters)+' m';
    plus.disabled=z<=minScale;minus.disabled=z>=maxScale;
  }
  function draw() { if(!frame&&live)frame=requestAnimationFrame(drawNow); }
  function update(sourceRooms,conditions,sourceRoom) {
    const next=sourceRooms.map(mapRoom).filter(Boolean), room=mapRoom(sourceRoom);
    if(!same(selected,room))individualPlace=null;
    const changed=rooms.length!==next.length||rooms.some((r,i)=>!same(r,next[i]))||filters?.location!==conditions?.location;
    rooms=next;filters={location:conditions?.location,destinationPlace:mapPlace(conditions?.destinationPlace)};selected=room;
    if(changed){camera=null;picker.hidden=true;}
    if(live){renderList();draw();}
    else if(!next.length){rows.replaceChildren();overlay.replaceChildren();summary.replaceChildren();picker.replaceChildren();}
  }
  function show(next,conditions,room,recenter) {
    live=true;update(next,conditions,room);
    if(panel.hidden)return;
    canvas.hidden=failed;
    if(failed)showStatus('행정경계를 불러오지 못했어요. 목록에서 매물을 확인할 수 있어요.',true);
    if(recenter||!camera)fitAll();
    if(room&&recenter)select(room);
    ensureAtlas();draw();
  }
  function hide() {live=false;picker.hidden=true;if(frame)cancelAnimationFrame(frame);frame=0;}
  canvas.addEventListener('keydown',event=>{
    if(event.key==='Escape'&&!picker.hidden){
      event.preventDefault();picker.hidden=true;canvas.focus();return;
    }
    if(event.target!==canvas)return;
    const vectors={ArrowUp:[0,-65],ArrowDown:[0,65],ArrowLeft:[-65,0],ArrowRight:[65,0]};
    if(vectors[event.key]){event.preventDefault();pan(...vectors[event.key]);}
    else if(['+','=','-'].includes(event.key)){event.preventDefault();zoom(event.key==='-'?1/.62:.62);}
    else if(event.key==='Home'){event.preventDefault();fitAll();draw();}
  });
  canvas.addEventListener('pointerdown',e=>{
    if(e.button!==0||!camera||e.target.closest('button,a,.pm-cluster-menu'))return;
    drag={id:e.pointerId,x:e.clientX,y:e.clientY};canvas.setPointerCapture(e.pointerId);
  });
  canvas.addEventListener('pointermove',e=>{
    if(!drag||drag.id!==e.pointerId)return;
    pan(drag.x-e.clientX,drag.y-e.clientY);drag.x=e.clientX;drag.y=e.clientY;
  });
  for(const event of ['pointerup','pointercancel','lostpointercapture'])canvas.addEventListener(event,()=>{drag=null;});
  new ResizeObserver(()=>{if(live)draw();}).observe(canvas);
  return {show,hide,update,select,destinationFor(room,place){
    if(!same(room,selected))return;
    individualPlace=independentPlace(mapPlace(place));draw();
  }};
}
