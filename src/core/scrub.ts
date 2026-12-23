import { basename, join } from 'node:path';
import { readText, stateDir, writeAtomic } from './files.ts';

const R = '[REDACTED]';
const VALUE_WITH = (what: string) =>
  `(?="[^"\\n]{0,200}${what}|'[^'\\n]{0,200}${what}|\`?[^\\s"'\`,;]{0,200}${what})`;
const LETTERS_AND_DIGITS = VALUE_WITH('\\d') + VALUE_WITH('[a-z]');

const assigned = (names: string, value: string) =>
  new RegExp(
    `((?<![\\p{L}\\d])[\\w-]{0,40}(?:${names})["'\`*_]{0,3}\\s*[:=]\\s*(?:[*_]{1,3}\\s*)?)${value}(?!["'\`]?(?:[<$%{*•[]|true\\b|false\\b|null\\b|undefined\\b))(?:"[^"\\n\\u0400-\\u04ff]{4,}"|'[^'\\n\\u0400-\\u04ff]{4,}'|["'\`]?[^\\s"'\`,;\\u0400-\\u04ff]{4,}["'\`]?)`,
    'giu',
  );

const KEYS = 'password|passwd|secret|(?:api|private)[_-]?key';

const GAP = '[ \\t*_"\'`«:=|→>—–-]{1,12}';
const VALUE = '[^\\s"\'`»,;|\\u0400-\\u04ff]';
const FORMATS =
  'sha|md|base|oauth|pbkdf|argon|utf|bcrypt|scrypt|aes|rfc|hs|rs|es|ed|x|totp|ntlmv|blake|ipv|http|win';
const said = (names: string, min: number) =>
  new RegExp(
    `((?<![\\p{L}\\d])(?:${names})${GAP}(?:(?:is|это)${GAP}|(?:от|для|к|for)[ \\t][^\\n:=]{1,40}[:=]${GAP})?)` +
      `(?!(?:${FORMATS})[-_]?\\d+(?![a-z\\d])|(?:utf8mb4|argon2id|base64url|aes\\d+gcm)|v?\\d+\\.\\d|${VALUE}{0,200}(?:[/\\\\(\\[]|password|\\.[a-z]{1,5}(?![\\w])))` +
      `(?=${VALUE}{0,200}\\d)(?=${VALUE}{0,200}[a-z]|\\d{6})${VALUE}{${min},}`,
    'giu',
  );

const PATTERNS: [RegExp, string][] = [
  [
    /-----BEGIN [A-Z0-9 ]{0,30}PRIVATE KEY-----(?:[\s\S]*?-----END [A-Z0-9 ]{0,30}PRIVATE KEY-----|(?:\s*[A-Za-z0-9+/=]{40,})+(?:\s*\n[A-Za-z0-9+/=]+(?=\s*(?:\n|$)))?)/g,
    R,
  ],
  [/<private>[\s\S]*?<\/private>/gi, R],
  [/\bsk-(?:ant-)?[A-Za-z0-9_-]{16,}/g, R],
  [/\b(?:ghp|gho|ghs|ghu|ghr)_[A-Za-z0-9]{20,}/g, R],
  [/\bgithub_pat_[A-Za-z0-9_]{20,}/g, R],
  [/\bglpat-[A-Za-z0-9_-]{16,}/g, R],
  [/\b(?:npm|hf)_[A-Za-z0-9]{30,}/g, R],
  [/\b[srp]k_(?:live|test)_[A-Za-z0-9]{12,}/g, R],
  [/\bGOCSPX-[A-Za-z0-9_-]{16,}/g, R],
  [/\bxox[abprs]-[A-Za-z0-9-]{10,}/g, R],
  [/\bAKIA[0-9A-Z]{16}\b/g, R],
  [/\bSG\.[\w-]{16,}\.[\w-]{16,}/g, R],
  [/\bre_(?=\w{0,40}\d)(?:[A-Za-z0-9]{6,12}_)?[A-Za-z0-9]{16,}/g, R],
  [/\bvercel_blob_rw_\w{16,}/g, R],
  [/\bya29\.[\w-]{20,}/g, R],
  [/(\bhooks\.slack\.com\/(?:services|workflows|triggers)\/)[\w/-]+/g, `$1${R}`],
  [/(\bdiscord(?:app)?\.com\/api\/(?:v\d+\/)?webhooks\/\d+\/)[\w-]+/g, `$1${R}`],
  [
    /(\bcurl\b(?:"[^"\n]{0,500}"|'[^'\n]{0,500}'|\\\r?\n|[^\n|;&"']){0,300}?\s(?:-[a-zA-Z]*u\s*|--(?:proxy-)?user[\s=]+)["']?[^\s:"']{0,100}:)(?![<$%{*•[])[^\s"']+/g,
    `$1${R}`,
  ],
  [/\bAIza[0-9A-Za-z_-]{30,}/g, R],
  [/(?<![\w-])\d{8,10}:[A-Za-z0-9_-]{33,}/g, R],
  [/\beyJ[A-Za-z0-9_-]{8,1000}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, R],
  [/\b([a-z][a-z0-9+.-]{0,30}:\/\/[^\s/:@]*:)(?![<$%{*•[])[^\s/]+(?=@)/gi, `$1${R}`],
  [
    /(authorization["'`]?\s*[:=]\s*["'`]?(?:bearer|basic|token)\s+)(?![<$%{*•[])[^\s"'`,;]{8,}/gi,
    `$1${R}`,
  ],
  [/\b(bearer\s+)(?=[\w.~+/=-]*\d)[\w.~+/=-]{16,}/gi, `$1${R}`],
  [assigned(KEYS, ''), `$1${R}`],
  [assigned('token|парол[ьяюе]|токен', '(?=\\S{0,200}\\d|["\'`]?[\\w-]{16})'), `$1${R}`],
  [
    assigned(
      `(?:${KEYS}|token[_-])[\\w-]{1,20}|(?:account|access)[_-]?key|(?<![a-z])pass`,
      LETTERS_AND_DIGITS,
    ),
    `$1${R}`,
  ],
  [assigned('(?<![a-z])pwd', `(?!["'\`]?(?:[/~.]|[a-z]:[/\\\\]))${LETTERS_AND_DIGITS}`), `$1${R}`],
  [said('password|passwd|парол(?:ь|я|ю|е|ем)', 6), `$1${R}`],
  [said('token|токен(?:а|у|ом)?', 16), `$1${R}`],
];

const NOISE = [
  /<system-reminder>[\s\S]*?<\/system-reminder>\s*/g,
  /<task-notification>[\s\S]*?<\/task-notification>\s*/g,
  /<memory-context\b[^>]*>[\s\S]*?<\/memory-context>\s*/g,
];

export function scrub(text: string): string {
  let out = text;
  for (const [re, to] of PATTERNS) out = out.replace(re, to);
  return out;
}

export function scrubTurn(text: string): string {
  let out = text;
  for (const re of NOISE) out = out.replace(re, '');
  return scrub(out);
}

export function scrubFile(path: string, now = new Date()) {
  const text = readText(path);
  if (text === null) return;
  const clean = scrub(text);
  if (clean === text) return;
  const stamp = now.toISOString().replace(/[:.]/g, '-');
  const copy = `${basename(path, '.md')}.${stamp}.md`;
  writeAtomic(join(stateDir(), 'replaced', 'scrubbed', copy), text);
  writeAtomic(path, clean);
}
