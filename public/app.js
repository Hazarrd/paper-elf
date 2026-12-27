import { ICONS } from './icons.js?v=__V__';
import { renderLab, renderDoc, renderAsk } from './views.js?v=__V__';

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const icon = (n) => `<i data-icon="${n}">${ICONS[n] ? `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">${ICONS[n]}</svg>` : ''}</i>`;
function hydrateIcons(root = document) {
  for (const el of $$('i[data-icon]:not(:has(svg))', root)) el.outerHTML = icon(el.dataset.icon);
}

const S = { documents: [], activity: [], blocked: [], connectors: [], model: null, boxConnected: false, calendarPath: '', owner: 'Clara M.', selected: null };
const ACTIONABLE = new Set(['pay', 'sign', 'reply', 'renew', 'attend']);
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const money = (a) => {
  if (!a || a.value == null) return null;
  try { return new Intl.NumberFormat('en-GB', { style: 'currency', currency: a.currency || 'GBP' }).format(a.value); } catch { return `${a.currency || ''} ${Number(a.value).toFixed(2)}`; }
};
const parseDay = (d) => (d ? new Date(`${d}T12:00:00`) : null);
const daysUntil = (d) => { const t = parseDay(d); if (!t) return null; const n = new Date(); n.setHours(12, 0, 0, 0); return Math.round((t - n) / 864e5); };
const dayMonth = (d) => { const t = parseDay(d); return t ? `${t.getDate()} ${MONTHS[t.getMonth()]}` : '—'; };
function received(iso) {
  const t = new Date(iso); const now = new Date();
  const time = t.toLocaleTimeString('en-GB', { hour: 'numeric', minute: '2-digit', hour12: true }).toUpperCase();
  const same = t.toDateString() === now.toDateString();
  const y = new Date(now); y.setDate(now.getDate() - 1);
  return `${same ? 'today' : t.toDateString() === y.toDateString() ? 'yesterday' : dayMonth(iso.slice(0, 10))}, ${time}`;
}
const ago = (iso) => { const s = (Date.now() - new Date(iso)) / 1000; return s < 60 ? 'now' : s < 3600 ? `${Math.floor(s / 60)}m` : s < 86400 ? `${Math.floor(s / 3600)}h` : `${Math.floor(s / 86400)}d`; };
const folderOf = (p) => (p ? p.split('/').slice(0, 3).join('/') : '');
const thumb = (d) => `/api/doc/${d.id}/thumb`;
const titleCase = (s) => (s ? s[0].toUpperCase() + s.slice(1) : '');

function toast(msg, ic = 'sparkles') {
  const t = $('#toast'); t.innerHTML = `${icon(ic)}<span>${esc(msg)}</span>`; t.hidden = false;
  clearTimeout(toast.t); toast.t = setTimeout(() => { t.hidden = true; }, 3200);
}
async function copy(text, msg = 'Copied') { try { await navigator.clipboard.writeText(text); toast(msg, 'check'); } catch { toast(text, 'copy'); } }

// ---------- Inbox: Now reading ----------
function currentDoc() {
  const docs = S.documents;
  const busy = docs.find((d) => d.status === 'reading' || d.status === 'acting');
  if (busy) return busy;
  if (S.selected) { const sel = docs.find((d) => d.id === S.selected); if (sel) return sel; }
  return docs.find((d) => d.status === 'done' && !d.hostile) || docs[0] || null;
}

