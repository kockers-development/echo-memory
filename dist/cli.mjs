// src/core/scan.ts
import { basename as basename2 } from "node:path";

// src/core/registry.ts
import { existsSync as existsSync3, readdirSync } from "node:fs";
import { basename, dirname as dirname3, join as join3, relative, resolve as resolve2, sep } from "node:path";

// src/core/files.ts
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmdirSync,
  rmSync,
  statSync,
  writeFileSync
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
var LOG_LIMIT = 256 * 1024;
var LOCK_WAIT_MS = 3e3;
var LOCK_STALE_MS = 15e3;
var BUSY = /* @__PURE__ */ new Set(["EPERM", "EBUSY", "EACCES"]);
var home = () => process.env.ECHO_MEMORY_HOME || join(homedir(), ".echo-memory");
var stateDir = () => join(home(), ".state");
function sleep(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}
function readText(path) {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
}
function readJson(path) {
  const text = readText(path);
  if (text === null) return null;
  return JSON.parse(text.replace(/^\uFEFF/, ""));
}
function writeAtomic(path, text) {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.${Date.now()}.tmp`;
  try {
    writeFileSync(tmp, text);
    for (let attempt = 0; ; attempt += 1) {
      try {
        renameSync(tmp, path);
        return;
      } catch (error) {
        if (attempt >= 5 || !BUSY.has(error.code ?? "")) throw error;
        sleep(20 * (attempt + 1));
      }
    }
  } catch (error) {
    rmSync(tmp, { force: true });
    throw error;
  }
}
function withLock(name, run) {
  const lock = join(stateDir(), "locks", name.replace(/[^\w-]/g, "_"));
  mkdirSync(dirname(lock), { recursive: true });
  const deadline = Date.now() + LOCK_WAIT_MS;
  for (; ; ) {
    try {
      mkdirSync(lock);
      break;
    } catch (error) {
      const code = error.code ?? "";
      if (code !== "EEXIST" && !BUSY.has(code)) throw error;
      const stat = statSync(lock, { throwIfNoEntry: false });
      if (stat && Date.now() - stat.mtimeMs > LOCK_STALE_MS) {
        rmSync(lock, { recursive: true, force: true });
        continue;
      }
      if (Date.now() > deadline) throw new Error(`память занята другим процессом: ${name}`);
      sleep(25);
    }
  }
  try {
    return run();
  } finally {
    try {
      rmdirSync(lock);
    } catch (error) {
      logError("lock", error);
    }
  }
}
function logError(where, error) {
  try {
    const file2 = join(stateDir(), "errors.log");
    mkdirSync(stateDir(), { recursive: true });
    if (existsSync(file2) && statSync(file2).size > LOG_LIMIT) renameSync(file2, `${file2}.old`);
    const text = error instanceof Error ? error.stack ?? error.message : String(error);
    appendFileSync(file2, `${(/* @__PURE__ */ new Date()).toISOString()} ${where} ${text}
`);
  } catch {
  }
}

// src/core/git.ts
import { spawnSync } from "node:child_process";
import { existsSync as existsSync2, readFileSync as readFileSync2, statSync as statSync2 } from "node:fs";
import { dirname as dirname2, isAbsolute, join as join2, resolve } from "node:path";
function commonDir(gitFile, dir) {
  const match = /^gitdir:\s*(.+)$/m.exec(readFileSync2(gitFile, "utf8"));
  if (!match?.[1]) return null;
  const gitdir = resolve(dir, match[1].trim());
  const common = readText(join2(gitdir, "commondir"))?.trim();
  if (!common) return gitdir;
  return isAbsolute(common) ? common : resolve(gitdir, common);
}
function normalizeRemote(url) {
  return url.trim().replace(/^[a-z+]+:\/\//i, "").replace(/^[^@/]+@/, "").replace(":", "/").replace(/\/+$/, "").replace(/\.git$/i, "").toLowerCase();
}
function remoteOf(root) {
  const git = join2(root, ".git");
  const stat = statSync2(git, { throwIfNoEntry: false });
  if (!stat) return null;
  const dir = stat.isFile() ? commonDir(git, root) : git;
  const config = dir ? readText(join2(dir, "config")) : null;
  const section = /\[remote "origin"\]([^[]*)/.exec(config ?? "")?.[1];
  const url = /^\s*url\s*=\s*(.+)$/m.exec(section ?? "")?.[1];
  return url ? normalizeRemote(url) : null;
}
function firstCommit(root) {
  const res = spawnSync("git", ["-C", root, "rev-list", "--max-parents=0", "HEAD"], {
    encoding: "utf8",
    timeout: 3e3,
    windowsHide: true
  });
  return res.status === 0 ? (res.stdout.trim().split("\n").at(-1) ?? null) || null : null;
}

// src/core/registry.ts
var file = () => join3(home(), "projects.json");
var slug = (path) => path.replace(/[^A-Za-z0-9]/g, "-");
function loadProjects() {
  return readJson(file())?.projects ?? [];
}
function changeProjects(change) {
  return withLock("registry", () => {
    const projects = loadProjects();
    const result = change(projects);
    projects.sort((a, b) => a.id.localeCompare(b.id));
    writeAtomic(file(), `${JSON.stringify({ version: 1, projects }, null, 2)}
`);
    return result;
  });
}
var alive = (p) => p.path !== null && existsSync3(p.path);
function folders() {
  try {
    return readdirSync(home(), { withFileTypes: true }).filter((d) => d.isDirectory() && !d.name.startsWith(".")).map((d) => d.name);
  } catch {
    return [];
  }
}
var CODE = [
  ".git",
  "package.json",
  "Cargo.toml",
  "pyproject.toml",
  "go.mod",
  "build.gradle",
  "build.gradle.kts",
  "manifest.json"
];
var OWN = [...CODE, "AGENTS.md", "CLAUDE.md", "GEMINI.md"];
function describe(project) {
  if (!project.path || !existsSync3(join3(project.path, ".git"))) return project;
  return { ...project, remote: remoteOf(project.path), root: firstCommit(project.path) };
}
function pathForSlug(id) {
  const want = id.toLowerCase();
  const drive = /^([a-z])--/.exec(want)?.[1];
  if (!drive) return null;
  const walk = (dir) => {
    const own = slug(dir).toLowerCase();
    if (own === want) return dir;
    if (!want.startsWith(own.endsWith("-") ? own : `${own}-`)) return null;
    let names;
    try {
      names = readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);
    } catch {
      return null;
    }
    for (const name of names) {
      const hit = walk(join3(dir, name));
      if (hit) return hit;
    }
    return null;
  };
  return walk(`${drive.toUpperCase()}:\\`);
}

// src/core/scan.ts
function nameFromSlug(id) {
  const parts = id.split("-");
  for (let n = parts.length - 1; n > 0; n -= 1) {
    const parent = pathForSlug(parts.slice(0, n).join("-"));
    if (parent) return id.slice(slug(parent).length).replace(/^-+/, "").replace(/-/g, " ");
  }
  return id;
}
function scan() {
  const known = new Set(loadProjects().map((p) => p.id.toLowerCase()));
  const added2 = folders().filter((id) => !known.has(id.toLowerCase())).map((id) => {
    const path = pathForSlug(id);
    return path ? describe({ id, path }) : { id, path: null, name: nameFromSlug(id) };
  });
  if (added2.length) {
    changeProjects((all) => {
      const now = new Set(all.map((p) => p.id.toLowerCase()));
      all.push(...added2.filter((p) => !now.has(p.id.toLowerCase())));
    });
  }
  const lost2 = loadProjects().filter((p) => !alive(p) && p.status !== "archived");
  return { added: added2, lost: lost2 };
}
var shown = (p) => p.name ?? (p.path ? basename2(p.path) : p.id);

// src/cli.ts
var { added, lost } = scan();
console.log(added.length, lost.map(shown).join(", "));
