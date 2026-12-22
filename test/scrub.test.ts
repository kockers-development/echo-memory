import { expect, it } from 'vitest';
import { scrub, scrubTurn } from '../src/core/scrub.ts';

const fake = (...parts: string[]) => parts.join('');

it.each([
  fake('sk-', 'ant-', 'a'.repeat(24)),
  fake('ghp_', 'b'.repeat(36)),
  fake('github_pat_', 'c'.repeat(30)),
  fake('xoxb-', '1234567890-abc'),
  fake('AKIA', 'D'.repeat(16)),
  fake('eyJ', 'a'.repeat(10), '.', 'b'.repeat(10), '.', 'c'.repeat(10)),
  '<private>личное</private>',
])('вычищает %s', (secret) => {
  expect(scrub(`до ${secret} после`)).toBe('до [REDACTED] после');
});

it('вычищает значение после password и token, имя ключа остаётся', () => {
  expect(scrub('password: hunter2x')).toBe('password: [REDACTED]');
  expect(scrub('API_KEY="abcd1234"')).toBe('API_KEY=[REDACTED]');
  expect(scrub('CLOUD_API_TOKEN=abcd1234')).toBe('CLOUD_API_TOKEN=[REDACTED]');
  expect(scrub('пароль: `hunter2x`')).toBe('пароль: [REDACTED]');
  expect(scrub('db://root:hunter2x@db.example.com:27017')).toBe(
    'db://root:[REDACTED]@db.example.com:27017',
  );
});

it('обычный текст не трогает', () => {
  for (const text of [
    'Токен обновляется раз в час, пароль спрашивает система.',
    'token: лежит в настройках, secret=<значение>, token=false, API_KEY=$KEY',
    'вход без пароля: Credential Manager, `_token` = `_csrf_token` из cookie',
    'https://example.com:8080/a@b и git@example.com:team/app.git',
  ]) {
    expect(scrub(text)).toBe(text);
  }
});

const value = fake('Fake', 'Value', '1234567890abcdef');

it.each([
  `AWS_SECRET_ACCESS_KEY=${value}`,
  `SECRET_KEY=${value}`,
  `secretKey: "${value}"`,
  `DB_PASS=${value}`,
  `PASSWORD_PROD=${value}`,
  `DB_PASS="my long ${value}"`,
  `Authorization: Bearer ${value}`,
  `curl -H 'authorization: basic ${value}'`,
  `redis://:${value}@host:6379`,
  `db://root:pp@${value}@host`,
  `password: "my long ${value}"`,
  fake('glpat-', value),
  fake('npm_', value, value),
  fake('sk_live_', value),
  fake('GOCSPX-', value),
  fake('123456789', ':AAF', value, 'abcdefg'),
  fake('-----BEGIN ', 'PRIVATE KEY-----\n', `${value}${value}\n${value}`),
])('не пропускает %s', (text) => {
  expect(scrub(text)).not.toContain(value);
  expect(scrub(scrub(text))).toBe(scrub(text));
});

it('обычные слова рядом с ключами остаются', () => {
  for (const text of [
    'tokens: 8000, max_tokens: 25000, tests pass: 1232, compass: north1',
    'Bearer authentication, secretsManager: SecretsManager',
    'Хук шлёт `<system-reminder>` до ответа.\n\nРешение.\n\nЗакрывает `</system-reminder>`.',
  ]) {
    expect(scrub(text)).toBe(text);
  }
  expect(scrubTurn('а <system-reminder>служебное</system-reminder>б')).toBe('а б');
});

it('длинная строка из дефисов не тормозит', () => {
  const from = performance.now();
  scrub('-'.repeat(200_000));
  scrub('a-'.repeat(100_000));
  expect(performance.now() - from).toBeLessThan(1500);
});