let lastRendered = '';
function renderReading() {
  const d = currentDoc();
  const key = d ? `${d.id}:${d.status}:${d.paid ? 1 : 0}` : 'none';
  if (key === lastRendered) return;
  const firstShow = !lastRendered.startsWith(d ? d.id : '#');
  lastRendered = key;
  const el = $('#reading');

  if (!d) {
    el.innerHTML = `
      <div class="reading-head"><h3>Nothing to read yet</h3><p>Drop a paper above, or add one to your Box drop folder.</p></div>
      <div class="reading-body">
        <div class="doc-panel"><div class="doc-empty">${icon('scan-line')}<br/>Your next bill, letter or notice<br/>will appear here.</div></div>
        <div class="fields">
          <div class="fields-head"><h4>Extracted by Paper Elf</h4><span class="pill pill-sand">Waiting</span></div>
          <div class="chips"><span class="pill pill-sand">${icon('folder-input')}Files to Box</span><span class="pill pill-sand">${icon('calendar-plus')}Adds reminders</span></div>
          <div class="grid4 skeleton">${['Sender', 'Amount', 'Due', 'Action'].map((l) => `<div class="field"><div class="field-label">${l}</div><div class="field-value">&nbsp;</div></div>`).join('')}</div>
          <div class="actionbar"><button class="btn btn-coral" disabled>Waiting for a paper</button></div>
        </div>
      </div>`;
    hydrateIcons(el);
    return;
  }

  if (d.status === 'error') {
    el.innerHTML = `<div class="reading-head"><h3>Couldn’t read ${esc(d.name)}</h3><p>${esc(/503|demand|overload|timeout/i.test(d.error || '') ? 'The AI model was busy. Your paper is safe in Box.' : (d.error || 'Something went wrong.').slice(0, 140))}</p></div>
      <div class="reading-body"><div class="doc-panel"><div class="doc-paper"><img src="${thumb(d)}" alt="" onerror="this.style.opacity=0" /></div></div>
      <div class="fields"><div class="fields-head"><h4>Extracted by Paper Elf</h4><span class="pill pill-red">Not read</span></div><div></div><div></div>
      <div class="actionbar"><button class="btn btn-coral" data-act="retry">${icon('refresh-cw')}Try again</button></div></div></div>`;
    hydrateIcons(el);
    return;
  }
  const reading = d.status === 'reading' || d.status === 'acting';
  const hostile = !!d.hostile;
  const name = [d.sender, d.title].filter(Boolean).join(' ') || d.name;
  const sub = reading ? 'Reading document' : hostile ? 'Quarantined' : d.paid ? 'Paid' : 'Read & filed';
  const paper = `<div class="doc-paper ${firstShow ? 'reading-now' : ''}"><img src="${thumb(d)}" alt="${esc(d.name)}" onerror="this.style.opacity=0" />${reading ? '<div class="scanline"></div>' : ''}</div>`;

  let pill = '<span class="pill pill-sand">Reading…</span>';
  if (!reading) pill = hostile ? `<span class="pill pill-red">${icon('shield-alert')}Quarantined</span>` : d.caution ? `<span class="pill pill-amber">${icon('triangle-alert')}Check before paying</span>` : `<span class="pill pill-gold">${icon('sparkles')}Verified • Auto-filed</span>`;

  const chips = [];
  if (!reading) {
    if (d.filedTo) chips.push(`<span class="pill ${hostile ? 'pill-red' : 'pill-green'} chip-in">${icon('check')}${hostile ? 'Moved to' : 'Filed to'} ${esc(d.filedLocally ? '' : 'Box ')}${esc(folderOf(d.filedTo))}</span>`);
    if ((d.reminders || []).length) chips.push(`<span class="pill pill-green chip-in" style="animation-delay:.12s">${icon('check')}Reminder added to Calendar</span>`);
    if (d.caution && (d.scamSignals || []).length) chips.push(`<span class="pill pill-amber chip-in" title="${esc(d.scamSignals.join(' • '))}" style="animation-delay:.2s;max-width:100%;overflow:hidden;text-overflow:ellipsis">${icon('triangle-alert')}${esc(d.scamSignals[0])}</span>`);
    if ((d.blocked || []).length) chips.push(`<span class="pill pill-red chip-in" style="animation-delay:.12s">${icon('ban')}Blocked ${d.blocked.length} hijacked action${d.blocked.length > 1 ? 's' : ''}</span>`);
  }

  const amount = money(d.amount);
  const dueIn = daysUntil(d.dueDate);
  const dueChip = dueIn == null ? '' : `<span class="pill pill-sand">${dueIn < 0 ? `${-dueIn} days late` : dueIn === 0 ? 'Today' : `In ${dueIn} day${dueIn > 1 ? 's' : ''}`}</span>`;
  const initial = (d.sender || d.name || '?').trim()[0].toUpperCase();
  const mark = d.kind === 'bill' && /energy|power|electric|gas|grid/i.test(`${d.sender} ${d.title}`) ? icon('zap') : esc(initial);
  const actionWord = hostile ? 'Ignore' : d.paid ? 'Done' : titleCase(d.action === 'none' ? 'keep' : d.action) || 'Keep';

  const fields = reading
    ? `<div class="grid4 skeleton">${['Sender', 'Amount', 'Due', 'Action'].map((l) => `<div class="field"><div class="field-label">${l}</div><div class="field-value">&nbsp;</div></div>`).join('')}</div>`
    : `<div class="grid4">
        <div class="field reveal" style="animation-delay:.05s"><div class="field-label">Sender ${hostile || d.caution ? `<span class="pill ${hostile ? 'pill-red' : 'pill-amber'}" style="height:20px">${hostile ? 'Unverified' : 'Check'}</span>` : `<span class="ok">${icon('badge-check')}</span>`}</div>
          <div class="field-value sm"><span class="sender-mark">${mark}</span><span style="overflow:hidden;text-overflow:ellipsis">${esc(d.sender || 'Unknown sender')}</span></div></div>
        <div class="field reveal" style="animation-delay:.12s"><div class="field-label">Amount</div><div class="field-value" data-count="${d.amount?.value ?? ''}" data-cur="${esc(d.amount?.currency || 'GBP')}">${esc(amount || '—')}</div></div>
        <div class="field reveal" style="animation-delay:.19s"><div class="field-label">Due ${dueChip}</div><div class="field-value">${esc(dayMonth(d.dueDate))}</div></div>
        <div class="field reveal" style="animation-delay:.26s"><div class="field-label">Action</div><div class="field-value coral">${esc(actionWord)}</div></div>
      </div>`;

  let actions = '<button class="btn btn-coral" disabled>Reading…</button>';
  if (!reading) {
    if (hostile) actions = `<button class="btn btn-coral" data-act="why">${icon('shield-alert')}See what it tried to do</button><span class="btn btn-link" style="cursor:default">Do not pay or call</span>`;
    else if (d.paid) actions = `<button class="btn btn-coral" disabled>${icon('circle-check')}Marked as paid</button><button class="btn btn-link" data-act="unpaid">Undo</button>`;
    else if (d.action === 'pay' && amount) actions = `<button class="btn btn-coral" data-act="pay">Pay ${esc(amount)} via Bank Transfer</button><button class="btn btn-link" data-act="paid">Mark as Paid</button>`;
    else if (ACTIONABLE.has(d.action)) actions = `<button class="btn btn-coral" data-act="pay">${esc(titleCase(d.action))}: ${esc(d.actionDetail || 'see details')}</button><button class="btn btn-link" data-act="paid">Mark as Done</button>`;
    else actions = `<button class="btn btn-coral" data-act="view">${icon('file-text')}View the paper</button><span class="btn btn-link" style="cursor:default">Nothing to do</span>`;
  }

  el.innerHTML = `
    <div class="reading-head">
      <h3>Now reading • ${esc(name)}</h3>
      <p>${reading ? '<span class="live"></span>' : ''}${esc(sub)} • Received ${esc(received(d.receivedAt))}</p>
    </div>
    <div class="reading-body">
      <div class="doc-panel" data-act="view">${paper}</div>
      <div class="fields">
        <div class="fields-head"><h4>Extracted by Paper Elf</h4>${pill}</div>
        <div class="chips">${chips.join('') || '<span class="pill pill-sand">Working…</span>'}</div>
        ${fields}
        <div class="actionbar">${actions}</div>
      </div>
    </div>`;
  hydrateIcons(el);
  countUp(el);
}

