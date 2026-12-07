const byId = id => document.getElementById(id);
const form = byId('searchForm');
const input = byId('query');
const conversation = byId('conversation');
const choices = byId('regionChoices');
const resultStatus = byId('status');
const reset = byId('resetSearch');
const initialPlaceholder = input.placeholder;
const initialSubmitLabel = byId('submitLabel').textContent;
const number = new Intl.NumberFormat('ko-KR');
const roomTypes = {ONE_ROOM:'원룸', TWO_ROOM:'투룸', THREE_ROOM:'쓰리룸', FOUR_ROOM:'포룸', OFFICETEL:'오피스텔', APT:'아파트'};
const modes = {walk:'도보', transit:'대중교통', car:'자동차'};
const signInPrompt = '오른쪽 위의 로그인 버튼을 눌러 조건에 맞는 매물을 확인하세요.';

let confirmed = null;
let pending = null;
let pendingBase = null;
let currentQuestion = null;
let undoState = null;
let undoTimer;
let queryBeforeClarification = '';
let selectedPlace = null;
let revision = 0;
let active = null;
let placeLookup = null;
let cardLifetime = new AbortController();
let inventoryPublic = null;
let signedIn = false;
let canCollect = false;
let waitingSearch = null;
let walkingEnabled = null;
let listingRoutes = {};
let routeAccess = null;
let publicSavedListings = false;
let liveCollection = false;
let lastSearch = null;
let lastResults = null;
const listingView = createListingView({
  controls:byId('listingControls'), sort:byId('listingSort'), amenities:byId('listingAmenities'),
  summary:byId('listingViewStatus'), cards:byId('cards'), unknownCards:byId('unknownCards'), unknownTitle:byId('unknownTitle')
});
const mapPicker = setupWonjuMap(byId('wonjuMap'), {onApply:applyMapLocation});
const emptyCollection = createEmptyRegionCollection(byId('emptyCollectionFeedback'));
const collection = regionCollection(request, refreshCollectionResults, () => login.expire());

function updateCollection() {
  collection.update({signedIn, canCollect, enabled:liveCollection, busy:Boolean(active),
    query:lastSearch?.query, conditions:pending ? null : lastSearch?.conditions});
}
function canUseRoutes() {
  return signedIn || (!publicSavedListings && inventoryPublic === true);
}

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

function button(text, className, click) {
  const node = element('button', className, text);
  node.type = 'button';
  node.addEventListener('click', click);
  return node;
}

async function request(path, body, signal) {
  const options = {signal, credentials:signedIn ? 'same-origin' : 'omit', redirect:'error', cache:'no-store'};
  if (body !== undefined) Object.assign(options, {
    method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(body)
  });
  const response = await fetch(path, options);
  const data = await response.json();
  if (!response.ok) {
    const error = new Error(data.error || '요청을 완료하지 못했어요. 잠시 뒤 다시 시도해 주세요.');
    error.status = response.status;
    error.data = data;
    throw error;
  }
  return data;
}

function clearCards(resetPreferences=false) {
  cardLifetime.abort();
  cardLifetime = new AbortController();
  listingView.clear(resetPreferences);
}

function canSearch() {
  return signedIn || publicSavedListings || inventoryPublic === true;
}

function showIdleStatus() {
  byId('results').dataset.state = canSearch() ? 'ready' : inventoryPublic === false ? 'private' : 'error';
  resultStatus.textContent = canSearch() ? '검색 조건을 입력하면 매물을 확인할 수 있어요.' :
    inventoryPublic === false ? signInPrompt : '지금은 매물 공개 상태를 확인할 수 없어요.';
}

async function readPublicationState() {
  try {
    const data = await request('/api/status');
    publicSavedListings = data.publicSavedListings === true;
    liveCollection = data.liveCollectionEnabled === true && Number(data.apifyMaxCostUsd) > 0 && Number(data.apifyMaxCostUsd) <= .51 && data.apifyMaxResults === 20;
    inventoryPublic = typeof data.privateData === 'boolean' ? !data.privateData : null;
    walkingEnabled = data.walking?.enabled === true && data.walking?.keyConfigured === true;
    listingRoutes = data.listingRoutes || {};
    syncRouteAccess();
    updateCollection();
  } catch {
    inventoryPublic = null;
    liveCollection = false;
    walkingEnabled = false;
    listingRoutes = {};
    syncRouteAccess();
    updateCollection();
  }
}

