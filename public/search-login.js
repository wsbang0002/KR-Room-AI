function startSearchLogin(onChange, onMessage) {
  const byId = id => document.getElementById(id);
  const signOut = byId('logout-button');
  const channel = 'BroadcastChannel' in window ? new BroadcastChannel('knu-search-session') : null;
  let authenticated = false, canCollect = false;
  let timeout, version = 0, mutating = false;

  function apply(session, reason) {
    clearTimeout(timeout);
    const signedIn = session.authenticated === true && session.expiresAt > Date.now();
    if (signedIn) timeout = setTimeout(expire, session.expiresAt - Date.now());
    signOut.hidden = !signedIn;
    const collectionAllowed = signedIn && session.canCollect !== false;
    if (signedIn === authenticated && collectionAllowed === canCollect) return;
    authenticated = signedIn;
    canCollect = collectionAllowed;
    onChange(signedIn, reason, canCollect);
  }

  function expire() {
    ++version;
    apply({}, 'expired');
  }

  async function sessionRequest(method) {
    const response = await fetch('/api/session', {
      method, credentials:'same-origin', cache:'no-store', redirect:'error', signal:AbortSignal.timeout(10000)
    });
    if (!response.ok) throw new Error('검색 세션을 확인할 수 없어요.');
    return response.json();
  }

  async function refresh() {
    if (mutating) return;
    const current = ++version;
    try {
      const session = await sessionRequest('GET');
      if (current === version) apply(session, 'refresh');
    } catch {
      if (current === version) apply({}, 'refresh');
    }
  }

  signOut.addEventListener('click', async () => {
    if (mutating) return;
    ++version;
    mutating = true;
    signOut.disabled = true;
    apply({}, 'logout');
    signOut.hidden = false;
    try {
      await sessionRequest('DELETE');
      signOut.hidden = true;
      channel?.postMessage('changed');
      byId('query').focus({preventScroll:true});
    } catch { onMessage('로그아웃을 완료하지 못했어요. 로그아웃을 다시 눌러 주세요.'); }
    finally { mutating = false; signOut.disabled = false; }
  });
  channel?.addEventListener('message', refresh);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
  window.addEventListener('pagehide', event => { if (event.persisted) expire(); });
  window.addEventListener('pageshow', event => { if (event.persisted) refresh(); });
  return {initial:refresh(), expire};
}
