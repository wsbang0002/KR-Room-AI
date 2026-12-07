// Observe one public regional collection at a time. Changing the search stops
// this tab's polling; the server remains responsible for an accepted Actor run.
function createEmptyRegionCollection(feedback) {
  const records = new Map();
  const cooldownMs = 60000;
  const progress = {
    pending:'이 지역의 새 매물을 확인하고 있어요.',
    idle:'진행 중인 지역 수집이 없어요. 잠시 뒤 다시 검색해 주세요.',
    empty:'수집을 마쳤지만 새로 저장된 매물이 없어요.',
    unlocated:'매물을 저장했지만 주소만으로 이 지역에 있는지 확인할 수 없어요.',
    blocked:'수집 한도 또는 운영 설정으로 지금은 이 지역의 매물을 수집할 수 없어요.',
    failed:'이번 수집에서 새 매물을 확보하지 못했어요.',
    unavailable:'이 지역의 수집 상태를 확인할 수 없어요. 잠시 뒤 다시 검색해 주세요.'
  };
  let watching = null;

  function clear() {
    const keepNotice = watching?.refreshingUnlocated;
    watching?.controller.abort();
    watching = null;
    if (keepNotice) return;
    feedback.hidden = true;
    feedback.textContent = '';
  }

  function show(text) {
    feedback.hidden = false;
    feedback.textContent = text;
  }

  async function read(path, init) {
    const res = await fetch(path, {credentials:'omit', redirect:'error', cache:'no-store', ...init});
    if (!res.ok) {
      if ([401,403,429].includes(res.status)) return {state:'blocked'};
      throw new Error('수집 응답 미확인');
    }
    const data = await res.json();
    if (data?.state === 'saved') {
      return Number.isSafeInteger(data.persistedCount) && data.persistedCount > 0
        ? {state:'saved',persistedCount:data.persistedCount} : {state:'unavailable'};
    }
    if (data?.state === 'existing') return {state:'existing'};
    if (data?.state === 'pending' && data.retry === 'ensure') return {state:'pending',retry:'ensure'};
    return {state:Object.hasOwn(progress, data?.state) ? data.state : 'unavailable'};
  }

  function remember(record, result) {
    if (result.state === 'idle' || result.state === 'pending' || result.state === 'empty') {
      record.refreshed = false;
    } else if (record.latest && (result.state === 'unlocated' || record.latest.state === 'unlocated') &&
        result.state !== record.latest.state) {
      record.refreshed = false;
    } else if (result.state === 'saved' && record.latest?.state === 'saved' &&
        record.latest.persistedCount !== result.persistedCount) {
      record.refreshed = false;
    }
    record.latest = result;
    record.nextCheck = Date.now() + cooldownMs;
  }

  async function checkStatus(view, record) {
    const {signal} = view.controller;
    const next = await read('/api/collect-status?region=' + encodeURIComponent(view.location), {signal})
      .catch(() => ({state:'unavailable'}));
    if (!signal.aborted) remember(record, next);
  }

  async function ensure(view, record) {
    if (!record.ensuring) {
      // An accepted POST may outlive the tab's view. Reuse its receipt when returning.
      record.ensuring = read('/api/collect', {
        method:'POST', headers:{'Content-Type':'application/json'},
        body:JSON.stringify({action:'ensure-region',location:view.location}), signal:AbortSignal.timeout(12000)
      }).catch(() => ({state:'uncertain'})).then(result => remember(record,result))
        .finally(() => { record.ensuring = null; });
    }
    await record.ensuring;
    // A timeout or unreadable response gives no evidence that the Actor failed to start.
    if (!view.controller.signal.aborted && record.latest.state === 'uncertain') await checkStatus(view, record);
  }

  function pause(signal, delay) {
    return new Promise(resolve => {
      const timer = setTimeout(done, delay);
      function done() {
        clearTimeout(timer);
        signal.removeEventListener('abort',done);
        resolve();
      }
      signal.addEventListener('abort',done,{once:true});
      if (signal.aborted) done();
    });
  }

  async function follow(view, record, retry) {
    const {location,controller} = view;
    const {signal} = controller;
    const timeout = setTimeout(() => {
      controller.abort();
      if (watching === view) show(location + ' 수집 결과를 아직 확인하지 못했어요. 잠시 뒤 다시 검색해 주세요.');
    }, 210000);
    try {
      if (!record.latest || record.ensuring) await ensure(view, record);
      else if (retry || record.latest.state === 'uncertain') {
        await checkStatus(view, record);
        // Only a later explicit search and an authoritative empty/idle receipt
        // can start a fresh attempt. A failed status read keeps the old lock intact.
        if (!signal.aborted && retry && record.latest.state === 'idle') await ensure(view, record);
      }
      while (!signal.aborted && record.latest.state === 'pending') {
        show(location + ' · ' + progress.pending);
        const retryEnsure = record.latest.retry === 'ensure';
        if (retryEnsure && !view.explicit) return;
        await pause(signal, retryEnsure ? 8000 : 4000);
        if (signal.aborted) return;
        if (retryEnsure) await ensure(view, record);
        else await checkStatus(view, record);
      }
      if (signal.aborted) return;
      const result = record.latest;
      if (result.state === 'saved') {
        show(location + ' 매물 ' + result.persistedCount + '건의 저장을 확인했어요.');
      } else if (result.state === 'existing') {
        show(location + '에서 조회할 수 있는 매물을 확인했어요.');
      } else {
        show(location + ' · ' + progress[result.state]);
        if (result.state !== 'unlocated') return;
      }
      if (!record.refreshed) {
        record.refreshed = true;
        // The read-only refresh clears the prior search as it starts. Keep this
        // notice even if other filters exclude all the unlocated candidates.
        view.refreshingUnlocated = result.state === 'unlocated';
        const refreshed = view.refresh(location);
        view.refreshingUnlocated = false;
        await refreshed;
      }
    } catch {
      if (!signal.aborted) show(location + ' · ' + progress.unavailable);
    } finally {
      clearTimeout(timeout);
      if (watching === view) watching = null;
    }
  }

  function consider(data, refresh, {explicit=true}={}) {
    const coverage = data?.coverage;
    const conditions = data?.conditions;
    if (data?.mode !== 'real' || coverage?.state !== 'empty' || coverage.count !== 0 ||
        coverage.unlocatedCount !== 0 || coverage.stale || !conditions?.location ||
        conditions.region?.status !== 'resolved' || conditions.region.isDefault ||
        coverage.location !== conditions.location) {
      clear();
      return;
    }
    const location = conditions.location;
    if (!location.includes(' ')) {
      clear();
      show('새 매물을 찾으려면 시·군·구나 동네를 선택해 주세요.');
      return;
    }
    if (watching?.location === location) {
      if (records.get(location)?.refreshed) return;
      watching.refresh = refresh;
      return watching.task;
    }
    clear();
    const record = records.get(location) || {latest:null,refreshed:false,ensuring:null};
    if (!record.latest && !record.ensuring && !explicit) return;
    const retry = explicit && record.lastSearch !== data && record.latest &&
      record.latest.state !== 'pending' && Date.now() >= record.nextCheck;
    if (explicit) record.lastSearch = data;
    records.set(location, record);
    const view = {location,refresh,explicit,controller:new AbortController()};
    watching = view;
    if (!record.latest || retry) show(location + ' · 수집 가능 여부를 확인하고 있어요.');
    view.task = follow(view, record, retry);
    return view.task;
  }

  return {consider,clear};
}
