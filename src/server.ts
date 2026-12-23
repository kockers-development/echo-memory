import { fileURLToPath } from 'node:url';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import pkg from '../package.json' with { type: 'json' };
import { render } from './agents/render.ts';
import { handle } from './core/events.ts';
import { logError } from './core/files.ts';
import { readIds } from './core/read.ts';
import {
  findProject,
  loadProjects,
  locate,
  neighbours,
  type Project,
  placeOf,
} from './core/registry.ts';
import { KINDS, type SaveInput, save } from './core/save.ts';
import { forget, type Hit, search } from './core/search.ts';
import { buildStart } from './core/start.ts';
import { findState, loadState, type State, shortId } from './core/state.ts';
import { frame } from './core/words.ts';

const IDLE_MS = 5 * 60 * 1000;
const text = (description: string) => ({ type: 'string', description });

const TOOLS = [
  {
    name: 'memory_search',
    description:
      'Поиск по памяти проектов: прошлые решения, грабли, исправления, итоги сессий. Вызывай до ответа о прошлой работе и перед тем, как разбираться в знакомой проблеме заново. Возвращает до 8 строк с id — нужные открой через memory_read.',
    inputSchema: {
      type: 'object',
      properties: {
        query: text('2–6 значимых слов, русских или английских'),
        scope: text(
          'Пусто — текущий проект и папки выше. Имя проекта — только он. "all" — вся память с архивом',
        ),
      },
      required: ['query'],
    },
    annotations: { readOnlyHint: true },
    _meta: { 'anthropic/alwaysLoad': true },
  },
  {
    name: 'memory_read',
    description: 'Записи памяти целиком по id из memory_search или из индекса на старте.',
    inputSchema: {
      type: 'object',
      properties: { ids: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 10 } },
      required: ['ids'],
    },
    annotations: { readOnlyHint: true },
    _meta: { 'anthropic/alwaysLoad': true },
  },
  {
    name: 'memory_save',
    description: `Сохранить итог сессии и записи одним вызовом. Новое решение пользователя отменило запись или она устарела — обнови её сразу. Итог сессии — по служебной подсказке или по просьбе пользователя.
session — итог всей сессии, конкретно: файлы, решения, причины. Для нового нужны title, done и next; итог уже есть — передай id и только то, что изменилось.
records — только знание, которое пригодится потом и которого нет в коде, git, README и правилах проекта. Нечего записать — не передавай. Виды: decision — выбор и причина; gotcha — неочевидное поведение; bugfix — корень бага и исправление; feature — что появилось и где искать; discovery — факт о коде, окружении или людях.
Для новой записи нужны title, body и kind. Запись с таким name уже есть — передай только то, что меняется, фразу в тексте правь через replace. Прежде чем заводить новую, посмотри, нет ли похожей в индексе. Пиши по-русски, без паролей и токенов.`,
    inputSchema: {
      type: 'object',
      properties: {
        session: {
          type: 'object',
          properties: {
            id: text('Идентификатор сессии из подсказки или из стартового текста памяти'),
            title: text('Суть сессии, до 80 символов'),
            request: text('Что просил пользователь'),
            learned: text('Что выяснили'),
            done: text('Что сделано'),
            next: text('С чего продолжить; первая строка попадёт в старт следующей сессии'),
          },
          required: ['id'],
        },
        records: {
          type: 'array',
          maxItems: 12,
          items: {
            type: 'object',
            properties: {
              name: text('Имя файла: латиница, kebab-case'),
              title: text('Одна строка: по ней решают, читать ли запись'),
              body: text('Факт. Для decision, gotcha и bugfix — ещё почему и как применять'),
              replace: {
                type: 'object',
                description: 'Заменить фрагмент body существующей записи',
                properties: {
                  old: text('Точный текст из записи, встречается в ней один раз'),
                  new: text('Новый текст, пустой — удалить фрагмент'),
                },
                required: ['old', 'new'],
              },
              kind: { type: 'string', enum: [...KINDS] },
              type: {
                type: 'string',
                enum: ['project', 'user', 'feedback', 'reference'],
                description: 'feedback — правило от пользователя; по умолчанию project',
              },
              files: {
                type: 'array',
                items: { type: 'string' },
                description: 'Пути от корня проекта, если запись про конкретные файлы',
              },
              pinned: {
                type: 'boolean',
                description:
                  'true — показывать целиком в каждой сессии, false — открепить, без поля — как было. Только по просьбе пользователя',
              },
            },
            required: ['name'],
          },
        },
        project: text('Имя другого проекта, если сохраняешь не в текущий'),
      },
    },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    _meta: { 'anthropic/alwaysLoad': true },
  },
  {
    name: 'memory_start',
    description:
      'Стартовый текст памяти: карта соседних проектов, закреплённые записи, последние сессии, индекс. Для другого проекта или если в начале сессии память не пришла.',
    inputSchema: {
      type: 'object',
      properties: { project: text('Имя проекта или путь к папке. Пусто — текущий') },
    },
    annotations: { readOnlyHint: true },
  },
];