function syncRouteAccess() {
  if (!walkingEnabled || (publicSavedListings && !signedIn)) {
    routeAccess?.abort();
    routeAccess = null;
    byId('publicRoute').hidden = true;
    byId('routeFeedback').textContent = '';
  } else if (!routeAccess) {
    routeAccess = new AbortController();
    setupPublicRoute(routeAccess.signal);
  }
}

async function setupPublicRoute(signal) {
  const section = byId('publicRoute');
  const origin = byId('routeOrigin'), destination = byId('routeDestination');
  const submit = byId('routeSubmit'), feedback = byId('routeFeedback');
  const selectOption = (value, label) => new Option(label, value);
  const placeOption = place => selectOption(place.id, [place.name, place.address].filter(Boolean).join(' · '));
  section.hidden = false;
  origin.disabled = true;
  destination.disabled = true;
  submit.disabled = true;
  let locations;
  try {
    locations = await request('/api/routes/walking?places=public', undefined, signal);
    if (signal.aborted) return;
    if (!locations.origins?.length || !locations.destinations?.length) throw Error();
  } catch {
    if (signal.aborted) return;
    feedback.textContent = '공개 출발지와 목적지 목록을 불러오지 못했어요.';
    return;
  }
  origin.replaceChildren(selectOption('', '출발지 선택'), ...locations.origins.map(placeOption));
  destination.replaceChildren(selectOption('', '먼저 출발지를 선택하세요'));
  origin.disabled = false;
  function pickOrigin() {
    const from = locations.origins.find(place => place.id === origin.value);
    const places = locations.destinations.filter(place => from?.destinationIds?.includes(place.id));
    destination.replaceChildren(selectOption('', '도착지 선택'), ...places.map(placeOption));
    destination.disabled = !places.length;
    submit.disabled = true;
    feedback.textContent = '';
  }
  origin.addEventListener('change', pickOrigin, {signal});
  destination.addEventListener('change', () => { submit.disabled = !destination.value; feedback.textContent = ''; }, {signal});
  byId('publicRouteForm').addEventListener('submit', async event => {
    event.preventDefault();
    if (submit.disabled || (publicSavedListings && !signedIn) || !origin.value || !destination.value) return;
    const from = origin.selectedOptions[0], to = destination.selectedOptions[0];
    submit.disabled = true;
    origin.disabled = true;
    destination.disabled = true;
    feedback.textContent = 'TMAP에서 보행 경로를 확인하고 있어요.';
    try {
      const route = await request('/api/routes/walking', {publicOriginId:from.value, destinationId:to.value}, signal);
      if (signal.aborted) return;
      if (measuredRoute(route)) {
        const updated = dateLabel(route.calculatedAt, true);
        feedback.textContent = `${from.text.split(' · ')[0]} → ${to.text.split(' · ')[0]} · 도보 예상 ${route.durationMinutes}분 · ${number.format(route.distanceMeters)}m · TMAP · ${updated ? updated + ' 계산 (한국시간)' : '계산 시각 미확인'}${route.cacheHit ? ' · 저장된 경로' : ''}`;
      } else {
        feedback.textContent = walkingIssue(route.reason);
      }
    } catch (error) {
      if (signal.aborted) return;
      if (error.status === 401 && signedIn) { login.expire(); return; }
      feedback.textContent = '도보 시간 미확인. ' + error.message;
    } finally {
      if (!signal.aborted) { origin.disabled = false; destination.disabled = false; submit.disabled = false; }
    }
  }, {signal});
}

