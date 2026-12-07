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

let confirmed = null;
let pending = null;
let pendingBase = null;
let currentQuestion = null;
let undoState = null;
let undoTimer;
let queryBeforeClarification = '';
let selectedPlace = null;
let revision = 0;
let submittedFromButton = false;
let active = null;
let placeLookup = null;
let cardLifetime = new AbortController();
let inventoryPublic = null;
let signedIn = false;
let canCollect = false;
let waitingSearch = null;
let walkingEnabled = null;
let walkingCacheAllowed = false;
let defaultCommuteDestination = null;
let listingRoutes = {};
let routeAccess = null;
let publicSavedListings = false;
let liveCollection = false;
let lastSearch = null;
let lastResults = null;
const listingView = createListingView({
  controls:byId('listingControls'), sort:byId('listingSort'), amenities:byId('listingAmenities'),
  summary:byId('listingViewStatus'), count:byId('resultCount'), cards:byId('cards'), unknownCards:byId('unknownCards'), unknownTitle:byId('unknownTitle')
});
const regionMap = byId('wonjuMap');
let mapPicker;
let loadingPicker = false;
function loadStyles(href) {
  const existing = document.head.querySelector('link[href="' + href + '"]');
  if (existing) return existing;
  const sheet = document.createElement('link');
  sheet.rel = 'stylesheet';
  sheet.href = href;
  document.head.append(sheet);
  return sheet;
}
regionMap.closest('details').addEventListener('toggle', async event => {
  if (!event.currentTarget.open || mapPicker || loadingPicker) return;
  loadingPicker = true;
  regionMap.setAttribute('aria-busy','true');
  try {
    loadStyles('/wonju-map.css');
    await import('/wonju-map.js');
    regionMap.replaceChildren();
    mapPicker = window.setupWonjuMap(regionMap, {onApply:applyMapLocation});
    mapPicker.setLocation(currentConditions()?.location || null);
  } catch {
    regionMap.textContent = '동네 지도를 불러오지 못했어요. 검색창에 지역을 입력하거나 지도를 다시 열어 주세요.';
  } finally {
    loadingPicker = false;
    regionMap.removeAttribute('aria-busy');
  }
});
const emptyCollection = createEmptyRegionCollection(byId('emptyCollectionFeedback'));
const collection = regionCollection(request, refreshCollectionResults, () => login.expire());

function updateCollection() {
  collection.update({signedIn, canCollect, enabled:liveCollection, busy:Boolean(active),
    query:lastSearch?.query, conditions:pending ? null : lastSearch?.conditions});
}
function canUseRoutes() {
  return canSearch();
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
  let response;
  try {
    response = await fetch(path, options);
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new Error('네트워크 연결을 확인한 뒤 다시 시도해 주세요.');
  }
  let data;
  try {
    data = await response.json();
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new Error('서버 응답을 읽지 못했어요. 잠시 후 다시 시도해 주세요.');
  }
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
    inventoryPublic === false ? '현재 이 사이트의 매물은 비공개예요.' : '지금은 매물 공개 상태를 확인할 수 없어요.';
}

async function readPublicationState() {
  try {
    const data = await request('/api/status');
    publicSavedListings = data.publicSavedListings === true;
    liveCollection = data.liveCollectionEnabled === true && Number(data.apifyMaxCostUsd) > 0 && Number(data.apifyMaxCostUsd) <= .51 && data.apifyMaxResults === 20;
    inventoryPublic = typeof data.privateData === 'boolean' ? !data.privateData : null;
    walkingEnabled = data.walking?.enabled === true && data.walking?.keyConfigured === true;
    walkingCacheAllowed = walkingEnabled && data.walking.cacheAllowed === true;
    const campus = data.defaultCommuteDestination;
    defaultCommuteDestination = campus?.id && campus.verified && validPoint(campus) ? campus : null;
    listingRoutes = data.listingRoutes || {};
    syncRouteAccess();
    updateCollection();
  } catch {
    inventoryPublic = null;
    liveCollection = false;
    walkingEnabled = false;
    walkingCacheAllowed = false;
    defaultCommuteDestination = null;
    listingRoutes = {};
    syncRouteAccess();
    updateCollection();
  }
}