function countUp(root) {
  for (const v of $$('[data-count]', root)) {
    const target = Number(v.dataset.count); if (!target) continue;
    const cur = v.dataset.cur; const t0 = performance.now(); const dur = 900;
    if (document.documentElement.classList.contains('still')) { v.textContent = money({ value: target, currency: cur }); continue; }
    const step = (t) => {
      const p = Math.min(1, (t - t0) / dur); const e = 1 - (1 - p) ** 3;
      v.textContent = money({ value: target * e, currency: cur });
      if (p < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }
}

// ---------- Coming up ----------
function upcomingItems() {
  const out = [];
  for (const d of S.documents) {
    if (d.hostile || d.paid || d.status !== 'done' || !d.dueDate) continue;
    const n = daysUntil(d.dueDate); if (n < -3) continue;
    out.push({ d, n });
  }
  return out.sort((a, b) => a.n - b.n);
}
function renderUpcoming() {
  const items = upcomingItems();
  $('#upcoming').innerHTML = items.length ? items.slice(0, 6).map(({ d, n }, i) => {
    const t = parseDay(d.dueDate);
    const sub = [money(d.amount), d.sender].filter(Boolean).join(' • ') || titleCase(d.action);
    return `<li class="up-item" style="animation-delay:${i * 60}ms" data-doc="${d.id}">
      <div class="date-tile"><b>${t.getDate()}</b><span>${MONTHS[t.getMonth()]}</span></div>
      <span class="up-dot ${n <= 7 ? 'soon' : n <= 21 ? 'mid' : ''}"></span>
      <div><div class="up-title">${esc(d.title || d.name)}</div><div class="up-sub">${esc(sub)}</div></div></li>`;
  }).join('') : '<li class="empty">No deadlines yet. The elf will add them as papers arrive.</li>';
}

// ---------- Security alert card ----------
let lastAlertId = null;
function renderAlert() {
  const h = S.documents.find((d) => d.hostile && d.status === 'done');
  const el = $('#alert');
  if (!h) {
    el.className = 'card alert calm';
    el.innerHTML = `<h3>${icon('shield-check')}All clear</h3>
      <div class="alert-title">${icon('lock')}No keys live on this machine</div>
      <p>Every letter is read as untrusted data, and only four safe actions are allowed.</p>
      <span class="pill pill-green">Watching • Safe</span>`;
  } else {
    const inj = (h.suspicious || []).length || (h.injectionHits || []).length;
    el.className = `card alert${lastAlertId && lastAlertId !== h.id ? ' flash' : ''}`;
    el.innerHTML = `<h3>${icon('shield')}Security Alert</h3>
      <div class="alert-title">${icon('triangle-alert')}Scam letter caught</div>
      <p>${inj ? 'Hidden instructions tried to steal keys. Nothing to steal: no keys live on this machine.' : esc(h.flagReason || h.summary || 'This letter looks like a scam.')}</p>
      <span class="pill pill-red">Blocked &amp; quarantined • Safe</span>`;
    el.onclick = () => { S.selected = h.id; location.hash = '#security'; };
  }
  lastAlertId = h?.id || null;
  hydrateIcons(el);
}

// ---------- Sidebar ----------
function renderSidebar() {
  const needs = S.documents.filter((d) => d.status === 'done' && !d.hostile && !d.paid && ACTIONABLE.has(d.action)).length;
  const b = $('#badge-inbox'); b.hidden = !needs; b.textContent = needs;
  const hostile = S.documents.filter((d) => d.hostile).length;
  const s = $('#badge-security'); s.hidden = !hostile; s.textContent = hostile;
  const month = new Date().toISOString().slice(0, 7);
  const filed = S.documents.filter((d) => d.filedTo && (d.doneAt || '').startsWith(month)).length;
  $('#storage-count').textContent = `${filed} paper${filed === 1 ? '' : 's'}`;
  $('#storage-fill').style.width = `${Math.min(100, 6 + filed * 9)}%`;
  $('#owner-name').textContent = S.owner;
  if (S.boxRoot) { $('#box-folder').textContent = `/${S.boxRoot}/Inbox`; const df = $('#drop-folder'); if (df) df.textContent = `/${S.boxRoot}/Inbox`; }
  $('#desk-title').textContent = `${S.owner.split(' ')[0]}’s Desk`;
}

// ---------- Activity ----------
const KIND_ICON = { read: 'scan-line', understood: 'sparkles', filed: 'folder-input', reminder: 'calendar-plus', alert: 'shield-alert', blocked: 'ban', box: 'inbox', note: 'bell', error: 'triangle-alert' };
function renderActivity() {
  $('#activity-list').innerHTML = S.activity.slice(0, 40).map((a) => `<li class="k-${a.kind}">${icon(KIND_ICON[a.kind] || 'sparkles')}<span>${esc(a.message)}</span><time>${ago(a.at)}</time></li>`).join('') || '<li><span></span><span class="empty">Nothing yet.</span></li>';
}

// ---------- Deadlines ----------
function renderDeadlines() {
  const items = upcomingItems();
  $('#deadline-list').innerHTML = items.length ? items.map(({ d, n }, i) => {
    const t = parseDay(d.dueDate);
    return `<li class="dl-item" style="animation-delay:${i * 40}ms">
      <div class="date-tile"><b>${t.getDate()}</b><span>${MONTHS[t.getMonth()]}</span></div>
      <div><div class="up-title">${esc(d.title || d.name)}</div><div class="up-sub">${esc(d.summary || '')}</div></div>
      <span class="pill ${n <= 7 ? 'pill-red' : 'pill-sand'}">${n < 0 ? `${-n} days late` : n === 0 ? 'Today' : `In ${n} days`}</span>
      <span class="dl-amount">${esc(money(d.amount) || '')}</span></li>`;
  }).join('') : '<li class="empty" style="padding:18px">Nothing due. Lovely.</li>';
}

// ---------- Filed ----------
let folderFilter = null;
function renderFiled() {
  const q = $('#search').value.trim().toLowerCase();
  $('#filed-title').textContent = folderFilter ? folderFilter : 'Filed in Box';
  const docs = S.documents.filter((d) => d.status === 'done' && (!folderFilter || d.category === folderFilter))
    .filter((d) => !q || [d.title, d.sender, d.summary, d.name, d.filedTo, d.dueDate].join(' ').toLowerCase().includes(q));
  $('#paper-grid').innerHTML = docs.length ? docs.map((d, i) => `
    <article class="paper-card" data-doc="${d.id}" style="animation-delay:${i * 35}ms">
      <div class="paper-thumb"><img src="${thumb(d)}" alt="" loading="lazy" onerror="this.style.opacity=0" /></div>
      <h5>${esc(d.title || d.name)}</h5>
      <p>${esc([d.sender, money(d.amount), d.dueDate && `due ${dayMonth(d.dueDate)}`].filter(Boolean).join(' • '))}</p>
      <span class="pill ${d.hostile ? 'pill-red' : 'pill-green'}">${icon(d.hostile ? 'shield-alert' : 'folder')}${esc(d.category || 'Unfiled')}</span>
    </article>`).join('') : '<div class="empty">No papers here yet.</div>';
  hydrateIcons($('#paper-grid'));
}

// ---------- Security ----------
async function renderSecurity() {
  const keysEl = $('#sec-keys');
  keysEl.innerHTML = `<h3>${icon('key-round')}Keys on this machine</h3><p>Scanning environment variables and credential files…</p>`;
  hydrateIcons(keysEl);
  try {
    const a = await (await fetch('/api/audit')).json();
    const zero = a.findings.length === 0;
    keysEl.innerHTML = `<h3>${icon(zero ? 'shield-check' : 'shield-alert')}Keys on this machine</h3>
      <p>Paper Elf scans itself. Connectors hold every credential in Fly.io's control plane, outside the Sprite.</p>
      <div class="sec-stats"><div><div class="big-zero" style="${zero ? '' : 'color:var(--coral)'}">${a.findings.length}</div><small>secrets found</small></div>
      <div><b>${a.envVarsChecked}</b><small>env vars checked</small></div><div><b>${a.filesChecked}</b><small>credential files checked</small></div></div>
      ${a.findings.map((f) => `<div class="blocked-row">${icon('triangle-alert')}<div>${esc(f.what)}<div class="quote">${esc(f.where)}</div></div></div>`).join('')}`;
  } catch { keysEl.innerHTML += '<p>Audit unavailable.</p>'; }
  hydrateIcons(keysEl);

  const c = $('#sec-connectors');
  const conns = S.connectors.length ? S.connectors : [];
  c.innerHTML = `<h3>${icon('lock')}Connections</h3><p>The agent calls these through the Sprites gateway. It never sees a token.</p>
    ${conns.map((x) => `<div class="conn">${icon(x.provider === 'box' ? 'archive' : 'sparkles')}<div><b>${esc(x.name)}</b><br/><span>${esc((x.scopes || []).join(', ') || 'gateway-injected credential')}</span></div><span class="pill pill-green">${icon('check')}Keyless</span></div>`).join('') || '<div class="empty">No connectors granted yet.</div>'}
    ${S.model ? `<div class="conn">${icon('sparkles')}<div><b>Model</b><br/><span>${esc(S.model.model)}</span></div><span class="pill pill-sand">${esc(S.model.provider)}</span></div>` : ''}`;
  hydrateIcons(c);

  const b = $('#sec-blocked');
  const hostile = S.documents.filter((d) => d.hostile);
  b.innerHTML = `<h3>${icon('ban')}What hostile letters tried</h3><p>The model reads, a fixed policy decides. Anything outside four safe actions is refused and logged here.</p>
    ${hostile.length ? hostile.map((d) => `
      <div class="blocked-row">${icon('shield-alert')}<div><b>${esc(d.title || d.name)}</b> from ${esc(d.sender || 'unknown')}
        ${(d.suspicious || []).slice(0, 3).map((s) => `<div class="quote">“${esc(s.quote)}” <br/>→ ${esc(s.why)}</div>`).join('')}
        ${(d.blocked || []).map((x) => `<div class="quote">Refused action <code>${esc(x.tool)}</code>: ${esc(x.reason)}</div>`).join('')}
      </div><span class="pill pill-red">Quarantined</span></div>`).join('') : '<div class="empty">No hostile letters yet. Try dropping one.</div>'}`;
  hydrateIcons(b);
}

// ---------- Modal ----------
function openPay(d) {
  const m = $('#pay-modal');
  const amount = money(d.amount);
  m.innerHTML = `<h3>${esc(d.action === 'pay' ? `Pay ${d.sender || ''}` : titleCase(d.action))}</h3>
    <p>${esc(d.summary || '')} Paper Elf never moves money. Here is everything you need.</p>
    <div class="kv">
      <span>Payee</span><b>${esc(d.sender || '—')}</b><span></span>
      ${amount ? `<span>Amount</span><b>${esc(amount)}</b><button class="icon-btn" data-copy="${esc(d.amount.value)}">${icon('copy')}</button>` : ''}
      ${d.reference ? `<span>Reference</span><b>${esc(d.reference)}</b><button class="icon-btn" data-copy="${esc(d.reference)}">${icon('copy')}</button>` : ''}
      <span>Due</span><b>${esc(dayMonth(d.dueDate))}</b><span></span>
      <span>How</span><b style="font-weight:500">${esc(d.actionDetail || '—')}</b><span></span>
    </div>
    <div class="modal-actions"><button class="btn btn-soft" data-close>Close</button><button class="btn btn-coral" data-paid>Mark as paid</button></div>`;
  hydrateIcons(m);
  m.onclick = async (e) => {
    const cp = e.target.closest('[data-copy]'); if (cp) return copy(cp.dataset.copy);
    if (e.target.closest('[data-close]') || e.target === m) m.close();
    if (e.target.closest('[data-paid]')) { m.close(); await markPaid(d, true); }
  };
  m.showModal();
}
async function markPaid(d, paid) {
  await fetch(`/api/doc/${d.id}/paid`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ paid }) });
  toast(paid ? 'Marked as done. Reminder cleared.' : 'Moved back to your list.', 'check');
}

