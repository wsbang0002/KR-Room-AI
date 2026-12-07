const chipBudgetLabels = {maxDeposit:'보증금', maxRent:'월세', maxMonthlyTotal:'관리비 포함 월'};
const chipArrayFields = ['roomTypes','requiredOptions','preferredOptions'];
const chipDefaultWeights = {cost:.5, commute:.35, options:.15};

function copySearchConditions(input) {
  const c = input || {};
  const draft = {
    location:c.location ?? null,
    destination:c.destination ?? null,
    transportMode:c.transportMode === undefined ? 'walk' : c.transportMode
  };
  for (const key of [...Object.keys(chipBudgetLabels),'maxCommuteMinutes']) {
    draft[key] = Number.isFinite(c[key]) ? c[key] : null;
  }
  if(c.commuteLimits)draft.commuteLimits={...c.commuteLimits};
  for (const key of chipArrayFields) {
    draft[key] = Array.isArray(c[key]) ? [...new Set(c[key].filter(value => typeof value === 'string'))] : [];
  }
  draft.weights = {};
  for (const [key,defaultValue] of Object.entries(chipDefaultWeights)) {
    draft.weights[key] = Number.isFinite(c.weights?.[key]) ? c.weights[key] : defaultValue;
  }
  return draft;
}

function searchConditionChips(input) {
  const c = copySearchConditions(input);
  const chips = [];
  function add(field, value, label) { chips.push({field,value,label}); }
  if (c.location) add('location',c.location,c.location);
  if (c.destination) add('destination',c.destination,'목적지 ' + c.destination);
  for (const [field,label] of Object.entries(chipBudgetLabels)) {
    if (c[field] !== null) add(field,c[field],label + ' ' + money(c[field]) + ' 이하');
  }
  if (c.commuteLimits) {
    for (const [mode,limit] of Object.entries(c.commuteLimits))add('commuteLimits',mode,modes[mode]+' '+limit+'분 이내');
  } else {
    if (c.transportMode && (c.transportMode !== 'walk' || c.destination || c.maxCommuteMinutes !== null)) {
      add('transportMode',c.transportMode,modes[c.transportMode]);
    }
    if (c.maxCommuteMinutes !== null) add('maxCommuteMinutes',c.maxCommuteMinutes,'이동시간 ' + c.maxCommuteMinutes + '분 이내');
  }
  for (const value of c.roomTypes) add('roomTypes',value,roomTypes[value] || value);
  for (const value of c.requiredOptions) add('requiredOptions',value,value + ' 필수');
  for (const value of c.preferredOptions) {
    if (!c.requiredOptions.includes(value)) add('preferredOptions',value,value + ' 선호');
  }
  if (Object.entries(chipDefaultWeights).some(([key,value]) => Math.abs(c.weights[key] - value) > .000001)) {
    const percent = key => Math.round(c.weights[key] * 100) + '%';
    add('weights',null,'비용 ' + percent('cost') + ' · 이동 ' + percent('commute') + ' · 옵션 ' + percent('options'));
  }
  return chips;
}

function withoutSearchCondition(input, field, value) {
  const draft = copySearchConditions(input);
  if (!Object.hasOwn(draft,field)) return draft;
  if (field === 'weights') {
    draft.weights = {...chipDefaultWeights};
  } else if (field === 'commuteLimits') {
    delete draft.commuteLimits[value];
    const remaining=Object.entries(draft.commuteLimits);
    if(remaining.length<2)delete draft.commuteLimits;
    if(draft.transportMode===value)[draft.transportMode,draft.maxCommuteMinutes]=remaining[0]||[null,null];
  } else if (chipArrayFields.includes(field)) {
    draft[field] = draft[field].filter(item => item !== value);
    // The server also includes each required option in its preference list.
    if (field === 'requiredOptions') draft.preferredOptions = draft.preferredOptions.filter(item => item !== value);
  } else {
    draft[field] = null;
  }
  return draft;
}