function syncRouteAccess() {
  const section = byId('publicRoute');
  const available = walkingEnabled && canUseRoutes();
  section.hidden = !available;
  if (!available) {
    routeAccess?.abort();
    routeAccess = null;
    section.open = false;
    byId('routeFeedback').textContent = '';
  } else if (section.open && !routeAccess) {
    routeAccess = new AbortController();
    const controller = routeAccess;
    setupPublicRoute(controller.signal).then(ready => {
      if (!ready && routeAccess === controller) routeAccess = null;
    });
  }
}
byId('publicRoute').addEventListener('toggle',syncRouteAccess);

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
    return false;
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
    if (submit.disabled || !canUseRoutes() || !origin.value || !destination.value) return;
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
  return true;
}

const login = startSearchLogin((value, reason, collectionAllowed) => {
  const signedInChanged = value !== signedIn;
  const lostCollectionAccess = canCollect && !collectionAllowed;
  signedIn = value;
  canCollect = collectionAllowed;
  if (!signedInChanged && !lostCollectionAccess) { updateCollection(); return; }
  syncRouteAccess();
  dismissUndo();
  if (!value || lostCollectionAccess) {
    globalThis.roomWorkspace?.clearPrivate();
    globalThis.livingCost?.clearPrivate?.();
    clearSearch();
  }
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
  if (location.hash === '#compare') globalThis.roomWorkspace?.render();
});

function showBusy(busy) {
  form.setAttribute('aria-busy', String(busy));
  byId('applyFilters').disabled = busy;
  byId('submit').disabled = busy;
  byId('submitLabel').textContent = busy ? '확인 중' : initialSubmitLabel;
}

function mobilityNote(conditions) {
  return searchInfo.mobility(conditions, walkingEnabled);
}

function money(value) {
  return Number.isFinite(value) ? number.format(value) + '만 원' : '미확인';
}

function currentConditions() {
  return currentQuestion?.conditions || confirmed;
}

function showConditions(conditions) {
  mapPicker?.setLocation(conditions?.location || null);
  const container = byId('conditions');
  const chips = searchConditionChips(conditions || {});
  // Repainting the same criteria after the inventory response must retain keyboard focus.
  const summary = byId('resultConditions');
  summary.textContent = chips.map(chip => chip.label).join(' · ');
  summary.hidden = !chips.length;
  byId('editConditions').hidden = !chips.length && !document.body.dataset.searchActive;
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
    observeResults(lastResults);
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
  observeResults(null);
  document.body.dataset.searchActive = 'true';
  byId('results').dataset.state = 'clarify';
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
  frame.referrerPolicy = 'strict-origin-when-cross-origin';
  frame.src = 'https://www.openstreetmap.org/export/embed.html?' + params;
  const label = element('figcaption', '', caption);
  const source = safeLink(point.source, point.sourceUrl, 'listing-link');
  if (source) label.append(' · ', source);
  figure.append(label, frame);
  return figure;
}