const server = new Server(
  { name: 'echo-memory', version: pkg.version },
  {
    capabilities: { tools: {} },
    instructions:
      'Память проектов пользователя, общая для всех его агентов. Вопрос о прошлой работе или знакомая проблема — сначала memory_search.',
  },
);

const boot = `${process.pid}-${Date.now()}`;
let session: string | null = null;
let root: string | null = null;

const UNKNOWN = 'Не видно, в какой папке открыт агент. Передай project — имя проекта или путь.';

const idsIn = (meta: Record<string, unknown> | undefined): string[] =>
  Object.entries(meta ?? {}).flatMap(([key, value]) =>
    typeof value === 'string' && /(conversation|session|thread)_?id$/i.test(key) ? [value] : [],
  );
const known = (id: string) => findState(shortId(id)) !== null;
const given = (value: string) => value !== '' && !/^(?:\$\{|undefined$|null$)/.test(value);

function unpack(value: unknown): unknown {
  return typeof value === 'string' && /^\s*[[{]/.test(value) ? JSON.parse(value) : value;
}

async function projectDir(current: string | null): Promise<string | null> {
  const state = current ? findState(current) : null;
  if (state?.cwd) return state.cwd;
  if (root) return root;
  let dir = process.env.CLAUDE_PROJECT_DIR || null;
  if (!dir && server.getClientCapabilities()?.roots) {
    try {
      const { roots } = await server.listRoots(undefined, { timeout: 2000 });
      const uri = roots.find((r) => r.uri.startsWith('file:'))?.uri;
      if (uri) dir = fileURLToPath(uri);
    } catch (error) {
      logError('roots', error);
    }
  }
  const cwd = process.cwd();
  if (!dir && !process.env.PLUGIN_ROOT) dir = cwd;
  root = dir;
  return dir;
}

let timer: NodeJS.Timeout | undefined;
function idle() {
  clearTimeout(timer);
  timer = setTimeout(forget, IDLE_MS);
  timer.unref();
}

function show(hits: Hit[]): string {
  return hits
    .map((h) => {
      const meta = [h.kind, h.date].filter(Boolean).join(', ');
      return `${h.id} — ${h.title} (${meta})${h.snippet ? `\n  ${h.snippet}` : ''}`;
    })
    .join('\n');
}

async function find(query: string, scope: string, current: string | null): Promise<string> {
  idle();
  const all = loadProjects();
  if (scope && scope !== 'all') {
    const project = findProject(scope, all);
    if (!project) return `Проекта «${scope}» в памяти нет. Попробуй scope: "all".`;
    const hits = search({ text: query, projects: [project] });
    return hits.length ? show(hits) : `В памяти «${scope}» ничего не найдено.`;
  }
  const dir = await projectDir(current);
  const place = dir ? locate(dir) : null;
  const own = place?.project?.id ?? null;
  if (place && scope !== 'all') {
    const near = [place.project, ...neighbours(place, all).up].filter(
      (p): p is Project => p !== null,
    );
    const hits = search({ text: query, projects: near, own });
    if (hits.length) return show(hits);
  }
  const hits = search({ text: query, projects: all, own });
  if (!hits.length) return 'Ничего не найдено. Попробуй другие слова.';
  return scope === 'all' || !place
    ? show(hits)
    : `В этом проекте и выше пусто, нашлось в других:\n${show(hits)}`;
}

async function currentState(id: string, input: SaveInput): Promise<State> {
  const state = findState(shortId(id));
  if (state) return state;
  const cwd = (await projectDir(null)) ?? '';
  if (!cwd && !input.project) throw new Error(UNKNOWN);
  return loadState(id, server.getClientVersion()?.name ?? 'unknown', cwd);
}

async function call(name: string, args: Record<string, unknown>, ids: string[]): Promise<string> {
  const mine = ids.find(known);
  const current = mine ? shortId(mine) : session;
  const str = (key: string) => (typeof args[key] === 'string' ? (args[key] as string).trim() : '');
  if (name === 'memory_search') return frame(await find(str('query'), str('scope'), current));
  if (name === 'memory_read') {
    const ids = Array.isArray(args.ids) ? args.ids.map(String) : [];
    const dir = await projectDir(current);
    return frame(readIds(ids, dir ? (locate(dir).project?.id ?? null) : null));
  }
  if (name === 'memory_save') {
    const input: SaveInput = {
      ...args,
      session: unpack(args.session) as SaveInput['session'],
      records: unpack(args.records) as SaveInput['records'],
    };
    const named = String(input.session?.id ?? '');
    const stranger = `${boot}-${ids[0] ?? named}`;
    const id = named && known(named) ? named : (current ?? stranger);
    return save(input, await currentState(id, input));
  }
  if (name === 'memory_start') {
    const query = str('project');
    if (!query) {
      const dir = await projectDir(current);
      if (!dir) throw new Error(UNKNOWN);
      return buildStart(locate(dir), current).text;
    }
    const project = findProject(query);
    if (project) return buildStart(placeOf(project), current).text;
    if (/[\\/]/.test(query)) return buildStart(locate(query), current).text;
    const names = loadProjects()
      .filter((p) => p.status !== 'archived')
      .map((p) => p.name ?? p.path?.split(/[\\/]/).at(-1) ?? p.id);
    return `Проекта «${query}» в памяти нет. Есть: ${names.join(', ')}.`;
  }
  throw new Error(`нет инструмента ${name}`);
}

server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: TOOLS }));

server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
  const args = params.arguments ?? {};
  if (params.name === 'hook') {
    let out = '{}';
    try {
      const get = (key: string) => (typeof args[key] === 'string' ? (args[key] as string) : '');
      const filled = (key: string) => (given(get(key)) ? get(key) : '');
      const event = get('event');
      const result = handle(event, {
        agent: get('agent'),
        session: get('session'),
        cwd: get('cwd'),
        prompt: get('prompt'),
        transcript: get('transcript'),
        file: filled('file'),
        command: filled('command'),
        subagent: Boolean(filled('subagent')),
      });
      session = shortId(get('session'));
      out = JSON.stringify(render(get('agent'), get('name'), result) ?? {});
    } catch (error) {
      logError('hook-tool', error);
    }
    return { content: [{ type: 'text', text: out }] };
  }
  try {
    return {
      content: [{ type: 'text', text: await call(params.name, args, idsIn(params._meta)) }],
    };
  } catch (error) {
    logError(params.name, error);
    const message = error instanceof Error ? error.message : String(error);
    return { isError: true, content: [{ type: 'text', text: message }] };
  }
});

await server.connect(new StdioServerTransport());
