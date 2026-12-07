function listingMonthlyTotal(room) {
  return [room.total, room.rent, room.fee].every(value => Number.isFinite(value) && value >= 0) ? room.total : null;
}

function createListingView({controls,sort,amenities,summary,cards,unknownCards,unknownTitle,count}) {
  let groups = [[], []];
  let searchPlace = null;
  let conditions = null;
  let showCount = false;
  let generation = 0;

  function selectedAmenities() {
    return Array.from(amenities.querySelectorAll('input[type="checkbox"]:checked'), input => input.value);
  }

  function setWalking(entry, place, route) {
    entry.place = place?.verified && place.id ? place : null;
    entry.minutes = entry.place && measuredRoute(route, 'walking') &&
      route.listingId === entry.room.id && route.destinationId === entry.place.id ? route.durationMinutes : null;
  }

  function walkTarget(visible) {
    if (searchPlace) return {place:searchPlace};
    const measuredPlaces = new Map();
    for (const entry of visible) {
      if (entry.minutes !== null) measuredPlaces.set(entry.place.id, entry.place);
    }
    return {place:measuredPlaces.size === 1 ? measuredPlaces.values().next().value : null,
      mixed:measuredPlaces.size > 1};
  }

  function sortValue(entry, place) {
    if (sort.value === 'cost') return listingMonthlyTotal(entry.room);
    if (sort.value === 'deposit') {
      const deposit = entry.room.deposit;
      return Number.isFinite(deposit) && deposit >= 0 ? deposit : null;
    }
    return place && entry.place?.id === place.id ? entry.minutes : null;
  }

  function arrange(group, container, place) {
    // The original list remains in recommendation order, including score ties.
    const ordered = sort.value === 'recommended' ? group : [...group].sort((a,b) => {
      const first = sortValue(a, place) ?? Infinity;
      const second = sortValue(b, place) ?? Infinity;
      return first === second ? 0 : first < second ? -1 : 1;
    });
    for (const [index, entry] of ordered.entries()) {
      const before = container.children[index];
      if (before === entry.card) continue;
      // Moving the live card keeps its destination, pending routes and expanded details.
      if (container.moveBefore) container.moveBefore(entry.card, before);
      else container.insertBefore(entry.card, before);
    }
    return ordered;
  }

  function render() {
    const selected = selectedAmenities();
    const visibleGroups = groups.map(group => group.filter(entry => {
      entry.card.hidden = !selected.every(option => entry.options.has(option));
      return !entry.card.hidden;
    }));
    const visible = visibleGroups.flat();
    const target = sort.value === 'walk' ? walkTarget(visible) : {};
    const ordered = [...arrange(groups[0], cards, target.place), ...arrange(groups[1], unknownCards, target.place)];
    globalThis.propertyMap?.setRooms(ordered.filter(entry => !entry.card.hidden).map(entry => entry.room), conditions);
    unknownTitle.hidden = !visibleGroups[1].length;
    if (count) {
      count.hidden = !showCount;
      const pendingCount = visibleGroups[1].length;
      count.textContent = showCount ? visible.length + '건' + (pendingCount ? ' · 조건 확인 필요 ' + pendingCount + '건' : '') : '';
    }

    const notes = [];
    if (selected.length) {
      notes.push(visible.length
        ? `옵션 일치 · 추천 ${visibleGroups[0].length}건 · 조건 확인 필요 ${visibleGroups[1].length}건`
        : '선택한 옵션을 모두 갖춘 것으로 확인된 매물이 없어요.');
    }
    if (visible.length && sort.value === 'walk') {
      const known = visible.filter(entry => sortValue(entry, target.place) !== null).length;
      if (target.mixed) notes.push('서로 다른 목적지의 도보시간이에요. 같은 목적지를 선택해 주세요.');
      else if (!known) notes.push(target.place ? target.place.name + '까지 확인된 도보시간이 없어요.' : '도보시간을 확인한 매물이 아직 없어요.');
      else {
        notes.push(`${target.place.name}까지 도보시간 확인 ${known}건.`);
        if (known < visible.length) notes.push('시간 미확인 매물은 각 목록 뒤에 표시해요.');
      }
    } else if (['cost','deposit'].includes(sort.value) && visible.some(entry => sortValue(entry) === null)) {
      notes.push((sort.value === 'cost' ? '월 총비용' : '보증금') + ' 미확인 매물은 각 목록 뒤에 표시해요.');
    }
    summary.textContent = notes.join(' ');
  }

  function clear(resetPreferences = false) {
    generation++;
    groups = [[], []];
    searchPlace = null;
    conditions = null;
    globalThis.propertyMap?.setRooms([], conditions);
    showCount = false;
    if (count) {
      count.hidden = true;
      count.textContent = '';
    }
    cards.replaceChildren();
    unknownCards.replaceChildren();
    unknownTitle.hidden = true;
    controls.hidden = true;
    summary.textContent = '';
    if (resetPreferences) {
      sort.value = 'recommended';
      for (const input of amenities.querySelectorAll('input[type="checkbox"]:checked')) input.checked = false;
    }
  }

  function show(data, createCard) {
    clear();
    const current = generation;
    conditions = data.conditions;
    const uncertain = ['partial','unknown-region','unavailable'].includes(data.coverage?.state) ||
      (data.dataSource === 'snapshot-fallback' && data.count === 0 && !data.coverage);
    showCount = data.results.length > 0 || data.unverified.length > 0 || !uncertain;
    searchPlace = data.conditions.destinationPlace?.verified && data.conditions.destinationPlace.id
      ? data.conditions.destinationPlace : null;
    groups = [data.results, data.unverified].map((rows, index) => rows.map(room => {
      const options = Array.isArray(room.options) ? room.options.filter(option => typeof option === 'string') : [];
      const entry = {room, options:new Set(options.map(option => option.trim().normalize('NFC')))};
      setWalking(entry, searchPlace, room.walkingRoute);
      entry.card = createCard(room, index === 1, (place, route) => {
        if (current !== generation) return;
        setWalking(entry, place, route);
        if (sort.value === 'walk') render();
      });
      return entry;
    }));
    cards.replaceChildren(...groups[0].map(entry => entry.card));
    unknownCards.replaceChildren(...groups[1].map(entry => entry.card));
    controls.hidden = !groups.some(group => group.length);
    render();
  }

  sort.addEventListener('change', render);
  amenities.addEventListener('change', render);
  return {show, clear, hasFilters:() => selectedAmenities().length > 0};
}