function listingMaps(room, destination) {
  const details = element('details', 'listing-detail');
  details.append(element('summary', '', '도로 지도 보기'));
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
  card.dataset.roomId = room.id;
  card.addEventListener('click', event => {
    if (!event.target.closest('a, button, input, select, textarea, label, form, summary, details')) {
      globalThis.propertyMap?.selectRoom?.(room);
    }
  });
  const destination = conditions.destinationPlace;
  const costs = element('div', 'listing-costs');
  const monthly = element('div', 'listing-monthly');
  const total = listingMonthlyTotal(room);
  monthly.append(element('span', 'listing-cost-label', '월 총비용'),
    element('strong', total === null ? 'listing-price is-unknown' : 'listing-price', money(total)));
  const deposit = element('div', 'listing-deposit');
  deposit.append(element('span', 'listing-cost-label', '보증금'), element('strong', '', money(room.deposit)));
  costs.append(monthly, deposit, element('p', 'listing-breakdown', `월세 ${money(room.rent)} + 관리비 ${money(room.fee)}`));
  card.append(costs);

  let mappedDestinationId = destination?.id;
  let maps = validPoint(room) ? listingMaps(room, destination) : null;
  const routesAvailable = canUseRoutes();
  const travel = element(routesAvailable ? 'details' : 'div', 'listing-route');
  const travelLabel = element(routesAvailable ? 'summary' : 'p', 'listing-route-summary');
  const travelValue = element('span', 'listing-route-value');
  travelLabel.append(element('span', 'listing-route-label', '통학'), travelValue);
  travel.append(travelLabel);
  function updateWalking(place, walk, car) {
    const matches = (route,mode) => place?.verified && validPoint(place) && validPoint(room) && measuredRoute(route,mode) &&
      route.listingId === room.id && route.destinationId === place.id;
    const mode = conditions.maxCommuteMinutes!=null ? conditions.transportMode : null;
    const carSummary = matches(car,'car') ? `자동차 예상 ${car.durationMinutes}분 · ${number.format(car.distanceMeters)}m` : '';
    if (mode==='transit') travelValue.textContent = matches(car,'car') ?
      `${place.name}까지 대중교통 통학시간 ${transitMinutesLabel(car.durationMinutes)} · 자동차 시간 × 1.5` : '대중교통 시간 미확인';
    else if (mode==='car') travelValue.textContent = carSummary ? `${place.name}까지 ${carSummary}` : '자동차 시간 미확인';
    else if (!matches(walk,'walking')) travelValue.textContent = '도보시간 미확인';
    else if (mode==='walk'||walk.durationMinutes<walkingCommuteLimit){
      const walkSummary=`${place.name}까지 도보 예상 ${walk.durationMinutes}분 · ${walkingDistanceLabel(room,place,walk)}`;
      travelValue.textContent = mode==='walk'&&walk.durationMinutes>=walkingCommuteLimit&&carSummary ?
        `${walkSummary} · ${carSummary}` : walkSummary;
    } else if (carSummary) travelValue.textContent = `${place.name}까지 ${carSummary}`;
    else travelValue.textContent = `${place.name}까지 버스·자동차 확인`;
  }
  updateWalking(destination,room.walkingRoute,room.carRoute);
  if (routesAvailable) {
    travel.append(listingWalk(room, conditions, cardLifetime.signal, place => {
      globalThis.propertyMap?.recordRoute?.(room, place);
      if (!maps || place.id === mappedDestinationId) return;
      mappedDestinationId = place.id;
      const replacement = listingMaps(room, place);
      replacement.open = maps.open;
      maps.replaceWith(replacement);
      maps = replacement;
    }, (place,route,car) => {
      updateWalking(place,route,car);
      onWalkChange?.(place, route);
      globalThis.roomWorkspace?.recordRoute?.(room, place, route);
    }, (place,route,walk) => {
      updateWalking(place,walk,route);
      globalThis.roomWorkspace?.recordRoute?.(room, place, route, 'car');
    }));
  }
  const information = element('div', 'listing-summary');
  const usableAddress = room.address && room.address !== '주소 미확인' ? room.address : room.dong;
  const region = room.observedRegion || room.region;
  const address = region && usableAddress && region.endsWith(usableAddress) ? region : usableAddress;
  const location = address || [region, '상세 주소 미확인'].filter(Boolean).join(' · ');
  const roomType = roomTypes[room.roomType] || (room.roomType === '미확인' ? null : room.roomType);
  const area = Number.isFinite(room.areaM2) && room.areaM2 > 0 ? number.format(room.areaM2) + '㎡' : null;
  const floor = Number.isInteger(room.floor) ? number.format(room.floor) + '층'
    : typeof room.floor === 'string' && room.floor !== '미확인' ? room.floor.trim() : null;
  information.append(element('h3', 'listing-title', room.title || '제목 미확인 매물'),
    element('p', 'listing-place', location),
    element('p', 'listing-facts', [roomType || '방 유형 미확인', area, floor, maps && room.approximate !== false ? '대략적 위치' : null].filter(Boolean).join(' · ')));
  if (unknown && room.missingConditions?.length) {
    information.append(element('p', 'listing-missing', '확인할 조건 · ' + room.missingConditions.join(', ')));
  }
  if (Array.isArray(room.options) && room.options.length) {
    const options = room.options.filter(option => typeof option === 'string' && option.trim());
    if (options.length) information.append(element('p', 'listing-options', '옵션 · ' + options.join(', ')));
  }
  card.append(information, travel);

  const footer = element('div', 'listing-footer');
  const record = element('details', 'listing-detail listing-record');
  record.append(element('summary', '', '자료 출처 및 확인일'), element('p', 'listing-meta', searchInfo.listingRecord(room)));
  footer.append(record);
  if (maps) footer.append(maps);
  const source = safeLink('원본 매물 확인 ↗', room.url, 'listing-link listing-source');
  if (source) footer.append(source);
  const actions = globalThis.roomWorkspace?.cardActions?.(room);
  if (actions) footer.append(actions);
  card.append(footer);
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
    data = await request('/api/search', {query, confirmedConditions:conditions,
      ...(destinationId ? {destinationId} : {}), automaticRoutes:allowCollection}, active.signal);
  } catch (error) {
    if (turn === revision && error.status === 422 && error.data?.state === 'clarify') {
      displayQuestion(error.data, conditions, query, turn, !undoState);
      return;
    }
    throw error;
  }
  if (turn !== revision) return;
  if (!data?.conditions || !Array.isArray(data.results) || !Array.isArray(data.unverified)) {
    throw new Error('매물 응답을 읽지 못했어요. 잠시 후 다시 검색해 주세요.');
  }
  const c = data.conditions;
  document.body.dataset.searchActive = 'true';
  lastSearch = {query, conditions, destinationId};
  lastResults = data;
  updateCollection();
  const summary = searchInfo.resultStatus(data, {includeRegionSummary:false});
  byId('results').dataset.state = summary.state;
  const mobility = mobilityNote(c);
  resultStatus.textContent = [summary.text, mobility].filter(Boolean).join(' ');
  const coverageNotice = data.coverage?.stale || ['partial','unknown-region'].includes(data.coverage?.state) ||
    (c.maxCommuteMinutes!=null&&data.unverified.some(room=>room.missingConditions?.includes('이동시간')));
  resultStatus.dataset.compact = String(!mobility && !coverageNotice);
  showConditions(c);
  observeResults(data);
  paintListingCards(data);
  if (allowCollection && liveCollection && publicSavedListings) {
    void emptyCollection.consider(data, refreshStoredResults);
  }
  if (['ambiguous','unresolved'].includes(c.destinationStatus) || ['destination-ambiguous','destination-unverified'].includes(data.walking?.status)) {
    conversation.textContent = '도착할 곳을 주소로 확인해 주세요.';
    if (canUseRoutes()) destinationPicker(c, query, turn);
  }
  return summary.state;
}

