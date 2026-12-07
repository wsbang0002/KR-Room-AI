/* All amounts in this calculator are whole won. Listing prices arrive in 만 원. */
(() => {
  'use strict';
  const key = 'knuroom:living-cost:v1';
  const labels = {
    rent:'월세', fee:'관리비', electricity:'전기요금', water:'수도요금', gas:'가스요금', internet:'인터넷·통신비',
    food:'식비', transport:'교통비', supplies:'생활용품비', other:'기타 지출', budget:'월 예산',
    deposit:'보증금', firstRent:'첫 달 월세', brokerage:'중개보수', moving:'이사 비용',
    furnishing:'가구·생활용품 구입비', initialOther:'기타 초기 비용'
  };
  const utilities = ['electricity','water','gas','internet'];
  const housingFields = ['rent','fee',...utilities];
  const livingFields = ['food','transport','supplies','other'];
  const monthlyExamples = {
    electricity:20000, water:10000, gas:20000, internet:30000,
    food:300000, transport:50000, supplies:30000, other:20000
  };
  const initialFields = ['deposit','firstRent','brokerage','moving','furnishing','initialOther'];
  const personalFields = [...utilities,...livingFields,'budget','moving','furnishing','initialOther'];
  const roomFields = ['rent','fee','deposit','firstRent','brokerage'];
  const listingFields = ['rent','fee','deposit'];
  const maxWon = Math.floor(Number.MAX_SAFE_INTEGER / ((housingFields.length + livingFields.length) * 12));
  const valid = n => Number.isSafeInteger(n) && n >= 0 && n <= maxWon;
  const format = new Intl.NumberFormat('ko-KR');
  const money = n => n === null ? '입력 대기' : format.format(n) + '원';
  const freshRoom = () => ({id:null,title:'직접 입력',source:{},sourceIncluded:{},amounts:{},included:{}});
  const empty = () => ({personal:{},personalExamples:{},manual:freshRoom(),rooms:[],selected:null});
  let state = empty(), host, refs, noticeTimer, storageOK = true;
  const drafts = new Map();
  const privateRooms = new Map();
  const listingOptions = new Map();
  let privateSelection = null;

  function parseAmount(text) {
    const raw = String(text ?? '').trim();
    if (!raw) return {value:null,error:''};
    if (!/^(?:\d+|\d{1,3}(?:,\d{3})+)$/.test(raw)) return {value:null,error:'0 이상의 정수로 입력해 주세요.'};
    const n = Number(raw.replaceAll(',',''));
    return valid(n) ? {value:n,error:''} : {value:null,error:'계산할 수 있는 금액 범위를 초과했어요.'};
  }

  function fromManwon(n) {
    if (!Number.isFinite(n) || n < 0) return null;
    const won = Math.round(n * 10000);
    return valid(won) ? won : null;
  }

  function sourceRoom(room) {
    const entry = freshRoom();
    if (!room || room.id == null || !String(room.id).trim()) return entry;
    entry.id = String(room.id);
    entry.title = String(room.title || '선택한 매물').slice(0,160);
    const knownFee = typeof listingMonthlyTotal === 'function'
      ? listingMonthlyTotal(room) !== null
      : [room.rent,room.fee,room.total].every(n => Number.isFinite(n) && n >= 0);
    entry.source = {rent:fromManwon(room.rent), fee:knownFee ? fromManwon(room.fee) : null, deposit:fromManwon(room.deposit)};
    const included = Array.isArray(room.includedUtilities) ? room.includedUtilities : [];
    for (const field of utilities) if (included.includes(field) || included.includes(labels[field])) entry.sourceIncluded[field] = true;
    return entry;
  }

  function pick(raw, fields, isValid) {
    return Object.fromEntries(fields.filter(field => Object.hasOwn(raw || {},field) && isValid(raw[field])).map(field => [field,raw[field]]));
  }

  function restoreRoom(raw) {
    const restored = freshRoom();
    if (!raw || typeof raw !== 'object') return restored;
    restored.id = typeof raw.id === 'string' && raw.id ? raw.id : null;
    restored.title = restored.id && typeof raw.title === 'string' ? raw.title.slice(0,160) : restored.title;
    const amount = value => value === null || valid(value);
    restored.amounts = pick(raw.amounts,roomFields,amount);
    restored.source = pick(raw.source,listingFields,amount);
    restored.included = pick(raw.included,utilities,v => typeof v === 'boolean');
    restored.sourceIncluded = pick(raw.sourceIncluded,utilities,v => v === true);
    return restored;
  }

  function load() {
    try {
      const data = JSON.parse(window.localStorage.getItem(key));
      if (data?.version !== 1) return;
      const rooms = Array.isArray(data.rooms) ? data.rooms.map(restoreRoom).filter(room => room.id) : [];
      state = {rooms,manual:restoreRoom(data.manual),personal:pick(data.personal,personalFields,valid),
        personalExamples:pick(data.personalExamples,Object.keys(monthlyExamples),v=>v===true),
        selected:rooms.some(r => r.id === data.selected) ? data.selected : null};
      state.manual.id = null;
    } catch { /* A blocked or damaged browser store does not prevent calculation. */ }
  }
  load();

  function save() {
    try { window.localStorage.setItem(key,JSON.stringify({version:1,...state})); storageOK = true; }
    catch { storageOK = false; }
  }
  function selected() { return privateRooms.get(privateSelection) || state.rooms.find(r => r.id === state.selected) || state.manual; }
  function withListing(raw, visibility) {
    const room = sourceRoom(raw);
    const publicRoom = state.rooms.find(r => r.id === room.id);
    const prior = visibility === 'public' ? publicRoom : privateRooms.get(room.id) || (visibility === 'private' ? null : publicRoom);
    return prior ? {...room,amounts:prior.amounts,included:prior.included,...(prior.private ? {private:true} : {})} : room;
  }
  function draftId(field, room) { return JSON.stringify(personalFields.includes(field) ? ['personal',field] : [room.private ? 'private' : 'editor',room.id,field]); }
  function value(field, room) {
    if (drafts.has(draftId(field,room))) return null;
    if (personalFields.includes(field)) return state.personal[field] ?? null;
    if (Object.hasOwn(room.amounts,field)) return room.amounts[field];
    if (field === 'firstRent') return value('rent',room);
    return room.source[field] ?? null;
  }
  const included = (field,room) => room.included[field] ?? room.sourceIncluded[field] ?? false;
  const pendingExamples = room => Object.keys(monthlyExamples).filter(field=>
    state.personal[field] == null && !drafts.has(draftId(field,room)) && !included(field,room)
  );

  function fillExamples() {
    const fields = pendingExamples(selected());
    if(!fields.length)return;
    for(const field of fields){
      state.personal[field]=monthlyExamples[field];
      state.personalExamples[field]=true;
    }
    save();
    refresh();
    broadcast();
  }

  function calculate(room) {
    const missing = [];
    let enteredMonthly=0, enteredFields=0;
    let exampleCount=0;
    function sum(fields, monthly) {
      let amount = 0;
      let complete = true;
      for (const field of fields) {
        if (utilities.includes(field) && included(field,room)) continue;
        const n = value(field,room);
        if (n === null) { complete = false; if (monthly) missing.push(field); }
        else {
          amount += n;
          if(monthly){
            enteredMonthly+=n;enteredFields++;
            if(state.personalExamples[field])exampleCount++;
          }
        }
      }
      return complete ? amount : null;
    }
    const housing = sum(housingFields,true), living = sum(livingFields,true);
    const monthly = housing === null || living === null ? null : housing + living;
    const budget = value('budget',room);
    const balance = monthly === null || budget === null ? null : budget - monthly;
    return {housing,living,monthly,annual:monthly === null ? null : monthly*12,initial:sum(initialFields,false),
      budget,balance,over:balance === null ? null : Math.max(0,-balance),missing,exampleCount,enteredMonthly:enteredFields?enteredMonthly:null,
      housingShare:monthly ? Math.round(housing/monthly*100) : null,
      budgetShare:budget && monthly !== null ? Math.round(monthly/budget*100) : null};
  }

  function broadcast() { window.dispatchEvent(new Event('living-cost-change')); }
  function setAmount(field,text) {
    if (!Object.hasOwn(labels,field)) return;
    const entry = selected(), parsed = parseAmount(text), id = draftId(field,entry);
    if (parsed.error) drafts.set(id,String(text));
    else {
      drafts.delete(id);
      const values = personalFields.includes(field) ? state.personal : entry.amounts;
      values[field] = parsed.value;
      delete state.personalExamples[field];
      save();
    }
    refresh();
    broadcast();
    return parsed;
  }
  function setIncluded(field,checked) {
    if (!utilities.includes(field)) return;
    selected().included[field] = Boolean(checked);
    save();refresh();broadcast();
  }
  function select(room, publicInventory = false) {
    const next = withListing(room,publicInventory ? 'public' : 'private');
    privateSelection = null;
    if (next.id && !publicInventory) {
      next.private = true;
      privateRooms.set(next.id,next);privateSelection=next.id;
    } else if (next.id) {
      const previousPrivate = privateRooms.get(next.id);
      if (previousPrivate) {
        for (const field of roomFields) drafts.delete(draftId(field,previousPrivate));
        privateRooms.delete(next.id);
      }
      const i = state.rooms.findIndex(r => r.id === next.id);
      if (i < 0) state.rooms.push(next); else state.rooms[i] = next;
      state.selected=next.id;
    } else {
      state.selected=null;
    }
    save();syncListingOptions();refresh(true);broadcast();
  }
  function clearPrivate() {
    if (!privateRooms.size) return;
    for (const room of privateRooms.values()) for (const field of roomFields) drafts.delete(draftId(field,room));
    privateRooms.clear();privateSelection=null;
    syncListingOptions();refresh(true);broadcast();
  }

  function el(tag,cls,text) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text != null) node.textContent = text;
    return node;
  }
  function group(title,description,fields) {
    const block = el('fieldset','lc-group');
    block.append(el('legend','',title),el('p','lc-description',description));
    const grid = el('div','lc-fields');
    for (const field of fields) {
      const row = el('div','lc-field'), label = el('label','',labels[field]), input = el('input');
      input.id = 'lc-'+field;input.type = 'text';input.inputMode = 'numeric';input.autocomplete = 'off';
      label.htmlFor = input.id;
      const shell = el('div','lc-amount');
      shell.append(input,el('span','lc-unit','원'));
      const hint = el('span','lc-hint'), error = el('span','lc-error');
      hint.id = input.id+'-hint';error.id=input.id+'-error';
      input.setAttribute('aria-describedby',hint.id+' '+error.id);
      row.append(label,shell,hint,error);
      let check;
      if (utilities.includes(field)) {
        const includeLabel = el('label','lc-included');check=el('input');check.type='checkbox';
        check.setAttribute('aria-label',labels[field]+' 관리비에 포함');
        check.addEventListener('change',()=>setIncluded(field,check.checked));
        includeLabel.append(check,document.createTextNode('관리비에 포함'));row.append(includeLabel);
      }
      input.addEventListener('input',event=>{ if (!event.isComposing) setAmount(field,input.value); });
      input.addEventListener('compositionend',()=>setAmount(field,input.value));
      input.addEventListener('blur',()=>{const parsed=parseAmount(input.value);if(!parsed.error) input.value=parsed.value===null?'':format.format(parsed.value);});
      refs.fields[field]={input,hint,error,check};grid.append(row);
    }
    block.append(grid);return block;
  }

  function metric(parent,key,title) {
    const row=el('div','lc-metric');row.append(el('dt','',title));
    refs.outputs[key]=el('dd');row.append(refs.outputs[key]);parent.append(row);
  }
  function report() {
    const panel=el('section','lc-report');panel.setAttribute('aria-labelledby','lc-summary-title');
    const title=el('h2','','예상 지출');title.id='lc-summary-title';
    refs.mainLabel=el('p','lc-main-label','월 총생활비');
    panel.append(title,refs.mainLabel);
    refs.total=el('p','lc-total');refs.status=el('p','lc-report-note');panel.append(refs.total,refs.status);
    refs.progress=el('p','lc-progress');panel.append(refs.progress);
    const metrics=el('dl','lc-metrics');
    for(const [k,label] of [['housing','월 주거비'],['living','월 기타 생활비'],['annual','연간 반복 지출'],
      ['deposit','보증금'],['initial','초기 필요 현금']])metric(metrics,k,label);
    panel.append(metrics);
    const chart=el('div','lc-chart');refs.chart=chart;
    const ratioLabel=el('label','','월 지출 구성');ratioLabel.htmlFor='lc-mix-meter';
    refs.mix=el('meter','lc-meter');refs.mix.id='lc-mix-meter';refs.mix.min=0;refs.mix.max=100;
    refs.mixText=el('p','lc-chart-note');
    chart.append(ratioLabel,refs.mix,refs.mixText);
    const budgetLabel=el('label','','월 예산 대비 지출');budgetLabel.htmlFor='lc-budget-meter';
    refs.budgetMeter=el('progress','lc-meter');refs.budgetMeter.id='lc-budget-meter';refs.budgetMeter.max=100;
    refs.budgetText=el('p','lc-chart-note');chart.append(budgetLabel,refs.budgetMeter,refs.budgetText);
    panel.append(chart);return panel;
  }

  function listingKey(id, isPublic) { return (isPublic ? 'public:' : 'private:') + id; }

  function syncListingOptions() {
    if(!refs)return;
    const current=selected();
    const activeKey=current.id ? listingKey(current.id,!current.private) : '';
    const groups=window.roomWorkspace?.calculatorListings() ?? [];
    listingOptions.clear();
    refs.listing.replaceChildren(new Option('직접 입력',''));
    for(const {label,entries} of groups){
      const group=el('optgroup');
      group.label=label;
      for(const entry of entries){
        const {room,publicInventory}=entry;
        const key=listingKey(room.id,publicInventory);
        const rent=fromManwon(room.rent);
        group.append(new Option(room.title+(rent===null ? '' : ' · 월세 '+money(rent)),key));
        listingOptions.set(key,entry);
      }
      refs.listing.append(group);
    }
    if(activeKey&&!listingOptions.has(activeKey)){
      refs.listing.append(new Option(current.title+' · 불러온 매물',activeKey));
    }
    refs.listing.value=activeKey;
    refs.findListing.textContent=listingOptions.size ? '매물 더 찾기' : '매물 검색하기';
    refs.compareLink.hidden=!(window.roomWorkspace?.comparisonCount() > 0);
    refs.listingHelp.textContent=listingOptions.size||current.id
      ? '매물을 선택하면 확인된 월세·관리비·보증금을 채워요.'
      : '방을 검색하거나 관심 매물을 저장하면 여기에서 불러올 수 있어요.';
    showListingSummary(current,listingOptions.get(activeKey)?.room);
  }

  function showListingSummary(current, listing) {
    const summary=refs.listingSummary;
    summary.hidden=!current.id;
    summary.replaceChildren();
    if(!current.id)return;
    const header=el('div','lc-listing-title');
    header.append(el('strong','',current.title));
    const region=listing?.observedRegion || listing?.region || listing?.dong;
    const observed=dateLabel(listing?.lastSeenAt);
    const collected=dateLabel(listing?.collectedAt);
    const timing=observed ? '마지막 관측 '+observed : collected ? '자료 날짜 '+collected : null;
    const sourceText=[region,listing?.source,timing].filter(Boolean).join(' · ');
    if(sourceText) header.append(el('p','lc-hint',sourceText));
    const link=safeLink('원본 매물 보기 ↗',listing?.url,'lc-listing-original');
    if(link)header.append(link);
    const costs=el('dl','lc-source-costs');
    for(const field of listingFields){
      const details=el('div');
      const source=current.source[field];
      details.append(el('dt','',labels[field]),el('dd','',source==null ? '미확인' : money(source)));
      costs.append(details);
    }
    summary.append(header,costs);
  }

  function progressLabel(room,missing) {
    const applicable=housingFields.length+livingFields.length-utilities.filter(field=>included(field,room)).length;
    const groups=[
      ['주거비',listingFields],['공과금',utilities],['생활비',livingFields]
    ].flatMap(([name,fields])=>{
      const tasks=missing.filter(field=>fields.includes(field)).map(field=>labels[field]);
      return tasks.length ? name+' · '+tasks.join(', ') : [];
    });
    const remaining=groups.length ? ' · '+groups.join(' / ') : '';
    return '월 지출 '+(applicable-missing.length)+'/'+applicable+'개 확인'+remaining;
  }

  function refresh(force=false) {
    if(!host)return;
    const room=selected(), r=calculate(room);
    refs.fillExamples.setAttribute('aria-disabled',String(!pendingExamples(room).length));
    for(const [field,{input,hint,error,check}] of Object.entries(refs.fields)){
      const raw=drafts.get(draftId(field,room)), amount=value(field,room), covered=utilities.includes(field)&&included(field,room);
      if(force||document.activeElement!==input)input.value=raw??(amount===null?'':format.format(amount));
      input.disabled=covered;
      const invalid=raw!==undefined&&!covered;
      error.textContent=invalid?parseAmount(raw).error:'';
      input.setAttribute('aria-invalid',String(invalid));
      if(check)check.checked=covered;
      let note='';
      if(listingFields.includes(field)&&room.id){
        const source=room.source[field]??null;
        note=Object.hasOwn(room.amounts,field) ? '직접 입력 · 매물 정보 '+(source===null?'미확인':money(source)) : source===null?'매물 정보 미확인':'매물 정보';
      }else if(covered){
        note=room.sourceIncluded[field]&&room.included[field]===undefined?'매물에서 포함 확인':'별도 합산 제외';
      }else if(state.personalExamples[field]&&amount!==null){
        note='예시 금액';
      }else if(field==='firstRent'&&!Object.hasOwn(room.amounts,field))note='월세와 동일';
      hint.textContent=note;hint.hidden=!note;error.hidden=!invalid;
    }
    refs.mainLabel.textContent=r.monthly===null&&r.enteredMonthly!==null?'현재 월 지출 소계':'월 총생활비';
    refs.total.textContent=money(r.monthly??r.enteredMonthly);
    refs.status.textContent=[
      r.missing.length ? '금액이 확인된 항목만 합산했어요.' : '',
      r.exampleCount ? '예시 금액 '+r.exampleCount+'개가 포함된 예상치예요.' : ''
    ].filter(Boolean).join(' ') || '입력한 금액을 기준으로 계산했어요.';
    if(r.enteredMonthly===null)refs.status.textContent='매물을 선택하거나 지출을 입력해 주세요.';
    refs.progress.textContent=progressLabel(room,r.missing);
    refs.jump.textContent=r.enteredMonthly===null ? '계산 결과 보기' : refs.mainLabel.textContent+' '+refs.total.textContent+' · 결과 보기';
    for(const [field,output] of Object.entries(refs.outputs)){
      const amount=field==='deposit' ? value('deposit',room) : r[field];
      output.textContent=amount===null ? '—' : money(amount);
      if(amount===null)output.setAttribute('aria-label','확인 필요');
      else output.removeAttribute('aria-label');
    }
    refs.chart.hidden=r.monthly===null;
    refs.mix.hidden=r.housingShare===null;
    if(r.housingShare!==null)refs.mix.value=r.housingShare;
    refs.mixText.textContent=r.housingShare===null?(r.monthly===0?'월 지출 0원':'월 지출을 입력하면 비중이 표시돼요.'):'주거비 '+r.housingShare+'% · 기타 생활비 '+(100-r.housingShare)+'%';
    refs.budgetMeter.hidden=r.budgetShare===null;
    if(r.budgetShare!==null)refs.budgetMeter.value=Math.min(100,r.budgetShare);
    refs.budgetText.dataset.over=String(r.over>0);
    refs.budgetText.textContent=r.balance===null?'예산과 월 지출을 입력해 주세요.':(r.budgetShare===null?'':r.budgetShare+'% 사용 · ')+(r.balance<0?money(-r.balance)+' 초과':money(r.balance)+' 남음');
    refs.saved.textContent=!storageOK?'저장 공간을 사용할 수 없어 현재 화면에서만 계산해요.':room.private?'개인 생활비 설정만 이 브라우저에 저장해요.':'입력값은 이 브라우저에 저장돼요.';
    clearTimeout(noticeTimer);
    noticeTimer=setTimeout(()=>{refs.live.textContent=refs.mainLabel.textContent+' '+refs.total.textContent+'. '+refs.status.textContent;},450);
  }
  function init(container) {
    if(!container||host===container)return;
    host=container;refs={fields:{},outputs:{}};
    const heading=el('h1','lc-title','자취 생활비 계산기');heading.id='living-cost-title';
    const intro=el('p','lc-intro','매달 쓰는 돈과 입주 때 필요한 현금을 따로 계산해 보세요.');
    const source=el('div','lc-source'), sourceLabel=el('label','','계산할 매물');
    refs.listing=el('select');refs.listing.id='lc-listing';sourceLabel.htmlFor=refs.listing.id;
    refs.listingHelp=el('p','lc-listing-help');refs.listingHelp.id='lc-listing-help';
    refs.listing.setAttribute('aria-describedby',refs.listingHelp.id);
    refs.findListing=el('a','lc-find-listing','매물 검색하기');refs.findListing.href='#search';
    refs.compareLink=el('a','','매물 비교로 이동');refs.compareLink.href='#compare';
    refs.listingSummary=el('section','lc-listing-summary');
    refs.listingSummary.setAttribute('aria-label','선택한 매물 정보');
    refs.listing.addEventListener('change',()=>{
      const entry=listingOptions.get(refs.listing.value);
      select(entry?.room,entry?.publicInventory===true);
    });
    const actions=el('div','lc-source-actions');
    actions.append(refs.findListing,refs.compareLink);
    source.append(sourceLabel,refs.listing,actions,refs.listingHelp);
    refs.jump=el('button','lc-jump','계산 결과 보기');refs.jump.type='button';
    refs.jump.addEventListener('click',()=>{refs.summary.focus();refs.summary.scrollIntoView({block:'start'});});
    const grid=el('div','lc-layout'), form=el('div','lc-form');
    const examples=el('div','lc-examples');
    refs.fillExamples=el('button','lc-example-button','예시 생활비 채우기');
    refs.fillExamples.type='button';
    refs.fillExamples.addEventListener('click',fillExamples);
    const exampleHelp=el('p','lc-description','빈 공과금과 생활비에 예시를 채워요. 월 예산은 직접 정할 수 있어요.');
    exampleHelp.id='lc-example-help';
    refs.fillExamples.setAttribute('aria-describedby',exampleHelp.id);
    examples.append(refs.fillExamples,exampleHelp);
    form.append(examples,group('월 주거비','매물의 월세와 관리비를 확인하거나 직접 수정해 주세요.',['rent','fee']),
      group('공과금 및 통신비','관리비에 포함된 항목을 선택하면 별도로 합산하지 않아요.',utilities),
      group('월 생활비와 예산','지출이 없는 항목은 0을 입력해 주세요.',[...livingFields,'budget']),
      group('초기 입주 비용','보증금과 첫 달 월세는 입주 시점의 필요 현금에 포함해요. 중개보수는 예상 금액을 직접 입력해 주세요.',initialFields));
    refs.summary=report();refs.summary.tabIndex=-1;grid.append(form,refs.summary);
    refs.saved=el('p','lc-saved');refs.live=el('p','sr-only');refs.live.setAttribute('role','status');
    host.replaceChildren(heading,intro,source,refs.listingSummary,refs.jump,grid,refs.saved,refs.live);
    window.addEventListener('room-workspace-change',syncListingOptions);
    syncListingOptions();refresh();
  }
  function open(room,{publicInventory=false}={}) {
    select(room,publicInventory===true);
    if(window.location.hash!=='#calculator')window.location.hash='calculator';
  }
  function estimate(room,{publicInventory,livingAllowance}={}) {
    if (room?.id == null) return null;
    let visibility;
    if (publicInventory !== undefined) visibility = publicInventory ? 'public' : 'private';
    const entry=withListing(room,visibility);
    if (livingAllowance === undefined) return calculate(entry).monthly;
    const rent=value('rent',entry), fee=value('fee',entry);
    return rent===null || fee===null || !valid(livingAllowance) ? null : rent+fee+livingAllowance;
  }
  window.livingCost={init,open,clearPrivate,estimate,
    snapshot:()=>calculate(selected()),parseAmount,setAmount,setIncluded,fillExamples};
})();
