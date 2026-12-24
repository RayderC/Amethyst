"use client";

import { useCallback, useEffect, useState } from "react";

type Model = { name: string; size: number; modified_at: string; details?: { parameter_size?: string; quantization_level?: string } };

/** Models that run well on the server's CPU with 32 GB of RAM. */
const SUGGESTED = [
  { name: "qwen3:14b", note: "Best all-round on this server (9 GB)" },
  { name: "qwen3:8b", note: "About twice as fast, a bit less smart (5 GB)" },
  { name: "qwen2.5-coder:14b", note: "Coding specialist (9 GB)" },
  { name: "gemma3:12b", note: "Good writer, reads long text well (8 GB)" },
];

const gb = (n: number) => `${(n / 1e9).toFixed(1)} GB`;

/** Installed models: pick the one in use, update or delete them, download new ones. */
export function AiModelsCard({ onChange }: { onChange?: () => void }) {
  const [state, setState] = useState<{ online: boolean; current: string; models: Model[] } | null>(null);
  const [name, setName] = useState("");
  const [pulling, setPulling] = useState<string | null>(null);
  const [progress, setProgress] = useState<{ status: string; pct: number | null }>({ status: "", pct: null });
  const [msg, setMsg] = useState("");

  const load = useCallback(async () => {
    const r = await fetch("/api/ai/models");
    if (r.ok) setState(await r.json());
    onChange?.();
  }, [onChange]);
  useEffect(() => { load(); }, [load]);

  const call = async (method: "PUT" | "DELETE", model: string) => {
    if (method === "DELETE" && !confirm(`Delete ${model}? You can download it again later.`)) return;
    const r = await fetch("/api/ai/models", { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: model }) });
    const j = await r.json().catch(() => ({}));
    setMsg(r.ok ? (method === "PUT" ? `Now using ${model}.` : `Deleted ${model}.`) : j.message || "That didn't work.");
    load();
  };

  const pull = async (model: string) => {
    model = model.trim();
    if (!model || pulling) return;
    setPulling(model); setMsg(""); setProgress({ status: "Starting…", pct: null });
    let ok = false;
    try {
      const r = await fetch("/api/ai/pull", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: model }) });
      if (!r.ok || !r.body) { const j = await r.json().catch(() => ({})); setMsg(j.message || "Download failed."); return; }
      const reader = r.body.getReader();
      const dec = new TextDecoder();
      let buf = "";
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let nl: number;
        while ((nl = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, nl); buf = buf.slice(nl + 1);
          if (!line.trim()) continue;
          const ev = JSON.parse(line);
          if (ev.error) setMsg(/file does not exist|not found/i.test(ev.error) ? `"${model}" isn't in the Ollama library. Check the name on ollama.com/search.` : ev.error);
          else if (ev.done) ok = true;
          else setProgress({ status: ev.status ?? "", pct: ev.total ? Math.round(((ev.completed ?? 0) / ev.total) * 100) : null });
        }
      }
    } catch {
      setMsg("Lost the connection. The download keeps going on the server; check back in a few minutes.");
    } finally {
      setPulling(null);
      if (ok) { setMsg(`${model} is ready.`); setName(""); }
      load();
    }
  };

  if (!state) return <div className="card ops-card">Loading…</div>;
  const installed = new Set(state.models.map((m) => m.name));

  return (
    <div className="ai-models">
      <div className="card ops-card">
        <div className="ops-head">
          <h2 className="ops-title">Installed models</h2>
          <span className={`ops-badge${state.online ? " on" : ""}`}>{state.online ? "AI server up" : "AI server offline"}</span>
        </div>
        {!state.online && <p className="ops-hint">The Ollama container isn&apos;t answering. Check that Ollama is running, and that OLLAMA_URL points at it if you changed it.</p>}
        {state.models.length === 0 && state.online && <p className="ops-hint">No models yet. Download one below.</p>}
        <div className="ai-model-rows">
          {state.models.map((m) => (
            <div key={m.name} className="ai-model-row">
              <div className="ai-model-info">
                <span className="ai-model-name">{m.name}</span>
                {m.name === state.current && <span className="ops-badge on">In use</span>}
                <span className="ai-model-meta">
                  {gb(m.size)}{m.details?.parameter_size ? ` · ${m.details.parameter_size}` : ""}{m.details?.quantization_level ? ` · ${m.details.quantization_level}` : ""} · updated {new Date(m.modified_at).toLocaleDateString()}
                </span>
              </div>
              <div className="ai-model-acts">
                {m.name !== state.current && <button type="button" className="btn btn-secondary btn-sm" onClick={() => call("PUT", m.name)} disabled={!!pulling}>Use</button>}
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => pull(m.name)} disabled={!!pulling} title="Gets the newest version of this model, if one came out">Update</button>
                {m.name !== state.current && <button type="button" className="btn btn-danger btn-sm" onClick={() => call("DELETE", m.name)} disabled={!!pulling}>Delete</button>}
              </div>
            </div>
          ))}
        </div>
        <p className="ops-hint">
          <b>Update</b> downloads only what changed when the model&apos;s makers publish a fix. When a whole new model comes out
          (a new name, like qwen4), download it below and press <b>Use</b>. Old chats keep working with the new model.
        </p>
      </div>

      <div className="card ops-card">
        <div className="ops-head"><h2 className="ops-title">Download a model</h2></div>
        <p className="ops-hint">
          Type a name from <a href="https://ollama.com/search" target="_blank" rel="noreferrer">ollama.com/search</a>, like <code>qwen3:14b</code>.
          This server has 32 GB of RAM and no big graphics card, so pick models of 14B or smaller (under about 12 GB).
        </p>
        <div className="ai-pull-row">
          <input className="form-input" placeholder="model:size, e.g. qwen3:8b" value={name} onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter") pull(name); }} disabled={!!pulling} />
          <button type="button" className="btn btn-primary btn-sm" onClick={() => pull(name)} disabled={!name.trim() || !!pulling}>Download</button>
        </div>
        <div className="ai-suggest">
          {SUGGESTED.filter((s) => !installed.has(s.name)).map((s) => (
            <button key={s.name} type="button" className="ai-suggest-item" onClick={() => pull(s.name)} disabled={!!pulling}>
              <b>{s.name}</b><span>{s.note}</span>
            </button>
          ))}
        </div>
        {pulling && (
          <div className="ai-progress">
            <div className="ai-progress-label">{pulling}: {progress.status}{progress.pct != null ? ` ${progress.pct}%` : ""}</div>
            <div className="ai-progress-bar"><div style={{ width: `${progress.pct ?? 0}%` }} /></div>
          </div>
        )}
        {msg && <p className="ai-model-msg">{msg}</p>}
      </div>
    </div>
  );
}
