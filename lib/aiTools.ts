// Assistant v2 tools. Read-only tools run straight away; every tool that changes something waits for the
// person to press Allow, and ask_user waits for an answer.
import dns from "node:dns/promises";
import net from "node:net";
import db, { setSiteConfigKey } from "./db";
import { healthSummary } from "./health";
import { readableSiteConfig } from "./siteMode";
import { httpUrl, linkOrEmpty } from "./url";
import { SERVER_CHANGE_TOOLS, serverCommandsOn } from "./ai";
import { HOST_TOOLS } from "./aiHost";
import { NOTE_TOOLS, notesOn } from "./aiNotes";
import { cleanProject, uniqueSlug, type Project } from "../pages/api/projects/index";

const DOCKER_URL = (process.env.AI_DOCKER_URL || "").replace(/\/+$/, "");
const DOCKER_TOKEN = process.env.AI_DOCKER_TOKEN || "";
const SEARXNG_URL = (process.env.SEARXNG_URL || "").replace(/\/+$/, "");

/** Longest tool result the model is given (characters). */
export const MAX_RESULT = 6000;

export type ToolKind = "read" | "change" | "ask";
type Args = Record<string, unknown>;
export type Tool = {
  kind: ToolKind;
  /** A "change" tool may run without a card when this says so. */
  free?: (a: Args, outboundAsks: boolean) => Promise<boolean> | boolean;
  /** Sends something out to the web: needs a yes once the chat has seen server files. */
  outbound?: boolean;
  description: string;
  parameters: { type: "object"; properties: Record<string, unknown>; required?: string[] };
  /** For "change" tools: what the approval card says, or an error string if the call can't work. */
  plan?: (a: Args, userId: number) => Promise<Plan | string> | Plan | string;
  /** userId: whose chat this is. */
  run?: (a: Args, userId: number) => Promise<unknown> | unknown;
};
/** code is shown in full on the card; danger asks for a second yes. */
export type Plan = { title: string; details?: string[]; code?: string; danger?: string };

const str = (v: unknown, max = 500) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const num = (v: unknown) => (Number.isInteger(Number(v)) ? Number(v) : NaN);

// ---------- Docker helper ----------

const RESTART_GROUPS: Record<string, string[]> = {
  vpn: ["vpn", "sonarr", "radarr", "prowlarr", "qbittorrent", "flaresolverr"],
  immich: ["immich_server", "immich_machine_learning"],
};
const RESTARTABLE = [
  "vpn", "sonarr", "radarr", "prowlarr", "qbittorrent", "flaresolverr", "jellyfin", "immich", "immich_server", "immich_machine_learning",
  "skybit", "comicorbit", "astrofit", "nitrolog", "lunarpage", "redline", "voidbox", "ollama",
];

async function dockerApi(path: string, method = "GET", timeout = 20000) {
  if (!DOCKER_URL || !DOCKER_TOKEN) throw new Error("Container tools aren't set up (AI_DOCKER_URL / AI_DOCKER_TOKEN).");
  const r = await fetch(`${DOCKER_URL}${path}`, { method, headers: { "X-Token": DOCKER_TOKEN }, signal: AbortSignal.timeout(timeout) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `Container helper answered ${r.status}`);
  return j;
}

// ---------- Web ----------

function privateIp(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split(".").map(Number);
    return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
  }
  const v = ip.toLowerCase();
  if (v.startsWith("::ffff:")) return privateIp(v.slice(7));
  return v === "::1" || v === "::" || v.startsWith("fc") || v.startsWith("fd") || v.startsWith("fe80");
}

/** Only public addresses: a web page must never steer the Assistant into the home network. */
async function assertPublic(url: URL) {
  const host = url.hostname.replace(/^\[|\]$/g, "");
  const ips = net.isIP(host) ? [host] : (await dns.lookup(host, { all: true })).map((x) => x.address);
  if (!ips.length || ips.some(privateIp)) throw new Error("That address is on a private network; the Assistant only reads public web pages.");
}

