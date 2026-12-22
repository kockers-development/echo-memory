import { expect, it } from 'vitest';
import { field, parse, stringify } from '../src/core/frontmatter.ts';

it('читает вложенные ключи, списки и числа', () => {
  const { fields, body, error } = parse(
    '---\r\nname: a\r\nmetadata:\r\n  seen: 2\r\n  files: [src/a.ts, "src/b.ts"]\r\n  tags:\r\n    - один\r\n    - два\r\n---\r\n\r\nТекст\r\n',
  );
  expect(error).toBeNull();
  expect(field(fields, 'seen')).toBe(2);
  expect(field(fields, 'files')).toEqual(['src/a.ts', 'src/b.ts']);
  expect(field(fields, 'tags')).toEqual(['один', 'два']);
  expect(body.trim()).toBe('Текст');
});

it('собирает многострочное значение', () => {
  const { fields } = parse(
    '---\ndescription: >-\n  первая\n  вторая\nmetadata:\n  seen: 1\n---\nx',
  );
  expect(fields.description).toBe('первая вторая');
  expect(field(fields, 'seen')).toBe(1);
});

it('не теряет решётку внутри кавычек', () => {
  expect(parse('---\ndescription: "Баг #12: падение"\n---\nx').fields.description).toBe(
    'Баг #12: падение',
  );
});

it('незакрытый заголовок — ошибка записи, а не исключение', () => {
  expect(parse('---\nname: a\n').error).toBeTruthy();
});

it('записанное читается обратно без потерь', () => {
  const fields = {
    name: 'a',
    description: 'Цвет: #fff — "главный"',
    metadata: { seen: 3, files: ['a, b.ts', 'c.ts'], note: '[скобки]', code: '007' },
  };
  const back = parse(stringify(fields, 'Тело\n\n- пункт'));
  expect(back.fields).toEqual({
    ...fields,
    description: "Цвет: #fff — 'главный'",
    metadata: { ...fields.metadata, code: '007' },
  });
  expect(back.body.trim()).toBe('Тело\n\n- пункт');
});
