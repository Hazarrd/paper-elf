// An iCalendar feed of every approved reminder. Subscribe to it once from Google, Apple
// or Outlook Calendar and new reminders appear without any calendar keys on the Sprite.
const esc = (s) => String(s ?? '').replace(/\\/g, '\\\\').replace(/[,;]/g, (m) => `\\${m}`).replace(/\r?\n/g, '\\n');
const day = (d) => d.replace(/-/g, '');

function nextDay(d) {
  const t = new Date(`${d}T00:00:00Z`);
  t.setUTCDate(t.getUTCDate() + 1);
  return t.toISOString().slice(0, 10);
}

// Lines longer than 75 octets must be folded (RFC 5545 3.1).
function fold(line) {
  const out = [];
  let s = line;
  while (Buffer.byteLength(s) > 75) {
    let n = 75;
    while (Buffer.byteLength(s.slice(0, n)) > 75) n--;
    out.push(s.slice(0, n));
    s = ` ${s.slice(n)}`;
  }
  out.push(s);
  return out.join('\r\n');
}

export function buildIcs(documents, host = 'paperelf') {
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '');
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Paper Elf//EN', 'CALSCALE:GREGORIAN', 'X-WR-CALNAME:Paper Elf'];
  for (const doc of documents) {
    for (const [i, r] of (doc.reminders || []).entries()) {
      lines.push(
        'BEGIN:VEVENT',
        `UID:${doc.id}-${i}@${host}`,
        `DTSTAMP:${stamp}`,
        `DTSTART;VALUE=DATE:${day(r.date)}`,
        `DTEND;VALUE=DATE:${day(nextDay(r.date))}`,
        `SUMMARY:${esc(r.title)}`,
        `DESCRIPTION:${esc(doc.summary || '')}`,
        'BEGIN:VALARM', 'ACTION:DISPLAY', `DESCRIPTION:${esc(r.title)}`, 'TRIGGER:PT9H', 'END:VALARM',
        'END:VEVENT',
      );
    }
  }
  lines.push('END:VCALENDAR');
  return lines.map(fold).join('\r\n') + '\r\n';
}