const login = startSearchLogin((value, reason, collectionAllowed) => {
  const signedInChanged = value !== signedIn;
  signedIn = value;
  canCollect = collectionAllowed;
  if (!signedInChanged) { updateCollection(); return; }
  syncRouteAccess();
  dismissUndo();
  if (!value) clearSearch();
  else if (lastResults) {
    clearCards();
    paintListingCards(lastResults);
  }
  updateCollection();
  if (value && waitingSearch && !active) {
    const {query, destinationId, lookupQuery} = waitingSearch;
    waitingSearch = null;
    if (lookupQuery && pending) destinationPicker(pending.conditions, query, revision, lookupQuery);
    else if (confirmed && !pending) {
      const turn = startRequest();
      loadListings(query, turn, confirmed, destinationId).catch(error => handleFailure(error, turn)).finally(() => finishRequest(turn));
    }
  } else if (!active && !lastResults) showIdleStatus();
}, message => { conversation.textContent = message; });
const initialStatus = Promise.all([readPublicationState(), login.initial]).then(() => {
  if (!confirmed && !pending && !active) showIdleStatus();
});

function showBusy(busy) {
  form.setAttribute('aria-busy', String(busy));
  byId('submit').disabled = busy;
  byId('submitLabel').textContent = busy ? '확인 중' : initialSubmitLabel;
}

function mobilityNote(conditions) {
  if (publicSavedListings && !signedIn && conditions?.maxCommuteMinutes != null) return '로그인하면 매물에서 목적지까지의 이동시간을 확인할 수 있어요.';
  return searchInfo.mobility(conditions, walkingEnabled);
}

function money(value) {
  return Number.isFinite(value) ? number.format(value) + '만 원' : '미확인';
}

function currentConditions() {
  return currentQuestion?.conditions || confirmed;
}

function showConditions(conditions) {
  mapPicker.setLocation(conditions?.location || null);
  const container = byId('conditions');
  const chips = searchConditionChips(conditions || {});
  // Repainting the same criteria after the inventory response must retain keyboard focus.
  const signature = JSON.stringify(chips);
  if (signature === container.dataset.signature) return;
  container.dataset.signature = signature;
  container.replaceChildren(...chips.map(chip => {
    const node = button(chip.label, 'condition-chip', () => removeCondition(chip));
    node.setAttribute('aria-label', chip.label + ' 조건 삭제');
    const cross = element('span', 'chip-remove', '×');
    cross.setAttribute('aria-hidden', 'true');
    node.append(cross);
    return node;
  }));
}

function dismissUndo() {
  clearTimeout(undoTimer);
  undoState = null;
  byId('conditionUndo').hidden = true;
}

function removeCondition(chip) {
  const conditions = currentConditions();
  if (!conditions) return;
  const next = withoutSearchCondition(conditions, chip.field, chip.value);
  undoState = {
    confirmed, pendingBase, currentQuestion, selectedPlace, queryBeforeClarification,
    lastSearch, lastResults, waitingSearch, text:conversation.textContent,
    note:byId('interpretationNote').textContent, placeholder:input.placeholder,
    status:resultStatus.textContent, resultsState:byId('results').dataset.state, label:chip.label
  };
  clearTimeout(undoTimer);
  undoTimer = setTimeout(() => {
    if (!byId('conditionUndo').contains(document.activeElement)) dismissUndo();
  }, 15000);
  byId('undoMessage').textContent = chip.label + ' 조건을 지웠어요.';
  byId('conditionUndo').hidden = false;
  if (chip.field === 'destination') selectedPlace = null;
  const previousQuestion = currentQuestion;
  const turn = startRequest();
  confirmed = next;
  currentQuestion = pending = pendingBase = waitingSearch = null;
  queryBeforeClarification = '';
  byId('interpretationNote').textContent = '';
  choices.replaceChildren();
  showConditions(next);
  byId('undoCondition').focus({preventScroll:true});
  if (!next.location) {
    const regionQuestion = previousQuestion?.kind === 'region' ? previousQuestion : null;
    const query = regionQuestion?.pending.query || '지역 선택';
    const question = {...(regionQuestion || {
      state:'clarify',kind:'region',candidates:[],question:'어느 지역에서 찾을까요? 동네를 입력하거나 지도에서 선택해 주세요.'
    }),conditions:next,pending:{...regionQuestion?.pending,query,conditions:next}};
    displayQuestion(question, next, query, turn, false);
    finishRequest(turn);
    return;
  }
  conversation.textContent = '남은 조건으로 검색했어요.';
  loadListings(next.location, turn, next, selectedPlace?.id).catch(error => handleFailure(error,turn)).finally(() => finishRequest(turn));
}