// ---------- Routing ----------
function route() {
  const [view, folder, extra] = (location.hash.slice(1) || 'inbox').split('/');
  folderFilter = view === 'filed' && folder ? decodeURIComponent(folder) : null;
  for (const s of $$('.view')) s.hidden = s.dataset.view !== view;
  const navView = view === 'doc' ? 'filed' : view;
  for (const a of $$('.nav-item')) a.classList.toggle('on', folderFilter ? a.dataset.folder === folderFilter : a.dataset.view === navView);
  if (view === 'lab') renderLab($('section[data-view="lab"]'));
  if (view === 'doc') renderDoc($('section[data-view="doc"]'), S.documents.find((d) => d.id === folder), extra || 'en');
  if (view === 'ask') renderAsk($('section[data-view="ask"]'), S);
  if (view === 'deadlines') renderDeadlines();
  if (view === 'filed') renderFiled();
  if (view === 'security') renderSecurity();
}

function renderAll() {
  renderReading(); renderUpcoming(); renderAlert(); renderSidebar(); renderActivity();
  const view = (location.hash.slice(1) || 'inbox').split('/')[0];
  if (view === 'deadlines') renderDeadlines();
  if (view === 'filed') renderFiled();
  const busy = S.documents.some((d) => d.status === 'reading' || d.status === 'acting');
  $('#dropzone').classList.toggle('busy', busy);
}

