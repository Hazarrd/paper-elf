import { ICONS } from './icons.js?v=__V__';

const icon = (n) => `<i data-icon="${n}">${ICONS[n] ? `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">${ICONS[n]}</svg>` : ''}</i>`;
const hydrate = (root = document) => root.querySelectorAll('i[data-icon]:not(:has(svg))').forEach((el) => { el.outerHTML = icon(el.dataset.icon); });

if (new URLSearchParams(location.search).has('still')) document.documentElement.classList.add('still');

function fit() {
  // Full window: scale the 1440x800 composition to fit, then stretch the canvas to the window's shape.
  const z = Math.max(0.5, Math.min(innerWidth / 1440, innerHeight / 800, 1.6));
  const s = document.documentElement.style;
  s.setProperty('--z', z.toFixed(4)); s.setProperty('--vw', `${(innerWidth / z).toFixed(1)}px`); s.setProperty('--vh', `${(innerHeight / z).toFixed(1)}px`);
}
addEventListener('resize', fit); fit(); hydrate();

const dlg = document.getElementById('signin');
const form = document.getElementById('signin-form');
const err = document.getElementById('signin-error');
let stage = 'email';

async function post(path, body) {
  const r = await fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || 'Something went wrong');
  return j;
}

function showErr(m) { err.textContent = m; err.hidden = !m; }

document.querySelectorAll('[data-open-signin]').forEach((a) => a.addEventListener('click', async (e) => {
  e.preventDefault();
  const me = await fetch('/auth/me').then((r) => r.json()).catch(() => ({}));
  if (me.user) { location.href = '/desk'; return; }
  stage = 'email'; showErr('');
  document.getElementById('step-email').hidden = false;
  document.getElementById('step-code').hidden = true;
  document.getElementById('signin-progress').hidden = true;
  document.getElementById('signin-go').textContent = 'Send my code';
  dlg.showModal();
}));
dlg.querySelector('[data-close]').addEventListener('click', () => dlg.close());

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  const go = document.getElementById('signin-go');
  const fd = new FormData(form);
  showErr(''); go.disabled = true;
  try {
    if (stage === 'email') {
      await post('/auth/start', { email: fd.get('email'), name: fd.get('name') });
      stage = 'code';
      document.getElementById('step-email').hidden = true;
      document.getElementById('step-code').hidden = false;
      document.getElementById('signin-sub').textContent = `We sent a code to ${fd.get('email')}. It comes from the elf’s own email address.`;
      go.textContent = 'Open my elf';
      form.code.focus();
    } else {
      document.getElementById('step-code').hidden = true;
      const prog = document.getElementById('signin-progress'); prog.hidden = false; hydrate(prog);
      const r = await post('/auth/verify', { email: fd.get('email'), code: fd.get('code') });
      for (const row of prog.querySelectorAll('.prog-row')) { row.classList.add('done'); row.querySelector('i').outerHTML = icon('check'); await new Promise((s) => setTimeout(s, 450)); }
      location.href = r.waitlisted ? '/desk?waitlist=1' : '/desk';
    }
  } catch (ex) {
    showErr(ex.message);
    if (stage === 'code') { document.getElementById('step-code').hidden = false; document.getElementById('signin-progress').hidden = true; }
  } finally { go.disabled = false; }
});

fetch('/api/pool').then((r) => r.json()).then((p) => {
  if (!p.total) return;
  document.getElementById('l-pool').innerHTML = p.free
    ? `${icon('sparkles')}${p.free} of ${p.total} private elves free right now`
    : `${icon('calendar')}All ${p.total} private elves are taken. Sign in to join the waitlist, or try the demo desk.`;
}).catch(() => {});
