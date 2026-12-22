import { expect, it } from 'vitest';
import { scrub } from '../src/core/scrub.ts';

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
});

it('обычный текст не трогает', () => {
  const text = 'Токен обновляется раз в час, пароль спрашивает система.';
  expect(scrub(text)).toBe(text);
});
