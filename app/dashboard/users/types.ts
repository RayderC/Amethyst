export type Account = { id: number; username: string; role: string; ext: string | null; name?: string; disabled?: boolean; hasPassword: boolean; selfMade?: boolean };
export type Other = Account & { app: string; gone: boolean };
export type AppInfo = { key: string; name: string; roles: string[]; state: "on" | "off" | "down" | "old"; message: string };
export type Person = { id: number; username: string; is_admin: number; created_at: string; accounts: Record<string, Account | undefined>; blocked: string[]; second: boolean };
export type Job = { id: number; app: string; label: string; error: string };
export type Overview = { apps: AppInfo[]; people: Person[]; others: Other[]; jobs: Job[] };
export type Outcome = { app: string; name: string; ok: boolean; waiting?: boolean; message: string };

/** Redline calls its plain role "member". */
export const roleName = (app: string, role: string) => (app === "redline" && role === "user" ? "Member" : role.charAt(0).toUpperCase() + role.slice(1));

export async function send<T = { message?: string }>(url: string, method: string, body?: unknown): Promise<T> {
  const r = await fetch(url, { method, ...(body === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.message || `That didn't work (${r.status})`);
  return j as T;
}

/** "Done in SkyBit and Redline. VoidBox isn't answering. …" */
export function outcomeText(apps: Outcome[] | undefined): string {
  const ok = [...new Set((apps ?? []).filter(a => a.ok && !a.waiting).map(a => a.name))];
  const rest = (apps ?? []).filter(a => !a.ok || a.waiting).map(a => (a.ok ? a.message : `${a.name}: ${a.message}`));
  return [ok.length ? `Done in ${ok.join(", ")} too.` : "", ...new Set(rest)].filter(Boolean).join(" ");
}

/** Keeps password managers from filling in the admin's own login. */
export const noFill = { autoComplete: "off", "data-bwignore": "true", "data-1p-ignore": "true", "data-lpignore": "true" } as const;