function htmlToText(html: string): { title: string; text: string } {
  const title = (html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? "").trim();
  const text = html
    .replace(/<(script|style|noscript|svg|nav|footer|header|form)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<br\s*\/?>|<\/(p|div|li|h[1-6]|tr|section|article)>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/[ \t]+/g, " ").replace(/ *\n */g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  return { title, text };
}

async function readPage(raw: string) {
  let url: string | null = httpUrl(raw);
  if (!url) throw new Error("That isn't an http or https address.");
  for (let hop = 0; hop < 4; hop++) {
    const u: URL = new URL(url);
    await assertPublic(u);
    const r: Response = await fetch(u, { redirect: "manual", signal: AbortSignal.timeout(15000), headers: { "User-Agent": "Mozilla/5.0 (compatible; AmethystAssistant)", Accept: "text/html,text/plain;q=0.9,*/*;q=0.5" } });
    if (r.status >= 300 && r.status < 400 && r.headers.get("location")) { url = new URL(r.headers.get("location")!, u).toString(); continue; }
    if (!r.ok) throw new Error(`The page answered ${r.status}.`);
    const type = r.headers.get("content-type") ?? "";
    if (!/text\/|html|json|xml/.test(type)) throw new Error(`That page is ${type || "not text"}, which the Assistant can't read.`);
    const body = (await r.text()).slice(0, 2_000_000);
    const { title, text } = /html/.test(type) ? htmlToText(body) : { title: "", text: body };
    return { url, title, text: text.slice(0, MAX_RESULT - 300) };
  }
  throw new Error("Too many redirects.");
}

// ---------- Amethyst data ----------

const SITE_FIELDS = ["name", "badge_title", "hero_line1", "hero_line2", "bio", "skills", "email", "github", "site_mode"] as const;
const PROJECT_FIELDS = ["title", "description", "content", "tech_stack", "github_url", "live_url", "image_url", "youtube_url", "featured"] as const;
const LINK_FIELDS = ["name", "url", "description", "category"] as const;

const getProject = (id: number) => db.prepare("SELECT * FROM projects WHERE id = ?").get(id) as Project | undefined;
type Link = { id: number; name: string; url: string; description: string; category: string };
const getLink = (id: number) => db.prepare("SELECT id, name, url, description, category FROM service_links WHERE id = ?").get(id) as Link | undefined;

const short = (v: unknown) => {
  const s = typeof v === "string" ? v : JSON.stringify(v);
  return s.length > 120 ? s.slice(0, 117) + "…" : s || "(empty)";
};
/** "field: old → new" lines for the fields that change. */
function diff(before: Record<string, unknown>, changes: Record<string, unknown>): string[] {
  return Object.entries(changes)
    .filter(([k, v]) => JSON.stringify(before[k] ?? "") !== JSON.stringify(v))
    .map(([k, v]) => `${k}: ${short(before[k] ?? "")} → ${short(v)}`);
}
function pick(a: Args, keys: readonly string[]) {
  const out: Record<string, unknown> = {};
  for (const k of keys) if (a[k] !== undefined) out[k] = a[k];
  return out;
}
/** A project as the dashboard form would send it, with tech_stack/gallery as arrays. */
function projectForm(p: Project) {
  return { ...p, tech_stack: JSON.parse(p.tech_stack || "[]"), gallery: JSON.parse(p.gallery || "[]"), featured: !!p.featured };
}

function cleanSite(changes: Record<string, unknown>): Record<string, string> | string {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(changes)) {
    if (k === "site_mode") { if (v !== "public" && v !== "private") return "site_mode must be public or private"; out[k] = v; continue; }
    if (k === "skills") { if (!Array.isArray(v)) return "skills must be a list"; out[k] = JSON.stringify(v.filter((s) => typeof s === "string").slice(0, 100)); continue; }
    if (k === "github") { const g = linkOrEmpty(v); if (g === null) return "github must be an http or https address"; out[k] = g; continue; }
    if (k === "email" && v && !/^[^\s@<>"']+@[^\s@<>"']+\.[^\s@<>"']+$/.test(String(v))) return "That email address doesn't look right";
    out[k] = String(v ?? "").slice(0, k === "bio" ? 5000 : 200);
  }
  return Object.keys(out).length ? out : "Nothing to change.";
}