function undoCondition() {
  if (!undoState) return;
  const saved = undoState;
  dismissUndo();
  const turn = startRequest();
  confirmed = saved.confirmed;
  selectedPlace = saved.selectedPlace;
  waitingSearch = saved.waitingSearch;
  currentQuestion = saved.currentQuestion;
  pending = currentQuestion?.pending || null;
  pendingBase = saved.pendingBase;
  queryBeforeClarification = saved.queryBeforeClarification;
  lastSearch = saved.lastSearch;
  lastResults = saved.lastResults;
  choices.replaceChildren();
  showConditions(currentConditions());
  byId('interpretationNote').textContent = saved.note;
  input.placeholder = saved.placeholder;
  conversation.textContent = saved.text;
  const restoreInFlight = !currentQuestion && !lastResults && confirmed?.location && !waitingSearch;
  if (saved.currentQuestion) displayQuestion(saved.currentQuestion, pendingBase, queryBeforeClarification, turn, false);
  else if (lastResults) {
    byId('results').dataset.state = saved.resultsState;
    resultStatus.textContent = saved.status;
    paintListingCards(lastResults);
    if (liveCollection && publicSavedListings) void emptyCollection.consider(lastResults, refreshStoredResults, {explicit:false});
  } else if (restoreInFlight) {
    loadListings(confirmed.location, turn, confirmed, selectedPlace?.id).catch(error => handleFailure(error,turn)).finally(() => finishRequest(turn));
  }
  if (!restoreInFlight) finishRequest(turn);
  const restored = Array.from(byId('conditions').children).find(node => node.getAttribute('aria-label') === saved.label + ' 조건 삭제');
  (restored || input).focus({preventScroll:true});
}
byId('undoCondition').addEventListener('click', undoCondition);

function applyMapLocation(location) {
  return submitTurn(input.value.trim(), location);
}

function displayQuestion(data, base, query, turn, focus=true) {
  currentQuestion = data;
  pending = data.pending;
  pendingBase = base;
  queryBeforeClarification = query;
  lastResults = lastSearch = waitingSearch = null;
  clearCards();
  byId('results').dataset.state = 'ready';
  resultStatus.textContent = data.kind === 'destination' ? '목적지를 선택하면 검색을 이어가요.' : '지역을 선택하면 검색을 이어가요.';
  showConditions(currentConditions());
  offerClarification(data);
  if (data.kind === 'destination' && data.lookupQuery && !data.candidates?.length) {
    if (canUseRoutes()) destinationPicker(data.pending.conditions, query, turn, data.lookupQuery);
    else waitingSearch = {query, lookupQuery:data.lookupQuery};
  }
  if (focus) input.focus({preventScroll:true});
}

function offerClarification(response) {
  conversation.textContent = response.question;
  choices.replaceChildren();
  const candidates = response.candidates || [];
  // A confirmed city can span several districts. Highlight candidates within the
  // confirmed jurisdiction, while requiring the visitor to choose the actual 동.
  const area = (pendingBase?.location || '').split(' ');
  if (/[읍면동가]$/.test(area.at(-1))) area.pop();
  const option = address => {
    if (response.kind === 'destination') {
      const place = response.places?.find(item => item.name === address);
      return button([address,place?.address].filter(Boolean).join(' · '), 'choice-button', () => submitTurn(address));
    }
    const sameArea = area.length >= 2 && address.startsWith(area.join(' ') + ' ');
    const label = sameArea ? address + ' · 현재 검색 지역' : address;
    return button(label, 'choice-button', () => submitTurn(address));
  };
  const visible = 4;
  choices.append(...candidates.slice(0, visible).map(option));
  if (candidates.length > visible) {
    const more = button('다른 지역 보기', 'choice-button more-choices', () => {
      more.replaceWith(...candidates.slice(visible).map(option));
    });
    choices.append(more);
  }
  input.placeholder = response.kind === 'destination' ? '예: 강원대학교 원주캠퍼스' : '예: 원주시요';
}

