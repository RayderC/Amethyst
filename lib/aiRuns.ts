// Replies in progress. A run belongs to the server, not to the page that asked for it, so it carries on when
// the phone sleeps or the connection drops, and the page picks it up again when it comes back.

type Run = { abort: AbortController; text: string; thinking: string; finished: Promise<void>; finish: () => void };
type Store = { runs: Map<number, Run>; errors: Map<number, string> };

// On globalThis so every API route sees the same runs.
const g = globalThis as unknown as { aiRuns?: Store };
const store = (g.aiRuns ??= { runs: new Map(), errors: new Map() });

export const isRunning = (chatId: number) => store.runs.has(chatId);

export function startRun(chatId: number) {
  let done = () => {};
  const finished = new Promise<void>((resolve) => { done = resolve; });
  const run: Run = { abort: new AbortController(), text: "", thinking: "", finished, finish: () => { store.runs.delete(chatId); done(); } };
  store.runs.set(chatId, run);
  store.errors.delete(chatId);
  return run;
}

/** Keeps the part of the reply that isn't saved to the database yet. */
export function track(run: Run, ev: { type?: string; t?: string }) {
  if (ev.type === "text") run.text += ev.t ?? "";
  else if (ev.type === "think") run.thinking += ev.t ?? "";
  else if (ev.type === "assistant_start" || ev.type === "assistant_saved") run.text = run.thinking = "";
}

export function failRun(chatId: number, message: string) {
  store.errors.set(chatId, message);
}

export function runState(chatId: number) {
  const run = store.runs.get(chatId);
  return { running: !!run, partial: run ? { content: run.text, thinking: run.thinking } : null, error: store.errors.get(chatId) ?? "" };
}

/** Stops a reply and resolves once what was written has been saved. */
export async function stopRun(chatId: number) {
  const run = store.runs.get(chatId);
  if (!run) return;
  run.abort.abort();
  await run.finished;
}
