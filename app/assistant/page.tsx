"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { useRouter } from "next/navigation";
import Navigation from "../components/Navigation";
import { AiModelsCard } from "./AiModels";

type ChatItem = { id: number; title: string; model: string; updated_at: string };
type ToolMeta = {
  label?: string; ok?: boolean; kind?: "read" | "change" | "question"; status?: "allowed" | "denied";
  details?: string[]; code?: string; question?: string; answer?: string; error?: string;
};
type Msg = {
  id?: number; role: "user" | "assistant" | "tool"; content: string; attachment_name?: string;
  thinking?: string; error?: string; meta?: ToolMeta; stopped?: boolean;
};
type Pending =
  | { kind: "approval"; tool: string; title: string; details: string[]; code?: string; danger?: string; sure?: boolean }
  | { kind: "question"; question: string; options: string[] };

const MAX_FILE_CHARS = 40000;
/** Remembers the open chat, so coming back to the page reopens it. */
const LAST_CHAT = "amethyst-ai-chat";
const remember = (id: number | null) => {
  try { if (id) localStorage.setItem(LAST_CHAT, String(id)); else localStorage.removeItem(LAST_CHAT); } catch { /* storage blocked */ }
};
const TEXT_EXT = /\.(txt|md|markdown|csv|tsv|json|jsonl|ya?ml|toml|ini|conf|cfg|log|xml|html?|css|scss|js|jsx|mjs|cjs|ts|tsx|py|rb|go|rs|java|kt|c|h|cpp|hpp|cs|php|sh|bash|ps1|bat|sql|srt|vtt)$/i;
const ACCEPT = ".pdf,application/pdf,text/*,.md,.csv,.json,.yaml,.yml,.toml,.ini,.log,.xml,.html,.css,.js,.jsx,.ts,.tsx,.py,.go,.rs,.java,.c,.h,.cpp,.cs,.php,.sh,.ps1,.bat,.sql,.srt,.vtt";
const SUGGESTIONS = [
  { label: "Check on my server", text: "How's my server doing? Anything down or unhealthy?" },
  { label: "Why is something broken?", text: "Something on my server isn't working. Help me figure out what." },
  { label: "Look something up", text: "Search the web for " },
  { label: "Help with code", text: "Help me write code that " },
];

/** Hides an attached file's text in a user message; the file shows as a chip instead. */
const visibleText = (m: Msg) => m.content.replace(/\n*<file name="[^"]*">[\s\S]*<\/file>\s*$/, "").trim();
const isPhone = () => typeof window !== "undefined" && window.matchMedia("(max-width: 900px) and (pointer: coarse)").matches;
const coarse = () => typeof window !== "undefined" && window.matchMedia("(pointer: coarse)").matches;

function CodeBlock(props: React.HTMLAttributes<HTMLPreElement>) {
  const ref = useRef<HTMLPreElement>(null);
  const [copied, setCopied] = useState(false);
  return (
    <div className="ai-code">
      <button type="button" className="ai-copy" onClick={async () => {
        try { await navigator.clipboard.writeText(ref.current?.innerText ?? ""); setCopied(true); setTimeout(() => setCopied(false), 1500); } catch { /* no clipboard */ }
      }}>{copied ? "Copied" : "Copy"}</button>
      <pre ref={ref} {...props} />
    </div>
  );
}

function ToolRow({ m }: { m: Msg }) {
  const t = m.meta ?? {};
  if (t.kind === "question") {
    return (
      <div className="a2-step">
        <span className="a2-step-icon q">?</span>
        <span>{t.question} <span className="a2-step-answer">→ {t.answer || "skipped"}</span></span>
      </div>
    );
  }
  if (t.kind === "change") {
    const denied = t.status === "denied";
    return (
      <div className={`a2-step change${denied ? " denied" : t.ok ? " ok" : " fail"}`}>
        <span className="a2-step-icon">{denied ? "⊘" : t.ok ? "✓" : "✕"}</span>
        <span>
          <b>{denied ? "Denied" : t.ok ? "Done" : "Failed"}</b> · {t.label}
          {!t.ok && !denied && t.error && <span className="a2-step-err"> — {t.error}</span>}
          {t.code && <details className="a2-think"><summary>Show what</summary><pre className="a2-card-code">{t.code}</pre></details>}
        </span>
      </div>
    );
  }
  return (
    <div className={`a2-step${t.ok === false ? " fail" : ""}`}>
      <span className="a2-step-icon">{t.ok === false ? "✕" : "✓"}</span>
      <span>{t.label}</span>
    </div>
  );
}