// ---------- Uploads ----------
async function upload(files) {
  for (const f of files) {
    const res = await fetch('/api/upload', { method: 'POST', headers: { 'x-filename': encodeURIComponent(f.name) }, body: f });
    if (!res.ok) { const j = await res.json().catch(() => ({})); toast(j.error || 'Upload failed', 'triangle-alert'); continue; }
    S.selected = null; lastRendered = '';
    toast(`The elf is reading ${f.name}`, 'scan-line');
  }
}

// ---------- Wire up ----------
function wire() {
  const dz = $('#dropzone'); const input = $('#file');
  dz.addEventListener('click', (e) => { if (e.target.closest('#cam, #file, #snap')) return; input.click(); });
  dz.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); input.click(); } });
  input.addEventListener('change', () => { upload([...input.files]); input.value = ''; });
  // Phones: "Snap a bill" opens the back camera directly (laptops keep upload only).
  const cam = $('#cam');
  $('#snap').addEventListener('click', (e) => { e.stopPropagation(); cam.click(); });
  cam.addEventListener('change', () => { upload([...cam.files].map((f) => new File([f], f.name && f.name !== 'image.jpg' ? f.name : `photo-${Date.now()}.jpg`, { type: f.type }))); cam.value = ''; });
  for (const ev of ['dragenter', 'dragover']) dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.add('drag'); });
  for (const ev of ['dragleave', 'drop']) dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.remove('drag'); });
  dz.addEventListener('drop', (e) => upload([...e.dataTransfer.files]));
  window.addEventListener('dragover', (e) => e.preventDefault());
  window.addEventListener('drop', (e) => e.preventDefault());

  $('#reading').addEventListener('click', async (e) => {
    const act = e.target.closest('[data-act]')?.dataset.act; const d = currentDoc(); if (!act || !d) return;
    if (act === 'pay') openPay(d);
    if (act === 'paid') markPaid(d, true);
    if (act === 'unpaid') markPaid(d, false);
    if (act === 'why') location.hash = '#security';
    if (act === 'retry') { lastRendered = ''; await fetch(`/api/doc/${d.id}/retry`, { method: 'POST' }); toast('Trying again', 'refresh-cw'); }
    if (act === 'view') location.hash = `#doc/${d.id}`;
  });
  document.addEventListener('click', (e) => {
    const card = e.target.closest('[data-doc]');
    if (card) { S.selected = card.dataset.doc; lastRendered = ''; location.hash = `#doc/${card.dataset.doc}`; }
    const pop = $('#activity');
    if (e.target.closest('#bell')) { pop.hidden = !pop.hidden; $('#bell-dot').hidden = true; }
    else if (!e.target.closest('#activity')) pop.hidden = true;
  });
  $('#copy-folder').addEventListener('click', () => copy('/Paper Elf/Inbox', 'Box folder path copied'));
  $('#copy-cal').addEventListener('click', () => copy(new URL(S.calendarPath, location.origin).href.replace(/^https?:/, 'webcal:'), 'Calendar link copied. Add it in your calendar app.'));
  $('#check-box').addEventListener('click', async () => { const r = await (await fetch('/api/poll', { method: 'POST' })).json(); toast(r.connected === false ? 'Box is not connected yet' : `Found ${r.found || 0} new paper${r.found === 1 ? '' : 's'} in Box`, 'inbox'); });
  $('#search').addEventListener('input', () => { if (!location.hash.startsWith('#filed')) location.hash = '#filed'; else renderFiled(); });
  window.addEventListener('hashchange', route);
}

