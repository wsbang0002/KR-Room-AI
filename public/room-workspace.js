(() => {
  'use strict';
  const {create,comparisonRows,commuteTradeoff,annualCost,amount,regionLabel} = globalThis.roomWorkspaceModel;
  const store = create(()=>window.localStorage,Date.now,()=>performance.now());
  const priceNames = {deposit:'보증금',rent:'월세',fee:'관리비'};
  const dateFormat = new Intl.DateTimeFormat('ko-KR',{dateStyle:'medium',timeStyle:'short',timeZone:'Asia/Seoul'});
  const date = time => time ? dateFormat.format(new Date(time)) : '확인 필요';
  const money = n => n === null ? '확인 필요' : amount(n);
  let expiryTimer;
  let differenceOnly = false, favoriteSort = 'recent', initialized = false;
  let baselineId, alternativeId, schoolDays = '180';
  let comparisonPlace, placeFinderLifetime, routeLookup, storedWalkLookup, storedWalkKey;
  const routeFeedback = new Map();
  const studentLivingCost = 508000;
  const livingCostSource = 'https://kpinews.kr/newsView/1065591753989220';
  const comparisonCostKey = 'knuroom:comparison-living-cost:v1';
  let customLivingCost = null;
  try {
    customLivingCost=window.livingCost.parseAmount(window.localStorage.getItem(comparisonCostKey)).value;
  } catch { /* A blocked browser store leaves the estimate available. */ }
  const storedOrigins = new Map();
  const get = id => document.getElementById(id);
  function el(tag, name, value) {
    const node = document.createElement(tag);
    if (name) node.className = name;
    if (value != null) node.textContent = value;
    return node;
  }
  function button(label, handle) {
    const b = el('button','workspace-button',label);
    b.type = 'button';
    b.addEventListener('click',handle);
    return b;
  }
  function link(label, href, external = false) {
    const a = el('a','ws-link',label);
    a.href = href;
    if (external) { a.target = '_blank'; a.rel = 'noopener noreferrer'; }
    return a;
  }
  function notify(message) {
    if (get('toolNotice')) get('toolNotice').textContent = [message,store.issue()].filter(Boolean).join(' ');
  }
  function updateButtons(b) {
    const {wsId:id,wsAction:action} = b.dataset;
    const favorite = !!store.favorite(id), compared = store.comparison().includes(id);
    const title = store.entry(id)?.room.title || '매물';
    if (action === 'favorite' || action === 'compare') {
      const active = action === 'favorite' ? favorite : compared;
      b.setAttribute('aria-pressed',String(active));
      const label = action === 'favorite' ? (favorite?'관심 해제':'관심 저장') : (compared?'비교 해제':'비교 추가');
      const icon = el('span','ws-icon',action === 'favorite' ? (favorite?'♥':'♡') : (compared?'✓':'+'));
      icon.setAttribute('aria-hidden','true');
      b.replaceChildren(icon,el('span','',label));
      b.setAttribute('aria-label',title+' '+label);
    }
  }
  function actionButton(room, action) {
    const id = String(room.id);
    const label = {cost:'생활비 계산',map:'지도에서 보기',favorite:'관심 저장',compare:'비교 추가'}[action];
    const b = button(label,()=>perform(id,action));
    b.dataset.wsId = id;
    b.dataset.wsAction = action;
    b.setAttribute('aria-label',room.title+' '+label);
    updateButtons(b);
    return b;
  }
  function cardActions(room) {
    const panel = el('div','room-actions');
    for (const action of ['favorite','compare','cost','map']) panel.append(actionButton(room,action));
    return panel;
  }
  function actionNotice(id,action,message) {
    notify(message);
    const content=[message,store.issue()].filter(Boolean).join(' ');
    for (const row of document.querySelectorAll('.room-actions')) {
      if (!Array.from(row.querySelectorAll('button')).some(b=>b.dataset.wsId===id && b.dataset.wsAction===action)) continue;
      let feedback=row.querySelector('.ws-feedback');
      if (!feedback) { feedback=el('small','ws-feedback');row.append(feedback); }
      feedback.textContent=content;
    }
  }
  function perform(id,action) {
    const entry = store.entry(id);
    if (!entry) { notify('현재 매물 정보를 다시 확인해 주세요.');return; }
    const {room,publicInventory} = entry;
    if (action === 'cost') { window.livingCost?.open(room,{publicInventory});return; }
    if (action === 'map') {
      const located = Number.isFinite(room.lat) && Number.isFinite(room.lng);
      if (located) window.propertyMap?.open(room);
      else actionNotice(id,action,'위치 좌표를 확인할 수 없어요. 매물을 다시 검색하거나 원본에서 위치를 확인해 주세요.');
      return;
    }
    let msg;
    if (action === 'favorite') {
      if (store.favorite(id)) {store.removeFavorite(id);msg='관심 매물에서 뺐어요.';}
      else {store.addFavorite(id);msg='관심 매물에 저장했어요.';}
    }
    if (action === 'compare') {
      if (store.comparison().includes(id)) {store.removeCompare(id);msg='비교 대상에서 뺐어요.';}
      else if (store.addCompare(id) === 'full') {actionNotice(id,action,'한 번에 4개까지 비교할 수 있어요. 한 매물을 뺀 뒤 추가해 주세요.');return;}
      else msg='비교 대상에 담았어요.';
    }
    if (!publicInventory && (store.favorite(id) || store.comparison().includes(id))) msg += ' 이 매물은 현재 화면에서만 보관해요.';
    update();
    actionNotice(id,action,msg);
  }
  function note(entry) {
    const observed = store.observed(entry.room.id);
    const parts = [observed?'이번 검색에서 조회됨':'현재 조회 미확인 · 마지막 조회 정보', '자료 확인 '+date(entry.room.collectedAt || entry.seenAt)];
    const fav = store.favorite(entry.room.id), changes = store.changedPrices(entry.room.id);
    if (fav && changes.length) parts.push('저장 당시와 달라요. '+changes.map(k=>priceNames[k]+' '+money(fav.prices[k])+' → '+money(entry.room[k])).join(', '));
    return parts.join(' · ');
  }
  function sortedFavorites() {
    const ids = store.favorites();
    const recent = (a,b)=>store.favorite(b).savedAt.localeCompare(store.favorite(a).savedAt);
    if (favoriteSort === 'recent') return ids.sort(recent);
    const mixed = new Set(ids.map(store.routeFor).filter(Boolean).map(r=>r.id)).size > 1;
    function key(id) {
      if (favoriteSort === 'walk') return mixed ? null : store.routeFor(id)?.minutes ?? null;
      return store.entry(id).room[favoriteSort];
    }
    return ids.sort((a,b)=>(key(a) ?? Infinity)-(key(b) ?? Infinity) || recent(a,b));
  }
  function blank(title,description) {
    const box = el('div','ws-empty');
    box.append(el('h2','',title),el('p','',description),link('방 찾기','#search'));
    return box;
  }
  function favoritesPage() {
    const host = get('workspaceFavoritesContent');
    if (!host) return;
    const ids = sortedFavorites();
    const toolbar = el('div','ws-toolbar');
    toolbar.append(el('strong','ws-count','저장한 매물 '+ids.length+'개'));
    if (ids.length) {
      const label = el('label','ws-select','정렬');
      const select = el('select');
      select.id = 'ws-favorite-sort';
      for (const [k,v] of Object.entries({recent:'최근 저장순',total:'월 총비용 낮은 순',deposit:'보증금 낮은 순',walk:'도보 통학시간 짧은 순'})) {
        const option = el('option','',v);option.value=k; select.append(option);
      }
      select.value = favoriteSort;
      select.addEventListener('change',()=>{favoriteSort=select.value;favoritesPage();get('ws-favorite-sort')?.focus();});
      label.append(select); toolbar.append(label);
    }
    host.replaceChildren(toolbar,el('p','ws-muted','이 브라우저에만 저장해요. 다른 기기에는 동기화되지 않으며, 브라우저 데이터를 지우면 저장한 매물도 사라져요.'));
    if (!ids.length) {host.append(blank('관심 매물을 모아 보세요','검색 결과에서 하트를 누르면 이곳에 저장돼요.'));return;}
    if (favoriteSort === 'walk' && new Set(ids.map(store.routeFor).filter(Boolean).map(r=>r.id)).size > 1)
      host.append(el('p','ws-hint','목적지가 서로 달라 도보시간을 비교할 수 없어요. 최근 저장순으로 표시해요.'));
    const list = el('ul','ws-favorites');
    for (const id of ids) {
      const entry=store.entry(id), room=entry.room, item=el('li','ws-card'), route=store.routeFor(id);
      const region=regionLabel(room);
      if (region) item.append(el('span','ws-region',region));
      item.append(el('h2','ws-card-title',room.title));
      const facts = el('dl','ws-facts');
      for (const [k,v] of [
        ['월 총비용',money(room.total)],['보증금',money(room.deposit)],
        ['도보 통학',route?route.minutes+'분 · '+route.name:'확인 필요']
      ]) {
        const pair=el('div'); pair.append(el('dt','',k),el('dd','',v)); facts.append(pair);
      }
      item.append(facts,el('p','ws-price-breakdown','월세 '+money(room.rent)+' + 관리비 '+money(room.fee)),
        el('p','ws-muted',note(entry)));
      item.append(el('p','ws-saved','저장 '+date(store.favorite(id).savedAt)));
      if (room.url) item.append(link('원본 매물 상세 보기 ↗',room.url,true));
      item.append(cardActions(room));list.append(item);
    }
    host.append(list);
  }

  const cost = won => money(won == null ? null : won/10000);
  const minutesLabel = minutes => {
    const formatted = Math.round(Math.abs(minutes));
    const hours = Math.floor(formatted/60), rest = formatted%60;
    return [hours ? hours.toLocaleString('ko-KR')+'시간' : '', rest || !hours ? rest+'분' : ''].filter(Boolean).join(' ');
  };
  const commuteMode = entry => entry.car&&entry.searchMode ? entry.searchMode :
    entry.route?.minutes>=walkingCommuteLimit || (!entry.route&&entry.car) ? 'car' : 'walking';

  function annualCommute(baseline,alternative,days) {
    if((!baseline.route&&!baseline.car)||(!alternative.route&&!alternative.car))return '두 매물의 통학시간이 확인되면 비교할 수 있어요.';
    const first=commuteMode(baseline), second=commuteMode(alternative);
    const name=mode=>mode==='transit'?'대중교통':listingModeNames[mode];
    const label='A '+name(first)+' → B '+name(second);
    const measurement=(entry,mode)=>mode==='walking'?entry.route:mode==='transit'?
      {...entry.car,minutes:transitMinutesFromCar(entry.car.minutes)}:entry.car;
    const diff=commuteTradeoff({...baseline,route:measurement(baseline,first)},
      {...alternative,route:measurement(alternative,second)},days);
    if(diff.minutes===null)return label+' · 자동차 경로 조회 필요';
    if(diff.annualMinutes===null)return label+' · 등교일을 입력해 주세요.';
    return label+' · 연간 '+minutesLabel(diff.annualMinutes)+
      (diff.annualMinutes>0?' 절약':diff.annualMinutes<0?' 더 걸림':' 차이');
  }

  function transitAction(room,place) {
    const url=listingTransitUrl(validPoint(room)?room:storedOrigins.get(room.id),place);
    if(!url)return null;
    const jump=link('카카오맵 버스 시간 확인 ↗',url,true);
    jump.classList.add('ws-transit-link');
    jump.setAttribute('aria-label',room.title+' 버스 시간 확인 (카카오맵 새 탭)');
    return jump;
  }

  function clearStoredWalks() {
    storedWalkLookup?.abort();
    storedWalkLookup=null;
    storedWalkKey=null;
    storedOrigins.clear();
  }

  function syncStoredWalks(entries,destination) {
    if(!destination)return;
    const ids=[...entries.keys()];
    const key=JSON.stringify([destination.id,ids]);
    if(storedWalkKey===key)return;
    storedWalkLookup?.abort();
    storedWalkKey=key;
    const savedListingIds=ids.filter(id=>{
      const entry=entries.get(id);
      return (!entry.route&&walkingCacheAllowed) || (!validPoint(entry.room)&&!storedOrigins.has(id));
    });
    if(!savedListingIds.length)return;
    const lookup=new AbortController();
    storedWalkLookup=lookup;
    void request('/api/routes/walking',{savedListingIds,destinationId:destination.id},lookup.signal)
      .then(data=>{
        if(lookup.signal.aborted||location.hash!=='#compare'||storedWalkKey!==key)return;
        let changed=false;
        for(const point of data.origins||[]){
          if(savedListingIds.includes(point.id)&&validPoint(point)&&!storedOrigins.has(point.id)){
            storedOrigins.set(point.id,point);changed=true;
          }
        }
        for(const route of data.routes||[]){
          const room=entries.get(route.listingId)?.room;
          if(room&&route.cacheHit===true&&store.routeFor(room.id)?.id!==destination.id){
            changed=store.recordRoute(room,destination,route)||changed;
          }
        }
        if(changed){
          scheduleRouteExpiry();
          if(!placeFinderLifetime)comparePage();
        }
      }).catch(()=>{ /* The manual route controls remain available if the cache cannot be read. */ })
      .finally(()=>{if(storedWalkLookup===lookup)storedWalkLookup=null;});
  }

  function comparisonCostControl(itemized) {
    const panel=el('form','ws-cost-settings');
    const controls=el('div','ws-cost-controls');
    const field=el('input');
    field.id='ws-living-allowance';field.type='text';field.inputMode='numeric';
    field.value=number.format(customLivingCost??studentLivingCost);
    const label=el('label','','월 생활비 · 월세와 관리비 외 (원)');
    label.htmlFor=field.id;
    const group=el('div','ws-cost-input');group.append(label,field);
    const apply=el('button','workspace-button','금액 적용');apply.type='submit';
    controls.append(group,apply);
    if(customLivingCost!==null) controls.append(button('자동 기준 사용',()=>saveCost(null)));
    const note=el('p','ws-muted', itemized
      ? '현재 상세 계산기에 입력한 비용을 반영해요. 이곳에서 금액을 적용하면 월세·관리비 외 비용에 공통으로 적용해요.'
      : (customLivingCost===null?'조사 기준':'직접 입력')+' 월 '+number.format(customLivingCost??studentLivingCost)+
        '원을 각 매물의 월세와 관리비에 더해요. 별도 공과금이 더 들면 금액을 수정해 주세요.');
    note.id='ws-living-note';
    const source=el('p','ws-muted');
    source.append('학비·월세·관리비 제외, 약 50만 8천 원으로 반올림 · ',
      link('알바몬 대학생 1,181명 조사 (2024)',livingCostSource,true));
    const error=el('p','ws-cost-error');error.id='ws-living-error';error.setAttribute('role','alert');
    field.setAttribute('aria-describedby',note.id+' '+error.id);
    panel.append(controls,note,source,error);
    panel.addEventListener('submit',event=>{
      event.preventDefault();
      const parsed=window.livingCost.parseAmount(field.value);
      if(parsed.value===null){
        error.textContent=parsed.error || '월 생활비를 입력해 주세요. 지출이 없으면 0을 입력하세요.';
        field.setAttribute('aria-invalid','true');field.focus();return;
      }
      saveCost(parsed.value);
    });
    function saveCost(value) {
      customLivingCost=value;
      let message=value===null?'자동 생활비 기준을 적용했어요.':'입력한 월 생활비를 적용했어요.';
      try {
        if(value===null)window.localStorage.removeItem(comparisonCostKey);
        else window.localStorage.setItem(comparisonCostKey,String(value));
      } catch { message+=' 이 화면에서만 유지돼요.'; }
      comparePage();
      get(field.id)?.focus({preventScroll:true});
      notify(message);
    }
    return panel;
  }

  function decisionSummary(entries,itemized,destination) {
    const section=el('section','ws-decision');
    section.append(el('h2','','생활비와 통학시간 비교'),
      el('p','ws-muted','도보 10분 미만은 도보, 10분 이상은 버스와 자동차를 비교해요. 연간 생활비는 12개월분이며 보증금은 별도예요.'),
      link('생활비 상세 입력·수정','#calculator'),comparisonCostControl(itemized));

    const cards=el('ul','ws-decision-cards');
    for(const entry of entries.values()){
      const {room,monthly,route,car}=entry;
      const item=el('li','ws-decision-card');
      const values=el('dl');
      const mode=commuteMode(entry);
      const transitLink=mode!=='walking'&&transitAction(room,destination);
      const bus=mode==='transit'?el('span','','대중교통 통학시간 '+transitMinutesLabel(car.minutes)+' · 자동차 시간 × 1.5'):null;
      if(bus&&transitLink)bus.append(' ',transitLink);
      const travel = mode!=='walking'
        ? [
            ['편도 버스 통학',bus||transitLink||'매물 위치 확인 필요'],
            ['편도 자동차 통학',car ? '예상 '+car.minutes+'분 · '+number.format(car.distance)+'m' : '조회 필요']
          ]
        : [route ? ['편도 도보 통학',route.minutes+'분 · '+route.name] : ['편도 통학시간','도보시간 조회 필요']];
      for(const [label,text] of [
        ['월 총주거비',money(room.total)],
        ...travel,
        ['예상 월 생활비',cost(monthly)],
        ['연간 예상 생활비',cost(annualCost(monthly))]
      ]){
        const pair=el('div'),value=el('dd');
        value.append(text);
        pair.append(el('dt','',label),value);values.append(pair);
      }
      item.append(el('h3','',room.title),values);cards.append(item);
    }
    const ids=[...entries.keys()];
    if(!entries.has(baselineId))baselineId=ids[0];
    if(!entries.has(alternativeId))alternativeId=ids.find(id=>id!==baselineId);
    const analysis=el('div','ws-analysis');
    analysis.append(el('h3','','A 대비 B 연간 통학시간'));
    const controls=el('div','ws-analysis-controls');
    const selectRoom=(labelText,selected,onChange)=>{
      const label=el('label','',labelText), select=el('select');
      for(const [id,{room}] of entries)select.append(new Option(room.title,id));
      select.value=selected;
      select.addEventListener('change',()=>{onChange(select.value);summarize();});
      label.append(select);
      return label;
    };
    const dayLabel=el('label','','연간 등교일');
    const days=el('input');days.type='number';days.inputMode='numeric';
    days.min='0';days.max='366';days.step='1';days.required=true;days.value=schoolDays;
    dayLabel.append(days);
    days.addEventListener('input',()=>{schoolDays=days.value;summarize();});
    const report=el('p','ws-tradeoff');report.setAttribute('role','status');
    const annual=el('p','ws-annual-commute');annual.setAttribute('aria-live','polite');
    controls.append(selectRoom('기준 매물 A',baselineId,id=>{baselineId=id;}),
      selectRoom('비교 매물 B',alternativeId,id=>{alternativeId=id;}),dayLabel);
    analysis.append(controls,el('p','ws-muted','선택한 등교일마다 왕복하는 경우예요.'),annual,report);
    section.append(analysis,cards);

    function summarize(){
      if(baselineId===alternativeId){
        annual.textContent='서로 다른 매물 두 개를 선택해 주세요.';report.textContent='';return;
      }
      const baseline=entries.get(baselineId), alternative=entries.get(alternativeId);
      const validDays=days.validity.valid;
      const diff=commuteTradeoff(baseline,alternative,validDays ? days.valueAsNumber : null);
      const comparison='‘'+baseline.room.title+'’에서 ‘'+alternative.room.title+'’로 바꾸면';
      const spending=diff.monthly===null ? '생활비 입력을 마치면 월·연 지출 차이를 확인할 수 있어요.'
        : diff.monthly===0 ? '월·연 예상 생활비가 같아요.'
        : '월 '+cost(Math.abs(diff.monthly))+', 연 '+cost(Math.abs(diff.annual))+' '+(diff.monthly>0?'더 지출해요.':'덜 지출해요.');
      annual.textContent=annualCommute(baseline,alternative,validDays ? days.valueAsNumber : null);
      report.textContent=[comparison,spending,validDays?'':'연간 등교일을 0~366 사이의 정수로 입력해 주세요.'].filter(Boolean).join(' ');
    }
    summarize();
    return section;
  }

  function compareRouteControls(entries,selected){
    const section=el('section','ws-route-compare');
    section.append(el('h3','','같은 목적지까지 이동 경로 확인'));
    function useDestination(place) {
      routeLookup?.abort();
      routeLookup=null;
      comparisonPlace=place;
      routeFeedback.clear();
      comparePage();
      get('ws-compare-destination')?.focus();
    }
    const choose=button(selected ? '목적지 변경' : '목적지 찾기',()=>{
      if (placeFinderLifetime) return;
      placeFinderLifetime=new AbortController();
      const finder=placeFinder({labelText:'학교 또는 도착 장소',submitText:'장소 검색',
        initialName:selected?.name || '',signal:placeFinderLifetime.signal,onSelect:useDestination});
      section.append(finder);
      finder.querySelector('input').focus();
    });
    choose.id='ws-compare-destination';
    const details=el('p','ws-muted','목적지를 선택하면 각 매물에서 출발하는 경로를 확인할 수 있어요.');
    section.append(details,choose);
    if(defaultCommuteDestination&&defaultCommuteDestination.id!==selected?.id){
      section.append(button('원주캠퍼스로 되돌리기',()=>useDestination(null)));
    }
    if(!selected)return section;
    const requests=el('ul','ws-route-requests');
    for(const [id,{room,route,car}] of entries){
      const item=el('li');
      const actions=el('div','ws-route-actions');
      item.append(el('strong','',room.title),actions);
      if(walkingEnabled) actions.append(routeControl(id,room,'walking','도보시간 확인',route));
      if(listingRoutes.car?.enabled && listingRoutes.car?.keyConfigured) {
        actions.append(routeControl(id,room,'car','자동차 거리 확인',car));
      }
      const transit=transitAction(room,selected);
      if (transit) {
        transit.classList.add('workspace-button');actions.append(transit);
      } else {
        actions.append(el('span','ws-muted','대중교통 경로를 보려면 매물을 다시 검색해 좌표를 확인해 주세요.'));
      }
      requests.append(item);
    }
    details.textContent=selected.name+' · 버튼을 누를 때 해당 경로를 조회해요.';
    section.append(requests);

    function routeControl(id,room,mode,label,route) {
      const group=el('div','ws-route-control');
      if(route) {
        const distance=route.distance===null ? '' : number.format(route.distance)+'m · ';
        group.append(el('span','ws-route-metric',listingModeNames[mode]+' '+distance+'예상 '+route.minutes+'분 · TMAP'+
          (route.approximate?' · 대략적 매물 위치':'')));
        return group;
      }
      const key=JSON.stringify([selected.id,id,mode]);
      const status=el('span','ws-muted',routeFeedback.get(key)||'');
      status.setAttribute('role','status');
      const lookup=button(label,async ()=>{
        if(routeLookup)return;
        const current=new AbortController();
        routeLookup=current;
        for(const button of requests.querySelectorAll('button'))button.setAttribute('aria-disabled','true');
        status.textContent='경로 확인 중…';
        try{
          const data=await request('/api/routes/walking',{listingId:id,destinationId:selected.id,...(mode!=='walking'?{mode}:{})},current.signal);
          if(current.signal.aborted)return;
          if(store.recordRoute(room,selected,data,mode)) {
            routeFeedback.delete(key);
            scheduleRouteExpiry();
          } else {
            routeFeedback.set(key,listingRouteIssue(mode,data?.reason || 'invalid-response'));
          }
        }catch(error){
          if(!current.signal.aborted)routeFeedback.set(key,error.message || '경로를 확인할 수 없어요.');
        }finally{
          if(routeLookup===current){
            routeLookup=null;
            if(location.hash==='#compare'){
              const shouldFocus=document.activeElement===lookup;
              comparePage();
              if(shouldFocus)(get(lookup.id) || get('ws-compare-destination'))?.focus({preventScroll:true});
            }
          }
        }
      });
      lookup.id='ws-route-'+(mode==='walking'?'':mode+'-')+id;
      lookup.setAttribute('aria-label',room.title+' '+label);
      if(routeLookup)lookup.setAttribute('aria-disabled','true');
      group.append(lookup,status);
      return group;
    }
    return section;
  }

  function comparePage() {
    const host=get('workspaceCompareContent');if(!host)return;
    placeFinderLifetime?.abort();
    placeFinderLifetime=null;
    const ids=store.comparison();
    const bar=el('div','ws-toolbar');
    bar.append(el('strong','ws-count',ids.length+' / 4개 선택'));
    const more=link('매물 더 찾기','#search');bar.append(more);
    if (ids.length) bar.append(button('전체 해제',()=>{store.resetCompare();update('비교 대상을 모두 해제했어요.');}));
    host.replaceChildren(bar);
    if (ids.length < 2) {
      clearStoredWalks();
      if(ids.length) {
        const row=el('div','ws-single'), room=store.entry(ids[0]).room;
        row.append(el('span','',room.title),actionButton(room,'compare'));host.append(row);
      }
      host.append(blank('매물 두 개부터 비교할 수 있어요','검색 결과에서 비교할 매물을 최대 네 개까지 담아 주세요.'));return;
    }
    const destination=comparisonPlace || defaultCommuteDestination;
    const matchingRoute=(id,mode)=>{
      const route=store.routeFor(id,mode);
      return destination && route?.id!==destination.id ? null : route;
    };
    const entries=new Map(ids.map(id=>{
      const {room,publicInventory,searchMode}=store.entry(id);
      return [id,{room,publicInventory,searchMode,route:matchingRoute(id,'walking'),car:matchingRoute(id,'car'),
        monthly:window.livingCost?.estimate(room,{publicInventory})}];
    }));
    const itemized=customLivingCost===null && [...entries.values()].every(entry=>Number.isFinite(entry.monthly));
    if(!itemized) for(const entry of entries.values()){
      entry.monthly=window.livingCost?.estimate(entry.room,{publicInventory:entry.publicInventory,
        livingAllowance:customLivingCost??studentLivingCost});
    }
    host.append(decisionSummary(entries,itemized,destination));
    if(canUseRoutes()){
      host.append(compareRouteControls(entries,destination));
      syncStoredWalks(entries,destination);
    }
    const controls=el('div','ws-compare-controls'),label=el('label','ws-check');
    const check=el('input');check.type='checkbox';check.id='ws-differences';check.checked=differenceOnly;
    check.addEventListener('change',()=>{differenceOnly=check.checked;comparePage();get('ws-differences')?.focus();});
    label.append(check,el('span','','차이점만 보기'));
    controls.append(label,el('p','ws-muted','월 총비용은 월세와 확인된 관리비의 합이에요. 예상 생활비에는 위의 생활비 기준을 반영해요.'));
    host.append(controls);
    const container=el('div','ws-scroll');
    container.tabIndex=0;container.setAttribute('role','region');container.setAttribute('aria-label','매물 비교표 · 가로로 스크롤');
    const table=el('table','ws-table'), caption=el('caption','sr-only','선택한 매물의 비용, 통학, 주거 정보');
    const head=el('thead'), top=el('tr'), header=el('th','','비교 항목');header.scope='col';top.append(header);
    for(const id of ids) {
      const entry=store.entry(id), th=el('th');th.scope='col';
      th.append(el('span','ws-col-title',entry.room.title),el('small','ws-col-note',note(entry)));
      if(entry.room.url)th.append(link('매물 상세 보기 ↗',entry.room.url,true));
      top.append(th);
    }
    head.append(top);table.append(caption,head);
    const body=el('tbody');
    for(const row of comparisonRows(store,ids,room=>entries.get(room.id).monthly,destination?.id)) {
      if(differenceOnly && !row.different)continue;
      const tr=el('tr'),th=el('th','',row.label);th.scope='row';tr.append(th);
      for(const cell of row.cells) {
        const td=el('td',cell.badge?'ws-best':'');
        if(cell.url)td.append(link('다방 원본 보기 ↗',cell.url,true));
        else td.append(el('span',cell.raw===null?'ws-muted':'',cell.label));
        if(cell.badge)td.append(el('small','ws-award',cell.badge));
        tr.append(td);
      }body.append(tr);
    }
    if(!body.children.length)host.append(el('p','ws-hint','확인된 항목에서 차이가 없어요.'));
    const actionRow=el('tr'), actionHead=el('th','','매물 관리');actionHead.scope='row';actionRow.append(actionHead);
    for(const id of ids) {const td=el('td');const room=store.entry(id).room;td.append(cardActions(room));actionRow.append(td);}
    body.append(actionRow);table.append(body);container.append(table);host.append(container);
  }
  function tray() {
    const container=get('compareTray');if(!container)return;
    const ids=store.comparison();
    const resultLink=get('resultCompare');
    if(resultLink){
      resultLink.hidden=!ids.length;
      resultLink.textContent='비교 '+ids.length+'개';
    }
    container.hidden = ids.length===0 || location.hash==='#compare';
    container.replaceChildren();
    if(container.hidden)return;
    container.setAttribute('role','region');container.setAttribute('aria-label','비교할 매물');
    const count=el('strong','ws-count','매물 '+ids.length+' / 4개 선택');
    const go=button('비교하기',()=>{location.hash='compare';});
    go.disabled=ids.length < 2;
    if(go.disabled)count.append(el('span','ws-first',' · 한 개 더 담아 주세요'));
    container.append(count,go,button('전체 해제',()=>{store.resetCompare();update('비교 대상을 모두 해제했어요.');}));
  }
  function render(hash = location.hash) {
    if(hash==='#favorites')favoritesPage();
    if(hash==='#compare')comparePage();
    tray();
  }
  function update(message) {
    const active=document.activeElement, id=active?.dataset.wsId, action=active?.dataset.wsAction;
    const scope=active?.closest('#workspaceCompareContent,#workspaceFavoritesContent');
    for(const b of document.querySelectorAll('button[data-ws-action]'))updateButtons(b);
    render();
    if(scope && !active.isConnected) {
      const target=Array.from(scope.querySelectorAll('button[data-ws-action]')).find(b=>b.dataset.wsId===id && b.dataset.wsAction===action);
      (target || scope.querySelector('a,button,input,select'))?.focus({preventScroll:true});
    }
    if(message)notify(message);
    window.dispatchEvent(new Event('room-workspace-change'));
  }
  function scheduleRouteExpiry() {
    clearTimeout(expiryTimer);
    const wait = store.expiresIn();
    if (wait !== null) expiryTimer=setTimeout(()=>{render();scheduleRouteExpiry();},Math.max(1,wait));
  }
  function init() {
    if(initialized)return;initialized=true;
    window.addEventListener('hashchange',()=>{
      if(location.hash!=='#compare'){
        placeFinderLifetime?.abort();
        placeFinderLifetime=null;
        routeLookup?.abort();
        routeLookup=null;
        clearStoredWalks();
      }
      tray();
    });
    window.addEventListener('living-cost-change',()=>{if(location.hash==='#compare')comparePage();});
    render();
    if(store.issue())notify('');
  }
  function calculatorListings() {
    const groups = [
      ['검색 결과',store.searchResults()],
      ['관심 매물',store.favorites()],
      ['비교에 담은 매물',store.comparison()]
    ];
    const shown = new Set();
    return groups.map(([label,ids])=>({
      label,
      entries:ids.filter(id=>{
        if(shown.has(id))return false;
        shown.add(id);
        return true;
      }).map(store.entry).filter(Boolean)
    })).filter(group=>group.entries.length);
  }
  window.roomWorkspace={init,render,cardActions,calculatorListings,
    comparisonCount:()=>store.comparison().length,isFavorite:id=>!!store.favorite(String(id)),
    observe(data,{publicInventory=false}={}){
      store.observe(data,publicInventory);
      scheduleRouteExpiry();update();
    },
    recordRoute(room,place,route,mode){
      store.recordRoute(room,place,route,mode);scheduleRouteExpiry();render();
    },
    clearPrivate(){
      routeLookup?.abort();
      routeLookup=null;
      comparisonPlace=null;
      clearStoredWalks();
      routeFeedback.clear();
      store.clearPrivate();scheduleRouteExpiry();update();
    }};
})();