function safeLink(label, href, className) {
  try {
    const url = new URL(href);
    if (url.protocol !== 'https:') return null;
    const link = element('a', className, label);
    link.href = url.href;
    link.rel = 'noopener noreferrer';
    link.target = '_blank';
    return link;
  } catch { return null; }
}

function validPoint(point) {
  return Number.isFinite(point?.lat) && point.lat >= 32 && point.lat <= 39 &&
    Number.isFinite(point?.lng) && point.lng >= 124 && point.lng <= 132;
}

function mapFigure(point, caption) {
  const figure = element('figure');
  const frame = element('iframe');
  const {lat,lng} = point;
  const params = new URLSearchParams({bbox:[lng-.012, lat-.009, lng+.012, lat+.009].join(','), layer:'mapnik', marker:[lat,lng].join(',')});
  frame.title = caption;
  frame.loading = 'lazy';
  frame.referrerPolicy = 'no-referrer';
  frame.src = 'https://www.openstreetmap.org/export/embed.html?' + params;
  const label = element('figcaption', '', caption);
  const source = safeLink(point.source, point.sourceUrl, 'listing-link');
  if (source) label.append(' · ', source);
  figure.append(label, frame);
  return figure;
}

function listingMaps(room, destination) {
  const details = element('details', 'listing-detail');
  details.append(element('summary', '', '위치 지도 보기'));
  details.addEventListener('toggle', () => {
    if (!details.open || details.querySelector('iframe')) return;
    const maps = element('div', 'listing-maps');
    maps.append(mapFigure(room, room.approximate !== false ? '출발 · 대략적 매물 위치' : '출발 · 매물 위치'));
    if (destination?.verified && validPoint(destination)) maps.append(mapFigure(destination, '도착 · ' + destination.name));
    details.append(maps, element('small','muted','지도 © OpenStreetMap 기여자'));
  });
  return details;
}

function dateLabel(value, includeTime=false) {
  if (!value) return null;
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return null;
  const options = {timeZone:'Asia/Seoul', year:'numeric', month:'numeric', day:'numeric'};
  if (includeTime) Object.assign(options, {hour:'2-digit', minute:'2-digit'});
  return date.toLocaleString('ko-KR', options);
}

function listingCard(room, conditions, unknown, onWalkChange) {
  const card = element('article', 'listing-card');
  const destination = conditions.destinationPlace;
  const roomType = roomTypes[room.roomType] || room.roomType;
  const top = element('div', 'listing-summary');
  top.append(element('p', 'listing-place', [room.address || room.dong, roomType, Number.isFinite(room.areaM2) ? `${room.areaM2}㎡` : null].filter(Boolean).join(' · ') || '위치 미확인'));
  top.append(element('h3', 'listing-title', room.title || '매물 상세'));
  card.append(top, element('p', 'listing-price', Number.isFinite(room.total) ? `월 ${money(room.total)}` : '월 총액 미확인'));
  card.append(element('p', 'listing-breakdown', `보증금 ${money(room.deposit)} · 월세 ${money(room.rent)} · 관리비 ${money(room.fee)}`));
  let mappedDestinationId = destination?.id;
  let maps = validPoint(room) ? listingMaps(room, destination) : null;
  if (canUseRoutes()) card.append(listingWalk(room, conditions, cardLifetime.signal, place => {
    if (!maps || place.id === mappedDestinationId) return;
    mappedDestinationId = place.id;
    const replacement = listingMaps(room, place);
    replacement.open = maps.open;
    maps.replaceWith(replacement);
    maps = replacement;
  }, onWalkChange));
  else card.append(element('p','listing-meta','로그인하면 이동시간을 확인할 수 있어요.'));
  if (unknown && room.missingConditions?.length) card.append(element('p', 'listing-meta', '검색 당시 미확인 · ' + room.missingConditions.join(', ')));
  if (room.options?.length) card.append(element('p', 'listing-meta', room.options.join(' · ')));
  if (maps) card.append(maps);
  const source = safeLink('원본 매물 확인 ↗', room.url, 'listing-link');
  if (source) card.append(source);
  return card;
}

