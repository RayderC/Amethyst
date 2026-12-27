// Assistant: talks to the Ollama container for local AI chat.
import db, { getSiteConfig, setSiteConfigKey } from "./db";

export const OLLAMA_URL = (process.env.OLLAMA_URL || "http://ollama:11434").replace(/\/+$/, "");
export const DEFAULT_MODEL = "qwen3:14b";

/** Room the model gets for the chat (tokens). 16k fits Qwen3 14B in ~12 GB of RAM on the server. */
export const NUM_CTX = 16384;
/** Largest file text accepted with one message. */
export const MAX_ATTACHMENT_CHARS = 40000;
export const MAX_MESSAGE_CHARS = 20000;

/** Ollama model names look like "qwen3:14b", "library/llama3.2:3b" or "hf.co/user/repo:Q4_K_M". */
export const MODEL_NAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9._\-/]{0,150}(:[a-zA-Z0-9._\-]{1,80})?$/;

export function currentModel(): string {
  return getSiteConfig().ai_model || DEFAULT_MODEL;
}

export function setCurrentModel(name: string) {
  setSiteConfigKey("ai_model", name);
}

export type OllamaModel = { name: string; size: number; modified_at: string; details?: { parameter_size?: string; quantization_level?: string; family?: string } };

export async function listModels(): Promise<OllamaModel[]> {
  const r = await fetch(`${OLLAMA_URL}/api/tags`, { signal: AbortSignal.timeout(5000) });
  if (!r.ok) throw new Error(`Ollama answered ${r.status}`);
  const j = (await r.json()) as { models?: OllamaModel[] };
  return (j.models ?? []).sort((a, b) => a.name.localeCompare(b.name));
}

export async function deleteModel(name: string) {
  const r = await fetch(`${OLLAMA_URL}/api/delete`, {
    method: "DELETE",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ model: name }),
  });
  if (!r.ok) throw new Error((await r.text()) || `Ollama answered ${r.status}`);
}

/** The owner's switch for commands and file changes on the server. Only the Assistant page's switch sets it. */
export const serverCommandsOn = () => getSiteConfig().ai_server_commands !== "off";
export const setServerCommands = (on: boolean) => setSiteConfigKey("ai_server_commands", on ? "on" : "off");
/** The tools the switch turns off. */
export const SERVER_CHANGE_TOOLS = ["run_command", "write_file", "edit_file"];
export const SERVER_OFF_MESSAGE = "Server commands are switched off. Only the owner can turn them back on, with the switch under the message box. Don't try another way.";

export function titleFrom(text: string): string {
  const t = text.replace(/<file[\s\S]*?<\/file>/g, "").replace(/\s+/g, " ").trim();
  if (!t) return "New chat";
  return t.length > 60 ? t.slice(0, 57).trimEnd() + "…" : t;
}

export type ChatRow = { id: number; title: string; model: string; created_at: string; updated_at: string };

export function getChat(id: number, userId: number): ChatRow | undefined {
  return db.prepare("SELECT id, title, model, created_at, updated_at FROM ai_chats WHERE id = ? AND user_id = ?").get(id, userId) as ChatRow | undefined;
}

export function deleteChat(id: number) {
  db.prepare("DELETE FROM ai_messages WHERE chat_id = ?").run(id);
  db.prepare("DELETE FROM ai_chats WHERE id = ?").run(id);
}