// ---------- The tools ----------

const obj = (properties: Record<string, unknown>, required: string[] = []) => ({ type: "object" as const, properties, required });
const S = (description: string) => ({ type: "string", description });
const I = (description: string) => ({ type: "integer", description });

export const TOOLS: Record<string, Tool> = {
  server_status: {
    kind: "read",
    description: "Home server status: every Docker container's state, Amethyst's app up/down checks and disk health.",
    parameters: obj({}),
    run: async () => {
      const out: Record<string, unknown> = {};
      try { out.containers = (await dockerApi("/containers")).containers.map((c: { name: string; state: string; status: string }) => `${c.name}: ${c.state} (${c.status})`); }
      catch (e) { out.containers = `unavailable: ${(e as Error).message}`; }
      const h = healthSummary();
      out.apps = h.services.map((s) => `${s.id}: ${s.status} since ${s.since}`);
      out.disks = h.disks.map((d) => `${d.device} ${d.model} ${d.bytes ? `${Math.round(d.bytes / 1e12 * 10) / 10} TB` : ""}: ${d.level}${d.asleep ? " (asleep)" : ""}${d.temperature != null ? `, ${d.temperature}°C` : ""}${d.notes.length ? ` — ${d.notes.join("; ")}` : ""}`);
      if (h.diskStale) out.disks_note = "Disk data is stale (the hourly check hasn't run lately).";
      out.recent_events = (h.events as { at: string; target: string; status: string; detail: string }[]).slice(0, 8).map((e) => `${e.at} ${e.target} ${e.status} ${e.detail ?? ""}`.trim());
      return out;
    },
  },
  container_logs: {
    kind: "read",
    description: "The last lines of a container's log, to find out why something is failing.",
    parameters: obj({ name: S("Container name, e.g. sonarr, jellyfin, immich_server, vpn"), lines: I("How many lines, 10-200 (default 60)") }, ["name"]),
    run: async (a) => {
      const name = str(a.name, 60).toLowerCase();
      const lines = Math.max(10, Math.min(200, Number(a.lines) || 60));
      const j = await dockerApi(`/logs/${encodeURIComponent(name)}?lines=${lines}`);
      return j.logs.slice(-MAX_RESULT + 200);
    },
  },
  web_search: {
    kind: "read",
    outbound: true,
    description: "Search the web. Returns titles, links and snippets. Use read_webpage to read a result in full.",
    parameters: obj({ query: S("What to search for") }, ["query"]),
    run: async (a) => {
      const q = str(a.query, 300);
      if (!q) throw new Error("Empty search.");
      if (!SEARXNG_URL) throw new Error("Web search isn't set up (SEARXNG_URL).");
      const r = await fetch(`${SEARXNG_URL}/search?format=json&q=${encodeURIComponent(q)}`, { signal: AbortSignal.timeout(20000) });
      if (!r.ok) throw new Error(`Search answered ${r.status}`);
      const j = (await r.json()) as { results?: { title: string; url: string; content?: string; publishedDate?: string }[] };
      return (j.results ?? []).slice(0, 8).map((x) => ({ title: x.title, url: x.url, snippet: (x.content ?? "").slice(0, 300), date: x.publishedDate ?? undefined }));
    },
  },
  read_webpage: {
    kind: "read",
    outbound: true,
    description: "Read a public web page's text.",
    parameters: obj({ url: S("The page's address") }, ["url"]),
    run: (a) => readPage(str(a.url, 2000)),
  },
  list_projects: {
    kind: "read",
    description: "Amethyst's portfolio projects: id, title, featured, short description.",
    parameters: obj({}),
    run: () => (db.prepare("SELECT id, title, slug, featured, substr(description, 1, 160) AS description FROM projects ORDER BY created_at DESC").all()),
  },
  get_project: {
    kind: "read",
    description: "One Amethyst project with all its fields.",
    parameters: obj({ id: I("Project id from list_projects") }, ["id"]),
    run: (a) => { const p = getProject(num(a.id)); if (!p) throw new Error("No project with that id."); return { ...projectForm(p), content: p.content.slice(0, 4000) }; },
  },
  list_hub_links: {
    kind: "read",
    description: "The Hub's links: id, name, url, description, category.",
    parameters: obj({}),
    run: () => db.prepare("SELECT id, name, url, description, category FROM service_links ORDER BY sort_order, created_at").all(),
  },
  get_site_settings: {
    kind: "read",
    description: "The site's settings: name, home page text, skills, email, GitHub link, and whether the site is public or private.",
    parameters: obj({}),
    run: () => readableSiteConfig(true),
  },

  restart_container: {
    kind: "change",
    description: "Restart a container. 'vpn' also restarts the apps that use it; 'immich' restarts immich_server and immich_machine_learning.",
    parameters: obj({ name: { type: "string", enum: RESTARTABLE, description: "Which container" }, reason: S("Why, in a few words") }, ["name", "reason"]),
    plan: (a) => {
      const name = str(a.name, 60).toLowerCase();
      if (!RESTARTABLE.includes(name)) return `${name || "That"} isn't on the restart list. Allowed: ${RESTARTABLE.join(", ")}.`;
      const group = RESTART_GROUPS[name];
      return {
        title: group ? `Restart ${group[0]}, then ${group.slice(1).join(", ")}` : `Restart ${name}`,
        details: [str(a.reason, 300) && `Why: ${str(a.reason, 300)}`, name === "vpn" ? "Downloads pause for about a minute." : ""].filter(Boolean),
      };
    },
    run: async (a) => dockerApi(`/restart/${encodeURIComponent(str(a.name, 60).toLowerCase())}`, "POST", 240000),
  },
  create_project: {
    kind: "change",
    description: "Add a portfolio project to Amethyst.",
    parameters: obj({
      title: S("Title"), description: S("One or two sentence summary"), content: S("Full write-up in Markdown"),
      tech_stack: { type: "array", items: { type: "string" }, description: "Technologies used" },
      github_url: S("GitHub link"), live_url: S("Live site link"), featured: { type: "boolean", description: "Show it as featured" },
    }, ["title"]),
    plan: (a) => {
      const p = cleanProject({ ...a, tech_stack: Array.isArray(a.tech_stack) ? a.tech_stack : [] });
      if (typeof p === "string") return p;
      return { title: `Create project "${p.title}"`, details: diff({}, pick({ ...a }, PROJECT_FIELDS)) };
    },
    run: (a) => {
      const p = cleanProject({ ...a, tech_stack: Array.isArray(a.tech_stack) ? a.tech_stack : [] });
      if (typeof p === "string") throw new Error(p);
      const info = db.prepare(`INSERT INTO projects (title, slug, description, content, tech_stack, github_url, live_url, image_url, gallery, youtube_url, featured)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(p.title, uniqueSlug(p.title), p.description, p.content, p.tech_stack, p.github_url, p.live_url, p.image_url, p.gallery, p.youtube_url, p.featured);
      return { created: true, id: Number(info.lastInsertRowid) };
    },
  },
  update_project: {
    kind: "change",
    description: "Change fields of an existing project. Only the fields you give change.",
    parameters: obj({
      id: I("Project id"), title: S("New title"), description: S("New summary"), content: S("New Markdown write-up"),
      tech_stack: { type: "array", items: { type: "string" } }, github_url: S("GitHub link"), live_url: S("Live link"),
      youtube_url: S("YouTube link"), featured: { type: "boolean" },
    }, ["id"]),
    plan: (a) => {
      const cur = getProject(num(a.id));
      if (!cur) return "No project with that id.";
      const changes = pick(a, PROJECT_FIELDS);
      const before = projectForm(cur);
      const p = cleanProject({ ...before, ...changes });
      if (typeof p === "string") return p;
      const lines = diff(before, changes);
      if (!lines.length) return "Those values are already set; nothing would change.";
      return { title: `Edit project "${cur.title}"`, details: lines };
    },
    run: (a) => {
      const cur = getProject(num(a.id));
      if (!cur) throw new Error("No project with that id.");
      const p = cleanProject({ ...projectForm(cur), ...pick(a, PROJECT_FIELDS) });
      if (typeof p === "string") throw new Error(p);
      db.prepare(`UPDATE projects SET title = ?, description = ?, content = ?, tech_stack = ?, github_url = ?, live_url = ?, image_url = ?, gallery = ?,
        youtube_url = ?, featured = ?, updated_at = datetime('now') WHERE id = ?`)
        .run(p.title, p.description, p.content, p.tech_stack, p.github_url, p.live_url, p.image_url, p.gallery, p.youtube_url, p.featured, cur.id);
      return { updated: true };
    },
  },
  delete_project: {
    kind: "change",
    description: "Delete a project. This can't be undone.",
    parameters: obj({ id: I("Project id") }, ["id"]),
    plan: (a) => { const p = getProject(num(a.id)); return p ? { title: `Delete project "${p.title}"`, details: ["This can't be undone."], danger: "This deletes a project." } : "No project with that id."; },
    run: (a) => { db.prepare("DELETE FROM projects WHERE id = ?").run(num(a.id)); return { deleted: true }; },
  },
  add_hub_link: {
    kind: "change",
    description: "Add a link to the Hub.",
    parameters: obj({ name: S("Name"), url: S("Address"), description: S("Short description"), category: S("Category, e.g. Media") }, ["name", "url"]),
    plan: (a) => {
      const url = httpUrl(a.url);
      if (!str(a.name) || !url) return "A Hub link needs a name and an http(s) address.";
      return { title: `Add Hub link "${str(a.name, 200)}"`, details: [`url: ${url}`, str(a.category) && `category: ${str(a.category, 100)}`, str(a.description) && `description: ${short(str(a.description))}`].filter(Boolean) as string[] };
    },
    run: (a) => {
      const info = db.prepare("INSERT INTO service_links (name, url, description, category, icon_url, sort_order) VALUES (?, ?, ?, ?, '', 0)")
        .run(str(a.name, 200), httpUrl(a.url), str(a.description, 2000), str(a.category, 100) || "General");
      return { added: true, id: Number(info.lastInsertRowid) };
    },
  },
  update_hub_link: {
    kind: "change",
    description: "Change a Hub link. Only the fields you give change.",
    parameters: obj({ id: I("Link id"), name: S("Name"), url: S("Address"), description: S("Description"), category: S("Category") }, ["id"]),
    plan: (a) => {
      const cur = getLink(num(a.id));
      if (!cur) return "No Hub link with that id.";
      const changes = pick(a, LINK_FIELDS);
      if (changes.url !== undefined && !httpUrl(changes.url)) return "That isn't an http or https address.";
      const lines = diff(cur, changes);
      return lines.length ? { title: `Edit Hub link "${cur.name}"`, details: lines } : "Nothing would change.";
    },
    run: (a) => {
      const cur = getLink(num(a.id));
      if (!cur) throw new Error("No Hub link with that id.");
      const n = { ...cur, ...pick(a, LINK_FIELDS) } as Link;
      db.prepare("UPDATE service_links SET name = ?, url = ?, description = ?, category = ? WHERE id = ?")
        .run(str(n.name, 200), httpUrl(n.url), str(n.description, 2000), str(n.category, 100) || "General", cur.id);
      return { updated: true };
    },
  },
  delete_hub_link: {
    kind: "change",
    description: "Remove a link from the Hub.",
    parameters: obj({ id: I("Link id") }, ["id"]),
    plan: (a) => { const l = getLink(num(a.id)); return l ? { title: `Remove Hub link "${l.name}"`, details: [`url: ${l.url}`], danger: "This deletes a Hub link." } : "No Hub link with that id."; },
    run: (a) => { db.prepare("DELETE FROM service_links WHERE id = ?").run(num(a.id)); return { deleted: true }; },
  },
  update_site_settings: {
    kind: "change",
    description: "Change site settings. Only the fields you give change. site_mode is public or private.",
    parameters: obj({
      name: S("Site name"), badge_title: S("Badge"), hero_line1: S("Home headline line 1"), hero_line2: S("Line 2"), bio: S("Bio"),
      skills: { type: "array", items: { type: "string" } }, email: S("Contact email"), github: S("GitHub link"),
      site_mode: { type: "string", enum: ["public", "private"] },
    }),
    plan: (a) => {
      const changes = pick(a, SITE_FIELDS);
      const clean = cleanSite(changes);
      if (typeof clean === "string") return clean;
      const before = readableSiteConfig(true);
      const lines = Object.entries(clean).filter(([k, v]) => (before[k] ?? "") !== v).map(([k, v]) => `${k}: ${short(before[k] ?? "")} → ${short(v)}`);
      if (!lines.length) return "Those values are already set; nothing would change.";
      return { title: "Change site settings", details: lines };
    },
    run: (a) => {
      const clean = cleanSite(pick(a, SITE_FIELDS));
      if (typeof clean === "string") throw new Error(clean);
      for (const [k, v] of Object.entries(clean)) setSiteConfigKey(k, v);
      return { updated: Object.keys(clean) };
    },
  },

  ...HOST_TOOLS,
  ...NOTE_TOOLS,

  ask_user: {
    kind: "ask",
    description: "The ONLY way to ask the user something. Use it whenever you need a detail or a decision from them (for example: what the new name should be, which container, which project) instead of writing the question in your reply. Shows a card with 2-4 option buttons; they can also type their own answer.",
    parameters: obj({ question: S("The question"), options: { type: "array", items: { type: "string" }, description: "2-4 short answers to pick from" } }, ["question"]),
  },
};

export function toolDefs() {
  // ask_user goes first: small models pick the first fitting tool more readily.
  const on = serverCommandsOn(), notes = notesOn();
  const entries = Object.entries(TOOLS).filter(([name]) => (on || !SERVER_CHANGE_TOOLS.includes(name)) && (notes || !(name in NOTE_TOOLS))).sort(([a], [b]) => (a === "ask_user" ? -1 : b === "ask_user" ? 1 : 0));
  return entries.map(([name, t]) => ({ type: "function", function: { name, description: t.description, parameters: t.parameters } }));
}

/** Text the model gets back for a tool result. */
export function resultText(v: unknown): string {
  const s = typeof v === "string" ? v : JSON.stringify(v, null, 1);
  return s.length > MAX_RESULT ? s.slice(0, MAX_RESULT) + "\n…(cut)" : s;
}

/** One line for the page about what a tool call did. */
export function describeCall(name: string, a: Args): string {
  switch (name) {
    case "server_status": return "Checked server status";
    case "container_logs": return `Read ${str(a.name, 60)} logs`;
    case "web_search": return `Searched the web: "${str(a.query, 120)}"`;
    case "read_webpage": return `Read ${str(a.url, 120)}`;
    case "list_projects": return "Listed projects";
    case "get_project": return `Read project #${a.id}`;
    case "list_hub_links": return "Listed Hub links";
    case "get_site_settings": return "Read site settings";
    case "read_file": return `Read ${str(a.path, 120)}`;
    case "browser_open": return `Opened ${str(a.url, 120)}`;
    case "browser_view": return "Looked at the page";
    case "search_notes": return str(a.query, 120) ? `Searched your notes: "${str(a.query, 120)}"` : "Looked through your notes";
    case "read_note": return `Read note #${num(a.id)}`;
    case "browser_back": return "Went back a page";
    case "browser_click": return "Followed a link";
    default: return name.replace(/_/g, " ");
  }
}
