// The Assistant's tools for Stardust notes. Each request is signed with the shared login secret and says which
// person is asking; Stardust only ever answers with that person's own notes (its lib/assistant.ts).
import crypto from "node:crypto";
import { getSiteConfig } from "./db";
import { accessForApp, instanceId } from "./appAccess";
import { reachableUrl } from "./health";
import { getLinkedApps } from "./linkedApps";
import { isGoodSecret } from "./ssoCore";
import type { Tool } from "./aiTools";

/** Notes a chat has read count as private, like server files: see outboundAsks in aiAgent.ts. */
export const NOTE_READ_TOOLS = ["search_notes", "read_note"];

const app = () => getLinkedApps().find((a) => a.key === "stardust")!;
/** Whether shared login is on and Stardust isn't hidden, so the tools are worth offering. */
export const notesOn = () => isGoodSecret(getSiteConfig().sso_secret) && !app().hidden;

async function notes(userId: number, body: Record<string, unknown>) {
  const secret = getSiteConfig().sso_secret;
  if (!isGoodSecret(secret)) throw new Error("Shared login isn't set up, so the Assistant can't reach Stardust.");
  if (accessForApp(userId, "stardust").access === "off") throw new Error("This person's access to Stardust is turned off in Amethyst.");
  const raw = JSON.stringify({ ...body, ext: `${instanceId()}:${userId}`, id_: crypto.randomUUID() });
  const t = Date.now();
  const sig = crypto.createHmac("sha256", secret.trim()).update(`assistant:${t}:`).update(raw).digest("base64url");
  let r: Response;
  try {
    r = await fetch(`${reachableUrl(app().url).replace(/\/+$/, "")}/api/assistant`, {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(15000), headers: { "Content-Type": "application/json", "X-Amethyst": `${t}.${sig}` }, body: raw,
    });
  } catch { throw new Error("Couldn't reach Stardust. Check that it's running and that its address on the Hub is right."); }
  const j = await r.json().catch(() => null);
  if (!r.ok || !j) throw new Error(j?.message || `Stardust answered ${r.status}.`);
  return j;
}

const s = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const S = (description: string) => ({ type: "string", description });
const I = (description: string) => ({ type: "integer", description });
const TAGS = { type: "array", items: { type: "string" }, description: "Tags; replaces the ones it has" };
const PART = 5000;

export const NOTE_TOOLS: Record<string, Tool> = {
  search_notes: {
    kind: "read",
    description: "Find the user's own notes in Stardust, their notes app. Give words to look for, or leave query empty for the newest notes.",
    parameters: { type: "object", properties: { query: S("Words to look for"), folder: S("Only this folder") } },
    run: (a, userId) => notes(userId, { action: "search", query: s(a.query, 200), folder: s(a.folder, 60) }),
  },
  read_note: {
    kind: "read",
    description: "Read one of the user's notes in full. Get the id from search_notes.",
    parameters: { type: "object", properties: { id: I("Note id"), part: I("For a long note: 2 for the next part, and so on") }, required: ["id"] },
    run: async (a, userId) => {
      const n = await notes(userId, { action: "read", id: a.id });
      const parts = Math.max(1, Math.ceil(n.text.length / PART)), part = Math.min(parts, Math.max(1, Number(a.part) || 1));
      return { ...n, text: n.text.slice((part - 1) * PART, part * PART), ...(parts > 1 ? { part: `${part} of ${parts}` } : {}) };
    },
  },
  create_note: {
    kind: "change",
    description: "Make a new note in the user's Stardust. text is Markdown; math goes between $ signs.",
    parameters: { type: "object", properties: { title: S("Title"), text: S("The note, in Markdown"), folder: S("Folder name, made if it doesn't exist"), tags: TAGS }, required: ["title", "text"] },
    plan: (a) => {
      const title = s(a.title, 200), text = s(a.text, 50000);
      if (!title && !text) return "The note needs a title or some text.";
      const tags = Array.isArray(a.tags) ? a.tags.map(String).join(", ") : "";
      return { title: `Make a note: ${title || "Untitled"}`, details: [...(s(a.folder, 60) ? [`Folder: ${s(a.folder, 60)}`] : []), ...(tags ? [`Tags: ${tags}`] : [])], code: text || undefined };
    },
    run: (a, userId) => notes(userId, { action: "create", title: a.title, text: a.text, folder: a.folder, tags: a.tags }),
  },
  update_note: {
    kind: "change",
    description: "Change one of the user's notes: add text at the end (append), swap exact words (find, replace), or set its title, folder or tags. Read the note first.",
    parameters: {
      type: "object",
      properties: { id: I("Note id"), append: S("Markdown to add at the end"), find: S("Exact words now in the note"), replace: S("What to put in their place"), title: S("New title"), folder: S("Move to this folder"), tags: TAGS },
      required: ["id"],
    },
    plan: async (a, userId) => {
      const find = typeof a.find === "string" ? a.find.slice(0, 5000) : "", to = typeof a.replace === "string" ? a.replace.slice(0, 20000) : "";
      const append = s(a.append, 50000), title = s(a.title, 200), folder = s(a.folder, 60);
      if (!find && !append && !title && !folder && !Array.isArray(a.tags)) return "Nothing to change was given.";
      const n = await notes(userId, { action: "update", id: a.id, find, replace: to, check: true });
      const code = [...(find ? [`Replace:\n${find}`, `With:\n${to || "(nothing)"}`] : []), ...(append ? [`Add at the end:\n${append}`] : [])].join("\n\n");
      return {
        title: `Change the note "${n.title}"`,
        details: [...(title ? [`Title: ${n.title} → ${title}`] : []), ...(folder ? [`Move to folder: ${folder}`] : []), ...(Array.isArray(a.tags) ? [`Tags: ${a.tags.map(String).join(", ") || "(none)"}`] : [])],
        code: code || undefined,
        ...(find && !to.trim() ? { danger: "This removes text from the note." } : {}),
      };
    },
    run: (a, userId) => notes(userId, { action: "update", id: a.id, find: a.find, replace: a.replace, append: a.append, title: a.title, folder: a.folder, tags: a.tags }),
  },
};