function destinationPicker(c, query, turn, lookupQuery) {
  placeLookup?.abort();
  placeLookup = new AbortController();
  const picker = placeFinder({
    labelText:'도착할 학교나 직장의 이름', submitText:'목적지 찾기',
    initialName:lookupQuery || c.destination || '', signal:placeLookup.signal,
    onError:error => { if (error.status === 401) handleFailure(error, turn); },
    onSelect:place => {
      dismissUndo();
      const next = startRequest();
      selectedPlace = place;
      const draft = pending?.conditions || confirmed;
      confirmed = {...draft, destination:place.name};
      currentQuestion = pending = pendingBase = null;
      queryBeforeClarification = '';
      choices.replaceChildren();
      showConditions(confirmed);
      conversation.textContent = '목적지를 ' + place.name + '로 정했어요.';
      loadListings(query, next, confirmed, place.id).catch(error => handleFailure(error, next)).finally(() => finishRequest(next));
    }
  });
  choices.append(picker);
  if (lookupQuery) picker.requestSubmit();
}

async function loadListings(query, turn, conditions, destinationId, allowCollection=true) {
  clearCards();
  await initialStatus;
  if (turn !== revision) return;
  if (!signedIn && inventoryPublic === null) await readPublicationState();
  if (turn !== revision) return;
  if (!canSearch()) {
    waitingSearch = {query, destinationId};
    showIdleStatus();
    return;
  }
  waitingSearch = null;
  byId('results').dataset.state = 'loading';
  resultStatus.textContent = '조건에 맞는 매물을 찾고 있어요.';
  let data;
  try {
    data = await request('/api/search', {query, confirmedConditions:conditions, ...(destinationId ? {destinationId} : {})}, active.signal);
  } catch (error) {
    if (turn === revision && error.status === 422 && error.data?.state === 'clarify') {
      displayQuestion(error.data, conditions, query, turn, !undoState);
      return;
    }
    throw error;
  }
  if (turn !== revision) return;
  const c = data.conditions;
  lastSearch = {query, conditions, destinationId};
  lastResults = data;
  updateCollection();
  const summary = searchInfo.resultStatus(data, {includeRegionSummary:false});
  byId('results').dataset.state = summary.state;
  const mobility = mobilityNote(c);
  resultStatus.textContent = [summary.text, mobility].filter(Boolean).join(' ');
  showConditions(c);
  paintListingCards(data);
  if (allowCollection && liveCollection && publicSavedListings) {
    void emptyCollection.consider(data, refreshStoredResults);
  }
  if (['ambiguous','unresolved'].includes(c.destinationStatus) || ['destination-ambiguous','destination-unverified'].includes(data.walking?.status)) {
    conversation.textContent = '도착할 곳을 주소로 확인해 주세요.';
    if (canUseRoutes()) destinationPicker(c, query, turn);
  }
}

function paintListingCards(data) {
  listingView.show(data, (room, unknown, onWalkChange) => listingCard(room, data.conditions, unknown, onWalkChange));
}

function refreshCollectionResults(location) {
  if (canCollect) return refreshStoredResults(location);
}

async function refreshStoredResults(location) {
  if (!location || lastSearch?.conditions.location !== location || pending) return;
  const {query,conditions,destinationId} = lastSearch;
  const turn = startRequest(true);
  try { await loadListings(query, turn, conditions, destinationId, false); }
  catch (error) { handleFailure(error, turn); }
  finally { finishRequest(turn); }
}

function startRequest(keepSearch=false) {
  emptyCollection.clear();
  if (!keepSearch) lastSearch = null;
  lastResults = null;
  clearCards();
  active?.abort();
  placeLookup?.abort();
  active = new AbortController();
  reset.hidden = false;
  updateCollection();
  showBusy(true);
  return ++revision;
}

