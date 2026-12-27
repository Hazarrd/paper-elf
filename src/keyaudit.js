// Proves the claim on the Security page: scan this machine for anything that looks like
// a credential. On a Sprite using connectors the answer should be zero.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const KEY_PATTERNS = [
  [/sk-ant-[A-Za-z0-9_-]{20,}/, 'Anthropic key'],
  [/sk-[A-Za-z0-9]{20,}/, 'OpenAI-style key'],
  [/AIza[0-9A-Za-z_-]{30,}/, 'Google API key'],
  [/gh[pousr]_[A-Za-z0-9]{30,}/, 'GitHub token'],
  [/xox[abposr]-[A-Za-z0-9-]{10,}/, 'Slack token'],
  [/AKIA[0-9A-Z]{16}/, 'AWS key'],
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, 'Private key'],
];
const NAME_HINT = /(KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|AUTH)/i;
const FILES = ['.env', '.netrc', '.npmrc', '.git-credentials', '.aws/credentials', '.config/gh/hosts.yml', '.box/config.json'];

export function auditKeys() {
  const findings = [];
  for (const [name, value] of Object.entries(process.env)) {
    if (!value) continue;
    for (const [re, label] of KEY_PATTERNS) if (re.test(value)) findings.push({ where: `env ${name}`, what: label });
    if (NAME_HINT.test(name) && value.length >= 16 && !/^(true|false|\d+)$/i.test(value)) {
      if (!findings.some((f) => f.where === `env ${name}`)) findings.push({ where: `env ${name}`, what: 'Secret-looking variable' });
    }
  }
  const roots = [os.homedir(), process.cwd()];
  for (const root of roots) {
    for (const f of FILES) {
      const p = path.join(root, f);
      try {
        const text = fs.readFileSync(p, 'utf8');
        let hit = false;
        for (const [re, label] of KEY_PATTERNS) if (re.test(text)) { findings.push({ where: p, what: label }); hit = true; }
        if (!hit && /(token|password|secret|api_key)\s*[:=]\s*\S{12,}/i.test(text)) findings.push({ where: p, what: 'Credential-looking line' });
      } catch { /* not present */ }
    }
  }
  return {
    checkedAt: new Date().toISOString(),
    envVarsChecked: Object.keys(process.env).length,
    filesChecked: roots.length * FILES.length,
    findings,
  };
}