function observeResults(data) {
  globalThis.roomWorkspace?.observe(data, {publicInventory:data?.publicInventory === true});
}

function paintListingCards(data) {
  const displayPlace=data.routeDisplayPlace;
  const conditions=displayPlace ? {...data.conditions,destinationPlace:displayPlace} : data.conditions;
  listingView.show({...data,conditions}, (room, unknown, onWalkChange) => listingCard(room, conditions, unknown, onWalkChange));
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
  loadStyles('/listings.css');
  loadStyles('/workspace-tools.css');
  emptyCollection.clear();
  if (!keepSearch) lastSearch = null;
  lastResults = null;
  clearCards();
  active?.abort();
  placeLookup?.abort();
  active = new AbortController();
  submittedFromButton = document.activeElement === byId('submit');
  reset.hidden = false;
  delete conversation.dataset.tone;
  byId('results').dataset.state = 'loading';
  resultStatus.textContent = '검색 조건을 확인하고 있어요.';
  updateCollection();
  showBusy(true);
  return ++revision;
}

function finishRequest(turn) {
  if (turn !== revision) return;
  active = null;
  updateCollection();
  showBusy(false);
  if (submittedFromButton && document.activeElement === document.body && !byId('search').hidden) {
    (byId('results').dataset.state === 'error' ? input : byId('results')).focus({preventScroll:true});
  }
  submittedFromButton = false;
}