function finishRequest(turn) {
  if (turn !== revision) return;
  active = null;
  updateCollection();
  showBusy(false);
}

function handleFailure(error, turn) {
  if (turn !== revision || error.name === 'AbortError') return;
  if (error.status === 401 || error.status === 403) {
    inventoryPublic = false;
    if (signedIn) { login.expire(); return; }
    clearCards();
    showIdleStatus();
  } else {
    conversation.textContent = error.message || '검색을 마치지 못했어요. 다시 시도해 주세요.';
    if (byId('results').dataset.state === 'loading') {
      byId('results').dataset.state = 'error';
      resultStatus.textContent = '매물 조회를 마치지 못했어요.';
    }
  }
}

async function submitTurn(query, locationOverride=null) {
  query = query.trim();
  if (!query && !locationOverride) { input.focus(); return; }
  dismissUndo();
  const fresh = /^(?:새(?:로운)?\s*검색|새로\s*(?:검색|찾)|처음부터|(?:조건|검색)\s*(?:전체\s*)?초기화)/.test(query);
  if (fresh) listingView.clear(true);
  const turn = startRequest();
  waitingSearch = null;
  const draftAtSubmit = input.value;
  const wasPending = !fresh && pending;
  const previous = wasPending ? pendingBase : fresh ? null : confirmed;
  const originalQuery = locationOverride ? (query || locationOverride) : wasPending ? queryBeforeClarification : query;
  conversation.textContent = '검색 조건을 확인하고 있어요.';
  try {
    const data = await request('/api/conditions', {query, ...(locationOverride ? {locationOverride} : {}), ...(previous ? {previous} : {}), ...(wasPending ? {pending} : {}), ...(!fresh && selectedPlace?.id ? {destinationId:selectedPlace.id} : {})}, active.signal);
    if (turn !== revision) return;
    if (input.value === draftAtSubmit) input.value = '';
    choices.replaceChildren();
    const info = locationOverride && !query ? '' : searchInfo.interpretation(data.interpretation);
    const mobility = mobilityNote(data.conditions || data.pending?.conditions);
    byId('interpretationNote').textContent = [info,mobility].filter(Boolean).join(' ');
    if (data.state === 'clarify') {
      displayQuestion(data, previous, originalQuery, turn);
      return;
    }
    if (data.state !== 'ready' || !data.conditions) throw Error('조건을 확인하지 못했어요. 다시 입력해 주세요.');
    currentQuestion = pending = pendingBase = null;
    queryBeforeClarification = '';
    if (fresh || data.conditions.destination !== previous?.destination) selectedPlace = null;
    confirmed = data.conditions;
    showConditions(confirmed);
    conversation.textContent = confirmed.location ? `${confirmed.location} 조건을 적용했어요.` : '검색 조건을 적용했어요.';
    input.placeholder = '예: 관리비 포함 월 45만 원으로 바꿔줘';
    await loadListings(originalQuery, turn, confirmed, data.destinationId || selectedPlace?.id);
  } catch (error) {
    handleFailure(error, turn);
  } finally { finishRequest(turn); }
}

form.addEventListener('submit', event => { event.preventDefault(); submitTurn(input.value); });
input.addEventListener('keydown', event => {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing && event.keyCode !== 229) {
    event.preventDefault();
    if (!byId('submit').disabled) form.requestSubmit();
  }
});
function clearSearch() {
  emptyCollection.clear();
  dismissUndo();
  currentQuestion = null;
  revision++;
  active?.abort();
  placeLookup?.abort();
  active = null;
  lastSearch = null;
  lastResults = null;
  updateCollection();
  confirmed = null;
  pending = null;
  pendingBase = null;
  selectedPlace = null;
  waitingSearch = null;
  queryBeforeClarification = '';
  input.value = '';
  input.placeholder = initialPlaceholder;
  conversation.textContent = '';
  byId('interpretationNote').textContent = '';
  choices.replaceChildren();
  showConditions(null);
  clearCards(true);
  showIdleStatus();
  showBusy(false);
  reset.hidden = true;
}
reset.addEventListener('click', () => {
  clearSearch();
  input.focus();
});
