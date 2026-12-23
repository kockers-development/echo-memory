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
  expect(scrub('пароль 48151623, дальше')).toBe('пароль [REDACTED], дальше');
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
  `пароль ${value}`,
  `пароль — ${value}`,
  `password is ${value}`,
  `curl -s -u admin:${value} https://example.com`,
  `curl --user "admin:${value}" https://example.com`,
  `curl -sSu admin:${value} https://example.com`,
  `curl -uadmin:${value} https://example.com`,
  `curl -u ":${value}" https://example.com`,
  `curl "https://example.com?a=1&b=2" \\\n  -u admin:${value}`,
  `**Пароль:** ${value}`,
  `**password**: ${value}`,
  `password is: ${value}`,
  `пароль от админки: ${value}`,
  `вход с паролем ${value}`,
  `| пароль | ${value} |`,
  `пароль → \`${value}\``,
  `токен: ${value}`,
  `password -> ${value}`,
  `пароль es6${value}`,
  `curl --proxy-user admin:${value} https://example.com`,
  `токен ${value}`,
  `Database=x;Uid=u;Pwd=${value};`,
  `SharedAccessKeyName=root;SharedAccessKey=${value}=`,
  `DefaultEndpointsProtocol=https;AccountKey=${value}==;EndpointSuffix=x`,
  fake('https://hooks.slack', '.com/services/T00/B00/', value),
  fake('https://discord', '.com/api/webhooks/123/', value),
  fake('SG', '.', value, '.', value),
  fake('re', '_', value),
  fake('vercel_blob', '_rw_', value),
  fake('ya29', '.', value),
])('не пропускает %s', (text) => {
  expect(scrub(text)).not.toContain(value);
  expect(scrub(scrub(text))).toBe(scrub(text));
});

it('обычные слова рядом с ключами остаются', () => {
  for (const text of [
    'tokens: 8000, max_tokens: 25000, tests pass: 1232, compass: north1',
    'Bearer authentication, secretsManager: SecretsManager',
    'password sha256 и пароль base64 — это форматы, пароль спрашивает система',
    'password bcrypt-12, password scrypt16384, пароль AES-256-GCM, password rfc6238, пароль 1Password',
    'восстановление пароля (T012–A034), сброс пароля (`12f34a5`)',
    'пароль utf8mb4, password argon2id, пароль pbkdf2-sha256, password http2',
    'пароль src/auth/login2.ts проверяет, пароль `resetPassword2` и PasswordInput2.tsx',
    'смена пароля v2.3.1-beta, пароль https://example.com/reset2, пароль 8 символов',
    'curl -s https://example.com | docker run -u 1000:1000 image',
    're_validateUserInputFields, accountKey: string, PWD=/c/work/app1, токен refresh2',
    'docker run -u 1000:1000 image, curl -u "$USER:$PASS" https://example.com',
    'Хук шлёт `<system-reminder>` до ответа.\n\nРешение.\n\nЗакрывает `</system-reminder>`.',
  ]) {
    expect(scrub(text)).toBe(text);
  }
  expect(scrubTurn('а <system-reminder>служебное</system-reminder>б')).toBe('а б');
});

it.each([
  '-',
  'a-',
  'pass=',
  'pwd=',
  'пароль от ',
  'password is ',
  'curl "',
  'secret_key=',
  '-eyJ',
  'пароль ',
  'curl -u a:',
  '<private>',
])('длинный повтор «%s» не тормозит', (unit) => {
  const from = performance.now();
  scrubTurn(unit.repeat(200_000 / unit.length));
  expect(performance.now() - from).toBeLessThan(1500);
});
