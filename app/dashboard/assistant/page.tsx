"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { AiModelsCard } from "./AiModels";

type ChatItem = { id: number; title: string; model: string; updated_at: string };
type Msg = { id?: number; role: "user" | "assistant"; content: string; attachment_name?: string; thinking?: string; error?: string };

const MAX_FILE_CHARS = 40000;
const TEXT_EXT = /\.(txt|md|markdown|csv|tsv|json|jsonl|ya?ml|toml|ini|conf|cfg|log|xml|html?|css|scss|js|jsx|mjs|cjs|ts|tsx|py|rb|go|rs|java|kt|c|h|cpp|hpp|cs|php|sh|bash|ps1|bat|sql|srt|vtt|env\.example|dockerfile|gitignore)$/i;

/** Hides the attached file's text in a user message; the file shows as a chip instead. */
const visibleText = (m: Msg) => (m.role === "user" ? m.content.replace(/\n*<file name="[^"]*">[\s\S]*<\/file>\s*$/, "").trim() : m.content);

function CodeBlock(props: React.HTMLAttributes<HTMLPreElement>) {
  const ref = useRef<HTMLPreElement>(null);
  const [copied, setCopied] = useState(false);
  return (
    <div className="ai-code">
      <button
        type="button"
        className="ai-copy"
        onClick={async () => {
          try { await navigator.clipboard.writeText(ref.current?.innerText ?? ""); setCopied(true); setTimeout(() => setCopied(false), 1500); } catch { /* no clipboard */ }
        }}
      >{copied ? "Copied" : "Copy"}</button>
      <pre ref={ref} {...props} />
    </div>
  );
}

export default function AssistantPage() {
  const [chats, setChats] = useState<ChatItem[]>([]);
  const [chatId, setChatId] = useState<number | null>(null);
  const [messages, setMessages] = useState<Msg[]>([]);
  const [input, setInput] = useState("");
  const [file, setFile] = useState<{ name: string; text: string } | null>(null);
  const [think, setThink] = useState(false);
  const [busy, setBusy] = useState(false);
  const [reading, setReading] = useState(false);
  const [waiting, setWaiting] = useState(false);
  const [notice, setNotice] = useState("");
  const [showModels, setShowModels] = useState(false);
  const [listOpen, setListOpen] = useState(false);
  const [status, setStatus] = useState<{ online: boolean; current: string } | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const loadChats = useCallback(async () => {
    const r = await fetch("/api/ai/chats");
    if (r.ok) setChats((await r.json()).chats);
  }, []);
  const loadStatus = useCallback(async () => {
    const r = await fetch("/api/ai/models");
    if (r.ok) { const j = await r.json(); setStatus({ online: j.online, current: j.current }); }
  }, []);
  useEffect(() => { loadChats(); loadStatus(); }, [loadChats, loadStatus]);
  useEffect(() => { endRef.current?.scrollIntoView({ block: "end" }); }, [messages]);

  const openChat = async (id: number) => {
    if (busy) return;
    setListOpen(false);
    setShowModels(false);
    const r = await fetch(`/api/ai/chats/${id}`);
    if (!r.ok) { setNotice("Couldn't open that chat."); return; }
    const j = await r.json();
    setChatId(id);
    setMessages(j.messages);
    setNotice("");
  };

  const newChat = () => {
    if (busy) return;
    setChatId(null); setMessages([]); setNotice(""); setListOpen(false); setShowModels(false);
  };

  const renameChat = async (c: ChatItem) => {
    const title = prompt("Name this chat", c.title);
    if (!title?.trim()) return;
    await fetch(`/api/ai/chats/${c.id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ title }) });
    loadChats();
  };

  const removeChat = async (c: ChatItem) => {
    if (!confirm(`Delete "${c.title}"?`)) return;
    await fetch(`/api/ai/chats/${c.id}`, { method: "DELETE" });
    if (chatId === c.id) newChat();
    loadChats();
  };

  const pickFile = async (f: File | undefined) => {
    if (!f) return;
    if (f.type === "application/pdf" || f.name.toLowerCase().endsWith(".pdf")) {
      setReading(true); setNotice(""); setFile(null);
      try {
        const r = await fetch("/api/ai/extract", { method: "POST", headers: { "Content-Type": "application/pdf" }, body: f });
        const j = await r.json().catch(() => ({}));
        if (!r.ok) { setNotice(j.message || "Couldn't read that PDF."); return; }
        setFile({ name: f.name, text: j.text });
        if (j.usedPages < j.pages) {
          setNotice(`This PDF is long: only pages 1–${j.usedPages} of ${j.pages} fit in one message. The Assistant will only see those.`);
        }
      } catch {
        setNotice("Couldn't upload that PDF.");
      } finally {
        setReading(false);
      }
      return;
    }
    if (!TEXT_EXT.test(f.name) && !f.type.startsWith("text/")) {
      setNotice("Only PDFs, text and code files can be attached.");
      return;
    }
    const text = await f.text();
    if (text.length > MAX_FILE_CHARS) { setNotice(`That file is too long (${text.length.toLocaleString()} characters, limit ${MAX_FILE_CHARS.toLocaleString()}). Paste the part you need.`); return; }
    setFile({ name: f.name, text });
    setNotice("");
  };

  const send = async () => {
    const text = input.trim();
    if ((!text && !file) || busy || reading) return;
    const att = file;
    const userMsg: Msg = { role: "user", content: text || "Summarize this file.", attachment_name: att?.name };
    setMessages((m) => [...m, userMsg, { role: "assistant", content: "" }]);
    setInput(""); setFile(null); setNotice(""); setBusy(true); setWaiting(true);

    const ctrl = new AbortController();
    abortRef.current = ctrl;
    const patchLast = (fn: (m: Msg) => Msg) => setMessages((all) => [...all.slice(0, -1), fn(all[all.length - 1])]);

    try {
      const r = await fetch("/api/ai/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chatId, message: text, attachment: att ?? undefined, think }),
        signal: ctrl.signal,
      });
      if (!r.ok || !r.body) {
        const j = await r.json().catch(() => ({}));
        patchLast((m) => ({ ...m, error: j.message || "Something went wrong." }));
        return;
      }
      const reader = r.body.getReader();
      const dec = new TextDecoder();
      let buf = "";
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let nl: number;
        while ((nl = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, nl);
          buf = buf.slice(nl + 1);
          if (!line.trim()) continue;
          const ev = JSON.parse(line);
          if (ev.type === "chat") {
            if (!chatId) { setChatId(ev.id); loadChats(); }
          } else if (ev.type === "think") {
            setWaiting(false);
            patchLast((m) => ({ ...m, thinking: (m.thinking ?? "") + ev.t }));
          } else if (ev.type === "text") {
            setWaiting(false);
            patchLast((m) => ({ ...m, content: m.content + ev.t }));
          } else if (ev.type === "error") {
            patchLast((m) => ({ ...m, error: ev.message }));
          }
        }
      }
    } catch (e) {
      if ((e as Error).name !== "AbortError") patchLast((m) => ({ ...m, error: "Lost the connection to the server." }));
    } finally {
      setBusy(false); setWaiting(false);
      abortRef.current = null;
      // Drop an empty answer bubble (stopped before any text).
      setMessages((all) => {
        const last = all[all.length - 1];
        return last?.role === "assistant" && !last.content && !last.error && !last.thinking ? all.slice(0, -1) : all;
      });
      loadChats();
    }
  };

  const stop = () => abortRef.current?.abort();
  const current = chats.find((c) => c.id === chatId);

  return (
    <div className="ai-page">
      <aside className={`ai-list${listOpen ? " open" : ""}`}>
        <button type="button" className="btn btn-primary btn-sm ai-new" onClick={newChat} disabled={busy}>+ New chat</button>
        <div className="ai-list-items">
          {chats.length === 0 && <p className="ai-empty-list">No chats yet.</p>}
          {chats.map((c) => (
            <div key={c.id} className={`ai-list-item${c.id === chatId ? " active" : ""}`}>
              <button type="button" className="ai-list-title" onClick={() => openChat(c.id)} title={c.title}>{c.title}</button>
              <button type="button" className="ai-list-act" onClick={() => renameChat(c)} aria-label="Rename">✎</button>
              <button type="button" className="ai-list-act" onClick={() => removeChat(c)} aria-label="Delete">✕</button>
            </div>
          ))}
        </div>
        <button type="button" className={`btn btn-ghost btn-sm ai-models-btn${showModels ? " active" : ""}`} onClick={() => { setShowModels(!showModels); setListOpen(false); }}>
          ⚙ Models
        </button>
      </aside>
      {listOpen && <div className="ai-list-backdrop" onClick={() => setListOpen(false)} />}

      <section className="ai-main">
        <div className="ai-top">
          <button type="button" className="btn btn-ghost btn-sm ai-list-toggle" onClick={() => setListOpen(true)}>☰ Chats</button>
          <h1 className="ai-title">{showModels ? "Models" : current?.title ?? "Assistant"}</h1>
          {status && (
            <span className={`ai-status${status.online ? " on" : ""}`} title={status.online ? "AI server is up" : "AI server isn't answering"}>
              {status.online ? status.current : "offline"}
            </span>
          )}
        </div>

        {showModels ? (
          <AiModelsCard onChange={loadStatus} />
        ) : (
          <>
            <div className="ai-messages">
              {messages.length === 0 && (
                <div className="ai-welcome">
                  <p className="ai-welcome-title">Ask anything</p>
                  <p>Runs on your server&apos;s CPU, so answers take a moment to start and arrive at a few words a second. Nothing leaves the house.</p>
                  <p>Attach a PDF, text or code file with 📎 to have it summarized or explained.</p>
                </div>
              )}
              {messages.map((m, i) => (
                <div key={m.id ?? `n${i}`} className={`ai-msg ${m.role}`}>
                  {m.role === "user" ? (
                    <>
                      {m.attachment_name && <span className="ai-chip">📎 {m.attachment_name}</span>}
                      <div className="ai-user-text">{visibleText(m)}</div>
                    </>
                  ) : (
                    <>
                      {m.thinking && (
                        <details className="ai-think">
                          <summary>Thinking</summary>
                          <div>{m.thinking}</div>
                        </details>
                      )}
                      {m.content && (
                        <div className="markdown ai-md">
                          <ReactMarkdown remarkPlugins={[remarkGfm]} components={{ pre: CodeBlock }}>{m.content}</ReactMarkdown>
                        </div>
                      )}
                      {busy && waiting && i === messages.length - 1 && <div className="ai-typing">Reading and thinking<span>…</span></div>}
                      {m.error && <div className="ai-error">{m.error}</div>}
                    </>
                  )}
                </div>
              ))}
              <div ref={endRef} />
            </div>

            <div className="ai-compose">
              {notice && <div className="ai-notice">{notice}</div>}
              {reading && <div className="ai-typing">Reading the PDF<span>…</span></div>}
              {file && (
                <span className="ai-chip">
                  📎 {file.name} ({file.text.length.toLocaleString()} chars)
                  <button type="button" onClick={() => setFile(null)} aria-label="Remove file">✕</button>
                </span>
              )}
              <div className="ai-input-row">
                <button type="button" className="btn btn-ghost btn-icon" onClick={() => fileRef.current?.click()} disabled={busy || reading} title="Attach a PDF, text or code file">📎</button>
                <input ref={fileRef} type="file" accept=".pdf,application/pdf,text/*,.md,.csv,.json,.yaml,.yml,.toml,.ini,.log,.xml,.html,.css,.js,.jsx,.ts,.tsx,.py,.go,.rs,.java,.c,.h,.cpp,.cs,.php,.sh,.ps1,.bat,.sql,.srt,.vtt" hidden onChange={(e) => { pickFile(e.target.files?.[0]); e.target.value = ""; }} />
                <textarea
                  className="form-textarea ai-input"
                  rows={1}
                  placeholder={file ? "What should I do with this file? (Enter to send)" : "Message the Assistant (Enter to send, Shift+Enter for a new line)"}
                  value={input}
                  onChange={(e) => setInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send(); }
                  }}
                />
                {busy ? (
                  <button type="button" className="btn btn-danger btn-sm" onClick={stop}>Stop</button>
                ) : (
                  <button type="button" className="btn btn-primary btn-sm" onClick={send} disabled={(!input.trim() && !file) || reading}>Send</button>
                )}
              </div>
              <label className="ai-think-toggle" title="The model reasons step by step first. Better for hard problems, but much slower on the CPU.">
                <input type="checkbox" checked={think} onChange={(e) => setThink(e.target.checked)} /> Think harder (slower)
              </label>
            </div>
          </>
        )}
      </section>
    </div>
  );
}
