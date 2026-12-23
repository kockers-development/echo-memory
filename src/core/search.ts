import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { field, parse } from './frontmatter.ts';
import { label, loadProjects, memoryDir, type Project } from './registry.ts';
import { rootOf, tokens } from './stem.ts';
import { clip } from './words.ts';

const K1 = 1.2;
const B = 0.6;
const KIN = 0.6;
const CLOSE_ENOUGH = 0.4;
const WEIGHT = { title: 4, name: 3, files: 1, body: 1 };

interface Doc {
  project: string;
  ref: string;
  path: string;
  title: string;
  kind: string;
  date: string;
  factor: number;
  terms: Map<string, number>;
  length: number;
  mtime: number;
}

export interface Hit {
  id: string;
  title: string;
  kind: string;
  date: string;
  score: number;
  snippet: string;
  project: string;
}

const cache = new Map<string, Doc>();

export const forget = () => cache.clear();
export const cached = () => cache.size;

function readDoc(project: string, ref: string, path: string, mtime: number): Doc | null {
  const { fields, body, error } = parse(readFileSync(path, 'utf8'));
  if (error || field(fields, 'consolidated_into')) return null;
  const note = ref.startsWith('sessions/');
  const draft = field(fields, 'capture') === 'extractive';
  const name = ref.replace(/^sessions\//, '').replace(/\.md$/, '');
  const title = String(field(fields, 'description') || /^#+\s+(.+)$/m.exec(body)?.[1] || name);
  const files = field(fields, 'files');
  const terms = new Map<string, number>();
  let length = 0;
  const add = (text: string, weight: number) => {
    for (const t of tokens(text)) {
      const root = rootOf(t);
      terms.set(t, (terms.get(t) ?? 0) + weight);
      if (root) terms.set(root, (terms.get(root) ?? 0) + weight);
      length += 1;
    }
  };
  add(title, WEIGHT.title);
  if (!note) add(name, WEIGHT.name);
  if (Array.isArray(files)) add(files.join(' '), WEIGHT.files);
  add(body, WEIGHT.body);
  const updated = String(field(fields, 'updated') ?? field(fields, 'modified') ?? '');
  const date = (/^\d{4}-\d{2}-\d{2}/.exec(note ? name : updated)?.[0] ||
    new Date(mtime).toISOString().slice(0, 10)) as string;
  return {
    project,
    ref: ref.replace(/\.md$/, ''),
    path,
    title,
    kind: note ? (draft ? 'черновик' : 'сессия') : String(field(fields, 'kind') ?? ''),
    date,
    factor: draft ? 0.5 : note ? 0.75 : 1,
    terms,
    length,
    mtime,
  };
}

function docsOf(id: string): Doc[] {
  const dir = memoryDir(id);
  const docs: Doc[] = [];
  for (const sub of ['', 'sessions/']) {
    let names: string[];
    try {
      names = readdirSync(join(dir, sub));
    } catch {
      continue;
    }
    for (const name of names) {
      if (!name.endsWith('.md') || name === 'MEMORY.md') continue;
      const path = join(dir, sub, name);
      const mtime = statSync(path, { throwIfNoEntry: false })?.mtimeMs;
      if (mtime === undefined) continue;
      const old = cache.get(path);
      const doc = old?.mtime === mtime ? old : readDoc(id, sub + name, path, mtime);
      if (!doc) continue;
      cache.set(path, doc);
      docs.push(doc);
    }
  }
  return docs;
}

const matches = (stem: string, query: Set<string>) =>
  query.has(stem) || query.has(rootOf(stem) ?? stem);

function snippet(doc: Doc, query: Set<string>): string {
  const { body } = parse(readFileSync(doc.path, 'utf8'));
  let best = '';
  let top = 0;
  for (const line of body.split('\n')) {
    if (!line.trim() || line.startsWith('#')) continue;
    const found = new Set(tokens(line).filter((t) => matches(t, query))).size;
    if (found > top) {
      top = found;
      best = line;
    }
  }
  if (!best) return '';
  const flat = best.replace(/^\s*[-*]\s*/, '').replace(/\s+/g, ' ');
  if (flat.length <= 170) return flat.trim();
  const at = flat.split(' ').findIndex((w) => tokens(w).some((t) => matches(t, query)));
  const from = Math.max(0, at - 6);
  return `${from ? '…' : ''}${clip(flat.split(' ').slice(from).join(' '), 170)}`;
}

export interface Query {
  text: string;
  projects: Project[];
  own?: string | null;
  limit?: number;
}

export function search({ text, projects, own, limit = 8 }: Query): Hit[] {
  const query = [...new Set(tokens(text))];
  if (!query.length) return [];
  const all = loadProjects();
  const names = new Map(projects.map((p) => [p.id, label(p, all)]));
  const archived = new Set(projects.filter((p) => p.status === 'archived').map((p) => p.id));
  const docs = projects.flatMap((p) => docsOf(p.id));
  if (!docs.length) return [];
  const average = docs.reduce((sum, d) => sum + d.length, 0) / docs.length;
  const rarity = (t: string) => {
    const n = docs.reduce((sum, d) => sum + (d.terms.has(t) ? 1 : 0), 0);
    return Math.log(1 + (docs.length - n + 0.5) / (n + 0.5));
  };
  const words = query.map((stem) => {
    const root = rootOf(stem);
    return { stem, rare: rarity(stem), root, rareRoot: root ? rarity(root) : 0 };
  });
  const scored: { doc: Doc; score: number }[] = [];
  for (const doc of docs) {
    const norm = K1 * (1 - B + (B * doc.length) / average);
    const part = (term: string, rare: number) => {
      const tf = doc.terms.get(term) ?? 0;
      return (rare * tf * (K1 + 1)) / (tf + norm);
    };
    let score = 0;
    let found = 0;
    for (const w of words) {
      const exact = part(w.stem, w.rare);
      const kin = w.root ? part(w.root, w.rareRoot) * KIN : 0;
      if (exact || kin) found += exact ? 1 : KIN;
      score += Math.max(exact, kin);
    }
    if (!score) continue;
    score *= doc.factor * (0.5 + (0.5 * found) / query.length);
    if (own && doc.project === own) score *= 1.25;
    if (archived.has(doc.project)) score *= 0.7;
    scored.push({ doc, score });
  }
  const terms = new Set(query.flatMap((t) => [t, rootOf(t) ?? t]));
  const top = Math.max(...scored.map((s) => s.score));
  return scored
    .filter((s) => s.score >= top * CLOSE_ENOUGH)
    .sort((a, b) => b.score - a.score || b.doc.date.localeCompare(a.doc.date))
    .slice(0, limit)
    .map(({ doc, score }) => ({
      id: `${names.get(doc.project)}:${doc.ref}`,
      title: doc.title,
      kind: doc.kind,
      date: doc.date,
      score,
      snippet: snippet(doc, terms),
      project: doc.project,
    }));
}
