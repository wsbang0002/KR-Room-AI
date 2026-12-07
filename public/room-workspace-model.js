/* Browser-local selections. Route summaries and listing coordinates stay in memory. */
(() => {
  'use strict';
  const storageKey = 'knuroom:room-workspace:v1';
  const routeLifetime = 23 * 60 * 60 * 1000;
  const text = (value, limit = 150) => typeof value === 'string' ? value.trim().slice(0, limit) : '';
  const value = n => Number.isFinite(n) && n >= 0 ? n : null;
  const idOf = room => room?.id == null ? '' : text(String(room.id), 240);
  const iso = input => Number.isFinite(Date.parse(input)) ? new Date(input).toISOString() : null;
  function sourceLink(input) {
    try {
      const u = new URL(input);
      if (u.protocol === 'https:' && ['dabangapp.com','www.dabangapp.com'].includes(u.host) &&
          !u.username && !u.password && /^\/room\/[^/]+\/?$/.test(u.pathname)) return u.origin + u.pathname;
    } catch { /* An unverified link is omitted. */ }
    return null;
  }
  function regionLabel(room) {
    const place = Object.hasOwn(room,'observedRegion') ? text(room.observedRegion) : text(room.region);
    const dong = text(room.dong);
    return [place,dong && !place.endsWith(dong) ? dong : ''].filter(Boolean).join(' ');
  }
  function basic(room) {
    const total = [room.rent, room.fee, room.total].every(n => value(n) !== null) ? room.total : null;
    return {id:idOf(room),title:text(room.title) || '제목 미확인 매물',deposit:value(room.deposit),
      rent:value(room.rent),fee:value(room.fee),total,url:sourceLink(room.url),
      collectedAt:iso(room.lastSeenAt) || iso(room.collectedAt)};
  }
  function prices(room) { return {rent:value(room.rent),fee:value(room.fee),deposit:value(room.deposit)}; }
  function create(getStorage, now = Date.now, elapsed = now) {
    const entries = new Map(), publicSnapshots = new Map(), favorites = new Map(), comparison = new Map();
    const routes = {walking:new Map(), car:new Map()};
    let observed = new Set(), storageIssue = '';
    function load() {
      let raw;
      try { raw = getStorage().getItem(storageKey); }
      catch { storageIssue = '브라우저 저장소에 접근할 수 없어 이 화면에서만 보관해요.'; return; }
      if (!raw) return;
      try {
        const saved = JSON.parse(raw);
        if (saved?.version !== 1 || !Array.isArray(saved.rooms) || !Array.isArray(saved.favorites) ||
            !Array.isArray(saved.comparison)) throw new Error('schema');
        for (const item of saved.rooms) {
          if (!item || typeof item.room?.id !== 'string' || !idOf(item.room)) throw new Error('room');
          const room = basic(item.room);
          const entry = {room,publicInventory:true,seenAt:iso(item.seenAt)};
          entries.set(room.id,entry);
          publicSnapshots.set(room.id,entry);
        }
        for (const fav of saved.favorites) {
          if (!entries.has(fav?.id) || !iso(fav.savedAt) || !fav.prices) throw new Error('favorite');
          favorites.set(fav.id, {savedAt:iso(fav.savedAt),prices:prices(fav.prices),publicInventory:true});
        }
        const ids = Array.from(new Set(saved.comparison.filter(id => entries.has(id)))).slice(0,4);
        for (const id of ids) comparison.set(id,true);
      } catch {
        entries.clear(); publicSnapshots.clear(); favorites.clear(); comparison.clear();
        storageIssue = '저장 기록을 읽을 수 없어요. 이 화면에서 매물을 다시 담을 수 있어요.';
      }
    }
    function save() {
      const savedFavorites = Array.from(favorites)
        .filter(([,favorite]) => favorite.publicInventory)
        .map(([id,{savedAt,prices}]) => ({id,savedAt,prices}));
      const savedComparison = Array.from(comparison).filter(([,publicInventory]) => publicInventory).map(([id]) => id);
      const ids = new Set([...savedFavorites.map(favorite => favorite.id), ...savedComparison]);
      const rooms = Array.from(ids,id => {
        const {room,seenAt} = publicSnapshots.get(id);
        return {room,seenAt};
      });
      try {
        getStorage().setItem(storageKey, JSON.stringify({version:1,rooms,
          favorites:savedFavorites,comparison:savedComparison}));
        storageIssue = '';
      } catch { storageIssue = '브라우저에 저장하지 못했어요. 현재 화면에서는 계속 사용할 수 있어요.'; }
    }
    function observe(data, publicInventory = false) {
      const next = new Set();
      let shouldSave = false;
      const seenAt = new Date(now()).toISOString();
      const isPublic = publicInventory === true;
      for (const room of [...(data?.results || []),...(data?.unverified || [])]) {
        const id = idOf(room);
        if (!id) continue;
        next.add(id);
        const {walkingRoute,carRoute,...details} = room;
        const snapshot = basic(room);
        const previous = entries.get(id);
        if (previous && (previous.room.lat !== room.lat || previous.room.lng !== room.lng ||
          previous.publicInventory !== isPublic)) for (const cache of Object.values(routes)) cache.delete(id);
        const searchMode=data.conditions?.maxCommuteMinutes!=null&&carRoute?.status==='success'
          && ['car','transit'].includes(data.conditions.transportMode) ? data.conditions.transportMode : null;
        entries.set(id,{room:{...details,...snapshot},seenAt,publicInventory:isPublic,searchMode});
        // A private response can update the current view while the public snapshot keeps its provenance.
        if (isPublic) {
          publicSnapshots.set(id,{room:snapshot,seenAt,publicInventory:true});
          if (favorites.get(id)?.publicInventory || comparison.get(id)) shouldSave = true;
        }
        const place=data.routeDisplayPlace||data.conditions?.destinationPlace;
        if (place && walkingRoute?.status==='success') recordRoute(room,place,walkingRoute);
        if (place && carRoute?.status==='success') recordRoute(room,place,carRoute,'car');
      }
      observed = next;
      for (const id of entries.keys()) if (!next.has(id) && !favorites.has(id) && !comparison.has(id)) {
        entries.delete(id); publicSnapshots.delete(id);
        for (const cache of Object.values(routes)) cache.delete(id);
      }
      if (shouldSave) save();
    }
    function recordRoute(room, place, route, mode = 'walking') {
      const id = idOf(room);
      if (!id || !entries.has(id) || !Object.hasOwn(routes,mode)) return false;
      const cache = routes[mode];
      cache.delete(id);
      const time = Date.parse(route?.calculatedAt);
      const serverTime = route?.serverTime == null ? now() : Date.parse(route.serverTime);
      const age = serverTime - time;
      const provider = route?.provider;
      const knownDistance=value(route?.distanceMeters);
      const savedTime=mode==='walking'&&route?.cacheHit===true&&route.timeOnly===true&&route.validation==='verified';
      if (!place?.verified || !place.id || route?.status !== 'success' || provider!=='tmap' ||
        route.mode !== mode || route.listingId !== id || route.destinationId !== place.id ||
        value(route.durationMinutes) === null || (knownDistance===null&&!savedTime) ||
        !(age >= 0 && age < routeLifetime)) return false;
      cache.set(id,{id:place.id,name:text(place.name) || '선택한 목적지',minutes:route.durationMinutes,
        distance:knownDistance,approximate:route.originApproximate!==false,expires:elapsed()+routeLifetime-age});
      return true;
    }
    function routeFor(id, mode = 'walking') {
      const cache = routes[mode];
      const route = cache.get(id);
      if (route?.expires > elapsed()) return route;
      cache.delete(id);
      return null;
    }
    function addFavorite(id) {
      const entry = entries.get(id);
      if (!entry || favorites.has(id)) return false;
      favorites.set(id,{savedAt:new Date(now()).toISOString(),prices:prices(entry.room),publicInventory:entry.publicInventory});
      save(); return true;
    }
    function addCompare(id) {
      const entry = entries.get(id);
      if (!entry) return 'unknown';
      if (comparison.has(id)) return 'duplicate';
      if (comparison.size >= 4) return 'full';
      comparison.set(id,entry.publicInventory); save(); return 'added';
    }
    function changedPrices(id) {
      const fav = favorites.get(id), room = entries.get(id)?.room;
      if (!room || !fav) return [];
      return Object.keys(fav.prices).filter(k => fav.prices[k] !== room[k]);
    }
    function clearPrivate() {
      for (const [id,favorite] of favorites) if (!favorite.publicInventory) favorites.delete(id);
      for (const [id,publicInventory] of comparison) if (!publicInventory) comparison.delete(id);
      for (const [id,entry] of entries) if (!entry.publicInventory) {
        const snapshot = publicSnapshots.get(id);
        if (snapshot && (favorites.has(id) || comparison.has(id))) entries.set(id,snapshot);
        else { entries.delete(id); publicSnapshots.delete(id); }
        observed.delete(id);
      }
      for (const cache of Object.values(routes)) cache.clear();
    }
    load();
    function expiresIn() {
      const times=[];
      for (const [mode,cache] of Object.entries(routes)) for (const id of cache.keys()) {
        const route=routeFor(id,mode);
        if(route)times.push(route.expires-elapsed());
      }
      return times.length?Math.min(...times):null;
    }
    return {expiresIn,entry:id=>entries.get(id),searchResults:()=>Array.from(observed),
      favorite:id=>favorites.get(id), favorites:()=>Array.from(favorites.keys()),
      comparison:()=>Array.from(comparison.keys()),observed:id=>observed.has(id),issue:()=>storageIssue,addFavorite,addCompare,
      removeFavorite(id){ if(favorites.delete(id)) save(); },
      removeCompare(id){ if(comparison.delete(id)) save(); },
      resetCompare(){comparison.clear();save();},changedPrices,observe,recordRoute,routeFor,clearPrivate};
  }
  const amount = n => n.toLocaleString('ko-KR',{maximumFractionDigits:4})+'만 원';
  const annualCost = monthly => value(monthly) === null ? null : monthly * 12;

  function commuteTradeoff(baseline, alternative, schoolDays) {
    const monthly = value(baseline.monthly) === null || value(alternative.monthly) === null
      ? null : alternative.monthly - baseline.monthly;
    const first = baseline.route;
    const second = alternative.route;
    const minutes = first?.id && first.id === second?.id &&
      value(first.minutes) !== null && value(second.minutes) !== null
      ? first.minutes - second.minutes : null;
    const validDays = Number.isInteger(schoolDays) && schoolDays >= 0 && schoolDays <= 366;
    return {
      monthly,
      annual: monthly === null ? null : monthly * 12,
      minutes,
      annualMinutes: minutes === null || !validDays ? null : minutes * 2 * schoolDays
    };
  }

  function comparisonRows(store,ids,estimate,destinationId) {
    const rooms = ids.map(id=>store.entry(id).room);
    const routesFor = mode => ids.map(id=>{
      const route=store.routeFor(id,mode);
      return !destinationId || route?.id===destinationId ? route : null;
    });
    const walking=routesFor('walking'), car=routesFor('car');
    const monthlyCosts = rooms.map(room=>value(estimate?.(room)));
    const routeRows = (routes, name) => {
      const sameDestination = new Set(routes.filter(Boolean).map(route=>route.id)).size <= 1;
      const cell = (value,i) => value+' · '+routes[i].name+(routes[i].approximate?' · 대략적 매물 위치':'');
      const award=sameDestination?'최단':'';
      return [[name+' 통학시간',(_,i)=>routes[i]?.minutes,(n,i)=>cell(n+'분',i),award],
        [name+' 통학거리',(_,i)=>routes[i]?.distance,(n,i)=>cell(n.toLocaleString('ko-KR')+'m',i),award]];
    };
    const specs = [
      ['월 총비용',r=>r.total,amount,'최저'],['보증금',r=>r.deposit,amount,'최저'],
      ['월세',r=>r.rent,amount,'최저'],['관리비',r=>r.fee,amount,'최저'],
      ['연간 주거비',r=>r.total === null ? null : r.total*12,amount,'최저'],
      ['예상 월 총생활비',(_,i)=>monthlyCosts[i],n=>amount(n/10000),'최저'],
      ['연간 예상 생활비',(_,i)=>annualCost(monthlyCosts[i]),n=>amount(n/10000),'최저'],
      ...routeRows(walking,'도보'),...routeRows(car,'자동차'),
      ['전용면적',r=>r.areaM2 > 0 ? value(r.areaM2) : null,n=>n.toLocaleString('ko-KR')+'㎡','최대'],
      ['층수',r=>r.floor == null ? null : String(r.floor)],
      ['방 유형',r=>text(r.roomType) || null],
      ['옵션',r=>Array.isArray(r.options) ? [...new Set(r.options.map(s=>text(s)).filter(Boolean))].sort().join(', ') || null : null],
      ['매물 위치',r=>regionLabel(r) || null],
      ['정보 출처',r=>sourceLink(r.url),()=> '다방 원본 보기']
    ];
    return specs.map(([label,get,format,award])=>{
      const values = rooms.map((r,i)=>get(r,i) ?? null);
      const numeric = values.filter(n=>value(n)!==null);
      const winner = !award || numeric.length < 2 ? null : (award === '최대' ? Math.max : Math.min)(...numeric);
      const tied = winner !== null && numeric.filter(n=>n===winner).length > 1;
      const cells = values.map((raw,i)=>({raw,label:raw===null?'확인 필요':format?format(raw,i):String(raw),
        badge:winner!==null && raw===winner?(tied?'공동 ':'')+award:'',url:label==='정보 출처'?raw:null}));
      const different = new Set(cells.map(cell=>JSON.stringify([cell.raw,cell.label]))).size > 1;
      return {label,cells,different};
    });
  }
  globalThis.roomWorkspaceModel = {create,comparisonRows,commuteTradeoff,annualCost,storageKey,amount,regionLabel};
})();