function handleFailure(error, turn) {
  if (turn !== revision || error.name === 'AbortError') return;
  observeResults(null);
  if (error.status === 401 || error.status === 403) {
    inventoryPublic = false;
    if (signedIn) { login.expire(); return; }
    clearCards();
    showIdleStatus();
  } else {
    document.body.dataset.searchActive = 'true';
    conversation.dataset.tone = 'error';
    conversation.textContent = error.message || '검색을 마치지 못했어요. 다시 시도해 주세요.';
    byId('editConditions').hidden = false;
    byId('results').dataset.state = 'error';
    resultStatus.textContent = '검색을 완료하지 못했어요. 입력한 조건을 확인하고 다시 검색해 주세요.';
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
    const data = await request('/api/conditions', {query,defaultCampus:true, ...(locationOverride ? {locationOverride} : {}), ...(previous ? {previous} : {}), ...(wasPending ? {pending} : {}), ...(!fresh && selectedPlace?.id ? {destinationId:selectedPlace.id} : {})}, active.signal);
    if (turn !== revision) return;
    const clearSubmittedDraft = () => {
      if (turn === revision && input.value === draftAtSubmit) input.value = '';
    };
    const ready = data?.state === 'ready' && data.conditions;
    const clarify = data?.state === 'clarify' && data.pending?.conditions;
    if (!ready && !clarify) {
      throw new Error('검색 조건을 해석하지 못했어요. 동네와 예산을 확인하고 다시 검색해 주세요.');
    }
    choices.replaceChildren();
    const info = locationOverride && !query ? '' : searchInfo.interpretation(data.interpretation);
    const mobility = mobilityNote(data.conditions || data.pending?.conditions);
    const note = byId('interpretationNote');
    note.textContent = [info,mobility].filter(Boolean).join(' ');
    note.dataset.tone = data.interpretation?.mode === 'fallback' ? 'warning' : 'normal';
    if (clarify) {
      clearSubmittedDraft();
      displayQuestion(data, previous, originalQuery, turn);
      return;
    }
    currentQuestion = pending = pendingBase = null;
    queryBeforeClarification = '';
    if (fresh || data.conditions.destination !== previous?.destination) selectedPlace = null;
    confirmed = data.conditions;
    showConditions(confirmed);
    conversation.textContent = confirmed.location ? `${confirmed.location} 조건을 적용했어요.` : '검색 조건을 적용했어요.';
    input.placeholder = '예: 관리비 포함 월 45만 원으로 바꿔줘';
    const result = await loadListings(originalQuery, turn, confirmed, data.destinationId || selectedPlace?.id);
    if (result === 'results' || result === 'empty' || currentQuestion) clearSubmittedDraft();
  } catch (error) {
    handleFailure(error, turn);
  } finally { finishRequest(turn); }
}

for (const preset of document.querySelectorAll('button[data-prefill]')) {
  preset.addEventListener('click', () => {
    input.value = preset.dataset.prefill;
    input.focus({preventScroll:true});
    input.setSelectionRange(input.value.length, input.value.length);
  });
}

const directFilters=byId('directFilters');
const directForm=byId('directFilterForm');
const filterNumbers=['maxRent','maxMonthlyTotal','maxDeposit','maxCommuteMinutes'];
for (const [id,name,options] of [
  ['filterRoomTypes','roomTypes',Object.entries(roomTypes)],
  ['filterRequiredOptions','requiredOptions',[...byId('listingAmenities').querySelectorAll('input')].map(field=>[field.value,field.value])]
]) {
  const group=byId(id);
  for (const [value,title] of options) {
    const label=element('label');
    const checkbox=element('input');
    Object.assign(checkbox,{type:'checkbox',name,value});
    label.append(checkbox,title);
    group.append(label);
  }
}