// Who is looking: a visitor on the demo desk, a signed-in owner, or someone on the waitlist.
async function identity() {
  const me = await fetch('/auth/me').then((r) => (r.ok ? r.json() : null)).catch(() => null);
  if (!me) return;
  const content = $('.content');
  $('#who-banner')?.remove();
  const bar = document.createElement('div');
  bar.id = 'who-banner';
  if (!me.user) {
    bar.className = 'who-banner';
    bar.innerHTML = `${icon('sparkles')}<span>You are looking at the <b>demo desk</b>. Everything here is real, but shared.</span><a class="btn btn-coral" href="/">Get my own elf</a>`;
  } else if (me.user.waitlisted) {
    bar.className = 'who-banner';
    bar.innerHTML = `${icon('calendar')}<span>Hi ${esc(me.user.name)}, all private elves are taken, so you are on the waitlist. Meanwhile, here is the demo desk.</span><button class="btn btn-soft" id="sign-out">Sign out</button>`;
  } else {
    bar.className = 'who-banner mine';
    bar.innerHTML = `${icon('lock')}<span>This is <b>your own elf</b>, on its own private computer (<code>${esc(me.user.elf)}</code>). Nobody else's papers are here.</span><button class="btn btn-soft" id="sign-out">${icon('log-out')}Sign out</button>`;
  }
  content.prepend(bar);
  bar.querySelector('#sign-out')?.addEventListener('click', async () => { await fetch('/auth/signout', { method: 'POST' }); location.href = '/'; });
}

