// The server command line, file and browser tools. ai-host and ai-browser are helper containers
// (scripts/ai) reachable only from Amethyst.
import { dangerLabel, dangerReason, SECRET_PATH } from "./aiDanger";
import type { Tool } from "./aiTools";

const HOST_URL = (process.env.AI_HOST_URL || "").replace(/\/+$/, "");
const HOST_TOKEN = process.env.AI_HOST_TOKEN || "";
const BROWSER_URL = (process.env.AI_BROWSER_URL || "").replace(/\/+$/, "");
const BROWSER_TOKEN = process.env.AI_BROWSER_TOKEN || "";

const str = (v: unknown, max = 500) => (typeof v === "string" ? v.slice(0, max) : "");
const obj = (properties: Record<string, unknown>, required: string[] = []) => ({ type: "object" as const, properties, required });
const S = (description: string) => ({ type: "string", description });
const I = (description: string) => ({ type: "integer", description });
/** A value as one single-quoted shell word. */
const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

async function post(base: string, token: string, path: string, body: object, ms: number, what: string) {
  if (!base || !token) throw new Error(`${what} isn't set up on this server.`);
  const r = await fetch(`${base}${path}`, {
    method: "POST", headers: { "X-Token": token, "Content-Type": "application/json" },
    body: JSON.stringify(body), signal: AbortSignal.timeout(ms),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `${what} answered ${r.status}`);
  return j;
}
const host = (command: string, timeout = 120, stdin = ""): Promise<{ code: number; output: string }> =>
  post(HOST_URL, HOST_TOKEN, "/run", { command, timeout, stdin }, (timeout + 20) * 1000, "The server command line");
const browser = (path: string, body: object = {}) => post(BROWSER_URL, BROWSER_TOKEN, path, body, 90000, "The browser");

async function hostOk(command: string, stdin = "") {
  const r = await host(command, 60, stdin);
  if (r.code !== 0) throw new Error(r.output.trim().slice(0, 500) || `Failed with code ${r.code}`);
  return r.output;
}

function filePath(v: unknown): string {
  const p = str(v, 1000).trim();
  if (!p.startsWith("/") || /[\0\n]/.test(p)) throw new Error("Give the full path, starting with /.");
  return p;
}
/** Keeps a copy before a file is changed, so nothing is lost. */
const backup = (p: string) => `if [ -f ${q(p)} ]; then cp -a -- ${q(p)} ${q(`${p}.ai-bak-`)}"$(date +%Y%m%d-%H%M%S)"; fi`;

async function writeFile(p: string, content: string) {
  await hostOk(`${backup(p)} && cat > ${q(p)}`, content);
}

type Element = { n: number; kind: string; label: string; url: string };
const element = (n: unknown): Promise<Element> => browser("/element", { n: Number(n) });

export const HOST_TOOLS: Record<string, Tool> = {
  run_command: {
    kind: "change",
    description: "Run a bash command on the home server as root. Use it for anything the other tools don't cover: looking around, Docker, git, editing services. The owner approves each command. It can't answer prompts, so pass flags like -y.",
    parameters: obj({ command: S("The command"), reason: S("What it does and why, in a few words"), timeout: I("Seconds, default 120, max 900") }, ["command", "reason"]),
    plan: (a) => {
      const command = str(a.command, 8000);
      if (!command.trim()) return "Empty command.";
      return { title: str(a.reason, 200) || "Run a command on the server", code: command, danger: dangerReason(command) || undefined };
    },
    run: (a) => host(str(a.command, 8000), Number(a.timeout) || 120),
  },
  read_file: {
    kind: "change",
    free: (a) => !SECRET_PATH.test(str(a.path, 1000)),
    description: "Read a text file, or list a folder, on the home server.",
    parameters: obj({ path: S("Full path"), from_line: I("First line to show (default 1)") }, ["path"]),
    plan: (a) => ({ title: `Read ${filePath(a.path)}`, details: ["This file looks like it holds passwords or keys."] }),
    run: async (a) => {
      const p = filePath(a.path);
      const from = Math.max(1, Number(a.from_line) || 1);
      // readlink first, so a link can't quietly point the read at a secret file.
      const real = (await hostOk(`readlink -f -- ${q(p)}`)).trim();
      if (SECRET_PATH.test(real) && !SECRET_PATH.test(p)) throw new Error(`That is a link to ${real}; ask for that path.`);
      return hostOk(`if [ -d ${q(p)} ]; then ls -la -- ${q(p)}; else tail -n +${from} -- ${q(p)} | head -c 5500; fi`);
    },
  },
  write_file: {
    kind: "change",
    description: "Create a file on the home server, or replace everything in it. A copy of the old file is kept.",
    parameters: obj({ path: S("Full path"), content: S("The whole new content") }, ["path", "content"]),
    plan: async (a) => {
      const p = filePath(a.path);
      const content = str(a.content, 200000);
      const exists = (await host(`test -e ${q(p)}`, 20)).code === 0;
      return {
        title: `${exists ? "Replace" : "Create"} ${p}`,
        code: content.length > 3000 ? `${content.slice(0, 3000)}\n…(${content.length - 3000} more characters)` : content,
        danger: exists ? "This replaces everything in an existing file. A backup copy is kept." : undefined,
      };
    },
    run: async (a) => { await writeFile(filePath(a.path), str(a.content, 200000)); return { written: true }; },
  },
  edit_file: {
    kind: "change",
    description: "Change one passage in a file on the home server. old_text must appear exactly once. A copy of the old file is kept.",
    parameters: obj({ path: S("Full path"), old_text: S("Exact text to replace"), new_text: S("What goes there instead") }, ["path", "old_text", "new_text"]),
    plan: async (a) => {
      const p = filePath(a.path);
      const old = str(a.old_text, 50000), next = str(a.new_text, 50000);
      const text = await hostOk(`test "$(stat -c %s -- ${q(p)})" -le 30000 && cat -- ${q(p)}`);
      if (!old || text.split(old).length !== 2) return "old_text must appear exactly once in the file. Read it again.";
      return {
        title: `Edit ${p}`,
        code: `--- remove\n${old.slice(0, 1500)}\n+++ add\n${next.slice(0, 1500)}`,
        danger: next.length < old.length / 2 ? "This removes text from the file. A backup copy is kept." : undefined,
      };
    },
    run: async (a) => {
      const p = filePath(a.path);
      const text = await hostOk(`cat -- ${q(p)}`);
      await writeFile(p, text.replace(str(a.old_text, 50000), () => str(a.new_text, 50000)));
      return { edited: true };
    },
  },

  browser_open: {
    kind: "read",
    outbound: true,
    description: "Open a website in a real browser. Returns its text and numbered links, buttons and fields.",
    parameters: obj({ url: S("The page's address") }, ["url"]),
    run: (a) => browser("/open", { url: str(a.url, 2000) }),
  },
  browser_view: {
    kind: "read",
    description: "Look at the browser's current page again. offset reads further down the text.",
    parameters: obj({ offset: I("Character to start from") }),
    run: (a) => browser("/view", { offset: Number(a.offset) || 0 }),
  },
  browser_back: { kind: "read", description: "Go back one page in the browser.", parameters: obj({}), run: () => browser("/back") },
  browser_click: {
    kind: "change",
    free: async (a, outboundAsks) => !outboundAsks && (await element(a.n)).kind === "link" && !dangerLabel((await element(a.n)).label),
    description: "Click a numbered element on the browser's page. Clicking a button needs the owner's approval.",
    parameters: obj({ n: I("Element number") }, ["n"]),
    plan: async (a) => {
      const e = await element(a.n);
      return { title: `Click "${e.label || e.kind}"`, details: [`On ${e.url}`], danger: dangerLabel(e.label) ? "This button looks like it deletes or cancels something." : undefined };
    },
    run: (a) => browser("/click", { n: Number(a.n) }),
  },
  browser_type: {
    kind: "change",
    description: "Type into a numbered field on the browser's page (or pick a dropdown option). submit presses Enter.",
    parameters: obj({ n: I("Element number"), text: S("What to type"), submit: { type: "boolean" } }, ["n", "text"]),
    plan: async (a) => {
      const e = await element(a.n);
      return { title: `Type into "${e.label || e.kind}"${a.submit ? " and submit" : ""}`, details: [`On ${e.url}`], code: str(a.text, 2000) };
    },
    run: (a) => browser("/type", { n: Number(a.n), text: str(a.text, 2000), submit: !!a.submit }),
  },
};