function populateDirectFilters() {
  const criteria=copySearchConditions(currentConditions());
  for (const name of ['location','destination','transportMode',...filterNumbers]) {
    directForm.elements.namedItem(name).value=criteria[name] ?? '';
  }
  for (const field of directForm.querySelectorAll('input[type=checkbox]')) {
    field.checked=criteria[field.name].includes(field.value);
  }
}
directFilters.querySelector('summary').addEventListener('click',()=>{
  if (!directFilters.open) populateDirectFilters();
});
byId('discardFilters').addEventListener('click',()=>{
  directFilters.open=false;
  directFilters.querySelector('summary').focus();
});

directForm.addEventListener('submit',async event=>{
  event.preventDefault();
  if (active) return;
  const values=new FormData(directForm);
  const region=String(values.get('location')).trim();
  if (!region) {
    byId('filterLocation').focus();
    return;
  }
  const previous=copySearchConditions(currentConditions());
  const draft={...previous,location:null,destination:String(values.get('destination')).trim()||null,
    transportMode:values.get('transportMode')||null,
    roomTypes:values.getAll('roomTypes'),requiredOptions:values.getAll('requiredOptions')};
  for (const field of filterNumbers) {
    draft[field]=values.get(field)==='' ? null : Number(values.get(field));
  }
  if (draft.maxCommuteMinutes !== null && !draft.transportMode) draft.transportMode='walk';
  if (draft.transportMode!==previous.transportMode||draft.maxCommuteMinutes!==previous.maxCommuteMinutes) delete draft.commuteLimits;
  const previousPlace=selectedPlace || lastResults?.conditions.destinationPlace;
  const destinationId=draft.destination && draft.destination===previousPlace?.name ? previousPlace.id : undefined;
  dismissUndo();
  const turn=startRequest();
  try {
    if (region===previous.location) draft.location=previous.location;
    else {
      // A previous-condition payload makes this a deterministic region edit in the existing endpoint.
      const resolved=await request('/api/conditions',{query:region,previous:draft,defaultCampus:true},active.signal);
      if (turn!==revision) return;
      if (resolved.kind==='region' && resolved.state==='clarify') {
        directFilters.open=false;
        byId('interpretationNote').textContent='';
        displayQuestion(resolved,draft,region,turn);
        return;
      }
      if (!resolved.conditions?.location) throw new Error('검색할 시·군·구와 동 이름을 확인해 주세요.');
      draft.location=resolved.conditions.location;
    }
    currentQuestion=pending=pendingBase=null;
    queryBeforeClarification='';
    selectedPlace=destinationId ? previousPlace : null;
    confirmed=draft;
    choices.replaceChildren();
    byId('interpretationNote').textContent='';
    conversation.textContent='';
    showConditions(confirmed);
    const result=await loadListings(draft.location,turn,draft,destinationId);
    if (turn===revision && (result==='results'||result==='empty'||currentQuestion)) {
      const restoreFocus=directFilters.contains(document.activeElement) || document.activeElement===document.body;
      directFilters.open=false;
      if (restoreFocus && !currentQuestion) byId('results').focus({preventScroll:true});
    }
  } catch(error) {
    handleFailure(error,turn);
  } finally {finishRequest(turn);}
});

byId('editConditions').addEventListener('click', event => {
  if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
  const focusQuery = () => requestAnimationFrame(() => {
    if (location.hash === '#search') input.focus({preventScroll:true});
  });
  if (location.hash === '#search') focusQuery();
  else window.addEventListener('hashchange',focusQuery,{once:true});
});

form.addEventListener('submit', event => { event.preventDefault(); submitTurn(input.value); });
input.addEventListener('keydown', event => {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing && event.keyCode !== 229) {
    event.preventDefault();
    if (!byId('submit').disabled) form.requestSubmit();
  }
});
function clearSearch() {
  directFilters.open=false;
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
  delete document.body.dataset.searchActive;
  delete conversation.dataset.tone;
  conversation.textContent = '';
  byId('interpretationNote').textContent = '';
  choices.replaceChildren();
  showConditions(null);
  clearCards(true);
  observeResults(null);
  showIdleStatus();
  showBusy(false);
  reset.hidden = true;
}
reset.addEventListener('click', () => {
  clearSearch();
  input.focus();
});