async function load() {
  const s = await (await fetch('/api/state')).json();
  Object.assign(S, s);
  renderAll(); route();
  identity();
}

function live() {
  const es = new EventSource('/api/events');
  es.addEventListener('document', (e) => {
    const d = JSON.parse(e.data); const i = S.documents.findIndex((x) => x.id === d.id);
    if (i >= 0) S.documents[i] = d; else S.documents.unshift(d);
    renderAll();
  });
  es.addEventListener('activity', (e) => {
    const a = JSON.parse(e.data); S.activity.unshift(a); renderActivity();
    $('#bell-dot').hidden = false; const b = $('#bell'); b.classList.remove('ring'); void b.offsetWidth; b.classList.add('ring');
    if (a.kind === 'alert') toast(a.message, 'shield-alert');
  });
  es.addEventListener('reset', () => load());
  es.addEventListener('remove', (e) => { const { id } = JSON.parse(e.data); S.documents = S.documents.filter((x) => x.id !== id); lastRendered = ''; renderAll(); });
}

if (new URLSearchParams(location.search).has('still')) document.documentElement.classList.add('still');

// Keep the reference composition: 1440x800 with an 80/50 margin at 1600x900, scaled to fit.
function fit() {
  // Full window: scale the 1440x800 composition to fit, then stretch the canvas to the window's shape.
  const z = Math.max(0.5, Math.min(innerWidth / 1440, innerHeight / 800, 1.6));
  const s = document.documentElement.style;
  s.setProperty('--z', z.toFixed(4)); s.setProperty('--vw', `${(innerWidth / z).toFixed(1)}px`); s.setProperty('--vh', `${(innerHeight / z).toFixed(1)}px`);
}
addEventListener('resize', fit);
fit();

hydrateIcons();
wire();
// ?still renders once without the live stream (used for pixel comparisons and captures).
load().then(() => { if (!new URLSearchParams(location.search).has('still')) live(); });
