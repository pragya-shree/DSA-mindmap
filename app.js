(() => {
  'use strict';

  // Static, public-safe taxonomy (no personal data; loaded from taxonomy.js)
  const PUBLIC_TAX = window.DSA_PUBLIC_TAXONOMY || { topics: [], colors: [], specialPattern: 'Special Tricks & Observations' };
  const TAX = PUBLIC_TAX.topics;
  const COL = PUBLIC_TAX.colors;
  const SPECIAL_PATTERN = PUBLIC_TAX.specialPattern || 'Special Tricks & Observations';
  const isSpecialPat = p => String(p || '').split(' › ')[0] === SPECIAL_PATTERN;
  const ST = ['Not Started', 'Attempted', 'Solved', 'Revision Needed'];
  const DIFFS = ['Easy', 'Medium', 'Hard'];
  const MARK = {
    'Not Started': ['○', '#b4b7d6'],
    'Attempted': ['◐', '#f2c66d'],
    'Solved': ['●', '#9bd69b'],
    'Revision Needed': ['↻', '#E98270']
  };
  const NOTES = [
    ['objective', 'Problem objective'],
    ['observation', 'Main observation'],
    ['hint', 'Hint'],
    ['approach', 'Approach'],
    ['logic', 'Important logic'],
    ['time', 'Time complexity'],
    ['space', 'Space complexity'],
    ['code', 'Code (C++)'],
    ['notes', 'Personal notes and mistakes'],
    ['revnote', 'Revision note']
  ];
  const VIEWS = ['Map', 'List', 'Progress', 'Revision', 'Search', 'Backup'];
  const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  const $ = s => document.querySelector(s);
  const E = s => String(s ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
  const day = (d = new Date()) => d.toLocaleDateString('en-CA');
  const ago = n => { const d = new Date(); d.setDate(d.getDate() - n); return day(d); };
  const isHttpUrl = u => /^https?:\/\//i.test(String(u || '').trim());
  const isDate = s => typeof s === 'string' && DATE_RE.test(s);
  const isUuid = s => typeof s === 'string' && UUID_RE.test(s);

  // Supabase client (public URL + anon/publishable key only; protected by RLS)
  let sb = null;
  let configReady = false;
  let ownerUser = null;
  let isVerifiedOwner = false;
  let mode = 'public'; // 'public' | 'owner'
  let authBootInFlight = null;
  let authMode = 'login'; // 'login' | 'forgot' | 'recovery'

  const isOwnerSession = () => mode === 'owner' && isVerifiedOwner === true;

  // App state (always empty when unauthenticated)
  let S = { q: [], custom: {} };
  // Separate public-safe graph projection (labels & links ONLY; zero personal data)
  let PUB = { q: [], custom: {} };
  let view = innerWidth < 700 ? 'List' : 'Map';
  let open = new Set();
  let sel = '';
  let cur = null;
  let T = { x: 0, y: 0, k: 0 };
  let flt = { text: '', st: '', df: '' };
  let pick = day();
  let localLegacyAvailable = false;
  let localLegacyCount = 0;
  let dismissLegacyBanner = false;

  // Save queue state
  const saveTimers = new Map();
  const dirtyIds = new Set();
  const unsavedNew = new Set();
  let inFlightSaves = 0;

  const pats = i => [...new Set([...TAX[i].p, ...(S.custom[TAX[i].n] || [])])];
  const key = (i, p) => TAX[i].n + '|' + p;
  const inT = i => S.q.filter(q => q.links.some(l => l.startsWith(TAX[i].n + '|')));
  const inP = k => S.q.filter(q => q.links.some(l => l === k || l.startsWith(k + ' › ')));
  const solved = q => !!q.solved;

  function stat(a) {
    const s = a.filter(solved).length;
    const t = a.filter(q => !q.solved && q.status !== 'Not Started').length;
    return { n: a.length, s, t, p: a.length - s - t, pc: a.length ? Math.round(s / a.length * 100) : 0 };
  }
  const line = x => `${x.n} total, ${x.s} solved, ${x.t} attempted, ${x.p} pending, ${x.pc}% complete`;

  let modalClosing = false;
  let linkEditing = false;
  let closeTimer = null;

  // Voice explanations state (owner-only, private storage; never persisted to localStorage)
  const VOICE_BUCKET = 'voice-notes';
  const MAX_AUDIO_BYTES = 26214400; // 25 MB
  const AUDIO_MIME_CANDIDATES = [
    ['audio/webm;codecs=opus', 'audio/webm', 'webm'],
    ['audio/webm', 'audio/webm', 'webm'],
    ['audio/mp4;codecs=mp4a.40.2', 'audio/mp4', 'm4a'],
    ['audio/mp4', 'audio/mp4', 'm4a'],
    ['audio/ogg;codecs=opus', 'audio/ogg', 'ogg']
  ];
  const AUDIO_EXT_MAP = {
    'audio/webm': 'webm',
    'audio/mp4': 'm4a',
    'audio/x-m4a': 'm4a',
    'audio/ogg': 'ogg',
    'audio/mpeg': 'mp3',
    'audio/wav': 'wav',
    'audio/aac': 'aac'
  };
  const recordingsByQ = new Map();
  const voiceLoadingQs = new Set();
  const voiceLoadErrors = new Map();
  const voiceObjectUrls = new Map();
  const voiceAudioLoading = new Set();
  const voiceAudioErrors = new Map();
  let activeVoicePlayId = null;
  let voiceRec = {
    phase: 'idle', // 'idle' | 'requesting' | 'recording' | 'paused' | 'saving' | 'error'
    questionId: null,
    replaceId: null,
    label: '',
    mediaRecorder: null,
    stream: null,
    chunks: [],
    mimeType: 'audio/webm',
    ext: 'webm',
    elapsedMs: 0,
    segmentStartMs: 0,
    timerId: null,
    cancelRequested: false,
    statusMsg: '',
    statusKind: '',
    pendingUpload: null
  };

  function setSync(text, kind = '') {
    const el = $('#sync');
    if (el) {
      el.textContent = text;
      el.className = kind;
    }
    const ms = $('#qm-status');
    if (ms) {
      ms.textContent = text === 'Synced' ? 'Saved' : text;
      ms.className = `qm-status ${kind}`;
    }
  }

  function tally() {
    const el = $('#today');
    if (!el) return;
    if (!isOwnerSession()) {
      el.hidden = true;
      el.style.display = 'none';
      el.textContent = '';
      return;
    }
    const n = S.q.filter(q => q.solved === day()).length;
    el.textContent = `Today ${n}/4`;
    el.hidden = false;
    el.style.display = 'inline';
  }

  function clearPrivateState() {
    resetVoiceRecorderState(true);
    revokeAllVoiceUrls();
    recordingsByQ.clear();
    voiceLoadingQs.clear();
    voiceLoadErrors.clear();
    voiceAudioLoading.clear();
    voiceAudioErrors.clear();
    activeVoicePlayId = null;
    for (const timer of saveTimers.values()) clearTimeout(timer);
    saveTimers.clear();
    dirtyIds.clear();
    unsavedNew.clear();
    inFlightSaves = 0;
    ownerUser = null;
    isVerifiedOwner = false;
    mode = 'public';
    S = { q: [], custom: {} };
    open = new Set();
    sel = '';
    cur = null;
    flt = { text: '', st: '', df: '' };
    localLegacyAvailable = false;
    localLegacyCount = 0;
    dismissLegacyBanner = false;
    if (closeTimer) { clearTimeout(closeTimer); closeTimer = null; }
    modalClosing = false;
    linkEditing = false;
    $('#main').innerHTML = '';
    const backdrop = $('#q-modal-backdrop');
    if (backdrop) {
      backdrop.hidden = true;
      backdrop.classList.remove('is-open', 'is-closing');
    }
    const modal = $('#q-modal');
    if (modal) modal.innerHTML = '';
    $('#nav').innerHTML = '';
    $('#nav').hidden = true;
    $('#menu')?.setAttribute('aria-expanded', 'false');
    setSync('');
    tally();
  }

  function updateModeChrome() {
    const owner = isOwnerSession();
    const previewBadge = $('#preview-badge');
    const loginBtn = $('#owner-login-btn');
    const syncEl = $('#sync');
    const todayEl = $('#today');
    const menuEl = $('#menu');
    const navEl = $('#nav');

    if (previewBadge) previewBadge.hidden = owner;
    if (loginBtn) loginBtn.hidden = owner;
    if (syncEl) syncEl.hidden = !owner;
    if (todayEl) todayEl.hidden = !owner;
    if (menuEl) menuEl.hidden = !owner;
    if (!owner && navEl) {
      navEl.innerHTML = '';
      navEl.hidden = true;
      menuEl?.setAttribute('aria-expanded', 'false');
    }
  }

  function showApp() {
    $('#auth-screen').hidden = true;
    $('#app').hidden = false;
    updateModeChrome();
  }

  function showAuthScreen() {
    $('#app').hidden = false;
    $('#auth-screen').hidden = false;
    const closeBtn = $('#auth-close');
    if (closeBtn) closeBtn.hidden = isOwnerSession();
  }

  function closeLoginOverlay() {
    if (isOwnerSession()) return;
    $('#auth-screen').hidden = true;
    if (window.location.hash === '#login') {
      history.replaceState(null, '', window.location.pathname + window.location.search);
    }
  }

  function openLoginOverlay(message = '', kind = 'err') {
    if (isOwnerSession()) return;
    if (!configReady) {
      renderConfigMissing();
      return;
    }
    authMode = authMode === 'recovery' ? 'recovery' : 'login';
    renderAuthForm(message, kind);
    setTimeout(() => $('#auth-email')?.focus(), 40);
  }

  function enterPublicPreview() {
    mode = 'public';
    isVerifiedOwner = false;
    ownerUser = null;
    S = { q: [], custom: {} };
    view = 'Map';
    updateModeChrome();
    renderPublicMap();
  }

  // Strictly public-safe read-only loader: queries ONLY projection tables
  // (public_graph_patterns & public_graph_nodes) containing labels & hierarchy.
  // Never queries public.questions, custom_patterns, question_recordings, or storage.
  async function loadPublicGraph() {
    if (!sb || isOwnerSession()) return;
    try {
      const [patRes, nodeRes] = await Promise.all([
        sb.from('public_graph_patterns').select('topic, name'),
        sb.from('public_graph_nodes').select('title, links')
      ]);

      const custom = {};
      if (!patRes.error && Array.isArray(patRes.data)) {
        for (const row of patRes.data) {
          const topic = String(row?.topic || '').trim();
          const name = String(row?.name || '').trim();
          if (!topic || !name || !TAX.some(t => t.n === topic)) continue;
          if (!(custom[topic] ||= []).includes(name)) custom[topic].push(name);
        }
      }

      const q = [];
      if (!nodeRes.error && Array.isArray(nodeRes.data)) {
        for (const row of nodeRes.data) {
          const title = String(row?.title || '').trim();
          const links = Array.isArray(row?.links)
            ? row.links.filter(l => typeof l === 'string' && l.includes('|'))
            : [];
          if (!title || !links.length) continue;
          q.push({ title, links });
        }
        // Sort alphabetically so creation/solve order is never exposed
        q.sort((a, b) => a.title.localeCompare(b.title, undefined, { sensitivity: 'base' }));
      }

      PUB = { q, custom };
      if (!isOwnerSession()) drawMap();
    } catch {
      // Silently fall back to static taxonomy.js when offline or before SQL setup
    }
  }

  // --------------------------------------------------------------------------
  // Auth UI
  // --------------------------------------------------------------------------
  function renderAuthMessage(msg, kind = 'err') {
    const box = $('#auth-msg');
    if (!box) return;
    box.hidden = !msg;
    box.textContent = msg || '';
    box.className = `auth-msg ${kind}`;
  }

  function renderConfigMissing() {
    showAuthScreen();
    $('#auth-body').innerHTML = `
      <p class="auth-sub">Supabase configuration is missing.</p>
      <div class="auth-msg info">
        Copy <code>config.example.js</code> to <code>config.js</code> and add your
        <strong>Supabase Project URL</strong> and public <strong>anon / publishable key</strong>.
        Never put your <code>service_role</code> key in frontend code.
      </div>
      <p class="auth-foot">See <code>SUPABASE_SETUP.md</code> for the full owner-only setup guide.</p>
    `;
  }

  function renderAuthForm(message = '', kind = 'err') {
    showAuthScreen();
    const body = $('#auth-body');
    if (authMode === 'recovery') {
      body.innerHTML = `
        <p class="auth-sub">Set a new password for your owner account.</p>
        <form id="auth-form" class="auth-form" autocomplete="off">
          <label for="auth-password">New password</label>
          <input id="auth-password" type="password" minlength="10" required autocomplete="new-password" placeholder="At least 10 characters">
          <label for="auth-password2">Confirm new password</label>
          <input id="auth-password2" type="password" minlength="10" required autocomplete="new-password" placeholder="Repeat password">
          <button id="auth-submit" class="pri auth-btn" type="submit">Update password</button>
        </form>
        <div id="auth-msg" class="auth-msg ${kind}" ${message ? '' : 'hidden'} role="alert">${E(message)}</div>
      `;
    } else if (authMode === 'forgot') {
      body.innerHTML = `
        <p class="auth-sub">Request a password reset link for the authorized owner email.</p>
        <form id="auth-form" class="auth-form">
          <label for="auth-email">Email</label>
          <input id="auth-email" type="email" required autocomplete="email" placeholder="you@example.com">
          <button id="auth-submit" class="pri auth-btn" type="submit">Send reset link</button>
        </form>
        <button id="auth-switch" class="auth-link" type="button" data-mode="login">Back to sign in</button>
        <div id="auth-msg" class="auth-msg ${kind}" ${message ? '' : 'hidden'} role="alert">${E(message)}</div>
        <p class="auth-foot">Public registration is disabled.</p>
      `;
    } else {
      body.innerHTML = `
        <p class="auth-sub">Sign in with your authorized account to access your questions, notes, code, and progress.</p>
        <form id="auth-form" class="auth-form">
          <label for="auth-email">Email</label>
          <input id="auth-email" type="email" required autocomplete="email" placeholder="you@example.com">
          <label for="auth-password">Password</label>
          <input id="auth-password" type="password" required autocomplete="current-password" placeholder="Password">
          <button id="auth-submit" class="pri auth-btn" type="submit">Sign in</button>
        </form>
        <button id="auth-switch" class="auth-link" type="button" data-mode="forgot">Forgot password?</button>
        <div id="auth-msg" class="auth-msg ${kind}" ${message ? '' : 'hidden'} role="alert">${E(message)}</div>
        <p class="auth-foot">Single-owner access enforced by Supabase Auth &amp; Row Level Security. Public registration is disabled.</p>
      `;
    }

    const switchBtn = $('#auth-switch');
    if (switchBtn) {
      switchBtn.onclick = () => {
        authMode = switchBtn.dataset.mode;
        renderAuthForm();
      };
    }

    const form = $('#auth-form');
    if (form) form.onsubmit = handleAuthSubmit;
  }

  async function handleAuthSubmit(e) {
    e.preventDefault();
    const btn = $('#auth-submit');
    btn.disabled = true;
    renderAuthMessage('', 'err');

    try {
      if (authMode === 'recovery') {
        const p1 = $('#auth-password').value;
        const p2 = $('#auth-password2').value;
        if (p1.length < 10) {
          renderAuthMessage('Use a password with at least 10 characters.', 'err');
          return;
        }
        if (p1 !== p2) {
          renderAuthMessage('Passwords do not match.', 'err');
          return;
        }
        const { error } = await sb.auth.updateUser({ password: p1 });
        $('#auth-password').value = '';
        $('#auth-password2').value = '';
        if (error) {
          renderAuthMessage('Could not update password. Try requesting a fresh reset link.', 'err');
          return;
        }
        authMode = 'login';
        const { data } = await sb.auth.getUser();
        if (data?.user) {
          await verifyAndBoot(data.user);
        } else {
          renderAuthForm('Password updated. Sign in with your new password.', 'ok');
        }
        return;
      }

      if (authMode === 'forgot') {
        const email = $('#auth-email').value.trim();
        const redirectTo = window.location.origin + window.location.pathname;
        await sb.auth.resetPasswordForEmail(email, { redirectTo });
        // Always show a generic message so account existence cannot be enumerated.
        renderAuthMessage('If that email is authorized, a password reset link has been sent.', 'ok');
        return;
      }

      // Sign in
      const email = $('#auth-email').value.trim();
      const pwInput = $('#auth-password');
      const password = pwInput.value;
      const { data, error } = await sb.auth.signInWithPassword({ email, password });
      pwInput.value = '';
      if (error || !data?.user) {
        renderAuthMessage('Invalid email or password.', 'err');
        return;
      }
      await verifyAndBoot(data.user);
    } catch {
      renderAuthMessage('Unable to reach authentication server. Check your connection and try again.', 'err');
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  async function verifyAndBoot(user) {
    if (authBootInFlight) return authBootInFlight;
    authBootInFlight = (async () => {
      try {
        // Server-side ownership verification via Postgres SECURITY DEFINER function
        const { data: allowed, error } = await sb.rpc('is_owner');
        if (error || allowed !== true) {
          await sb.auth.signOut({ scope: 'local' });
          clearPrivateState();
          enterPublicPreview();
          loadPublicGraph();
          authMode = 'login';
          renderAuthForm('Access denied. This private tracker is restricted to the authorized owner account.', 'err');
          return;
        }

        ownerUser = user;
        isVerifiedOwner = true;
        mode = 'owner';
        PUB = { q: [], custom: {} };
        open = new Set();
        sel = '';
        view = innerWidth < 700 ? 'List' : 'Map';
        showApp();
        setSync('Loading…');
        await loadState();
        checkLegacyLocalData();
        if (window.location.hash === '#login') {
          history.replaceState(null, '', window.location.pathname + window.location.search);
        }
        render();
      } catch {
        clearPrivateState();
        enterPublicPreview();
        authMode = 'login';
        renderAuthForm('Could not verify access right now. Please try signing in again.', 'err');
      } finally {
        authBootInFlight = null;
      }
    })();
    return authBootInFlight;
  }

  async function signOut() {
    try {
      await flushAllSaves();
    } catch {
      // Proceed with sign-out even if a flush fails
    }
    try {
      await sb?.auth.signOut({ scope: 'local' });
    } catch {
      // Still clear local state
    }
    clearPrivateState();
    enterPublicPreview();
    authMode = 'login';
    $('#auth-screen').hidden = true;
    loadPublicGraph();
  }

  // --------------------------------------------------------------------------
  // Supabase Data Layer (protected server-side by RLS)
  // --------------------------------------------------------------------------
  function fromRow(r) {
    return {
      id: r.id,
      title: r.title || '',
      url: r.url || '',
      platform: r.platform || 'LeetCode',
      diff: DIFFS.includes(r.diff) ? r.diff : 'Medium',
      status: ST.includes(r.status) ? r.status : 'Not Started',
      links: Array.isArray(r.links) ? r.links.filter(Boolean) : [],
      attempted: r.attempted || '',
      solved: r.solved || '',
      revisions: Array.isArray(r.revisions) ? r.revisions.filter(isDate) : [],
      objective: r.objective || '',
      observation: r.observation || '',
      hint: r.hint || '',
      approach: r.approach || '',
      logic: r.logic || '',
      time: r.time_complexity || '',
      space: r.space_complexity || '',
      code: r.code || '',
      notes: r.notes || '',
      revnote: r.revnote || '',
      updated: r.updated_at ? Date.parse(r.updated_at) : Date.now()
    };
  }

  function toRow(q, includeOwner = true) {
    const cleanUrl = String(q.url || '').trim();
    const row = {
      id: q.id,
      title: String(q.title || '').slice(0, 300),
      url: isHttpUrl(cleanUrl) ? cleanUrl : '',
      platform: String(q.platform || 'LeetCode').slice(0, 80),
      diff: DIFFS.includes(q.diff) ? q.diff : 'Medium',
      status: ST.includes(q.status) ? q.status : 'Not Started',
      links: (Array.isArray(q.links) ? q.links.filter(Boolean) : []).slice(0, 100),
      attempted: isDate(q.attempted) ? q.attempted : null,
      solved: isDate(q.solved) ? q.solved : null,
      revisions: Array.isArray(q.revisions) ? q.revisions.filter(isDate) : [],
      objective: String(q.objective || ''),
      observation: String(q.observation || ''),
      hint: String(q.hint || ''),
      approach: String(q.approach || ''),
      logic: String(q.logic || ''),
      time_complexity: String(q.time || ''),
      space_complexity: String(q.space || ''),
      code: String(q.code || ''),
      notes: String(q.notes || ''),
      revnote: String(q.revnote || '')
    };
    if (includeOwner && ownerUser?.id) row.owner_id = ownerUser.id;
    return row;
  }

  async function loadState() {
    if (!isOwnerSession() || !sb) return;
    const [qRes, pRes] = await Promise.all([
      sb.from('questions').select('*').order('created_at', { ascending: true }),
      sb.from('custom_patterns').select('topic, name').order('created_at', { ascending: true })
    ]);

    if (qRes.error || pRes.error) {
      setSync('Load failed', 'err');
      return;
    }

    const custom = {};
    for (const row of pRes.data || []) {
      (custom[row.topic] ||= []).push(row.name);
    }

    S = {
      q: (qRes.data || []).map(fromRow),
      custom
    };
    setSync('Synced', 'ok');
  }

  function queueSave(q) {
    if (!isOwnerSession() || !sb || !q) return;
    dirtyIds.add(q.id);
    setSync('Saving…');
    if (saveTimers.has(q.id)) clearTimeout(saveTimers.get(q.id));
    saveTimers.set(q.id, setTimeout(() => {
      saveTimers.delete(q.id);
      persistQuestion(q);
    }, 450));
  }

  async function persistQuestion(q) {
    if (!isOwnerSession() || !sb || !q) return true;
    if (!Array.isArray(q.links) || q.links.length === 0) return false;
    inFlightSaves++;
    try {
      const row = toRow(q, true);
      const { data, error } = await sb
        .from('questions')
        .upsert(row, { onConflict: 'id' })
        .select('updated_at')
        .single();
      if (error) {
        if (error.code === 'PGRST301' || error.status === 401) {
          setSync('Session expired', 'err');
          await signOut();
          return false;
        }
        setSync('Save failed', 'err');
        return false;
      }
      if (data?.updated_at) q.updated = Date.parse(data.updated_at);
      unsavedNew.delete(q.id);
      dirtyIds.delete(q.id);
      return true;
    } catch {
      setSync('Offline / save failed', 'err');
      return false;
    } finally {
      inFlightSaves--;
      if (inFlightSaves === 0 && dirtyIds.size === 0 && saveTimers.size === 0) {
        setSync('Synced', 'ok');
      }
    }
  }

  async function flushAllSaves() {
    for (const [id, timer] of saveTimers.entries()) {
      clearTimeout(timer);
      saveTimers.delete(id);
    }
    const ids = [...dirtyIds];
    await Promise.all(ids.map(id => {
      const q = S.q.find(item => item.id === id);
      return q ? persistQuestion(q) : Promise.resolve(true);
    }));
  }

  async function deleteQuestionFromCloud(id) {
    if (!isOwnerSession() || !sb) return false;
    if (saveTimers.has(id)) {
      clearTimeout(saveTimers.get(id));
      saveTimers.delete(id);
    }
    dirtyIds.delete(id);
    if (unsavedNew.delete(id)) return true;

    setSync('Deleting…');
    const { error } = await sb.from('questions').delete().eq('id', id);
    if (error) {
      setSync('Delete failed', 'err');
      return false;
    }
    setSync('Synced', 'ok');
    return true;
  }

  async function addCustomPatternToCloud(topic, name) {
    if (!isOwnerSession() || !sb) return { ok: false, msg: 'Owner sign-in required.' };
    const clean = name.trim().replace(/[,|]/g, ' ').slice(0, 160);
    if (!clean) return { ok: false, msg: 'Enter a pattern name.' };
    const i = TAX.findIndex(t => t.n === topic);
    if (i < 0) return { ok: false, msg: 'Choose a valid topic.' };
    if (pats(i).includes(clean)) return { ok: false, msg: `"${clean}" already exists.` };

    setSync('Saving…');
    const { error } = await sb.from('custom_patterns').insert({
      owner_id: ownerUser.id,
      topic,
      name: clean
    });
    if (error) {
      setSync('Save failed', 'err');
      return { ok: false, msg: 'Could not save pattern.' };
    }
    (S.custom[topic] ||= []).push(clean);
    setSync('Synced', 'ok');
    return { ok: true, msg: `Added ${clean}.` };
  }

  function normalizeImportedQuestion(raw) {
    if (!raw || typeof raw !== 'object' || !Array.isArray(raw.links)) return null;
    if (!ST.includes(raw.status)) return null;
    const links = raw.links.filter(l => typeof l === 'string' && l.includes('|'));
    if (!links.length) return null;
    const url = typeof raw.url === 'string' && isHttpUrl(raw.url) ? raw.url.trim() : '';
    return {
      id: isUuid(raw.id) ? raw.id : crypto.randomUUID(),
      title: String(raw.title || '').slice(0, 300),
      url,
      platform: String(raw.platform || 'LeetCode').slice(0, 80),
      diff: DIFFS.includes(raw.diff) ? raw.diff : 'Medium',
      status: raw.status,
      links,
      attempted: isDate(raw.attempted) ? raw.attempted : '',
      solved: isDate(raw.solved) ? raw.solved : '',
      revisions: Array.isArray(raw.revisions) ? raw.revisions.filter(isDate) : [],
      objective: String(raw.objective || ''),
      observation: String(raw.observation || ''),
      hint: String(raw.hint || ''),
      approach: String(raw.approach || ''),
      logic: String(raw.logic || ''),
      time: String(raw.time || raw.time_complexity || ''),
      space: String(raw.space || raw.space_complexity || ''),
      code: String(raw.code || ''),
      notes: String(raw.notes || ''),
      revnote: String(raw.revnote || ''),
      updated: typeof raw.updated === 'number' ? raw.updated : Date.now()
    };
  }

  async function mergeAndPersistBackup(d) {
    if (!isOwnerSession() || !sb) throw new Error('Owner sign-in required');
    if (!d || !Array.isArray(d.q)) throw new Error('Invalid backup');
    const toUpsert = [];
    for (const raw of d.q) {
      const q = normalizeImportedQuestion(raw);
      if (!q) continue;
      const existing = S.q.find(z => z.id === q.id);
      if (!existing) {
        toUpsert.push(q);
      } else if ((q.updated || 0) > (existing.updated || 0)) {
        toUpsert.push(q);
      }
    }

    const patternRows = [];
    for (const topic of Object.keys(d.custom || {})) {
      if (!TAX.some(t => t.n === topic) || !Array.isArray(d.custom[topic])) continue;
      for (const name of d.custom[topic]) {
        const clean = String(name || '').trim().replace(/[,|]/g, ' ').slice(0, 160);
        if (!clean) continue;
        if (!(S.custom[topic] || []).includes(clean)) {
          patternRows.push({ owner_id: ownerUser.id, topic, name: clean });
        }
      }
    }

    setSync('Importing…');

    // Batch upsert questions
    const chunkSize = 50;
    for (let i = 0; i < toUpsert.length; i += chunkSize) {
      const chunk = toUpsert.slice(i, i + chunkSize).map(q => toRow(q, true));
      const { error } = await sb.from('questions').upsert(chunk, { onConflict: 'id' });
      if (error) {
        setSync('Import failed', 'err');
        throw error;
      }
    }

    if (patternRows.length) {
      const { error } = await sb
        .from('custom_patterns')
        .upsert(patternRows, { onConflict: 'owner_id,topic,name', ignoreDuplicates: true });
      if (error) {
        setSync('Import failed', 'err');
        throw error;
      }
    }

    await loadState();
    return { questions: toUpsert.length, patterns: patternRows.length };
  }

  // Strictly read-only peek at legacy browser IndexedDB ONLY after owner login
  async function readLegacyIndexedDb() {
    if (!isOwnerSession() || !('indexedDB' in window)) return null;
    try {
      if (indexedDB.databases) {
        const list = await indexedDB.databases();
        if (!list.some(db => db.name === 'dsa-map')) return null;
      } else {
        return null;
      }
      return await new Promise(resolve => {
        const req = indexedDB.open('dsa-map');
        req.onerror = () => resolve(null);
        req.onsuccess = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains('d')) {
            db.close();
            return resolve(null);
          }
          const get = db.transaction('d', 'readonly').objectStore('d').get('state');
          get.onerror = () => { db.close(); resolve(null); };
          get.onsuccess = () => {
            const val = get.result;
            db.close();
            resolve(val && Array.isArray(val.q) ? val : null);
          };
        };
      });
    } catch {
      return null;
    }
  }

  async function checkLegacyLocalData() {
    const legacy = await readLegacyIndexedDb();
    if (legacy && legacy.q.length > 0) {
      localLegacyAvailable = true;
      localLegacyCount = legacy.q.length;
      if (view !== 'Map') render();
      else {
        // Show subtle banner on List/Backup; don't disturb SVG canvas
        if (view === 'Backup') render();
      }
    }
  }

  async function migrateLegacyData(msgEl) {
    const legacy = await readLegacyIndexedDb();
    if (!legacy) {
      if (msgEl) msgEl.textContent = 'No local browser data found.';
      return;
    }
    try {
      const res = await mergeAndPersistBackup(legacy);
      localLegacyAvailable = false;
      dismissLegacyBanner = true;
      tally();
      if (msgEl) msgEl.textContent = `Migrated ${res.questions} questions and ${res.patterns} custom patterns to Supabase.`;
      render();
      const afterMsg = $('#msg');
      if (afterMsg) afterMsg.textContent = `Migrated ${res.questions} questions and ${res.patterns} custom patterns to Supabase.`;
    } catch {
      if (msgEl) msgEl.textContent = 'Migration failed. Export a JSON backup and try restoring instead.';
    }
  }

  // --------------------------------------------------------------------------
  // Mindmap & Views (Public Read-Only Graph vs. Private Owner Workspace)
  // --------------------------------------------------------------------------
  const publicPats = i => [...new Set([...TAX[i].p, ...(PUB.custom[TAX[i].n] || [])])];
  const publicInP = k => PUB.q.filter(q => q.links.some(l => l === k || l.startsWith(k + ' › ')));

  function isValidPublicNodeId(id) {
    if (!id || typeof id !== 'string') return false;
    if (id.startsWith('pq:')) {
      const idx = Number(id.slice(3));
      return Number.isInteger(idx) && idx >= 0 && idx < PUB.q.length;
    }
    if (id[0] === 't' && !id.includes('|')) {
      const idx = Number(id.slice(1));
      return Number.isInteger(idx) && idx >= 0 && idx < TAX.length;
    }
    if (id.includes('|')) {
      const sep = id.indexOf('|');
      const topicName = id.slice(0, sep);
      const patName = id.slice(sep + 1);
      const idx = TAX.findIndex(t => t.n === topicName);
      return idx >= 0 && publicPats(idx).includes(patName);
    }
    return false;
  }

  function publicTree() {
    const node = (id, label, color, kids, a, extra) => ({ id, label, color, kids, a, ...extra });
    return TAX.map((t, i) => {
      const id = 't' + i;
      const c = COL[i];
      const topicPats = publicPats(i);
      const pn = p => {
        const k = key(i, p);
        const subs = topicPats.filter(z => z.startsWith(p + ' › ')).map(pn);
        const qs = open.has(k)
          ? publicInP(k)
              .filter(q => q.links.includes(k))
              .map(q => {
                const pqIdx = PUB.q.indexOf(q);
                return node('pq:' + pqIdx, `◦ ${q.title}`, '#9fa6cf', [], 'pq:' + pqIdx, { pubQ: 1 });
              })
          : [];
        return node(k, p.split(' › ').pop(), c, [...subs, ...qs], 'o:' + k, isSpecialPat(p) ? { special: 1 } : undefined);
      };
      return node(
        id,
        t.n,
        c,
        open.has(id) ? topicPats.filter(p => !p.includes(' › ')).map(pn) : [],
        'o:' + id,
        { top: 1 }
      );
    });
  }

  function tree() {
    if (!isOwnerSession()) return publicTree();
    const node = (id, label, color, kids, a, extra) => ({ id, label, color, kids, a, ...extra });
    return TAX.map((t, i) => {
      const x = stat(inT(i));
      const id = 't' + i;
      const c = COL[i];
      const pn = p => {
        const k = key(i, p);
        const y = stat(inP(k));
        const subs = pats(i).filter(z => z.startsWith(p + ' › ')).map(pn);
        const qs = open.has(k)
          ? [
              ...inP(k).filter(q => q.links.includes(k)).map(q =>
                node('q', `${MARK[q.status][0]} ${q.title || 'Untitled question'}`, MARK[q.status][1], [], 'q:' + q.id)
              ),
              node('add', '+ Add question', c, [], 'add:' + k)
            ]
          : [];
        return node(k, `${p.split(' › ').pop()}  ${y.n}`, c, [...subs, ...qs], 'o:' + k, isSpecialPat(p) ? { special: 1 } : undefined);
      };
      return node(id, `${t.n}  ${x.n}`, c, open.has(id) ? pats(i).filter(p => !p.includes(' › ')).map(pn) : [], 'o:' + id, { top: 1 });
    });
  }

  function renderPublicMap() {
    const m = $('#main');
    if (!m) return;
    if (!$('#map')) {
      m.innerHTML = `<svg id="map" aria-label="DSA mindmap (read-only preview)"><g id="vp"></g></svg><div class="tools"><button data-z="1.25" aria-label="Zoom in">+</button><button data-z=".8" aria-label="Zoom out">&minus;</button><button data-z="fit">Fit</button><button data-z="fold">Collapse all</button></div><div class="info" hidden></div>`;
      T.k ||= 1;
      wire();
    }
    drawMap();
    fit();
  }

  function drawMap() {
    let out = '';
    const W = n => n.label.length * (n.top ? 9 : 8) + 30 + (n.special ? 20 : 0);
    const size = n => (n.h = Math.max(n.top ? 50 : 40, n.kids.reduce((s, k) => s + size(k), 0)));
    const bulbIcon = (bx, by) =>
      `<g transform="translate(${bx} ${by})" fill="none" stroke="#f2c66d" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M0-5.2a4 4 0 0 0-2.4 7.2c.5.4.8 1 .8 1.6h3.2c0-.6.3-1.2.8-1.6A4 4 0 0 0 0-5.2Z" fill="#f2c66d" fill-opacity=".22"/><line x1="-1.5" y1="5.2" x2="1.5" y2="5.2"/></g>`;
    const place = (n, x, y, d, px, py) => {
      const w = W(n);
      const sx = d > 0 ? x : x - w;
      const m = (px + x) / 2;
      const dash = n.special ? ' stroke-dasharray="5 3"' : '';
      const cls = n.special ? ' class="node-special"' : (n.pubQ ? ' class="node-pub-q"' : '');
      const fill = n.top ? n.color : (n.special ? '#121f66' : '#0b1756');
      const rectExtra = n.special ? ' stroke-dasharray="5 3" stroke-width="1.5"' : '';
      const icon = n.special ? bulbIcon(sx + 16, y - 0.5) : '';
      const tx = n.special ? sx + w / 2 + 9 : sx + w / 2;
      out += `<path d="M${px} ${py}C${m} ${py} ${m} ${y} ${x} ${y}" fill="none" stroke="${n.color}" stroke-width="${n.top ? 4 : 2}"${dash} opacity=".75"/><g data-a="${E(n.a)}"${cls} tabindex="0" role="button"><rect x="${sx}" y="${y - (n.top ? 19 : 15)}" width="${w}" height="${n.top ? 38 : 30}" rx="${n.top ? 19 : 15}" fill="${fill}" stroke="${n.color}"${rectExtra}/>${icon}<text x="${tx}" y="${y + 5}" text-anchor="middle" ${n.top ? 'style="fill:#020C45;font-weight:700"' : ''}>${E(n.label)}</text></g>`;
      let cy = y - n.kids.reduce((s, k) => s + k.h, 0) / 2;
      for (const k of n.kids) {
        place(k, x + d * (w + 46), cy + k.h / 2, d, x + d * w, y);
        cy += k.h;
      }
    };
    const t = tree();
    [[t.slice(0, 8), 1], [t.slice(8), -1]].forEach(([g, d]) => {
      g.forEach(size);
      const gap = 10;
      let y = -g.reduce((s, n) => s + n.h + gap, 0) / 2;
      for (const n of g) {
        place(n, d * 190, y + n.h / 2, d, d * 80, 0);
        y += n.h + gap;
      }
    });
    const vp = $('#vp');
    if (!vp) return;
    vp.innerHTML = out + `<ellipse rx="112" ry="62" fill="none" stroke="#E98270" stroke-opacity=".35" stroke-width="2"/><ellipse rx="100" ry="52" fill="#F5EBDD" stroke="#E98270" stroke-width="5"/><text text-anchor="middle" y="9" style="fill:#020C45;font:400 26px 'Kaushan Script',cursive">DSA Patterns</text>`;
    move();
    info();
    floor();
  }

  const move = () => $('#vp')?.setAttribute('transform', `translate(${T.x} ${T.y}) scale(${T.k})`);

  function info() {
    const el = $('.info');
    if (!el) return;
    if (!isOwnerSession()) {
      if (!sel || !isValidPublicNodeId(sel)) {
        el.hidden = true;
        return;
      }
      let title = '';
      let detail = 'Public Read-Only Preview';
      if (sel.startsWith('pq:')) {
        const pq = PUB.q[Number(sel.slice(3))];
        if (!pq) { el.hidden = true; return; }
        const pathLabel = pq.links.map(l => l.replace('|', ' › ')).join(' · ');
        title = pq.title;
        detail = `${pathLabel} · Public Read-Only Preview · Sign in as owner for notes & details`;
      } else if (sel[0] === 't' && !sel.includes('|')) {
        const topicIdx = Number(sel.slice(1));
        const topic = TAX[topicIdx];
        if (!topic) { el.hidden = true; return; }
        const count = publicPats(topicIdx).filter(p => !p.includes(' › ')).length;
        title = topic.n;
        detail = `${count} patterns · Public Read-Only Preview`;
      } else {
        const sep = sel.indexOf('|');
        const topicName = sel.slice(0, sep);
        const patName = sel.slice(sep + 1);
        const topicIdx = TAX.findIndex(t => t.n === topicName);
        if (topicIdx < 0) { el.hidden = true; return; }
        const subCount = publicPats(topicIdx).filter(z => z.startsWith(patName + ' › ')).length;
        title = `${topicName} › ${patName}`;
        detail = subCount
          ? `${subCount} sub-patterns · Public Read-Only Preview`
          : 'Public Read-Only Preview · Owner login required for notes & details';
      }
      el.hidden = false;
      el.innerHTML = `<b>${E(title)}</b><small class="info-sub">${E(detail)}</small>`;
      return;
    }

    let a = S.q;
    let n = 'All questions';
    if (sel[0] === 't' && !sel.includes('|')) {
      a = inT(+sel.slice(1));
      n = TAX[+sel.slice(1)].n;
    } else if (sel) {
      a = inP(sel);
      n = sel.replace('|', ', ');
    }
    const x = stat(a);
    el.hidden = !sel;
    el.innerHTML = `<b>${E(n)}</b><div class="bar"><i style="width:${x.pc}%"></i></div><small>${line(x)}</small>`;
  }

  function fitK() {
    const r = $('#map').getBoundingClientRect();
    const b = $('#vp').getBBox();
    return Math.min(1.3, r.width / (b.width + 30), (r.height - 140) / b.height);
  }

  const floor = () => {
    const b = $('[data-z=".8"]');
    if (b) b.hidden = T.k <= fitK() * 1.01;
  };

  function zoom(f, cx, cy) {
    const r = $('#map').getBoundingClientRect();
    cx ??= r.width / 2;
    cy ??= r.height / 2;
    const k = Math.min(2.5, Math.max(Math.min(fitK(), T.k), T.k * f));
    T.x = cx - (cx - T.x) * k / T.k;
    T.y = cy - (cy - T.y) * k / T.k;
    T.k = k;
    move();
    floor();
  }

  function fit() {
    const m = $('#map');
    const vp = $('#vp');
    if (!m || !vp) return;
    const r = m.getBoundingClientRect();
    const b = vp.getBBox();
    if (r.width < 50 || r.height < 200) return;
    T.k = fitK();
    T.x = r.width / 2 - (b.x + b.width / 2) * T.k;
    T.y = r.height / 2 - (b.y + b.height / 2) * T.k;
    move();
    floor();
  }

  function wire() {
    const m = $('#map');
    const P = new Map();
    new ResizeObserver(() => m.isConnected && fit()).observe(m);
    let moved = 0;
    let down = null;
    m.onpointerdown = e => {
      P.set(e.pointerId, e);
      moved = 0;
      down = e.target.closest('[data-a]');
    };
    m.onpointermove = e => {
      const o = P.get(e.pointerId);
      if (!o) return;
      const other = [...P.values()].find(p => p.pointerId !== e.pointerId);
      if (other) {
        const d = a => Math.hypot(a.clientX - other.clientX, a.clientY - other.clientY);
        const r = m.getBoundingClientRect();
        zoom(d(e) / d(o) || 1, other.clientX - r.left, other.clientY - r.top);
        moved = 9;
      } else {
        T.x += e.clientX - o.clientX;
        T.y += e.clientY - o.clientY;
        moved += Math.abs(e.clientX - o.clientX) + Math.abs(e.clientY - o.clientY);
        move();
      }
      P.set(e.pointerId, e);
    };
    m.onpointerup = e => {
      P.delete(e.pointerId);
      if (moved < 6 && down) act(down.dataset.a);
    };
    m.onpointercancel = m.onpointerleave = e => P.delete(e.pointerId);
    m.onkeydown = e => {
      const g = e.target.closest('[data-a]');
      if (g && e.key === 'Enter') act(g.dataset.a);
    };
    m.onwheel = e => {
      e.preventDefault();
      const r = m.getBoundingClientRect();
      zoom(e.deltaY < 0 ? 1.12 : 0.89, e.clientX - r.left, e.clientY - r.top);
    };
  }

  function act(a) {
    const i = a.indexOf(':');
    const t = a.slice(0, i);
    const v = a.slice(i + 1);

    // Public preview allows ONLY expanding/collapsing branches and neutral
    // selection of public question title nodes (never opens modals or private data).
    if (!isOwnerSession()) {
      if (t === 'pq') {
        const id = 'pq:' + v;
        if (!isValidPublicNodeId(id)) return;
        sel = id;
        info();
        return;
      }
      if (t !== 'o' || !isValidPublicNodeId(v)) return;
      sel = v;
      open.has(v) ? open.delete(v) : open.add(v);
      drawMap();
      return;
    }

    if (t === 'q') return edit(v);
    if (t === 'add') {
      const q = {
        id: crypto.randomUUID(),
        title: '',
        url: '',
        platform: 'LeetCode',
        diff: 'Medium',
        status: 'Not Started',
        links: [v],
        attempted: '',
        solved: '',
        revisions: [],
        objective: '',
        observation: '',
        hint: '',
        approach: '',
        logic: '',
        time: '',
        space: '',
        code: '',
        notes: '',
        revnote: '',
        updated: Date.now()
      };
      S.q.push(q);
      unsavedNew.add(q.id);
      return edit(q.id);
    }
    sel = v;
    open.has(v) ? open.delete(v) : open.add(v);
    view === 'Map' ? drawMap() : render();
  }

  const rows = a => a.map(q =>
    `<div class="row"><span style="color:${MARK[q.status][1]}">${MARK[q.status][0]} ${E(q.status)}</span><b tabindex="0" data-a="q:${E(q.id)}">${E(q.title || 'Untitled question')}</b><small class="mute">${E(q.diff)}, ${E(q.links.map(l => l.replace('|', ' / ')).join('; '))}. Revised ${q.revisions.length}×</small>${view === 'Revision' && q.status === 'Revision Needed' ? `<button data-rev="${E(q.id)}">Mark revised</button><small>${E(q.revnote)}</small>` : ''}</div>`
  ).join('') || '<p class="mute">Nothing here yet. Add a question from any pattern on the map or list.</p>';

  function results() {
    const res = $('#res');
    if (!res) return;
    const t = flt.text.toLowerCase();
    const a = S.q.filter(q =>
      (!t || [q.title, q.diff, q.status, ...q.links].join(' ').toLowerCase().includes(t)) &&
      (!flt.df || q.diff === flt.df) &&
      (!flt.st || (flt.st === 'Solved' ? solved(q) : flt.st === 'Pending' ? !q.solved && q.status === 'Not Started' : q.status === flt.st))
    );
    res.innerHTML = rows(a);
  }

  function progress() {
    const days = new Set(S.q.map(q => q.solved).filter(Boolean));
    let cs = 0;
    let i = days.has(day()) ? 0 : 1;
    while (days.has(ago(i++))) cs++;
    let best = 0;
    let run = 0;
    let prev = 0;
    [...days].sort().forEach(d => {
      const n = Date.parse(d) / 864e5;
      run = n - prev === 1 ? run + 1 : 1;
      prev = n;
      best = Math.max(best, run);
    });
    const cnt = d => S.q.filter(q => q.solved === d).length;
    const td = cnt(day());
    const x = stat(S.q);
    const wk = [6, 5, 4, 3, 2, 1, 0].map(ago);
    const mon = S.q.filter(q => q.solved.startsWith(day().slice(0, 7))).length;
    const goal = 4 * +day().slice(8);
    const st = (v, l) => `<div><b>${E(v)}</b>${E(l)}</div>`;
    const off = new Date().getDay();
    const cells = [];
    for (let n = 52 * 7 + off; n >= 0; n--) {
      const d = ago(n);
      const c = cnt(d) + S.q.filter(q => q.revisions.includes(d)).length;
      cells.push(`<i data-day="${d}" title="${d}: ${c}" style="${c ? `background:var(--coral);opacity:${Math.min(1, 0.25 + c * 0.19)}` : ''}"></i>`);
    }
    return `<h2>Commit 45: four a day</h2><div class="stats">${st(td + '/4', 'solved today')}${st(Math.max(0, 4 - td), 'left today')}${st(x.s, 'total solved')}${st(x.t, 'attempted, unsolved')}${st(x.pc + '%', 'complete')}${st(cs, 'day streak')}${st(best, 'longest streak')}</div>
    <h3>Last 7 days</h3>${wk.map(d => `<div class="row"><span>${d}</span><div class="bar" style="flex:1"><i style="width:${Math.min(100, cnt(d) * 25)}%"></i></div>${cnt(d)}/4</div>`).join('')}
    <p>This month: ${mon} solved of a ${goal} target to date.</p><div class="heat">${cells.join('')}</div>
    <h3>${E(pick)}</h3>${rows(S.q.filter(q => [q.solved, q.attempted, ...q.revisions].includes(pick)))}`;
  }

  function renderNav() {
    const email = ownerUser?.email ? `<div class="nav-user">${E(ownerUser.email)}</div>` : '';
    $('#nav').innerHTML =
      VIEWS.map(v => `<button data-v="${v}" class="${v === view ? 'on' : ''}">${v}</button>`).join('') +
      `<div class="nav-sep"></div>${email}<button data-logout="1" class="danger">Sign out</button>`;
  }

  function render() {
    if (!isOwnerSession()) {
      renderPublicMap();
      return;
    }
    updateModeChrome();
    renderNav();
    tally();
    const m = $('#main');
    if (view === 'Map') {
      m.innerHTML = `<svg id="map" aria-label="DSA mindmap"><g id="vp"></g></svg><div class="tools"><button data-z="1.25" aria-label="Zoom in">+</button><button data-z=".8" aria-label="Zoom out">&minus;</button><button data-z="fit">Fit</button><button data-z="fold">Collapse all</button></div><div class="info"></div>`;
      T.k ||= 1;
      wire();
      drawMap();
      fit();
      return;
    }

    const legacyBanner = localLegacyAvailable && !dismissLegacyBanner
      ? `<div class="migrate-banner"><p>Found <strong>${localLegacyCount}</strong> question(s) in this browser's old local storage. Migrate them into your private Supabase database?</p><button class="pri" data-migrate="1">Migrate now</button><button data-dismiss-migrate="1">Later</button></div>`
      : '';

    let h = '';
    if (view === 'List') {
      const bulb = '<svg class="list-bulb" viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M8 2a4.2 4.2 0 0 0-2.5 7.6c.5.4.9 1 .9 1.7h3.2c0-.7.4-1.3.9-1.7A4.2 4.2 0 0 0 8 2Z" fill="#f2c66d" fill-opacity=".28" stroke="#f2c66d" stroke-width="1.3"/><line x1="6.3" y1="13.2" x2="9.7" y2="13.2" stroke="#f2c66d" stroke-width="1.3" stroke-linecap="round"/></svg>';
      const html = n => n.a.startsWith('o:')
        ? `<details ${open.has(n.id) ? 'open' : ''}${n.special ? ' class="special-pat"' : ''}><summary data-sum="${E(n.id)}" style="color:${n.color}">${n.special ? bulb : ''}${E(n.label)}</summary>${n.kids.map(html).join('')}</details>`
        : `<div class="row"><b data-a="${E(n.a)}" tabindex="0" style="color:${n.color}">${E(n.label)}</b></div>`;
      h = legacyBanner + tree().map(html).join('');
    }
    if (view === 'Progress') h = progress();
    if (view === 'Revision') {
      h = `<h2>Waiting for revision</h2>${rows(S.q.filter(q => q.status === 'Revision Needed'))}<h2 style="margin-top:24px">Revised before</h2>${rows(S.q.filter(q => q.revisions.length && q.status !== 'Revision Needed'))}`;
    }
    if (view === 'Search') {
      const o = (k, a, l) => `<select data-f="${k}"><option value="">${l}</option>${a.map(v => `<option ${flt[k] === v ? 'selected' : ''}>${v}</option>`).join('')}</select>`;
      h = `<input data-f="text" placeholder="Title, topic or pattern" aria-label="Search" value="${E(flt.text)}"> ${o('st', ['Solved', 'Attempted', 'Pending', 'Revision Needed'], 'Any status')} ${o('df', DIFFS, 'Any difficulty')}<div id="res"></div>`;
    }
    if (view === 'Backup') {
      h = `${legacyBanner}
      <div class="card">
        <h2>Backup and restore</h2>
        <p class="mute">Your data is stored privately in Supabase and synced across devices after login. Export JSON backups anytime.</p>
        <p>
          <button class="pri" data-x="1">Export JSON file</button>
          <button data-show="1">Show JSON to copy</button>
          ${localLegacyAvailable ? '<button data-migrate="1">Migrate old browser data</button>' : ''}
        </p>
        <p><label>Restore from a file (merges into Supabase, never deletes)<br><input type="file" id="imp" accept=".json,application/json"></label></p>
        <p id="msg" role="status"></p>
        <textarea id="raw" rows="10" style="width:100%" hidden readonly aria-label="Backup JSON"></textarea>
      </div>
      <div class="card">
        <h2>Add a pattern</h2>
        <p>
          <select id="nt" aria-label="Topic">${TAX.map(t => `<option>${E(t.n)}</option>`).join('')}</select>
          <input id="np" placeholder="Pattern name" aria-label="Pattern name">
          <button class="pri" data-np="1">Add pattern</button>
        </p>
        <p id="np-msg" class="mute" role="status"></p>
      </div>`;
    }
    m.innerHTML = `<div class="page">${h}</div>`;
    if (view === 'Search') results();
  }

  const hi = c => E(c).replace(/&#34;/g, '"').replace(/(\/\/[^\n]*)|("[^"\n]*")|\b(int|long|char|bool|void|auto|const|for|while|if|else|return|class|struct|public|private|vector|string|using|namespace|include|break|continue)\b|(?<![&#\w])(\d+)\b/g, (m, cmt, s, k, n) => `<span class="${cmt ? 'c' : s ? 's' : k ? 'k' : 'n'}">${m}</span>`);

  function linkHostLabel(url) {
    try {
      return new URL(url).hostname.replace(/^www\./, '');
    } catch {
      return 'Open link';
    }
  }

  function renderModalLinkArea(q) {
    const cleanUrl = String(q.url || '').trim();
    const valid = isHttpUrl(cleanUrl);
    if (valid && !linkEditing) {
      return `<a class="qm-link-pill" href="${E(cleanUrl)}" target="_blank" rel="noopener noreferrer">${E(linkHostLabel(cleanUrl))} &#8599;</a>
        <button type="button" class="qm-link-action" data-url-edit="1">Edit</button>
        <button type="button" class="qm-link-action" data-url-clear="1">Remove</button>`;
    }
    const invalidHint = cleanUrl && !valid ? '<span class="qm-url-err">Include https://</span>' : '';
    return `<input id="qm-url" class="qm-link-input" type="url" data-k="url" value="${E(q.url || '')}" placeholder="Optional question link (https://leetcode.com/...)" aria-label="External question link">
      ${valid ? `<a class="qm-link-pill" href="${E(cleanUrl)}" target="_blank" rel="noopener noreferrer">Open &#8599;</a>` : ''}
      ${cleanUrl ? '<button type="button" class="qm-link-action" data-url-clear="1">Remove</button>' : ''}
      ${invalidHint}`;
  }

  // --------------------------------------------------------------------------
  // Voice Explanations (MediaRecorder + Private Supabase Storage + RLS)
  // --------------------------------------------------------------------------
  const isVoiceSupported = () =>
    typeof navigator !== 'undefined' &&
    !!navigator.mediaDevices &&
    typeof navigator.mediaDevices.getUserMedia === 'function' &&
    typeof window.MediaRecorder !== 'undefined';

  function formatDuration(totalSeconds) {
    const s = Math.max(0, Math.floor(Number(totalSeconds) || 0));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const sec = s % 60;
    const mm = String(m).padStart(2, '0');
    const ss = String(sec).padStart(2, '0');
    return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
  }

  function formatRecDate(iso) {
    const d = iso ? new Date(iso) : new Date();
    if (Number.isNaN(d.getTime())) return '';
    return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
  }

  function normalizeAudioMime(raw) {
    const base = String(raw || '').split(';')[0].trim().toLowerCase();
    if (AUDIO_EXT_MAP[base]) {
      return { uploadMime: base, ext: AUDIO_EXT_MAP[base] };
    }
    if (base.includes('mp4') || base.includes('m4a')) return { uploadMime: 'audio/mp4', ext: 'm4a' };
    if (base.includes('ogg')) return { uploadMime: 'audio/ogg', ext: 'ogg' };
    if (base.includes('mpeg') || base.includes('mp3')) return { uploadMime: 'audio/mpeg', ext: 'mp3' };
    if (base.includes('wav')) return { uploadMime: 'audio/wav', ext: 'wav' };
    if (base.includes('aac')) return { uploadMime: 'audio/aac', ext: 'aac' };
    return { uploadMime: 'audio/webm', ext: 'webm' };
  }

  function pickAudioMime() {
    if (typeof window.MediaRecorder?.isTypeSupported === 'function') {
      for (const [recorderMime, uploadMime, ext] of AUDIO_MIME_CANDIDATES) {
        try {
          if (window.MediaRecorder.isTypeSupported(recorderMime)) {
            return { recorderMime, uploadMime, ext };
          }
        } catch {
          // Try next candidate
        }
      }
    }
    return { recorderMime: '', uploadMime: 'audio/webm', ext: 'webm' };
  }

  function getMicErrorMessage(err) {
    const name = err?.name || '';
    if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
      return 'Microphone permission denied. Allow mic access in your browser settings and try again.';
    }
    if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
      return 'No microphone detected. Connect a microphone and try again.';
    }
    if (name === 'NotReadableError' || name === 'TrackStartError') {
      return 'Microphone is busy in another app. Close it and try again.';
    }
    if (name === 'SecurityError') {
      return 'Microphone requires HTTPS or localhost.';
    }
    return 'Could not start microphone recording.';
  }

  function isMissingVoiceTableError(err) {
    const code = err?.code || '';
    return code === '42P01' || code === 'PGRST205';
  }

  function voiceElapsedMs() {
    const active = voiceRec.phase === 'recording' && voiceRec.segmentStartMs
      ? Date.now() - voiceRec.segmentStartMs
      : 0;
    return voiceRec.elapsedMs + active;
  }

  function stopVoiceTimer() {
    if (voiceRec.timerId) {
      clearInterval(voiceRec.timerId);
      voiceRec.timerId = null;
    }
  }

  function updateVoiceTimerDom() {
    const el = $('#qm-voice-timer');
    if (el) el.textContent = formatDuration(Math.floor(voiceElapsedMs() / 1000));
  }

  function stopMediaTracks(stream) {
    if (!stream) return;
    try {
      stream.getTracks().forEach(t => t.stop());
    } catch {
      // Ignore track stop errors
    }
  }

  function revokeVoiceUrl(recId) {
    const url = voiceObjectUrls.get(recId);
    if (url) {
      URL.revokeObjectURL(url);
      voiceObjectUrls.delete(recId);
    }
  }

  function revokeAllVoiceUrls() {
    for (const url of voiceObjectUrls.values()) {
      URL.revokeObjectURL(url);
    }
    voiceObjectUrls.clear();
  }

  function resetVoiceRecorderState(clearPending = true) {
    stopVoiceTimer();
    const mr = voiceRec.mediaRecorder;
    if (mr) {
      voiceRec.cancelRequested = true;
      mr.onstop = null;
      mr.ondataavailable = null;
      mr.onerror = null;
      try {
        if (mr.state !== 'inactive') mr.stop();
      } catch {
        // Ignore stop errors during cleanup
      }
    }
    stopMediaTracks(voiceRec.stream);
    voiceRec = {
      phase: 'idle',
      questionId: null,
      replaceId: null,
      label: '',
      mediaRecorder: null,
      stream: null,
      chunks: [],
      mimeType: 'audio/webm',
      ext: 'webm',
      elapsedMs: 0,
      segmentStartMs: 0,
      timerId: null,
      cancelRequested: false,
      statusMsg: '',
      statusKind: '',
      pendingUpload: clearPending ? null : voiceRec.pendingUpload
    };
  }

  async function loadRecordingsForQuestion(questionId) {
    if (!isOwnerSession() || !sb || !questionId || unsavedNew.has(questionId)) return;
    if (voiceLoadingQs.has(questionId)) return;
    voiceLoadingQs.add(questionId);
    voiceLoadErrors.delete(questionId);
    renderVoiceSection();

    try {
      const { data, error } = await sb
        .from('question_recordings')
        .select('id, question_id, label, storage_path, mime_type, duration_seconds, size_bytes, recorded_at, updated_at')
        .eq('question_id', questionId)
        .order('recorded_at', { ascending: false });

      if (error) {
        if (isMissingVoiceTableError(error)) {
          voiceLoadErrors.set(questionId, 'Voice storage is not set up yet. Run supabase/voice_notes.sql in Supabase SQL Editor.');
        } else {
          voiceLoadErrors.set(questionId, 'Could not load voice explanations.');
        }
        return;
      }
      recordingsByQ.set(questionId, Array.isArray(data) ? data : []);
    } catch {
      voiceLoadErrors.set(questionId, 'Could not reach Supabase to load recordings.');
    } finally {
      voiceLoadingQs.delete(questionId);
      if (cur?.id === questionId) renderVoiceSection();
    }
  }

  function renderVoiceSection() {
    if (!cur) return;
    const qId = cur.id;
    const list = recordingsByQ.get(qId) || [];
    const loading = voiceLoadingQs.has(qId);
    const loadErr = voiceLoadErrors.get(qId) || '';
    const countEl = $('#qm-voice-count');
    const dotEl = $('#qm-voice-dot');
    const body = $('#qm-voice-body');

    if (countEl) {
      countEl.textContent = String(list.length);
      countEl.hidden = list.length === 0;
    }
    if (dotEl) {
      dotEl.hidden = list.length === 0;
    }
    if (!body) return;

    const replacingRec = voiceRec.replaceId ? list.find(r => r.id === voiceRec.replaceId) : null;
    const isBusy = voiceRec.questionId === qId || !voiceRec.questionId;
    const phase = isBusy ? voiceRec.phase : 'idle';
    const supported = isVoiceSupported();

    let controlsHtml = '';
    if (!supported) {
      controlsHtml = `<div class="qm-voice-msg err">Voice recording is not supported in this browser.</div>`;
    } else if (phase === 'recording' || phase === 'paused') {
      const label = phase === 'recording' ? 'Recording' : 'Paused';
      controlsHtml = `
        <div class="qm-voice-bar is-active">
          <span class="qm-rec-indicator ${phase === 'recording' ? 'is-live' : ''}" aria-hidden="true"></span>
          <span class="qm-voice-state">${label}</span>
          <span id="qm-voice-timer" class="qm-voice-timer">${formatDuration(Math.floor(voiceElapsedMs() / 1000))}</span>
          <div class="qm-voice-bar-actions">
            ${phase === 'recording'
              ? '<button type="button" class="qm-vbtn" data-vrec-pause="1">Pause</button>'
              : '<button type="button" class="qm-vbtn" data-vrec-resume="1">Resume</button>'}
            <button type="button" class="qm-vbtn pri" data-vrec-stop="1">Stop &amp; save</button>
            <button type="button" class="qm-vbtn ghost" data-vrec-cancel="1">Cancel</button>
          </div>
        </div>`;
    } else if (phase === 'requesting') {
      controlsHtml = `
        <div class="qm-voice-bar">
          <span class="qm-voice-state">Requesting microphone&hellip;</span>
          <button type="button" class="qm-vbtn ghost" data-vrec-cancel="1">Cancel</button>
        </div>`;
    } else if (phase === 'saving') {
      controlsHtml = `
        <div class="qm-voice-bar">
          <span class="qm-voice-state">Saving recording&hellip;</span>
        </div>`;
    } else if (phase === 'error' && voiceRec.pendingUpload) {
      controlsHtml = `
        <div class="qm-voice-bar is-error">
          <span class="qm-voice-state">Unsaved recording ready</span>
          <div class="qm-voice-bar-actions">
            <button type="button" class="qm-vbtn pri" data-vrec-retry="1">Retry save</button>
            <button type="button" class="qm-vbtn ghost" data-vrec-discard="1">Discard</button>
          </div>
        </div>`;
    } else {
      const replaceBanner = replacingRec
        ? `<div class="qm-voice-replace-note">Replacing <strong>${E(replacingRec.label || 'recording')}</strong><button type="button" class="qm-vbtn ghost sm" data-vrec-cancel-replace="1">Cancel</button></div>`
        : '';
      const placeholder = replacingRec ? 'Updated label (optional)' : 'Label (optional, e.g. First attempt)';
      const btnText = replacingRec ? '● Record replacement' : '● Record';
      controlsHtml = `
        ${replaceBanner}
        <div class="qm-voice-bar">
          <input id="qm-voice-label" class="qm-voice-label" type="text" maxlength="120" value="${E(voiceRec.label || '')}" placeholder="${placeholder}" aria-label="Recording label">
          <button type="button" class="qm-vbtn pri qm-rec-btn" data-vrec-start="1">${btnText}</button>
        </div>`;
    }

    const statusHtml = voiceRec.statusMsg
      ? `<div class="qm-voice-msg ${E(voiceRec.statusKind)}" role="status" aria-live="polite">${E(voiceRec.statusMsg)}</div>`
      : '';
    const loadErrHtml = loadErr
      ? `<div class="qm-voice-msg err" role="alert">${E(loadErr)}</div>`
      : '';

    let listHtml = '';
    if (loading && !list.length) {
      listHtml = `<div class="qm-voice-empty">Loading recordings&hellip;</div>`;
    } else if (!list.length && !loadErr) {
      listHtml = `<div class="qm-voice-empty">No voice explanations yet.</div>`;
    } else if (list.length) {
      listHtml = `<div class="qm-voice-list">${list.map(rec => {
        const isActive = activeVoicePlayId === rec.id;
        const blobUrl = voiceObjectUrls.get(rec.id);
        const isAudLoading = voiceAudioLoading.has(rec.id);
        const audErr = voiceAudioErrors.get(rec.id) || '';
        const dur = formatDuration(rec.duration_seconds);
        const dt = formatRecDate(rec.recorded_at);
        const playerHtml = isActive
          ? (isAudLoading
              ? `<div class="qm-voice-player-msg">Loading audio&hellip;</div>`
              : (blobUrl
                  ? `<audio class="qm-voice-audio" controls preload="metadata" data-rec-audio="${E(rec.id)}" src="${E(blobUrl)}"></audio>`
                  : (audErr ? `<div class="qm-voice-msg err">${E(audErr)}</div>` : '')))
          : (audErr ? `<div class="qm-voice-msg err">${E(audErr)}</div>` : '');
        const disableRowBtns = phase === 'recording' || phase === 'paused' || phase === 'saving' || phase === 'requesting';
        return `
          <div class="qm-rec-item ${replacingRec?.id === rec.id ? 'is-replacing' : ''}">
            <div class="qm-rec-top">
              <div class="qm-rec-info">
                <span class="qm-rec-name">${E(rec.label || 'Explanation')}</span>
                <span class="qm-rec-meta">${E(dur)}${dt ? ` · ${E(dt)}` : ''}</span>
              </div>
              <div class="qm-rec-actions">
                <button type="button" class="qm-vbtn sm ${isActive ? 'on' : ''}" data-vrec-play="${E(rec.id)}">${isActive ? 'Hide' : 'Play'}</button>
                <button type="button" class="qm-vbtn sm ghost" data-vrec-replace="${E(rec.id)}" ${disableRowBtns ? 'disabled' : ''}>Replace</button>
                <button type="button" class="qm-vbtn sm danger-soft" data-vrec-del="${E(rec.id)}" ${disableRowBtns ? 'disabled' : ''}>Delete</button>
              </div>
            </div>
            ${playerHtml}
          </div>`;
      }).join('')}</div>`;
    }

    body.innerHTML = `${controlsHtml}${statusHtml}${loadErrHtml}${listHtml}`;
  }

  async function startVoiceRecording() {
    if (!isOwnerSession() || !cur || !isVoiceSupported()) return;
    if (['requesting', 'recording', 'paused', 'saving'].includes(voiceRec.phase)) return;
    if (voiceRec.pendingUpload) {
      if (!window.confirm('Discard the unsaved recording and start a new one?')) return;
      voiceRec.pendingUpload = null;
    }

    const qId = cur.id;
    const labelInput = $('#qm-voice-label');
    const typedLabel = labelInput ? labelInput.value.trim().slice(0, 120) : voiceRec.label;
    const replaceId = voiceRec.replaceId;

    voiceRec.questionId = qId;
    voiceRec.label = typedLabel;
    voiceRec.phase = 'requesting';
    voiceRec.statusMsg = '';
    voiceRec.statusKind = '';
    voiceRec.cancelRequested = false;
    renderVoiceSection();

    let stream = null;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (err) {
      if (cur?.id === qId) {
        voiceRec.phase = 'idle';
        voiceRec.statusMsg = getMicErrorMessage(err);
        voiceRec.statusKind = 'err';
        renderVoiceSection();
      }
      return;
    }

    // User closed modal or switched questions while permission dialog was open
    if (!cur || cur.id !== qId || voiceRec.cancelRequested || !isOwnerSession()) {
      stopMediaTracks(stream);
      return;
    }

    const picked = pickAudioMime();
    let mr;
    try {
      mr = picked.recorderMime
        ? new MediaRecorder(stream, { mimeType: picked.recorderMime })
        : new MediaRecorder(stream);
    } catch {
      try {
        mr = new MediaRecorder(stream);
      } catch (err) {
        stopMediaTracks(stream);
        voiceRec.phase = 'idle';
        voiceRec.statusMsg = getMicErrorMessage(err);
        voiceRec.statusKind = 'err';
        renderVoiceSection();
        return;
      }
    }

    const chunks = [];
    voiceRec.stream = stream;
    voiceRec.mediaRecorder = mr;
    voiceRec.chunks = chunks;
    voiceRec.mimeType = picked.uploadMime;
    voiceRec.ext = picked.ext;
    voiceRec.elapsedMs = 0;
    voiceRec.segmentStartMs = Date.now();
    voiceRec.phase = 'recording';
    voiceRec.replaceId = replaceId;

    mr.ondataavailable = ev => {
      if (ev.data && ev.data.size > 0) chunks.push(ev.data);
    };

    mr.onerror = () => {
      stopVoiceTimer();
      stopMediaTracks(stream);
      voiceRec.mediaRecorder = null;
      voiceRec.stream = null;
      voiceRec.phase = 'idle';
      voiceRec.statusMsg = 'Recording interrupted. Please try again.';
      voiceRec.statusKind = 'err';
      if (cur?.id === qId) renderVoiceSection();
    };

    mr.onstop = () => {
      stopVoiceTimer();
      const totalMs = voiceElapsedMs();
      const wasCancelled = voiceRec.cancelRequested;
      const savedReplaceId = voiceRec.replaceId;
      const savedLabel = voiceRec.label;
      const rawMime = mr.mimeType || picked.recorderMime || picked.uploadMime;
      const norm = normalizeAudioMime(rawMime);

      stopMediaTracks(stream);
      voiceRec.mediaRecorder = null;
      voiceRec.stream = null;
      voiceRec.segmentStartMs = 0;

      if (wasCancelled) {
        voiceRec.phase = 'idle';
        voiceRec.elapsedMs = 0;
        voiceRec.cancelRequested = false;
        voiceRec.replaceId = null;
        voiceRec.statusMsg = 'Recording cancelled.';
        voiceRec.statusKind = '';
        if (cur?.id === qId) renderVoiceSection();
        return;
      }

      const blob = new Blob(chunks, { type: norm.uploadMime });
      const durationSeconds = Math.max(1, Math.round(totalMs / 1000));
      uploadVoiceRecording({
        questionId: qId,
        replaceId: savedReplaceId,
        blob,
        mimeType: norm.uploadMime,
        ext: norm.ext,
        durationSeconds,
        label: savedLabel
      });
    };

    mr.start(1000);
    stopVoiceTimer();
    voiceRec.timerId = setInterval(updateVoiceTimerDom, 250);
    renderVoiceSection();
  }

  function pauseVoiceRecording() {
    const mr = voiceRec.mediaRecorder;
    if (!mr || mr.state !== 'recording') return;
    try {
      mr.pause();
      if (voiceRec.segmentStartMs) {
        voiceRec.elapsedMs += Date.now() - voiceRec.segmentStartMs;
        voiceRec.segmentStartMs = 0;
      }
      voiceRec.phase = 'paused';
      renderVoiceSection();
    } catch {
      // Some older mobile browsers do not support pause
      voiceRec.statusMsg = 'Pause is not supported in this browser.';
      voiceRec.statusKind = 'warn';
      renderVoiceSection();
    }
  }

  function resumeVoiceRecording() {
    const mr = voiceRec.mediaRecorder;
    if (!mr || mr.state !== 'paused') return;
    try {
      mr.resume();
      voiceRec.segmentStartMs = Date.now();
      voiceRec.phase = 'recording';
      renderVoiceSection();
    } catch {
      voiceRec.statusMsg = 'Could not resume recording.';
      voiceRec.statusKind = 'err';
      renderVoiceSection();
    }
  }

  function stopAndSaveVoiceRecording() {
    const mr = voiceRec.mediaRecorder;
    if (!mr || mr.state === 'inactive') return;
    if (voiceRec.phase === 'recording' && voiceRec.segmentStartMs) {
      voiceRec.elapsedMs += Date.now() - voiceRec.segmentStartMs;
      voiceRec.segmentStartMs = 0;
    }
    voiceRec.cancelRequested = false;
    stopVoiceTimer();
    voiceRec.phase = 'saving';
    renderVoiceSection();
    try {
      mr.stop();
    } catch {
      stopMediaTracks(voiceRec.stream);
      voiceRec.mediaRecorder = null;
      voiceRec.stream = null;
      voiceRec.phase = 'idle';
      voiceRec.statusMsg = 'Could not finish recording.';
      voiceRec.statusKind = 'err';
      renderVoiceSection();
    }
  }

  function cancelVoiceRecording() {
    voiceRec.cancelRequested = true;
    stopVoiceTimer();
    const mr = voiceRec.mediaRecorder;
    if (mr && mr.state !== 'inactive') {
      try {
        mr.stop();
        return;
      } catch {
        // Fall through to manual cleanup
      }
    }
    stopMediaTracks(voiceRec.stream);
    voiceRec.mediaRecorder = null;
    voiceRec.stream = null;
    voiceRec.phase = 'idle';
    voiceRec.replaceId = null;
    voiceRec.elapsedMs = 0;
    voiceRec.segmentStartMs = 0;
    voiceRec.statusMsg = '';
    voiceRec.statusKind = '';
    renderVoiceSection();
  }

  async function uploadVoiceRecording(payload) {
    if (!isOwnerSession() || !sb || !payload) return;
    const { questionId, replaceId, blob, mimeType, ext, durationSeconds, label } = payload;
    const q = S.q.find(item => item.id === questionId);
    if (!q) return;

    if (!blob || blob.size <= 0) {
      voiceRec.phase = 'idle';
      voiceRec.pendingUpload = null;
      voiceRec.statusMsg = 'Recording was empty. Please try again.';
      voiceRec.statusKind = 'err';
      if (cur?.id === questionId) renderVoiceSection();
      return;
    }
    if (blob.size > MAX_AUDIO_BYTES) {
      voiceRec.phase = 'idle';
      voiceRec.pendingUpload = null;
      voiceRec.statusMsg = 'Recording exceeds the 25 MB limit. Try a shorter explanation.';
      voiceRec.statusKind = 'err';
      if (cur?.id === questionId) renderVoiceSection();
      return;
    }

    voiceRec.phase = 'saving';
    voiceRec.questionId = questionId;
    voiceRec.statusMsg = 'Saving recording…';
    voiceRec.statusKind = '';
    if (cur?.id === questionId) renderVoiceSection();
    setSync('Saving audio…');

    let uploadedPath = null;
    try {
      // Ensure parent question row exists before storage RLS / foreign key check
      if (unsavedNew.has(q.id) || dirtyIds.has(q.id)) {
        if (saveTimers.has(q.id)) {
          clearTimeout(saveTimers.get(q.id));
          saveTimers.delete(q.id);
        }
        const savedQ = await persistQuestion(q);
        if (!savedQ) throw new Error('Could not save question first.');
      }

      const norm = normalizeAudioMime(mimeType);
      const safeExt = ext || norm.ext;
      const storagePath = `${ownerUser.id}/${q.id}/${crypto.randomUUID()}.${safeExt}`;

      const { error: upErr } = await sb.storage
        .from(VOICE_BUCKET)
        .upload(storagePath, blob, {
          contentType: norm.uploadMime,
          upsert: false,
          cacheControl: '0'
        });
      if (upErr) throw upErr;
      uploadedPath = storagePath;

      const nowIso = new Date().toISOString();
      const list = recordingsByQ.get(q.id) || [];

      if (replaceId) {
        const existing = list.find(r => r.id === replaceId);
        if (!existing) throw new Error('Recording to replace was not found.');
        const oldPath = existing.storage_path;
        const nextLabel = (label || existing.label || 'Explanation').trim().slice(0, 120);
        const { data: updatedRow, error: dbErr } = await sb
          .from('question_recordings')
          .update({
            label: nextLabel,
            storage_path: storagePath,
            mime_type: norm.uploadMime,
            duration_seconds: durationSeconds,
            size_bytes: blob.size,
            recorded_at: nowIso
          })
          .eq('id', replaceId)
          .select('id, question_id, label, storage_path, mime_type, duration_seconds, size_bytes, recorded_at, updated_at')
          .single();
        if (dbErr) throw dbErr;

        revokeVoiceUrl(replaceId);
        voiceAudioErrors.delete(replaceId);
        if (activeVoicePlayId === replaceId) activeVoicePlayId = null;
        recordingsByQ.set(q.id, list.map(r => (r.id === replaceId ? updatedRow : r)));
        if (oldPath && oldPath !== storagePath) {
          sb.storage.from(VOICE_BUCKET).remove([oldPath]).catch(() => {});
        }
      } else {
        const finalLabel = (label || `Explanation ${list.length + 1}`).trim().slice(0, 120);
        const { data: insertedRow, error: dbErr } = await sb
          .from('question_recordings')
          .insert({
            owner_id: ownerUser.id,
            question_id: q.id,
            label: finalLabel,
            storage_path: storagePath,
            mime_type: norm.uploadMime,
            duration_seconds: durationSeconds,
            size_bytes: blob.size,
            recorded_at: nowIso
          })
          .select('id, question_id, label, storage_path, mime_type, duration_seconds, size_bytes, recorded_at, updated_at')
          .single();
        if (dbErr) throw dbErr;
        recordingsByQ.set(q.id, [insertedRow, ...list]);
      }

      voiceRec.phase = 'idle';
      voiceRec.replaceId = null;
      voiceRec.label = '';
      voiceRec.pendingUpload = null;
      voiceRec.elapsedMs = 0;
      voiceRec.segmentStartMs = 0;
      voiceRec.statusMsg = replaceId ? 'Recording replaced.' : 'Recording saved.';
      voiceRec.statusKind = 'ok';
      setSync('Synced', 'ok');
      if (cur?.id === questionId) renderVoiceSection();
    } catch (err) {
      if (uploadedPath) {
        sb.storage.from(VOICE_BUCKET).remove([uploadedPath]).catch(() => {});
      }
      voiceRec.phase = 'error';
      voiceRec.pendingUpload = payload;
      if (isMissingVoiceTableError(err)) {
        voiceRec.statusMsg = 'Voice storage is not set up yet. Run supabase/voice_notes.sql in Supabase SQL Editor.';
      } else if (err?.status === 401 || err?.code === 'PGRST301') {
        voiceRec.statusMsg = 'Session expired. Sign in again to save your recording.';
      } else {
        voiceRec.statusMsg = 'Upload failed. Check your connection and retry.';
      }
      voiceRec.statusKind = 'err';
      setSync('Audio save failed', 'err');
      if (cur?.id === questionId) renderVoiceSection();
    }
  }

  async function togglePlayVoiceRecording(recId) {
    if (!isOwnerSession() || !sb || !cur) return;
    if (activeVoicePlayId === recId) {
      activeVoicePlayId = null;
      renderVoiceSection();
      return;
    }

    const list = recordingsByQ.get(cur.id) || [];
    const rec = list.find(r => r.id === recId);
    if (!rec) return;

    activeVoicePlayId = recId;
    voiceAudioErrors.delete(recId);

    if (voiceObjectUrls.has(recId)) {
      renderVoiceSection();
      const audioEl = $(`audio[data-rec-audio="${recId}"]`);
      audioEl?.play().catch(() => {});
      return;
    }

    const qId = cur.id;
    let shouldAutoPlay = false;
    voiceAudioLoading.add(recId);
    renderVoiceSection();
    try {
      const { data, error } = await sb.storage.from(VOICE_BUCKET).download(rec.storage_path);
      if (error || !data) throw error || new Error('Empty audio response');
      if (!isOwnerSession()) return;
      const typedBlob = data.type ? data : new Blob([data], { type: rec.mime_type || 'audio/webm' });
      const blobUrl = URL.createObjectURL(typedBlob);
      voiceObjectUrls.set(recId, blobUrl);
      shouldAutoPlay = cur?.id === qId && activeVoicePlayId === recId;
    } catch {
      voiceAudioErrors.set(recId, 'Could not load audio file.');
      if (activeVoicePlayId === recId) activeVoicePlayId = null;
    } finally {
      voiceAudioLoading.delete(recId);
    }
    if (cur?.id === qId) {
      renderVoiceSection();
      if (shouldAutoPlay) {
        const audioEl = $(`audio[data-rec-audio="${recId}"]`);
        audioEl?.play().catch(() => {});
      }
    }
  }

  async function deleteVoiceRecording(recId) {
    if (!isOwnerSession() || !sb || !cur) return;
    const qId = cur.id;
    const list = recordingsByQ.get(qId) || [];
    const rec = list.find(r => r.id === recId);
    if (!rec) return;

    const name = rec.label || 'this voice explanation';
    if (!window.confirm(`Delete "${name}"? This cannot be undone.`)) return;

    voiceRec.statusMsg = 'Deleting recording…';
    voiceRec.statusKind = '';
    renderVoiceSection();

    try {
      const { error } = await sb.from('question_recordings').delete().eq('id', recId);
      if (error) throw error;

      revokeVoiceUrl(recId);
      voiceAudioErrors.delete(recId);
      if (activeVoicePlayId === recId) activeVoicePlayId = null;
      if (voiceRec.replaceId === recId) voiceRec.replaceId = null;
      recordingsByQ.set(qId, list.filter(r => r.id !== recId));

      sb.storage.from(VOICE_BUCKET).remove([rec.storage_path]).catch(() => {});

      voiceRec.statusMsg = 'Recording deleted.';
      voiceRec.statusKind = 'ok';
      if (cur?.id === qId) renderVoiceSection();
    } catch {
      voiceRec.statusMsg = 'Could not delete recording. Check your connection and try again.';
      voiceRec.statusKind = 'err';
      if (cur?.id === qId) renderVoiceSection();
    }
  }

  function buildMoveOptions(currentLink) {
    let found = false;
    const groups = TAX.map((t, i) => {
      const opts = pats(i).map(p => {
        const k = key(i, p);
        const isSel = k === currentLink;
        if (isSel) found = true;
        return `<option value="${E(k)}" ${isSel ? 'selected' : ''}>${E(p)}</option>`;
      }).join('');
      return `<optgroup label="${E(t.n)}">${opts}</optgroup>`;
    }).join('');
    if (!found && currentLink) {
      const [tn, pn] = currentLink.split('|');
      return `<option value="${E(currentLink)}" selected>${E(tn ? `${tn} › ${pn || ''}` : currentLink)}</option>${groups}`;
    }
    return groups;
  }

  function finishCloseModal() {
    const backdrop = $('#q-modal-backdrop');
    modalClosing = true;
    const finish = () => {
      closeTimer = null;
      modalClosing = false;
      cur = null;
      linkEditing = false;
      resetVoiceRecorderState(true);
      revokeAllVoiceUrls();
      voiceAudioErrors.clear();
      activeVoicePlayId = null;
      if (backdrop) {
        backdrop.hidden = true;
        backdrop.classList.remove('is-open', 'is-closing');
      }
      const modal = $('#q-modal');
      if (modal) modal.innerHTML = '';
      render();
    };

    if (backdrop && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      backdrop.classList.remove('is-open');
      backdrop.classList.add('is-closing');
      closeTimer = setTimeout(finish, 190);
    } else {
      finish();
    }
  }

  async function moveCurrentQuestion(targetKey) {
    if (!isOwnerSession() || !cur || !targetKey || !targetKey.includes('|')) return;
    const currentLinks = Array.isArray(cur.links) ? cur.links : [];
    if (currentLinks[0] === targetKey) return;

    const rest = currentLinks.slice(1).filter(l => l && l !== targetKey);
    const prevLinks = currentLinks;
    cur.links = [targetKey, ...rest];
    cur.updated = Date.now();

    const [topicName] = targetKey.split('|');
    const topicIdx = TAX.findIndex(t => t.n === topicName);
    if (topicIdx >= 0) open.add('t' + topicIdx);
    open.add(targetKey);
    sel = targetKey;

    if (unsavedNew.has(cur.id)) {
      setSync('Ready');
      return;
    }

    if (saveTimers.has(cur.id)) {
      clearTimeout(saveTimers.get(cur.id));
      saveTimers.delete(cur.id);
    }
    setSync('Moving…');
    const ok = await persistQuestion(cur);
    if (!ok) {
      cur.links = prevLinks;
      const moveSel = $('#qm-move');
      if (moveSel && prevLinks[0]) moveSel.value = prevLinks[0];
      setSync('Move failed', 'err');
      return;
    }
    setSync('Moved', 'ok');
    render();
    // Re-sync status text inside open modal after background map refresh
    const ms = $('#qm-status');
    if (ms) {
      ms.textContent = 'Moved';
      ms.className = 'qm-status ok';
    }
  }

  async function deleteCurrentQuestion() {
    if (!isOwnerSession() || !cur || modalClosing) return;
    if (voiceRec.phase === 'saving') {
      window.alert('Please wait for your voice recording to finish saving.');
      return;
    }

    const target = cur;
    const title = String(target.title || '').trim() || 'Untitled question';
    const cachedRecs = recordingsByQ.get(target.id) || [];
    const recNote = cachedRecs.length
      ? ` and its ${cachedRecs.length} voice recording${cachedRecs.length === 1 ? '' : 's'}`
      : '';
    if (!window.confirm(`Delete "${title}"${recNote}? This cannot be undone.`)) return;

    const delBtn = $('#qm-delete');
    if (delBtn) delBtn.disabled = true;

    let audioPaths = cachedRecs.map(r => r.storage_path).filter(Boolean);
    if (!unsavedNew.has(target.id) && sb) {
      try {
        const { data, error } = await sb
          .from('question_recordings')
          .select('storage_path')
          .eq('question_id', target.id);
        if (!error && Array.isArray(data)) {
          audioPaths = [...new Set([...audioPaths, ...data.map(r => r.storage_path).filter(Boolean)])];
        }
      } catch {
        // Ignore missing table / transient read error; question delete still proceeds
      }
    }

    resetVoiceRecorderState(true);
    const ok = await deleteQuestionFromCloud(target.id);
    if (!ok) {
      if (delBtn) delBtn.disabled = false;
      return;
    }

    if (audioPaths.length && sb) {
      sb.storage.from(VOICE_BUCKET).remove(audioPaths).catch(() => {});
    }

    recordingsByQ.delete(target.id);
    voiceLoadingQs.delete(target.id);
    voiceLoadErrors.delete(target.id);
    S.q = S.q.filter(item => item.id !== target.id);
    tally();
    finishCloseModal();
  }

  function edit(id) {
    if (!isOwnerSession()) return;
    const found = S.q.find(q => q.id === id);
    if (!found) return;
    if (closeTimer) { clearTimeout(closeTimer); closeTimer = null; }
    modalClosing = false;
    cur = found;
    const q = cur;
    resetVoiceRecorderState(true);
    revokeAllVoiceUrls();
    voiceAudioErrors.clear();
    activeVoicePlayId = null;
    voiceRec.questionId = q.id;
    linkEditing = !isHttpUrl(q.url);
    const hasHint = !!String(q.hint || '').trim();
    const cachedRecs = recordingsByQ.get(q.id) || [];
    const backdrop = $('#q-modal-backdrop');
    const modal = $('#q-modal');

    modal.innerHTML = `
      <div class="qm-head">
        <input id="qm-title" class="qm-title" type="text" data-k="title" value="${E(q.title)}" placeholder="Untitled question" aria-label="Question title" autocomplete="off">
        <button type="button" class="qm-close" data-close="1" aria-label="Close">&times;</button>
      </div>
      <textarea id="qm-notes" class="qm-notes" data-k="notes" placeholder="Write anything about this question — intuition, observations, logic, mistakes, edge cases&hellip;" aria-label="Personal notes">${E(q.notes || '')}</textarea>
      <details id="qm-hint-wrap" class="qm-hint" ${hasHint ? 'open' : ''}>
        <summary>Hint / Solution approach<span id="qm-hint-dot" class="qm-hint-dot" ${hasHint ? '' : 'hidden'}></span></summary>
        <div class="qm-hint-body">
          <textarea id="qm-hint" class="qm-hint-input" data-k="hint" placeholder="Optional hint or solution approach&hellip;" aria-label="Hint or solution approach">${E(q.hint || '')}</textarea>
        </div>
      </details>
      <details id="qm-voice-wrap" class="qm-hint qm-voice">
        <summary>Voice Explanation<span id="qm-voice-count" class="qm-voice-count" ${cachedRecs.length ? '' : 'hidden'}>${cachedRecs.length}</span><span id="qm-voice-dot" class="qm-hint-dot" ${cachedRecs.length ? '' : 'hidden'}></span></summary>
        <div id="qm-voice-body" class="qm-voice-body"></div>
      </details>
      <div class="qm-foot">
        <div id="qm-link-row" class="qm-link-row">${renderModalLinkArea(q)}</div>
        <div class="qm-foot-actions">
          <select id="qm-move" class="qm-move" aria-label="Move question to category" title="Move to category">${buildMoveOptions(q.links[0] || '')}</select>
          <button type="button" id="qm-delete" class="qm-delete" data-qdel="1" aria-label="Delete question">Delete</button>
          <span id="qm-status" class="qm-status ${dirtyIds.has(q.id) ? '' : 'ok'}" role="status" aria-live="polite">${dirtyIds.has(q.id) ? 'Unsaved' : (unsavedNew.has(q.id) ? 'Ready' : 'Saved')}</span>
        </div>
      </div>`;

    renderVoiceSection();
    if (!unsavedNew.has(q.id)) loadRecordingsForQuestion(q.id);

    backdrop.hidden = false;
    backdrop.classList.remove('is-closing');
    void backdrop.offsetWidth;
    backdrop.classList.add('is-open');

    const focusTarget = !q.title ? $('#qm-title') : $('#qm-notes');
    if (focusTarget) {
      setTimeout(() => { if (cur === q && !modalClosing) focusTarget.focus(); }, 60);
    }
  }

  function setStatus(q, s) {
    q.status = s;
    if (s === 'Solved') {
      q.solved ||= day();
      q.attempted ||= q.solved;
    }
    if (s === 'Attempted') {
      q.solved = '';
      q.attempted ||= day();
    }
    if (s === 'Not Started') {
      q.solved = '';
      q.attempted = '';
    }
  }

  async function closeModal() {
    if (!cur || modalClosing) {
      if (!cur) {
        const backdrop = $('#q-modal-backdrop');
        if (backdrop) backdrop.hidden = true;
      }
      return;
    }

    const target = cur;
    if (voiceRec.phase === 'saving') {
      window.alert('Please wait for your voice recording to finish saving.');
      return;
    }
    if (voiceRec.phase === 'recording' || voiceRec.phase === 'paused' || voiceRec.phase === 'requesting') {
      if (!window.confirm('Discard the active voice recording and close?')) return;
      resetVoiceRecorderState(true);
    } else if (voiceRec.pendingUpload) {
      if (!window.confirm('Your latest voice recording failed to upload. Discard it and close?')) return;
      resetVoiceRecorderState(true);
    }

    const isEmptyNew =
      !String(target.title || '').trim() &&
      !String(target.url || '').trim() &&
      !String(target.notes || '').trim() &&
      !String(target.hint || '').trim() &&
      target.status === 'Not Started' &&
      !(recordingsByQ.get(target.id)?.length) &&
      unsavedNew.has(target.id);

    if (isEmptyNew) {
      if (saveTimers.has(target.id)) {
        clearTimeout(saveTimers.get(target.id));
        saveTimers.delete(target.id);
      }
      S.q = S.q.filter(q => q !== target);
      unsavedNew.delete(target.id);
      dirtyIds.delete(target.id);
    } else if (dirtyIds.has(target.id) || saveTimers.has(target.id)) {
      if (saveTimers.has(target.id)) {
        clearTimeout(saveTimers.get(target.id));
        saveTimers.delete(target.id);
      }
      setSync('Saving…');
      const saved = await persistQuestion(target);
      if (!saved) {
        setSync('Save failed — check connection', 'err');
        const discard = window.confirm('Your latest changes could not be saved yet. Close anyway and risk losing unsaved edits?');
        if (!discard) return;
      }
    }

    finishCloseModal();
  }

  function downloadBackup() {
    const payload = JSON.stringify(S, null, 2);
    const blob = new Blob([payload], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `dsa-backup-${day()}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  // --------------------------------------------------------------------------
  // Global Event Handlers
  // --------------------------------------------------------------------------
  document.addEventListener('input', e => {
    if (!isOwnerSession()) return;
    const el = e.target;
    if (el.id === 'qm-voice-label') {
      voiceRec.label = el.value.slice(0, 120);
      return;
    }
    const k = el.dataset.k;
    if (el.dataset.f) {
      flt[el.dataset.f] = el.value;
      results();
    }
    if (!k || !cur || !['title', 'notes', 'hint', 'url'].includes(k)) return;
    cur[k] = el.value;
    cur.updated = Date.now();
    if (k === 'hint') {
      const dot = $('#qm-hint-dot');
      if (dot) dot.hidden = !el.value.trim();
    }
    if (k === 'url') {
      const row = $('#qm-link-row');
      if (row) {
        const val = el.value.trim();
        const valid = isHttpUrl(val);
        let pill = row.querySelector('.qm-link-pill');
        let err = row.querySelector('.qm-url-err');
        let rm = row.querySelector('[data-url-clear]');
        if (valid) {
          if (!pill) {
            pill = document.createElement('a');
            pill.className = 'qm-link-pill';
            pill.target = '_blank';
            pill.rel = 'noopener noreferrer';
            el.insertAdjacentElement('afterend', pill);
          }
          pill.href = val;
          pill.innerHTML = 'Open &#8599;';
          if (err) err.remove();
        } else {
          if (pill) pill.remove();
          if (val && !err) {
            err = document.createElement('span');
            err.className = 'qm-url-err';
            err.textContent = 'Include https://';
            row.appendChild(err);
          } else if (!val && err) {
            err.remove();
          }
        }
        if (val && !rm) {
          rm = document.createElement('button');
          rm.type = 'button';
          rm.className = 'qm-link-action';
          rm.dataset.urlClear = '1';
          rm.textContent = 'Remove';
          row.appendChild(rm);
        } else if (!val && rm) {
          rm.remove();
        }
      }
    }
    queueSave(cur);
    tally();
  });

  document.addEventListener('focusout', e => {
    if (!isOwnerSession() || !cur) return;
    if (e.target.id === 'qm-url' && isHttpUrl(cur.url)) {
      // Wait one tick so clicks on the Open/Remove buttons fire before swapping DOM
      setTimeout(() => {
        if (!cur || !isHttpUrl(cur.url)) return;
        const active = document.activeElement;
        if (active && active.closest('#qm-link-row')) return;
        linkEditing = false;
        const row = $('#qm-link-row');
        if (row) row.innerHTML = renderModalLinkArea(cur);
      }, 150);
    }
  });

  document.addEventListener('change', async e => {
    if (!isOwnerSession()) return;
    if (e.target.id === 'qm-move') {
      await moveCurrentQuestion(e.target.value);
      return;
    }
    if (e.target.id !== 'imp') return;
    const file = e.target.files?.[0];
    if (!file) return;
    const msg = $('#msg');
    try {
      const parsed = JSON.parse(await file.text());
      const res = await mergeAndPersistBackup(parsed);
      tally();
      if (msg) msg.textContent = `Restored ${res.questions} questions and ${res.patterns} custom patterns.`;
    } catch {
      if (msg) msg.textContent = 'Restore failed. Make sure this is a valid JSON backup from this app.';
    }
    e.target.value = '';
  });

  document.addEventListener('click', async e => {
    // Discreet public-preview controls (Owner Login & closing login overlay)
    if (e.target.closest('#owner-login-btn')) {
      openLoginOverlay();
      return;
    }
    if (e.target.closest('#auth-close') || e.target.id === 'auth-screen') {
      closeLoginOverlay();
      return;
    }

    // Mindmap zoom / fit / collapse controls work in BOTH public preview and owner mode
    const mapTool = e.target.closest('[data-z]');
    if (mapTool && !mapTool.closest('#map')) {
      const z = mapTool.dataset.z;
      if (z === 'fit') fit();
      else if (z === 'fold') { open.clear(); sel = ''; drawMap(); fit(); }
      else zoom(+z);
      return;
    }

    // Everything below requires a server-verified owner session
    if (!isOwnerSession()) return;
    if (e.target.id === 'q-modal-backdrop') {
      await closeModal();
      return;
    }
    const b = e.target.closest('[data-v],[data-a],[data-close],[data-rev],[data-day],[data-x],[data-show],[data-np],[data-sum],[data-logout],[data-migrate],[data-dismiss-migrate],[data-url-edit],[data-url-clear],[data-qdel],[data-vrec-start],[data-vrec-pause],[data-vrec-resume],[data-vrec-stop],[data-vrec-cancel],[data-vrec-retry],[data-vrec-discard],[data-vrec-cancel-replace],[data-vrec-play],[data-vrec-replace],[data-vrec-del]');
    if (!b || b.closest('#map')) return;
    const d = b.dataset;
    if (d.qdel) {
      await deleteCurrentQuestion();
    } else if (d.vrecStart) {
      startVoiceRecording();
    } else if (d.vrecPause) {
      pauseVoiceRecording();
    } else if (d.vrecResume) {
      resumeVoiceRecording();
    } else if (d.vrecStop) {
      stopAndSaveVoiceRecording();
    } else if (d.vrecCancel) {
      cancelVoiceRecording();
    } else if (d.vrecRetry && voiceRec.pendingUpload) {
      uploadVoiceRecording(voiceRec.pendingUpload);
    } else if (d.vrecDiscard) {
      voiceRec.pendingUpload = null;
      voiceRec.phase = 'idle';
      voiceRec.replaceId = null;
      voiceRec.statusMsg = '';
      voiceRec.statusKind = '';
      renderVoiceSection();
    } else if (d.vrecCancelReplace) {
      voiceRec.replaceId = null;
      voiceRec.label = '';
      renderVoiceSection();
    } else if (d.vrecPlay) {
      togglePlayVoiceRecording(d.vrecPlay);
    } else if (d.vrecReplace && cur) {
      if (['requesting', 'recording', 'paused', 'saving'].includes(voiceRec.phase)) return;
      if (voiceRec.pendingUpload) {
        if (!window.confirm('Discard the unsaved recording and replace this one instead?')) return;
        voiceRec.pendingUpload = null;
        voiceRec.phase = 'idle';
      }
      const targetRec = (recordingsByQ.get(cur.id) || []).find(r => r.id === d.vrecReplace);
      if (targetRec) {
        voiceRec.replaceId = targetRec.id;
        voiceRec.label = targetRec.label || '';
        voiceRec.statusMsg = '';
        voiceRec.statusKind = '';
        renderVoiceSection();
        $('#qm-voice-label')?.focus();
      }
    } else if (d.vrecDel) {
      deleteVoiceRecording(d.vrecDel);
    } else if (d.logout) {
      await signOut();
    } else if (d.v) {
      view = d.v;
      if (cur) await closeModal();
      else render();
    } else if (d.sum) {
      sel = d.sum;
      e.preventDefault();
      open.has(d.sum) ? open.delete(d.sum) : open.add(d.sum);
      render();
    } else if (d.a) {
      act(d.a);
    } else if (d.close) {
      await closeModal();
    } else if (d.urlEdit && cur) {
      linkEditing = true;
      const row = $('#qm-link-row');
      if (row) row.innerHTML = renderModalLinkArea(cur);
      $('#qm-url')?.focus();
    } else if (d.urlClear && cur) {
      cur.url = '';
      cur.updated = Date.now();
      linkEditing = true;
      const row = $('#qm-link-row');
      if (row) row.innerHTML = renderModalLinkArea(cur);
      queueSave(cur);
      $('#qm-url')?.focus();
    } else if (d.rev) {
      const q = S.q.find(item => item.id === d.rev);
      if (!q) return;
      q.revisions.push(day());
      setStatus(q, 'Solved');
      q.updated = Date.now();
      await persistQuestion(q);
      render();
      tally();
    } else if (d.day) {
      pick = d.day;
      render();
    } else if (d.x) {
      downloadBackup();
    } else if (d.show) {
      const r = $('#raw');
      if (r) {
        r.hidden = false;
        r.value = JSON.stringify(S, null, 2);
        r.select();
      }
    } else if (d.np) {
      const npEl = $('#np');
      const ntEl = $('#nt');
      const msgEl = $('#np-msg');
      b.disabled = true;
      const res = await addCustomPatternToCloud(ntEl.value, npEl.value);
      if (res.ok) npEl.value = '';
      if (msgEl) msgEl.textContent = res.msg;
      b.disabled = false;
    } else if (d.migrate) {
      b.disabled = true;
      await migrateLegacyData($('#msg'));
    } else if (d.dismissMigrate) {
      dismissLegacyBanner = true;
      render();
    }
  });

  document.addEventListener('click', e => {
    if (!isOwnerSession()) return;
    const m = $('#menu');
    const nav = $('#nav');
    if (!m || !nav) return;
    const o = !!e.target.closest('#menu') && nav.hidden;
    nav.hidden = !o;
    m.setAttribute('aria-expanded', String(o));
  });

  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && !isOwnerSession() && !$('#auth-screen').hidden) {
      closeLoginOverlay();
      return;
    }
    if (!isOwnerSession()) return;
    if (e.key === 'Escape' && cur) {
      closeModal();
      return;
    }
    if (e.key === 'Enter' && e.target.id === 'qm-url' && cur && isHttpUrl(cur.url)) {
      e.preventDefault();
      linkEditing = false;
      const row = $('#qm-link-row');
      if (row) row.innerHTML = renderModalLinkArea(cur);
      return;
    }
    if (e.key === 'Enter' && e.target.matches('b[data-a]')) act(e.target.dataset.a);
  });

  window.addEventListener('beforeunload', e => {
    const voiceUnsaved = ['recording', 'paused', 'saving'].includes(voiceRec.phase) || !!voiceRec.pendingUpload;
    if (isOwnerSession() && (dirtyIds.size > 0 || saveTimers.size > 0 || voiceUnsaved)) {
      flushAllSaves();
      e.preventDefault();
      e.returnValue = '';
    }
  });

  // --------------------------------------------------------------------------
  // Bootstrap: Public Read-Only Preview by Default + Silent Owner Session Check
  // --------------------------------------------------------------------------
  async function init() {
    // 1. Immediately render the public read-only taxonomy mindmap (zero private data).
    enterPublicPreview();

    const cfg = window.DSA_CONFIG || {};
    const url = String(cfg.SUPABASE_URL || '').trim();
    const anonKey = String(cfg.SUPABASE_ANON_KEY || '').trim();
    const hasConfig = !!(url && anonKey && !url.includes('YOUR-PROJECT-REF') && !anonKey.includes('YOUR-PUBLIC-ANON'));

    const isRecoveryUrl =
      /(?:[?#&])type=recovery(?:&|$)/.test(window.location.hash + window.location.search);
    const wantsLogin = window.location.hash === '#login';

    if (!hasConfig || !window.supabase?.createClient) {
      configReady = false;
      if (wantsLogin) renderConfigMissing();
      return;
    }

    configReady = true;
    sb = window.supabase.createClient(url, anonKey, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true
      }
    });

    if (isRecoveryUrl) {
      authMode = 'recovery';
      renderAuthForm('Enter your new password below.', 'info');
    }

    sb.auth.onAuthStateChange(event => {
      if (event === 'PASSWORD_RECOVERY') {
        clearPrivateState();
        enterPublicPreview();
        authMode = 'recovery';
        renderAuthForm('Enter your new password below.', 'info');
      } else if (event === 'SIGNED_OUT' && isOwnerSession()) {
        clearPrivateState();
        enterPublicPreview();
        authMode = 'login';
        $('#auth-screen').hidden = true;
        loadPublicGraph();
      }
    });

    if (isRecoveryUrl) return;

    // 2. If no local session exists, load ONLY the public-safe graph projection
    //    (labels & hierarchy only; zero private data tables queried).
    try {
      const { data: sessionData } = await sb.auth.getSession();
      if (!sessionData?.session) {
        if (wantsLogin) openLoginOverlay();
        await loadPublicGraph();
        return;
      }
      const { data, error } = await sb.auth.getUser();
      if (authMode === 'recovery') return;
      if (error || !data?.user) {
        if (wantsLogin) openLoginOverlay();
        await loadPublicGraph();
        return;
      }
      await verifyAndBoot(data.user);
    } catch {
      if (wantsLogin) openLoginOverlay('Unable to verify session. Please sign in again.', 'err');
      await loadPublicGraph();
    }
  }

  init();
})();
