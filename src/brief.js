// The morning brief. A Sprites automation wakes the elf at 7am, it writes a short note
// about what is due, sends it from its own address, and the Sprite goes back to sleep.
import { completeJson } from './json.js';
import * as mail from './mail.js';
import * as store from './store.js';

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const fmt = (a) => { if (!a || a.value == null) return ''; try { return new Intl.NumberFormat('en-GB', { style: 'currency', currency: a.currency || 'GBP' }).format(a.value); } catch { return ''; } };

export function briefFacts(now = new Date()) {
  const today = now.toISOString().slice(0, 10);
  const docs = store.getState().documents.filter((d) => d.status === 'done');
  const days = (d) => Math.round((new Date(`${d}T12:00:00`) - new Date(`${today}T12:00:00`)) / 864e5);
  const due = docs.filter((d) => !d.hostile && !d.paid && d.dueDate && days(d.dueDate) >= -3 && days(d.dueDate) <= 14)
    .sort((a, b) => a.dueDate.localeCompare(b.dueDate))
    .map((d) => ({ id: d.id, title: d.title, sender: d.sender, amount: fmt(d.amount), due: d.dueDate, inDays: days(d.dueDate), action: d.action, check: !!d.caution }));
  const since = new Date(now - 864e5).toISOString();
  const newPapers = docs.filter((d) => (d.doneAt || '') >= since).map((d) => ({ title: d.title, sender: d.sender, quarantined: !!d.hostile }));
  const scams = docs.filter((d) => d.hostile && (d.doneAt || '') >= since).length;
  return { today, due, newPapers, scams };
}

export async function composeBrief() {
  const facts = briefFacts();
  let note = { greeting: 'Good morning', line: '' };
  try {
    note = await completeJson({
      system: 'You write a two-sentence, warm, practical morning note about household paperwork. JSON only.',
      prompt: `Facts: ${JSON.stringify(facts)}\nReturn {"greeting": "Good morning, ${(process.env.PAPERELF_OWNER || 'Clara').split(' ')[0]}", "line": two short sentences: the single most urgent thing and an encouraging note. Never mention quarantined letters as payable.}`,
      maxTokens: 1500,
    });
  } catch (e) { console.error('[brief] note failed:', e.message); /* the brief still goes out with the facts alone */ }

  const rows = facts.due.map((d) => `<tr><td style="padding:10px 12px;border-top:1px solid #eadfcd"><b>${esc(d.title)}</b><br><span style="color:#6e6257;font-size:13px">${esc(d.sender || '')}${d.check ? ' · <span style="color:#8a5a17">check before paying</span>' : ''}</span></td><td style="padding:10px 12px;border-top:1px solid #eadfcd;text-align:right;white-space:nowrap"><b>${esc(d.amount)}</b><br><span style="color:${d.inDays <= 3 ? '#bf5e49' : '#6e6257'};font-size:13px">${d.inDays < 0 ? `${-d.inDays} days late` : d.inDays === 0 ? 'today' : `in ${d.inDays} days`}</span></td></tr>`).join('');
  const html = `<div style="background:#ebdcc8;padding:28px 0;font-family:Inter,Segoe UI,Arial,sans-serif;color:#1f1a17">
  <div style="max-width:560px;margin:0 auto;background:#fbf7ed;border-radius:18px;overflow:hidden;border:1px solid #e4d8c5">
    <div style="background:#faedcd;padding:22px 26px;border-bottom:1.5px solid #e2c88f">
      <div style="font-family:Georgia,serif;font-size:13px;color:#8a5a2b;letter-spacing:.04em">PAPER ELF · MORNING BRIEF</div>
      <div style="font-family:Georgia,serif;font-size:26px;font-weight:700;color:#8a5a2b;margin-top:6px">${esc(note.greeting)}</div>
      <div style="margin-top:8px;font-size:15px;line-height:1.5;color:#3d342d">${esc(note.line)}</div>
    </div>
    <div style="padding:18px 14px 8px">
      <div style="font-family:Georgia,serif;font-size:18px;font-weight:700;padding:0 12px 8px">Coming up</div>
      ${rows ? `<table style="width:100%;border-collapse:collapse;font-size:14.5px">${rows}</table>` : '<p style="padding:0 12px;color:#6e6257">Nothing due in the next two weeks. Lovely.</p>'}
    </div>
    <div style="padding:14px 26px 22px;font-size:13px;color:#6e6257;border-top:1px solid #eadfcd">
      ${facts.newPapers.length} new paper${facts.newPapers.length === 1 ? '' : 's'} read yesterday${facts.scams ? ` · <b style="color:#bf5e49">${facts.scams} scam${facts.scams === 1 ? '' : 's'} caught and quarantined</b>` : ''}.<br>
      Woke up, wrote this, went back to sleep. No keys live on my machine.
    </div>
  </div></div>`;
  const text = `${note.greeting}\n${note.line}\n\nComing up:\n${facts.due.map((d) => `- ${d.title} ${d.amount} ${d.inDays < 0 ? `${-d.inDays} days late` : `in ${d.inDays} days`}`).join('\n') || '- Nothing due soon.'}`;
  return { subject: `Your paper brief: ${facts.due.length ? `${facts.due.length} thing${facts.due.length === 1 ? '' : 's'} coming up` : 'all clear'}`, html, text, facts };
}

export async function sendBrief() {
  const to = store.getState().settings?.ownerEmail || process.env.PAPERELF_OWNER_EMAIL;
  if (!to) throw Object.assign(new Error('No email address to send the brief to'), { status: 400 });
  const b = await composeBrief();
  await mail.send({ to, subject: b.subject, text: b.text, html: b.html });
  store.log('note', `Morning brief sent to ${to}`);
  return { sent: true, to, subject: b.subject };
}