// Native fragment navigation keeps shared URLs and Back/Forward usable.
function setupNavigation() {
  const nav = byId('mainNav');
  const menu = byId('menuToggle');
  const links = [...nav.querySelectorAll('a[href^="#"]')];
  const tools = [...document.querySelectorAll('[data-tool-page]')];
  const discovery = [...document.querySelectorAll('[data-discovery]')];
  const media = matchMedia('(max-width: 760px)');
  const activePage = () => location.hash.slice(1) || 'search';
  let visibleTool = null;

  function markCurrent(id) {
    for (const link of links) {
      if (link.hash === '#' + id) link.setAttribute('aria-current', 'location');
      else link.removeAttribute('aria-current');
    }
  }
  function setMenu(expanded) {
    menu.setAttribute('aria-expanded', String(expanded));
  }
  function reflectScroll() {
    if (visibleTool || activePage() === 'map') return;
    const guide = byId('guide');
    const onGuide = guide.getBoundingClientRect().top < Math.min(220, window.innerHeight * .35) ||
      (window.scrollY > 1 && window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 2);
    markCurrent(onGuide ? 'guide' : 'search');
  }
  function update(moveFocus) {
    const id = activePage();
    visibleTool = tools.find(section => section.id === id);
    setMenu(false);
    for (const group of discovery) group.hidden = Boolean(visibleTool);
    for (const section of tools) section.hidden = section !== visibleTool;
    if (visibleTool) {
      loadStyles('/workspace-tools.css');
      globalThis.roomWorkspace?.render('#' + id);
      if (id === 'calculator') {
        const calculator = visibleTool;
        const stylesheet = loadStyles('/living-cost.css');
        const showCalculator = () => {
          calculator.removeAttribute('aria-busy');
          globalThis.livingCost?.init(calculator);
        };
        if (stylesheet.sheet || stylesheet.dataset.failed) showCalculator();
        else if (!calculator.hasAttribute('aria-busy')) {
          calculator.setAttribute('aria-busy','true');
          stylesheet.addEventListener('load',showCalculator,{once:true});
          stylesheet.addEventListener('error',() => {
            stylesheet.dataset.failed = 'true';
            showCalculator();
          },{once:true});
        }
      }
    }
    if (id === 'map') {
      loadStyles('/property-map.css');
      globalThis.propertyMap?.open();
    } else globalThis.propertyMap?.close();
    markCurrent(id === 'results' ? 'search' : id);
    // On a hidden route the browser initially has no element to scroll to.
    const target = visibleTool || byId(id === 'map' ? 'results' : id);
    if (target && location.hash && (visibleTool || id === 'map' || moveFocus)) {
      target.scrollIntoView({block:'start'});
      if (moveFocus) target.focus({preventScroll:true});
    }
  }
  menu.addEventListener('click', () => {
    const expanded = menu.getAttribute('aria-expanded') !== 'true';
    setMenu(expanded);
    if (expanded) (nav.querySelector('[aria-current]') || links[0]).focus();
  });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && menu.getAttribute('aria-expanded') === 'true') {
      setMenu(false);
      menu.focus();
    }
  });
  document.addEventListener('click', event => {
    if (!menu.contains(event.target) && !nav.contains(event.target)) setMenu(false);
  });
  nav.addEventListener('click', event => {
    const link = event.target.closest('a');
    if (link && link.hash === location.hash) { setMenu(false); byId(activePage())?.focus({preventScroll:true}); }
  });
  media.addEventListener('change', () => setMenu(false));
  window.addEventListener('hashchange', () => update(true));
  let scheduled = false;
  window.addEventListener('scroll', () => {
    if (!scheduled) {
      scheduled = true;
      requestAnimationFrame(() => { scheduled = false; reflectScroll(); });
    }
  }, {passive:true});
  update(false);
}
globalThis.roomWorkspace?.init();
if (!byId('compareTray').hidden || byId('toolNotice').textContent) loadStyles('/workspace-tools.css');
globalThis.propertyMap?.init();
setupNavigation();
