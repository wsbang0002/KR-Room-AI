(() => {
  'use strict';
  let panel, results, listTab, mapTab, view, loading;
  let rooms = [], conditions = {}, selected = null, active = false;

  function tabs() {
    panel.hidden = !active;
    results.dataset.view = active ? 'map' : 'list';
    mapTab.setAttribute('aria-pressed', String(active));
    listTab.setAttribute('aria-pressed', String(!active));
  }

  function init() {
    if (panel) return true;
    panel = document.getElementById('map');
    results = document.getElementById('results');
    listTab = document.getElementById('listViewButton');
    mapTab = document.getElementById('mapViewButton');
    if (!panel || !results || !listTab || !mapTab) { panel = null; return false; }
    mapTab.addEventListener('click', () => open());
    listTab.addEventListener('click', () => close());
    return true;
  }

  function close(targetRoom) {
    if (!init()) return;
    active = false;
    tabs();
    view?.hide();
    const leavingMap = location.hash === '#map';
    if (targetRoom) {
      const focusCard = () => requestAnimationFrame(() => {
        if (location.hash !== '#results') return;
        const card = [...results.querySelectorAll('.listing-card[data-room-id]')].find(el => el.dataset.roomId === String(targetRoom.id));
        if (card && !card.hidden) {
          card.tabIndex = -1;
          card.focus({preventScroll:true});
          card.scrollIntoView({block:'nearest'});
        } else listTab.focus();
      });
      // Let the page router focus the results section first, then focus the selected card.
      if (leavingMap) window.addEventListener('hashchange',focusCard,{once:true});
      else focusCard();
    }
    if (leavingMap) location.hash = 'results';
  }

  function install() {
    if (!loading) {
      loading = import('/property-map-view.js').then(({createPropertyMap}) => {
        view = createPropertyMap(document.getElementById('mapCanvasHost'), {onList:close, onSelect:room=>{ selected=room; }});
      }).catch(() => {
        loading = null;
        const message = document.createElement('p');
        message.className = 'pm-location-status';
        message.setAttribute('role','status');
        message.textContent = '지도를 불러오지 못했어요. 목록에서 매물을 확인할 수 있어요.';
        const back = document.createElement('button');
        back.type = 'button'; back.textContent = '목록 보기'; back.onclick = () => close();
        document.getElementById('mapCanvasHost').replaceChildren(message,back);
      });
    }
    return loading;
  }

  async function open(room) {
    if (!init()) return;
    const wasActive = active;
    active = true;
    if (room && room.id != null) selected = room;
    tabs();
    if (location.hash !== '#map') location.hash = 'map';
    if (!view) {
      panel.setAttribute('aria-busy','true');
      await install();
      panel.removeAttribute('aria-busy');
    }
    if (!active || !view) return;
    view.show(rooms, conditions, selected, !wasActive || Boolean(room));
  }

  function setRooms(next, filters) {
    rooms = Array.isArray(next) ? next.filter(room => room && room.id != null) : [];
    conditions = filters || {};
    selected = rooms.find(room => selected && String(room.id) === String(selected.id)) || null;
    view?.update(rooms,conditions,selected);
  }

  function selectRoom(room) {
    if (!room || room.id == null) return;
    selected = room;
    if (active) view?.select(room);
  }

  window.propertyMap = {init,open,close,setRooms,selectRoom,
    // The map only uses independently verified destination coordinates. Route responses
    // remain in the listing card and are never passed to the map renderer or persisted.
    recordRoute(room,place) { if (active && room) view?.destinationFor(room,place); }};
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded',init,{once:true});
  else init();
})();