/** Admins only: everyone else goes to sign in, or to the Hub. */
export default function AssistantPage() {
  const router = useRouter();
  const [ok, setOk] = useState(false);
  useEffect(() => {
    fetch("/api/user")
      .then((r) => (r.ok ? r.json() : null))
      .then((u) => { if (!u) router.replace("/login"); else if (!u.isAdmin) router.replace("/hub"); else setOk(true); })
      .catch(() => router.replace("/login"));
  }, [router]);
  if (!ok) {
    return <div style={{ minHeight: "100vh", display: "flex", alignItems: "center", justifyContent: "center", color: "var(--text-muted)" }}>Verifying access…</div>;
  }
  return (
    <>
      <Navigation />
      <Assistant />
    </>
  );
}

function Assistant() {
  const [chats, setChats] = useState<ChatItem[]>([]);
  const [chatId, setChatId] = useState<number | null>(null);
  const [messages, setMessages] = useState<Msg[]>([]);
  const [pending, setPending] = useState<Pending | null>(null);
  const [input, setInput] = useState("");
  const [file, setFile] = useState<{ name: string; text: string } | null>(null);
  const [think, setThink] = useState(false);
  const [commands, setCommands] = useState<boolean | null>(null);
  useEffect(() => {
    fetch("/api/ai/settings").then((r) => (r.ok ? r.json() : null)).then((j) => { if (j) setCommands(j.serverCommands); }).catch(() => {});
  }, []);
  const toggleCommands = async () => {
    try {
      const r = await fetch("/api/ai/settings", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ serverCommands: !commands }) });
      if (!r.ok) throw new Error();
      setCommands((await r.json()).serverCommands);
    } catch { setNotice("Couldn't change that setting."); }
  };
  const [sending, setSending] = useState(false); // this page is reading the reply stream
  const [running, setRunning] = useState(false); // the server is still replying and this page is catching up
  const busy = sending || running;
  const [reading, setReading] = useState(false);
  const [notice, setNotice] = useState("");
  const [showModels, setShowModels] = useState(false);
  const [listOpen, setListOpen] = useState(false);
  const [status, setStatus] = useState<{ online: boolean; current: string } | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const chatIdRef = useRef<number | null>(null);
  const stopRef = useRef(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const stickRef = useRef(true);
  const fileRef = useRef<HTMLInputElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  const loadChats = useCallback(async () => {
    const r = await fetch("/api/ai/chats");
    if (r.ok) setChats((await r.json()).chats);
  }, []);
  const loadStatus = useCallback(async () => {
    const r = await fetch("/api/ai/models");
    if (r.ok) { const j = await r.json(); setStatus({ online: j.online, current: j.current }); }
  }, []);
  const showChat = useCallback((id: number | null) => {
    chatIdRef.current = id;
    setChatId(id);
    remember(id);
  }, []);
  /** Shows the chat as the server has it, including a reply still being written. */
  const loadChat = useCallback(async (id: number) => {
    const r = await fetch(`/api/ai/chats/${id}`);
    if (!r.ok) {
      if (r.status === 404 && chatIdRef.current === id) { setRunning(false); showChat(null); setMessages([]); setPending(null); }
      return false;
    }
    const j = await r.json();
    if (chatIdRef.current !== id) return false;
    const list: Msg[] = j.messages;
    if (j.partial?.content || j.partial?.thinking) list.push({ role: "assistant", ...j.partial });
    if (j.error) list.push({ role: "assistant", content: "", error: j.error });
    setMessages(list);
    setPending(j.pending);
    setRunning(j.running);
    return true;
  }, [showChat]);
  useEffect(() => {
    loadChats(); loadStatus();
    let last = 0;
    try { last = Number(localStorage.getItem(LAST_CHAT)) || 0; } catch { /* storage blocked */ }
    if (last) {
      showChat(last);
      loadChat(last).catch(() => setRunning(true)); // offline: keep trying
    }
  }, [loadChats, loadStatus, loadChat, showChat]);

  // Catch up on a reply this page isn't streaming, until the server finishes it.
  useEffect(() => {
    if (!running || sending || !chatId) return;
    let off = false;
    let timer: ReturnType<typeof setTimeout>;
    const tick = async () => {
      try { await loadChat(chatId); } catch { /* still offline */ }
      if (!off) timer = setTimeout(tick, 1000);
    };
    timer = setTimeout(tick, 1000);
    return () => { off = true; clearTimeout(timer); loadChats(); };
  }, [running, sending, chatId, loadChat, loadChats]);

  // Back on the page or back online: the old stream may be dead without saying so, so drop it and catch up.
  useEffect(() => {
    const resume = () => {
      const id = chatIdRef.current;
      if (document.visibilityState !== "visible" || !id) return;
      if (abortRef.current) abortRef.current.abort("resume");
      else { loadChat(id).catch(() => {}); loadChats(); }
    };
    document.addEventListener("visibilitychange", resume);
    window.addEventListener("online", resume);
    return () => {
      document.removeEventListener("visibilitychange", resume);
      window.removeEventListener("online", resume);
    };
  }, [loadChat, loadChats]);

  // iPhone keyboard: size the page to the part of the screen the keyboard leaves, and hide the tab bar while typing.
  useEffect(() => {
    const vv = window.visualViewport;
    const root = document.documentElement;
    const update = () => {
      if (!vv) return;
      root.style.setProperty("--ai-vh", `${vv.height}px`);
      root.style.setProperty("--ai-top", `${vv.offsetTop}px`);
    };
    update();
    vv?.addEventListener("resize", update);
    vv?.addEventListener("scroll", update);
    document.body.classList.add("ai-on");
    return () => {
      vv?.removeEventListener("resize", update);
      vv?.removeEventListener("scroll", update);
      document.body.classList.remove("ai-on", "ai-typing");
      root.style.removeProperty("--ai-vh");
      root.style.removeProperty("--ai-top");
    };
  }, []);

  // Follow new text unless the person scrolled up to read.
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (el && stickRef.current) el.scrollTop = el.scrollHeight;
  }, [messages, pending, busy]);
  const onScroll = () => {
    const el = scrollRef.current;
    if (el) stickRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
  };

  // The box grows with what's typed, up to a limit.
  useLayoutEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 220)}px`;
  }, [input]);

  const openChat = async (id: number) => {
    if (busy) return;
    setListOpen(false); setShowModels(false); setNotice("");
    stickRef.current = true;
    const before = chatIdRef.current;
    showChat(id);
    if (!(await loadChat(id).catch(() => false))) { showChat(before); setNotice("Couldn't open that chat."); }
  };
  const newChat = () => {
    if (busy) return;
    showChat(null); setMessages([]); setPending(null); setNotice(""); setListOpen(false); setShowModels(false);
    if (!coarse()) inputRef.current?.focus();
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
    setNotice("");
    if (f.type === "application/pdf" || f.name.toLowerCase().endsWith(".pdf")) {
      setReading(true); setFile(null);
      try {
        const r = await fetch("/api/ai/extract", { method: "POST", headers: { "Content-Type": "application/pdf" }, body: f });
        const j = await r.json().catch(() => ({}));
        if (!r.ok) { setNotice(j.message || "Couldn't read that PDF."); return; }
        setFile({ name: f.name, text: j.text });
        if (j.usedPages < j.pages) setNotice(`Long PDF: only pages 1–${j.usedPages} of ${j.pages} fit in one message.`);
      } catch { setNotice("Couldn't upload that PDF."); }
      finally { setReading(false); }
      return;
    }
    if (!TEXT_EXT.test(f.name) && !f.type.startsWith("text/")) { setNotice("Only PDFs, text and code files can be attached."); return; }
    const text = await f.text();
    if (text.length > MAX_FILE_CHARS) { setNotice(`That file is too long (${text.length.toLocaleString()} characters, limit ${MAX_FILE_CHARS.toLocaleString()}).`); return; }
    setFile({ name: f.name, text });
  };

  const stopReply = async (id: number) => {
    try { await fetch("/api/ai/stop", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ chatId: id }) }); }
    catch { setNotice("Couldn't reach the server to stop it."); }
  };

  /** Sends a message or a decision and follows the streamed reply. */
  const stream = async (payload: object, optimistic: Msg[]) => {
    setMessages((m) => [...m, ...optimistic]);
    setPending(null); setSending(true); setNotice("");
    stickRef.current = true;
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    let id = chatId;
    let failure = "";
    let answered = false; // the server got the message
    let lost = false;
    stopRef.current = false;
    const patchLast = (fn: (m: Msg) => Msg) =>
      setMessages((all) => {
        const i = all.length - 1;
        if (i < 0 || all[i].role !== "assistant") return [...all, fn({ role: "assistant", content: "" })];
        return [...all.slice(0, i), fn(all[i])];
      });
    try {
      const r = await fetch("/api/ai/chat", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chatId, think, ...payload }), signal: ctrl.signal,
      });
      if (!r.ok || !r.body) {
        const j = await r.json().catch(() => ({}));
        failure = j.message || "Something went wrong.";
        patchLast((m) => ({ ...m, error: failure }));
        return;
      }
      answered = true;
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
          if (ev.type === "chat") { if (!id) { id = ev.id; showChat(ev.id); loadChats(); } if (stopRef.current) stopReply(ev.id); }
          else if (ev.type === "assistant_start") setMessages((all) => [...all, { role: "assistant", content: "" }]);
          else if (ev.type === "think") patchLast((m) => ({ ...m, thinking: (m.thinking ?? "") + ev.t }));
          else if (ev.type === "text") patchLast((m) => ({ ...m, content: m.content + ev.t }));
          else if (ev.type === "tool") setMessages((all) => [...all, { role: "tool", content: "", meta: { label: ev.label, ok: ev.ok } }]);
          else if (ev.type === "pending") setPending(ev.pending);
          else if (ev.type === "error") { failure = ev.message; patchLast((m) => ({ ...m, error: ev.message })); }
        }
      }
    } catch {
      // Coming back to the page ends the stream on purpose; anything else is a dropped connection.
      if (ctrl.signal.reason !== "resume") lost = true;
    } finally {
      abortRef.current = null;
      // The saved chat is the record: reload it so steps show their final state, keeping any error in view.
      // If it can't be reached, keep trying: the server carries on without this page.
      if (id) {
        try {
          if ((await loadChat(id)) && lost && !answered) failure = "Lost the connection to the server.";
          if (failure) setMessages((m) => (m[m.length - 1]?.error === failure ? m : [...m, { role: "assistant", content: "", error: failure }]));
        } catch { setRunning(true); }
      } else if (lost) patchLast((m) => ({ ...m, error: "Lost the connection to the server." }));
      setSending(false);
      loadChats();
    }
  };

  const send = () => {
    const text = input.trim();
    if ((!text && !file) || busy || reading) return;
    if (coarse()) inputRef.current?.blur();
    // With a question waiting, what's typed is the answer.
    if (pending?.kind === "question" && !file) {
      setInput("");
      stream({ decision: { answer: text } }, []);
      return;
    }
    const att = file;
    setInput(""); setFile(null);
    stream({ message: text, attachment: att ?? undefined }, [{ role: "user", content: text || "Summarize this file.", attachment_name: att?.name }]);
  };
  const decide = (allow: boolean, sure?: boolean) => stream({ decision: { allow, sure } }, []);
  const answer = (a: string) => stream({ decision: { answer: a } }, []);
  const stop = () => {
    // A brand new chat has no id for a moment: stop it as soon as it does.
    if (chatIdRef.current) stopReply(chatIdRef.current);
    else stopRef.current = true;
  };

  const current = chats.find((c) => c.id === chatId);
  const last = messages[messages.length - 1];
  const waitingForFirstWord = busy && (!last || last.role !== "assistant" || (!last.content && !last.thinking && !last.error));

  return (
    <div className="a2">
      <aside className={`a2-side${listOpen ? " open" : ""}`}>
        <button type="button" className="a2-newchat" onClick={newChat} disabled={busy}><span>＋</span> New chat</button>
        <p className="a2-side-label">Recent</p>
        <div className="a2-side-list">
          {chats.length === 0 && <p className="a2-side-empty">No chats yet.</p>}
          {chats.map((c) => (
            <div key={c.id} className={`a2-side-item${c.id === chatId ? " active" : ""}`}>
              <button type="button" className="a2-side-title" onClick={() => openChat(c.id)} title={c.title}>{c.title}</button>
              <button type="button" className="a2-side-act" onClick={() => renameChat(c)} aria-label="Rename">✎</button>
              <button type="button" className="a2-side-act" onClick={() => removeChat(c)} aria-label="Delete">✕</button>
            </div>
          ))}
        </div>
        <button type="button" className={`a2-side-models${showModels ? " active" : ""}`} onClick={() => { setShowModels(!showModels); setListOpen(false); }}>
          ⚙ Models{status ? <span>{status.current}</span> : null}
        </button>
      </aside>
      {listOpen && <div className="a2-backdrop" onClick={() => setListOpen(false)} />}

      <section className="a2-main">
        <header className="a2-top">
          <button type="button" className="a2-icon-btn a2-menu" onClick={() => setListOpen(true)} aria-label="Chats">☰</button>
          <h1 className="a2-title">{showModels ? "Models" : current?.title ?? "New chat"}</h1>
          {status && <span className={`a2-dot${status.online ? " on" : ""}`} title={status.online ? `Running ${status.current}` : "AI server isn't answering"} />}
          <button type="button" className="a2-icon-btn" onClick={newChat} disabled={busy} aria-label="New chat" title="New chat">✎</button>
        </header>

        {showModels ? (
          <div className="a2-scroll"><div className="a2-col"><AiModelsCard onChange={loadStatus} /></div></div>
        ) : (
          <>
            <div className="a2-scroll" ref={scrollRef} onScroll={onScroll}>
              <div className="a2-col">
                {messages.length === 0 && !busy && (
                  <div className="a2-hello">
                    <div className="a2-hello-mark">✦</div>
                    <h2>What can I help with?</h2>
                    <p>I run on your server, so nothing leaves the house. I can run things on the server, use websites, and manage Amethyst. I&apos;ll ask before I change anything, and twice before deleting.</p>
                    <div className="a2-suggest">
                      {SUGGESTIONS.map((s) => (
                        <button key={s.label} type="button" onClick={() => { setInput(s.text); inputRef.current?.focus(); }}>{s.label}</button>
                      ))}
                    </div>
                  </div>
                )}

                {messages.map((m, i) => {
                  if (m.role === "user") {
                    return (
                      <div key={m.id ?? `n${i}`} className="a2-user">
                        {m.attachment_name && <span className="a2-chip">📎 {m.attachment_name}</span>}
                        {visibleText(m) && <div className="a2-user-bubble">{visibleText(m)}</div>}
                      </div>
                    );
                  }
                  if (m.role === "tool") return <ToolRow key={m.id ?? `n${i}`} m={m} />;
                  if (!m.content && !m.thinking && !m.error) return null;
                  return (
                    <div key={m.id ?? `n${i}`} className="a2-bot">
                      {m.thinking && (
                        <details className="a2-think"><summary>Thought process</summary><div>{m.thinking}</div></details>
                      )}
                      {m.content && (
                        <div className="markdown ai-md">
                          <ReactMarkdown remarkPlugins={[remarkGfm]} components={{ pre: CodeBlock }}>{m.content}</ReactMarkdown>
                        </div>
                      )}
                      {m.stopped && <div className="a2-stopped">■ Stopped</div>}
                      {m.error && <div className="a2-error">{m.error}</div>}
                    </div>
                  );
                })}

                {waitingForFirstWord && <div className="a2-working"><span className="a2-spark">✦</span> Working…</div>}

                {pending && !busy && pending.kind === "approval" && (
                  <div className={`a2-card approve${pending.danger ? " danger" : ""}`}>
                    <div className="a2-card-head">{pending.sure ? "Are you sure? Second confirmation" : "Allow this?"}</div>
                    <div className="a2-card-title">{pending.title}</div>
                    {pending.danger && <p className="a2-card-danger">⚠ {pending.danger}</p>}
                    {pending.code && <pre className="a2-card-code">{pending.code}</pre>}
                    {pending.details.length > 0 && <ul className="a2-card-details">{pending.details.map((d) => <li key={d}>{d}</li>)}</ul>}
                    {pending.sure ? (
                      // Keep it comes first here, so a double tap on Allow can't confirm by accident.
                      <div className="a2-card-acts" key="sure">
                        <button type="button" className="btn btn-ghost btn-sm" onClick={() => decide(false)}>Keep it</button>
                        <button type="button" className="btn btn-sm a2-btn-danger" onClick={() => decide(true, true)}>Yes, delete or replace</button>
                      </div>
                    ) : (
                      <div className="a2-card-acts" key="first">
                        <button type="button" className="btn btn-primary btn-sm" onClick={() => decide(true)}>Allow</button>
                        <button type="button" className="btn btn-ghost btn-sm" onClick={() => decide(false)}>Deny</button>
                      </div>
                    )}
                  </div>
                )}
                {pending && !busy && pending.kind === "question" && (
                  <div className="a2-card ask">
                    <div className="a2-card-head">Question</div>
                    <div className="a2-card-title">{pending.question}</div>
                    {pending.options.length > 0 && (
                      <div className="a2-card-options">
                        {pending.options.map((o) => <button key={o} type="button" onClick={() => answer(o)}>{o}</button>)}
                      </div>
                    )}
                    <p className="a2-card-hint">Or type your own answer below.</p>
                  </div>
                )}
              </div>
            </div>

            <div className="a2-composer-wrap">
              <div className="a2-col">
                {(notice || reading) && <div className="a2-notice">{reading ? "Reading the PDF…" : notice}</div>}
                <div className="a2-composer">
                  {file && (
                    <span className="a2-chip a2-chip-file">
                      📎 {file.name}
                      <button type="button" onClick={() => setFile(null)} aria-label="Remove file">✕</button>
                    </span>
                  )}
                  <textarea
                    ref={inputRef}
                    className="a2-input"
                    rows={1}
                    placeholder={pending?.kind === "question" ? "Type your answer…" : pending?.kind === "approval" ? "Or tell me something else…" : "Message the Assistant"}
                    value={input}
                    onChange={(e) => setInput(e.target.value)}
                    onFocus={() => { if (isPhone()) document.body.classList.add("ai-typing"); }}
                    onBlur={() => document.body.classList.remove("ai-typing")}
                    onKeyDown={(e) => {
                      // On a phone, return makes a new line; the send button sends.
                      if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing && !coarse()) { e.preventDefault(); send(); }
                    }}
                  />
                  <div className="a2-composer-bar">
                    <button type="button" className="a2-icon-btn" onClick={() => fileRef.current?.click()} disabled={busy || reading} title="Attach a PDF, text or code file" aria-label="Attach">📎</button>
                    <input ref={fileRef} type="file" accept={ACCEPT} hidden onChange={(e) => { pickFile(e.target.files?.[0]); e.target.value = ""; }} />
                    <button type="button" className={`a2-pill${think ? " on" : ""}`} onClick={() => setThink(!think)}
                      title="Reasons step by step first: better for hard problems, much slower on the CPU">✦ Think harder</button>
                    {commands !== null && (
                      <button type="button" className={`a2-pill${commands ? " on" : ""}`} onClick={toggleCommands} aria-pressed={commands}
                        title="Off: the Assistant can't run commands or change files on the server">⌘ Server commands {commands ? "on" : "off"}</button>
                    )}
                    <span className="a2-grow" />
                    {busy ? (
                      <button type="button" className="a2-send stop" onClick={stop} aria-label="Stop">■</button>
                    ) : (
                      <button type="button" className="a2-send" onPointerDown={(e) => e.preventDefault()} onClick={send}
                        disabled={(!input.trim() && !file) || reading} aria-label="Send">↑</button>
                    )}
                  </div>
                </div>
                <p className="a2-foot">Runs on your server&apos;s CPU, so answers take a moment. Changes always ask first.</p>
              </div>
            </div>
          </>
        )}
      </section>
    </div>
  );
}
