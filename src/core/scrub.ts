const R = '[REDACTED]';

const assigned = (names: string, value: string) =>
  new RegExp(
    `((?<![\\p{L}\\d])[\\w-]*(?:${names})["'\`]?\\s*[:=]\\s*)${value}(?!["'\`]?(?:[<$%{*•[]|true\\b|false\\b|null\\b|undefined\\b))["'\`]?[^\\s"'\`,;\\u0400-\\u04ff]{4,}["'\`]?`,
    'giu',
  );

const PATTERNS: [RegExp, string][] = [
  [/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g, R],
  [/<private>[\s\S]*?<\/private>/gi, R],
  [/\bsk-(?:ant-)?[A-Za-z0-9_-]{16,}/g, R],
  [/\b(?:ghp|gho|ghs|ghu|ghr)_[A-Za-z0-9]{20,}/g, R],
  [/\bgithub_pat_[A-Za-z0-9_]{20,}/g, R],
  [/\bxox[abprs]-[A-Za-z0-9-]{10,}/g, R],
  [/\bAKIA[0-9A-Z]{16}\b/g, R],
  [/\bAIza[0-9A-Za-z_-]{30,}/g, R],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, R],
  [/\b([a-z][a-z0-9+.-]*:\/\/[^\s/:@]+:)(?![<$%{*•[])[^\s/@]+(?=@)/gi, `$1${R}`],
  [assigned('password|passwd|secret|api[_-]?key|private[_-]?key', ''), `$1${R}`],
  [assigned('token|парол[ьяюе]', '(?=\\S*\\d|["\'`]?[\\w-]{16})'), `$1${R}`],
];

const NOISE = [
  /<system-reminder>[\s\S]*?<\/system-reminder>\s*/g,
  /<task-notification>[\s\S]*?<\/task-notification>\s*/g,
  /<memory-context\b[^>]*>[\s\S]*?<\/memory-context>\s*/g,
];

export function scrub(text: string): string {
  let out = text;
  for (const re of NOISE) out = out.replace(re, '');
  for (const [re, to] of PATTERNS) out = out.replace(re, to);
  return out;
}
