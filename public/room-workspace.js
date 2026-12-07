(() => {
  'use strict';
  const {create,comparisonRows,commuteTradeoff,annualCost,amount,regionLabel} = globalThis.roomWorkspaceModel;
  const store = create(()=>window.localStorage);
  const priceNames = {deposit:'보증금',rent:'월세',fee:'관리비'};
  const dateFormat = new Intl.DateTimeFormat('ko-KR',{dateStyle:'medium',timeStyle:'short',timeZone:'Asia/Seoul'});
  const date = time => time ? dateFormat.format(new Date(time)) : '확인 필요';
  const money = n => n === null ? '확인 필요' : amount(n);
  let expiryTimer;
  let differenceOnly = false, favoriteSort = 'recent', initialized = false;
  let baselineId, alternativeId, schoolDays = '180';
  let comparisonPlace, searchPlace, placeFinderLifetime, routeLookup;
  const routeFeedback = new Map();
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

  function decisionSummary(entries) {
    const section=el('section','ws-decision');
    section.append(el('h2','','생활비와 통학시간 비교'),
      el('p','ws-muted','계산기에 입력한 공과금·식비·교통비 등을 모든 매물에 적용해요. 연간 생활비는 월 지출의 12개월분이며 보증금 등 초기 비용은 별도예요.'),
      link('생활비 입력·수정','#calculator'));

    const cards=el('ul','ws-decision-cards');
    for(const {room,monthly,route} of entries.values()){
      const item=el('li','ws-decision-card');
      const values=el('dl');
      for(const [label,text] of [
        ['월 총주거비',money(room.total)],
        ['편도 도보 통학',route ? route.minutes+'분 · '+route.name : '확인 필요'],
        ['예상 월 생활비',cost(monthly)],
        ['연간 예상 생활비',cost(annualCost(monthly))]
      ]){
        const pair=el('div');pair.append(el('dt','',label),el('dd','',text));values.append(pair);
      }
      item.append(el('h3','',room.title),values);cards.append(item);
    }
    section.append(cards);

    const ids=[...entries.keys()];
    if(!entries.has(baselineId))baselineId=ids[0];
    if(!entries.has(alternativeId))alternativeId=ids.find(id=>id!==baselineId);
    const analysis=el('div','ws-analysis');
    analysis.append(el('h3','','두 매물의 비용과 시간 차이'));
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
    controls.append(selectRoom('기준 매물',baselineId,id=>{baselineId=id;}),
      selectRoom('비교 매물',alternativeId,id=>{alternativeId=id;}),dayLabel);
    analysis.append(controls,report);
    section.append(analysis);

    function summarize(){
      if(baselineId===alternativeId){report.textContent='서로 다른 매물 두 개를 선택해 주세요.';return;}
      const baseline=entries.get(baselineId), alternative=entries.get(alternativeId);
      const validDays=days.validity.valid;
      const diff=commuteTradeoff(baseline,alternative,validDays ? days.valueAsNumber : null);
      const comparison='‘'+baseline.room.title+'’에서 ‘'+alternative.room.title+'’로 바꾸면';
      const spending=diff.monthly===null ? '생활비 입력을 마치면 월·연 지출 차이를 확인할 수 있어요.'
        : diff.monthly===0 ? '월·연 예상 생활비가 같아요.'
        : '월 '+cost(Math.abs(diff.monthly))+', 연 '+cost(Math.abs(diff.annual))+' '+(diff.monthly>0?'더 지출해요.':'덜 지출해요.');
      const commute=diff.minutes===null ? '같은 목적지까지의 도보시간을 두 매물에서 확인해 주세요.'
        : diff.minutes===0 ? '편도 도보시간이 같아요.'
        : '편도 '+minutesLabel(diff.minutes)+' '+(diff.minutes>0?'절약해요.':'더 걸려요.')+
          (diff.annualMinutes===null ? '' : ' 연 '+days.valueAsNumber+'일 왕복하면 약 '+minutesLabel(diff.annualMinutes)+' '+(diff.minutes>0?'절약해요.':'더 걸려요.'));
      report.textContent=[comparison,spending,commute,validDays?'':'연간 등교일을 0~366 사이의 정수로 입력해 주세요.'].filter(Boolean).join(' ');
    }
    summarize();
    return section;
  }

  function compareRouteControls(entries){
    const section=el('section','ws-route-compare');
    const selected=comparisonPlace || searchPlace;
    section.append(el('h3','','같은 목적지까지 도보시간 확인'));
    const choose=button(selected ? '목적지 변경' : '목적지 찾기',()=>{
      if (placeFinderLifetime) return;
      placeFinderLifetime=new AbortController();
      const finder=placeFinder({labelText:'학교 또는 도착 장소',submitText:'장소 검색',
        initialName:selected?.name || '',signal:placeFinderLifetime.signal,onSelect:place=>{
          routeLookup?.abort();
          routeLookup=null;
          comparisonPlace=place;
          routeFeedback.clear();
          comparePage();
          get('ws-compare-destination')?.focus();
        }});
      section.append(finder);
      finder.querySelector('input').focus();
    });
    choose.id='ws-compare-destination';
    const details=el('p','ws-muted','목적지를 선택하면 각 매물의 도보시간을 확인할 수 있어요.');
    section.append(details,choose);
    if(!selected)return section;
    const requests=el('ul','ws-route-requests');
    for(const [id,{room,route}] of entries){
      if(route?.id===selected.id)continue;
      const item=el('li'), lookup=button('도보시간 확인',async ()=>{
        if(routeLookup)return;
        const current=new AbortController();
        routeLookup=current;
        const buttons=requests.querySelectorAll('button');
        for(const button of buttons)button.setAttribute('aria-disabled','true');
        const status=lookup.nextElementSibling;
        status.textContent='경로 확인 중…';
        try{
          const data=await request('/api/routes/walking',{listingId:id,destinationId:selected.id},current.signal);
          if(current.signal.aborted)return;
          if(!measuredRoute(data) || data.listingId!==id || data.destinationId!==selected.id){
            routeFeedback.set(id,walkingIssue(data.reason));return;
          }
          store.recordRoute(room,selected,data);
          if(store.routeFor(id))routeFeedback.delete(id);
          else routeFeedback.set(id,'현재 시점의 계산 결과를 확인하지 못했어요. 다시 조회해 주세요.');
          scheduleRouteExpiry();
        }catch(error){
          if(!current.signal.aborted)routeFeedback.set(id,error.message || '도보시간을 확인할 수 없어요.');
        }finally{
          if(routeLookup===current){
            routeLookup=null;
            if(location.hash==='#compare'){
              const shouldFocus=document.activeElement===lookup;
              comparePage();
              if(shouldFocus)(get('ws-route-'+id) || get('ws-compare-destination'))?.focus({preventScroll:true});
            }
          }
        }
      });
      lookup.id='ws-route-'+id;
      lookup.setAttribute('aria-label',room.title+' 도보시간 확인');
      if(routeLookup)lookup.setAttribute('aria-disabled','true');
      const status=el('span','ws-muted',routeFeedback.get(id)||'');status.setAttribute('role','status');
      item.append(el('span','',room.title),lookup,status);requests.append(item);
    }
    details.textContent=selected.name+' · '+(requests.childElementCount
      ? '확인할 매물의 버튼을 눌러 주세요.' : '모든 비교 매물의 도보시간을 확인했어요.');
    if(requests.childElementCount)section.append(requests);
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
      if(ids.length) {
        const row=el('div','ws-single'), room=store.entry(ids[0]).room;
        row.append(el('span','',room.title),actionButton(room,'compare'));host.append(row);
      }
      host.append(blank('매물 두 개부터 비교할 수 있어요','검색 결과에서 비교할 매물을 최대 네 개까지 담아 주세요.'));return;
    }
    const entries=new Map(ids.map(id=>{
      const {room,publicInventory}=store.entry(id);
      const route=store.routeFor(id);
      return [id,{room,route:comparisonPlace && route?.id!==comparisonPlace.id ? null : route,
        monthly:window.livingCost?.estimate(room,{publicInventory})}];
    }));
    host.append(decisionSummary(entries));
    if(canUseRoutes() && walkingEnabled)host.append(compareRouteControls(entries));
    const controls=el('div','ws-compare-controls'),label=el('label','ws-check');
    const check=el('input');check.type='checkbox';check.id='ws-differences';check.checked=differenceOnly;
    check.addEventListener('change',()=>{differenceOnly=check.checked;comparePage();get('ws-differences')?.focus();});
    label.append(check,el('span','','차이점만 보기'));
    controls.append(label,el('p','ws-muted','월 총비용은 월세와 확인된 관리비의 합이에요. 예상 생활비에는 계산기에 입력한 지출을 함께 반영해요.'));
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
    for(const row of comparisonRows(store,ids,room=>entries.get(room.id).monthly,comparisonPlace?.id)) {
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
      searchPlace=data?.conditions?.destinationPlace?.verified ? data.conditions.destinationPlace : null;
      scheduleRouteExpiry();update();
    },
    recordRoute(room,place,route){
      if(place?.verified)searchPlace=place;
      store.recordRoute(room,place,route);scheduleRouteExpiry();render();
    },
    clearPrivate(){
      routeLookup?.abort();
      routeLookup=null;
      comparisonPlace=searchPlace=null;
      routeFeedback.clear();
      store.clearPrivate();scheduleRouteExpiry();update();
    }};
})();
