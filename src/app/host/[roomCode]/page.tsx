"use client";

export const dynamic = "force-dynamic";

import { useEffect, useState } from "react";
import { useRouter, useParams } from "next/navigation";
import { useParty } from "@/lib/useParty";
import { useBrowserStorage } from "@/lib/useBrowserStorage";
import { UNDERDOG_MULTIPLIER } from "@/lib/scoring";
import { t, resolveAvatarColor, resolveEmoji } from "@/lib/theme";
import type { Player, Prompt, QuestionBank } from "@/lib/types";
import { BANK_META } from "@/lib/prompts";

function shuffleArray<T>(arr: T[]): T[] {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function PlayerAvatar({ player, disconnected }: { player: Player; disconnected: boolean }) {
  const color = resolveAvatarColor(player.nickname, player.emoji);
  return (
    <div className="flex flex-col items-center gap-2">
      <div className="relative">
        <div className={`${color} w-14 h-14 rounded-full flex items-center justify-center text-3xl shadow-lg`}>
          {resolveEmoji(player.nickname, player.emoji)}
        </div>
        <span className={`absolute bottom-0.5 right-0.5 w-3 h-3 rounded-full border-2 border-[#0a1628] ${disconnected ? "bg-gray-500" : "bg-green-400"}`} />
      </div>
      <span className="text-[#7a96c8] text-base font-medium truncate max-w-[72px]">{player.nickname}</span>
      {player.isHost && <span className={`${t.textYellow} text-sm font-bold -mt-1`}>HOST</span>}
    </div>
  );
}

const HOST_SESSION_KEY = "consensus_host_session";

const QUESTION_OPTIONS = [5, 10, 15, 20, 25];
const TIME_OPTIONS = [15, 20, 30, 45, 60];

function SettingRow({ label, value, options, onChange }: {
  label: string;
  value: number;
  options: number[];
  onChange: (v: number) => void;
}) {
  return (
    <div className="flex items-center gap-3">
      <span className="text-white text-sm font-medium whitespace-nowrap w-24 shrink-0">{label}</span>
      <div className="flex gap-1.5 flex-1">
        {options.map((opt) => (
          <button
            key={opt}
            onClick={() => onChange(opt)}
            className={`flex-1 py-2 rounded-lg text-sm font-bold transition-all ${
              value === opt
                ? "bg-[#7862FF] text-white"
                : `${t.btnGhost} ${t.textMuted}`
            }`}
          >
            {opt}
          </button>
        ))}
      </div>
    </div>
  );
}

// ---- CSV parsing ----

type ParsedRow = { ok: true; prompt: Prompt } | { ok: false; line: number; error: string };

function parseCSV(raw: string): ParsedRow[] {
  const lines = raw.split("\n").map((l) => l.trim()).filter(Boolean);
  const nonce = Math.random().toString(36).slice(2, 8);
  return lines.map((line, idx) => {
    const lineNum = idx + 1;
    const id = `hq_${nonce}_${lineNum}`;
    // Split on comma but not within quoted fields
    const cols = line.split(",").map((c) => c.trim().replace(/^"|"$/g, ""));
    const type = cols[0]?.toLowerCase();

    if (type === "binary") {
      const text = cols[1];
      if (!text || text.length === 0) return { ok: false as const, line: lineNum, error: `Row ${lineNum}: missing question text` };
      if (text.length > 60) return { ok: false as const, line: lineNum, error: `Row ${lineNum}: question too long (max 60 chars)` };
      return { ok: true as const, prompt: { id, text, type: "binary" } };
    }

    if (type === "scale") {
      const text = cols[1];
      if (!text || text.length === 0) return { ok: false as const, line: lineNum, error: `Row ${lineNum}: missing question text` };
      if (text.length > 60) return { ok: false as const, line: lineNum, error: `Row ${lineNum}: question too long (max 60 chars)` };
      const labelLow = cols[6]?.trim() || undefined;
      const labelHigh = cols[7]?.trim() || undefined;
      if (labelLow && labelLow.length > 15) return { ok: false as const, line: lineNum, error: `Row ${lineNum}: low label too long (max 15 chars) — "${labelLow}"` };
      if (labelHigh && labelHigh.length > 15) return { ok: false as const, line: lineNum, error: `Row ${lineNum}: high label too long (max 15 chars) — "${labelHigh}"` };
      return { ok: true as const, prompt: { id, text, type: "scale", ...(labelLow ? { labelLow } : {}), ...(labelHigh ? { labelHigh } : {}) } };
    }

    if (type === "mc" || type === "multiple_choice") {
      const text = cols[1];
      if (!text || text.length === 0) return { ok: false as const, line: lineNum, error: `Row ${lineNum}: missing question text` };
      if (text.length > 60) return { ok: false as const, line: lineNum, error: `Row ${lineNum}: question too long (max 60 chars)` };
      const options = [cols[2], cols[3], cols[4], cols[5]].filter((o) => o && o.trim().length > 0);
      if (options.length < 2) return { ok: false as const, line: lineNum, error: `Row ${lineNum}: multiple choice needs at least 2 options (cols 3–6)` };
      const longOpt = options.find((o) => o.length > 25);
      if (longOpt) return { ok: false as const, line: lineNum, error: `Row ${lineNum}: option too long (max 25 chars) — "${longOpt}"` };
      const dupes = options.filter((o, i) => options.indexOf(o) !== i);
      if (dupes.length > 0) return { ok: false as const, line: lineNum, error: `Row ${lineNum}: duplicate options "${dupes[0]}"` };
      return { ok: true as const, prompt: { id, text, type: "multiple_choice", options } };
    }

    return { ok: false as const, line: lineNum, error: `Row ${lineNum}: unknown type "${cols[0]}" — use binary, scale, or mc` };
  });
}

// ---- Form for a single question ----

function SingleQuestionForm({ onAdd }: { onAdd: (p: Prompt) => void }) {
  const [qType, setQType] = useState<"binary" | "multiple_choice" | "scale">("binary");
  const [text, setText] = useState("");
  const [options, setOptions] = useState<string[]>(["", ""]);
  const [labelLow, setLabelLow] = useState("");
  const [labelHigh, setLabelHigh] = useState("");

  function handleAdd() {
    const trimmed = text.trim();
    if (!trimmed || trimmed.length > 60) return;
    if (qType === "multiple_choice" && (options.length < 2 || options.some((o) => !o.trim()))) return;

    const id = `hq_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const prompt: Prompt = { id, text: trimmed, type: qType };
    if (qType === "multiple_choice") prompt.options = options.map((o) => o.trim());
    if (qType === "scale") {
      if (labelLow.trim()) prompt.labelLow = labelLow.trim();
      if (labelHigh.trim()) prompt.labelHigh = labelHigh.trim();
    }
    onAdd(prompt);
    setText("");
    setOptions(["", ""]);
    setLabelLow("");
    setLabelHigh("");
  }

  const trimmedOptions = options.map((o) => o.trim());
  const hasDupe = qType === "multiple_choice" && trimmedOptions.some((o, i) => o.length > 0 && trimmedOptions.indexOf(o) !== i);
  const isValid = text.trim().length > 0 && text.trim().length <= 60 &&
    (qType !== "multiple_choice" || (options.length >= 2 && options.every((o) => o.trim().length > 0) && !hasDupe));

  const inputCls = `w-full px-3 py-2 rounded-lg bg-[#0f2660] border border-[#2a4a8a] text-white text-sm placeholder:italic placeholder:text-[#4a6a9a] outline-none focus:border-[#7862FF]`;

  return (
    <div className="flex flex-col gap-2">
      <div className="flex gap-2">
        {(["binary", "scale", "multiple_choice"] as const).map((type) => (
          <button key={type} onClick={() => setQType(type)}
            className={`flex-1 py-1.5 rounded-lg text-xs font-bold transition-all ${qType === type ? "bg-[#7862FF] text-white" : `${t.btnGhost} ${t.textMuted}`}`}>
            {type === "binary" ? "Yes/No" : type === "scale" ? "Scale" : "Multi"}
          </button>
        ))}
      </div>

      <input type="text" value={text} onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => e.key === "Enter" && isValid && handleAdd()}
        placeholder={qType === "binary" ? "e.g. Have you owned a pet?" : qType === "scale" ? "e.g. How much do you like coffee?" : "e.g. What's your favorite season?"}
        maxLength={60}
        className={inputCls + (text.trim().length > 60 ? " border-[#c94f7a]" : "")}
      />
      {text.trim().length > 60 && <p className="text-[#c94f7a] text-xs">Max 60 characters</p>}

      {qType === "scale" && (
        <div className="grid grid-cols-2 gap-2">
          <input type="text" value={labelLow} onChange={(e) => setLabelLow(e.target.value)}
            placeholder="Label for 1 (optional)" maxLength={15} className={inputCls} />
          <input type="text" value={labelHigh} onChange={(e) => setLabelHigh(e.target.value)}
            placeholder="Label for 10 (optional)" maxLength={15} className={inputCls} />
        </div>
      )}

      {qType === "multiple_choice" && (
        <div className="flex flex-col gap-1.5">
          {options.map((opt, i) => {
            const isDupe = opt.trim().length > 0 && trimmedOptions.indexOf(opt.trim()) !== i;
            return (
              <div key={i} className="flex items-center gap-2">
                <span className={`${t.textMuted} text-sm font-bold w-4 shrink-0`}>{String.fromCharCode(65 + i)}</span>
                <input type="text" value={opt}
                  onChange={(e) => { const n = [...options]; n[i] = e.target.value; setOptions(n); }}
                  placeholder={["e.g. Pepperoni", "Mushrooms", "Pineapple", "Plain"][i]}
                  maxLength={25}
                  className={`flex-1 px-3 py-2 rounded-lg bg-[#0f2660] border text-white text-sm placeholder:italic placeholder:text-[#4a6a9a] outline-none focus:border-[#7862FF] ${isDupe ? "border-[#c94f7a]" : "border-[#2a4a8a]"}`}
                />
              </div>
            );
          })}
          {hasDupe && <p className="text-[#c94f7a] text-xs">Duplicate options</p>}
          <div className="flex justify-between mt-0.5">
            {options.length < 4
              ? <button onClick={() => setOptions([...options, ""])} className={`${t.textMuted} hover:text-white text-xs font-bold`}>+ Add option {String.fromCharCode(65 + options.length)}</button>
              : <span />}
            {options.length > 2 && (
              <button onClick={() => setOptions(options.slice(0, -1))} className={`${t.textMuted} hover:text-[#c94f7a] text-xs font-bold`}>− Remove {String.fromCharCode(64 + options.length)}</button>
            )}
          </div>
        </div>
      )}

      <button onClick={handleAdd} disabled={!isValid}
        className={`w-full py-2 rounded-lg ${t.btnPrimary} text-sm font-bold disabled:opacity-40`}>
        Add Question
      </button>
    </div>
  );
}

// ---- CSV paste panel ----

function CSVPanel({ slots, onAdd }: { slots: number; onAdd: (prompts: Prompt[]) => void }) {
  const [raw, setRaw] = useState("");
  const [errors, setErrors] = useState<string[]>([]);
  const [preview, setPreview] = useState<Prompt[]>([]);
  const [overflowCount, setOverflowCount] = useState(0);

  const TEMPLATE = `binary,Can you swim?
scale,How spicy do you like food?,,,,,Mild,Nuclear
mc,Best pizza topping?,Pepperoni,Mushrooms,Pineapple,Plain`;

  function handleParse() {
    if (!raw.trim()) return;
    const results = parseCSV(raw);
    const errs = results.filter((r): r is Extract<ParsedRow, { ok: false }> => !r.ok).map((r) => r.error);
    const ok = results.filter((r): r is Extract<ParsedRow, { ok: true }> => r.ok).map((r) => r.prompt);
    setErrors(errs);
    setPreview(ok);
    setOverflowCount(0);
  }

  function handleImport() {
    if (preview.length === 0) return;
    const toImport = preview.slice(0, slots);
    const dropped = preview.length - toImport.length;
    onAdd(toImport);
    setOverflowCount(dropped);
    setRaw("");
    setPreview([]);
    setErrors([]);
  }

  const importDisabled = preview.length === 0;
  const importLabel = preview.length > 0
    ? `Import (${Math.min(preview.length, slots)} of ${preview.length})`
    : "Import";

  const [aiCopied, setAiCopied] = useState(false);
  const aiPrompt = `Generate a CSV list of trivia/social questions for the game Consensus. Format: one question per line, no header row, columns are: type, text, opt1, opt2, opt3, opt4, labelLow, labelHigh. Rules: type must be binary, scale, or mc. text must be under 60 characters. Binary questions are simple Yes/No questions and take no custom options or labels; leave all option and label columns completely blank. For mc, provide exactly 4 options (opt1–opt4) and leave label columns blank. For scale, leave opt columns blank, but optionally add labelLow and labelHigh (max 15 chars each). For binary and mc, leave labelLow/labelHigh blank. Each line must have the right number of commas. Examples:\nbinary,Can you swim?,,,,,,,\nscale,How spicy do you like food?,,,,,Mild,Nuclear\nmc,Best pizza topping?,Pepperoni,Mushrooms,Pineapple,Plain,,\n\nGenerate 10 questions with the theme/audience: [YOUR THEME HERE]. Output as plain text only — no markdown, no code blocks, no explanation.`;

  function handleCopyAiPrompt() {
    navigator.clipboard.writeText(aiPrompt).then(() => {
      setAiCopied(true);
      setTimeout(() => setAiCopied(false), 2000);
    });
  }

  return (
    <div className="flex flex-col gap-3">
      <div>
        <p className={`${t.textMuted} text-xs mb-1`}>Format: <code className="text-[#4dd9d2]">type, text, opt1, opt2, opt3, opt4, labelLow, labelHigh</code></p>
        <p className={`${t.textFaint} text-xs mb-2`}>Types: <code>binary</code> · <code>scale</code> · <code>mc</code></p>
        <div className={`bg-[#0a1a40] border border-[#2a4a8a] rounded-lg px-3 py-2 flex flex-col gap-1`}>
          <p className={`${t.textMuted} text-xs font-bold mb-0.5`}>Rules</p>
          <p className={`${t.textFaint} text-xs`}><span className="text-white/60">Question text</span> — max 60 chars</p>
          <p className={`${t.textFaint} text-xs`}><span className="text-white/60">binary</span> — just type + text, no other columns</p>
          <p className={`${t.textFaint} text-xs`}><span className="text-white/60">scale</span> — type + text, skip 4 opt cols, then optional low/high labels (max 15 chars each)</p>
          <p className={`${t.textFaint} text-xs`}><span className="text-white/60">mc</span> — type + text + exactly 4 options (no duplicates)</p>
        </div>
      </div>
      <button onClick={() => setRaw(TEMPLATE)}
        className={`self-start text-xs ${t.textMuted} hover:text-white underline underline-offset-2`}>
        Load example
      </button>

      {/* Side-by-side: textarea ← → preview */}
      <div className="flex items-stretch gap-2">
        {/* Left: raw CSV input */}
        <div className="flex-1 min-w-0">
          <textarea
            value={raw}
            onChange={(e) => { setRaw(e.target.value); setPreview([]); setOverflowCount(0); }}
            placeholder={"binary,Can you swim?\nscale,How spicy do you like food?,,,,,Mild,Nuclear\nmc,Best pizza topping?,Pepperoni,Mushrooms,Pineapple,Plain"}
            rows={6}
            className={`w-full h-full px-3 py-2 rounded-lg bg-[#0f2660] border border-[#2a4a8a] text-white text-xs font-mono placeholder:text-[#4a6a9a] outline-none focus:border-[#7862FF] resize-none leading-[1.1]`}
          />
        </div>

        {/* Arrow */}
        <div className="flex flex-col items-center justify-center shrink-0 gap-1">
          <span className={`text-lg ${preview.length > 0 ? "text-[#7862FF]" : t.textFaint}`}>→</span>
        </div>

        {/* Right: parsed preview */}
        <div className={`flex-1 min-w-0 rounded-lg border text-xs overflow-y-auto ${preview.length > 0 || errors.length > 0 ? "border-[#2a4a8a] bg-[#0a1a40]" : "border-[#1a3060] bg-[#0a1530]"}`} style={{ maxHeight: "9rem" }}>
          {preview.length === 0 && errors.length === 0 && (
            <p className={`${t.textFaint} text-xs px-3 py-2 italic`}>Parsed questions appear here</p>
          )}
          {errors.length > 0 && (
            <div className="px-3 py-2 flex flex-col gap-1">
              {errors.map((e, i) => <p key={i} className="text-[#c94f7a] text-xs">{e}</p>)}
            </div>
          )}
          {preview.length > 0 && (
            <div className="px-3 py-2 flex flex-col gap-1">
              <p className={`${t.textMuted} text-xs mb-1`}>{preview.length} parsed</p>
              {preview.map((p, i) => (
                <p key={i} className={`text-xs truncate ${i >= slots ? "text-[#4a6a9a] line-through" : "text-white"}`}>
                  <span className={`${t.textMuted} mr-1`}>{i + 1}.</span>{p.text}
                  <span className={`${t.textFaint} ml-1`}>({p.type === "multiple_choice" ? "mc" : p.type})</span>
                </p>
              ))}
              {preview.length > slots && (
                <p className={`${t.textYellow} text-xs mt-1`}>
                  {preview.length - slots} will be discarded ({slots} slot{slots !== 1 ? "s" : ""} left)
                </p>
              )}
            </div>
          )}
        </div>
      </div>

      {overflowCount > 0 && (
        <p className={`${t.textYellow} text-xs`}>
          {overflowCount} question{overflowCount !== 1 ? "s" : ""} discarded — queue was full
        </p>
      )}
      <div className="flex gap-2">
        <button onClick={handleParse} disabled={!raw.trim()}
          className={`flex-1 py-2 rounded-lg ${t.btnYellow} text-sm disabled:opacity-40`}>
          Validate
        </button>
        <button onClick={handleImport} disabled={importDisabled}
          className={`flex-1 py-2 rounded-lg ${t.btnPrimary} text-sm font-bold disabled:opacity-40`}>
          {importLabel}
        </button>
      </div>

      <div className={`mt-1 bg-[#0a1a40] border border-[#2a4a8a] rounded-lg px-3 py-2 flex items-center justify-between gap-3`}>
        <p className={`${t.textFaint} text-xs`}>Generate with AI — copy prompt into ChatGPT/Claude, fill in your theme</p>
        <button onClick={handleCopyAiPrompt}
          className={`shrink-0 px-3 py-1 rounded-lg text-xs font-bold transition-all ${aiCopied ? "bg-green-600/30 text-green-400 border border-green-600/40" : `${t.btnGhost}`}`}>
          {aiCopied ? "Copied!" : "Copy prompt"}
        </button>
      </div>
    </div>
  );
}

// ---- Host question panel (wraps form + CSV + queue) ----

function HostQuestionPanel({ needed, questions, onAdd, onDelete, onClear, randomize, onToggleRandomize }: {
  needed: number;
  questions: Prompt[];
  onAdd: (prompts: Prompt[]) => void;
  onDelete: (id: string) => void;
  onClear: () => void;
  randomize: boolean;
  onToggleRandomize: () => void;
}) {
  const [tab, setTab] = useState<"form" | "csv">("form");

  const typeLabel: Record<string, string> = { binary: "Y/N", scale: "Scale", multiple_choice: "MC" };

  return (
    <div className={`${t.bgSurface} rounded-2xl border ${t.borderSurface} shadow-xl p-6 mb-4`}>
      <div className="flex items-center justify-between mb-4">
        <h3 className={`${t.textMuted} text-sm uppercase tracking-widest`}>Your Questions</h3>
        <div className="flex items-center gap-3">
          {questions.length > 0 && (
            <button onClick={onClear} className={`text-xs ${t.textMuted} hover:text-[#c94f7a] transition-colors`}>
              Clear all
            </button>
          )}
          <button
            onClick={onToggleRandomize}
            className={`flex items-center gap-1.5 text-xs font-semibold px-2.5 py-1 rounded-lg transition-all ${randomize ? "bg-[#7862FF]/20 text-[#a99dff] border border-[#7862FF]/40" : `${t.btnGhost} ${t.textMuted}`}`}
          >
            <span>Randomize</span>
            <span>{randomize ? "ON" : "OFF"}</span>
          </button>
          <span className={`text-sm font-bold font-mono ${questions.length >= needed ? "text-green-400" : t.textYellow}`}>
            {questions.length} / {needed}
          </span>
        </div>
      </div>

      {/* Queue */}
      {questions.length > 0 && (
        <div className="flex flex-col gap-1.5 mb-4">
          {questions.map((q, i) => (
            <div key={q.id} className="flex items-start gap-2 bg-[#0f2660] rounded-lg px-3 py-2">
              <span className={`${t.textFaint} text-xs font-mono w-5 shrink-0 mt-0.5`}>{i + 1}.</span>
              <div className="flex-1 min-w-0">
                <p className="text-white text-sm truncate">{q.text}</p>
                {q.type === "multiple_choice" && q.options && (
                  <p className={`${t.textFaint} text-xs truncate`}>{q.options.join(" · ")}</p>
                )}
                {q.type === "scale" && (q.labelLow || q.labelHigh) && (
                  <p className={`${t.textFaint} text-xs`}>{q.labelLow || "1"} → {q.labelHigh || "10"}</p>
                )}
              </div>
              <span className={`${t.textFaint} text-xs font-bold shrink-0 mt-0.5`}>{typeLabel[q.type]}</span>
              <button onClick={() => onDelete(q.id)} className={`${t.textMuted} hover:text-[#c94f7a] text-base leading-none shrink-0`}>×</button>
            </div>
          ))}
        </div>
      )}

      {questions.length < needed && (
        <>
          {/* Tab switcher */}
          <div className="flex gap-2 mb-4">
            <button onClick={() => setTab("form")}
              className={`flex-1 py-1.5 rounded-lg text-xs font-bold transition-all ${tab === "form" ? "bg-[#7862FF] text-white" : `${t.btnGhost} ${t.textMuted}`}`}>
              Form
            </button>
            <button onClick={() => setTab("csv")}
              className={`flex-1 py-1.5 rounded-lg text-xs font-bold transition-all ${tab === "csv" ? "bg-[#7862FF] text-white" : `${t.btnGhost} ${t.textMuted}`}`}>
              CSV Paste
            </button>
          </div>

          {tab === "form"
            ? <SingleQuestionForm onAdd={(p) => onAdd([p])} />
            : <CSVPanel slots={needed - questions.length} onAdd={onAdd} />
          }
        </>
      )}

      {questions.length >= needed && (
        <p className="text-green-400 text-sm font-semibold text-center">All {needed} questions ready!</p>
      )}
    </div>
  );
}

function HostContent({ roomCode }: { roomCode: string }) {
  const router = useRouter();

  // Game settings — restore from last game if available
  const [numQuestions, setNumQuestions] = useState(() => parseInt(typeof window !== "undefined" ? sessionStorage.getItem(`${roomCode}_numQ`) ?? "" : "") || 10);
  const [phase1Time, setPhase1Time] = useState(() => parseInt(typeof window !== "undefined" ? sessionStorage.getItem(`${roomCode}_p1t`) ?? "" : "") || 20);
  const [phase2Time, setPhase2Time] = useState(() => parseInt(typeof window !== "undefined" ? sessionStorage.getItem(`${roomCode}_p2t`) ?? "" : "") || 30);
  const [gameMode, setGameMode] = useState<"game_questions" | "player_questions" | "host_questions">(() => (typeof window !== "undefined" ? sessionStorage.getItem(`${roomCode}_mode`) : null) as "game_questions" | "player_questions" | "host_questions" ?? "game_questions");
  const [hostPrompts, setHostPrompts] = useState<Prompt[]>([]);
  const [randomizeHostOrder, setRandomizeHostOrder] = useState(false);
  const [questionBank, setQuestionBank] = useState<QuestionBank>("general");
  const [comebackBoost, setComebackBoost] = useState(() => (typeof window !== "undefined" ? sessionStorage.getItem(`${roomCode}_comeback`) : null) !== "0");

  const [isDuplicateTab, setIsDuplicateTab] = useState(false);

  // Menu state
  type MenuState = "closed" | "main" | "kick" | "disband_confirm";
  const [menuState, setMenuState] = useState<MenuState>("closed");

  const hostName = typeof window !== "undefined"
    ? (localStorage.getItem("consensus_host_name") ?? "Host")
    : "Host";
  const hostToken = typeof window !== "undefined"
    ? (localStorage.getItem("consensus_host_token") ?? "")
    : "";

  const { sendMsg, lobbyState, gameState } = useParty(
    roomCode,
    (send) => {
      try {
        const saved = localStorage.getItem(HOST_SESSION_KEY);
        if (saved) {
          const session = JSON.parse(saved) as { roomCode: string };
          if (session.roomCode === roomCode) {
            send({ type: "rejoin", nickname: hostName, hostToken });
            return;
          }
        }
      } catch { /* ignore */ }
      localStorage.setItem(HOST_SESSION_KEY, JSON.stringify({ roomCode }));
      send({ type: "join", nickname: hostName, isHost: true, hostToken });
    },
    (msg, send) => {
      if (msg.type === "duplicate_tab") {
        setIsDuplicateTab(true);
        return;
      }
      if (msg.type === "unauthorized") {
        router.replace("/register");
        return;
      }
      if (msg.type === "room_not_found") {
        if (!hostToken) {
          router.replace("/register");
          return;
        }
        // Server restarted and lost state — re-join as host
        localStorage.setItem(HOST_SESSION_KEY, JSON.stringify({ roomCode }));
        send({ type: "join", nickname: hostName, isHost: true, hostToken });
      }
    },
  );

  useEffect(() => {
    function handleBeforeUnload(e: BeforeUnloadEvent) { e.preventDefault(); }
    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => window.removeEventListener("beforeunload", handleBeforeUnload);
  }, []);

  useEffect(() => {
    if (gameState && gameState.phase !== "lobby") {
      router.push(`/host/${roomCode}/game`);
    }
  }, [gameState, roomCode, router]);

  if (isDuplicateTab) {
    return (
      <main className={`min-h-screen ${t.bgPage} flex flex-col items-center justify-center px-4`}>
        <div className={`w-full max-w-sm ${t.bgSurface} rounded-2xl border border-[#9a3558]/40 shadow-xl p-8 text-center`}>
          <p className="text-5xl mb-4">🪟</p>
          <h2 className="text-2xl font-black text-[#c94f7a] mb-2">Already Open</h2>
          <p className={`${t.textMuted} mb-4`}>This room is already open in another tab.</p>
          <p className={`${t.textFaint} text-sm`}>Close this tab and continue in the other one.</p>
        </div>
      </main>
    );
  }

  function handleLock() {
    if (gameMode === "host_questions" && hostPrompts.length < numQuestions) return;
    sessionStorage.setItem(`${roomCode}_numQ`, String(numQuestions));
    sessionStorage.setItem(`${roomCode}_p1t`, String(phase1Time));
    sessionStorage.setItem(`${roomCode}_p2t`, String(phase2Time));
    sessionStorage.setItem(`${roomCode}_mode`, gameMode);
    sessionStorage.setItem(`${roomCode}_comeback`, comebackBoost ? "1" : "0");
    sessionStorage.setItem(`${roomCode}_started`, "1");
    sendMsg({ type: "lock" });
    sendMsg({
      type: "start_game",
      numQuestions,
      phase1Time,
      phase2Time,
      mode: gameMode,
      comebackBoost,
      ...(gameMode === "game_questions" ? { questionBank } : {}),
      ...(gameMode === "host_questions" ? {
        hostPrompts: randomizeHostOrder
          ? shuffleArray(hostPrompts.slice(0, numQuestions))
          : hostPrompts.slice(0, numQuestions),
      } : {}),
    });
    router.push(`/host/${roomCode}/game`);
  }

  function handleAddHostPrompts(prompts: Prompt[]) {
    setHostPrompts((prev) => {
      const combined = [...prev, ...prompts];
      return combined.slice(0, numQuestions);
    });
  }

  function handleDeleteHostPrompt(id: string) {
    setHostPrompts((prev) => prev.filter((p) => p.id !== id));
  }

  function handleClearHostPrompts() {
    setHostPrompts([]);
  }

  function handleKick(nickname: string) {
    sendMsg({ type: "kick_player", nickname });
    setMenuState("closed");
  }

  async function handleDisband() {
    sendMsg({ type: "disband_room" });
    localStorage.removeItem(HOST_SESSION_KEY);
    await fetch(`/api/room/${roomCode}/deactivate`, { method: "POST" }).catch(() => {});
    router.push("/");
  }

  const players = lobbyState?.players ?? [];
  const nonHostPlayers = players.filter((p) => !p.isHost);

  return (
    <main className={`min-h-screen ${t.bgPage} flex flex-col items-center px-4 py-8`}>
      <div className="w-full max-w-2xl">
        <div className="flex items-start justify-between mb-8">
          <div>
            <p className={`${t.textMuted} text-sm uppercase tracking-widest mb-1`}>Room Code</p>
            <h1 className={`text-5xl font-black ${t.textYellow} tracking-widest font-mono`}>{roomCode}</h1>
          </div>
          <div className="flex gap-2 mt-2">
            <a href={`/tv/${roomCode}`} target="_blank" rel="noopener noreferrer"
              className={`px-4 py-2 rounded-xl ${t.btnPrimary} font-semibold shadow`}>
              Open Shared TV Screen ↗
            </a>
            <button
              onClick={() => setMenuState("main")}
              className={`px-4 py-2 rounded-xl ${t.btnGhost} font-semibold`}
            >
              ⋯
            </button>
          </div>
        </div>

        {/* Menu overlay */}
        {menuState !== "closed" && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm"
            onClick={() => setMenuState("closed")}>
            <div className={`w-full max-w-sm ${t.bgSurface} rounded-2xl border ${t.borderSurface} p-6`}
              onClick={(e) => e.stopPropagation()}>

              {menuState === "main" && (
                <>
                  <h3 className="text-white font-bold text-lg mb-4">Host Menu</h3>
                  <div className="flex flex-col gap-3">
                    {nonHostPlayers.length > 0 && (
                      <button
                        onClick={() => setMenuState("kick")}
                        className={`w-full py-3 rounded-xl ${t.btnGhost} font-semibold text-base text-left px-4`}
                      >
                        👢 Kick Player
                      </button>
                    )}
                    <button
                      onClick={() => setMenuState("disband_confirm")}
                      className={`w-full py-3 rounded-xl ${t.btnDanger} font-semibold text-base text-left px-4`}
                    >
                      🗑 Disband Room
                    </button>
                    <button
                      onClick={() => setMenuState("closed")}
                      className={`w-full py-3 rounded-xl ${t.btnGhost} text-base`}
                    >
                      Cancel
                    </button>
                  </div>
                </>
              )}

              {menuState === "kick" && (
                <>
                  <h3 className="text-white font-bold text-lg mb-4">Kick Player</h3>
                  <div className="flex flex-col gap-2">
                    {nonHostPlayers.map((p) => (
                      <button
                        key={p.id}
                        onClick={() => handleKick(p.nickname)}
                        className={`w-full flex items-center gap-3 py-3 px-4 rounded-xl ${t.btnGhost} hover:bg-[#9a3558]/20 hover:border-[#9a3558]/40 hover:text-[#c94f7a] transition-all`}
                      >
                        <div className={`${resolveAvatarColor(p.nickname, p.emoji)} w-9 h-9 rounded-full flex items-center justify-center text-xl flex-shrink-0`}>
                          {resolveEmoji(p.nickname, p.emoji)}
                        </div>
                        <span className="font-semibold">{p.nickname}</span>
                      </button>
                    ))}
                    <button
                      onClick={() => setMenuState("main")}
                      className={`w-full py-3 rounded-xl ${t.btnGhost} text-base mt-1`}
                    >
                      Back
                    </button>
                  </div>
                </>
              )}

              {menuState === "disband_confirm" && (
                <>
                  <h3 className="text-white font-bold text-lg mb-2">Disband Room?</h3>
                  <p className={`${t.textMuted} text-sm mb-6`}>
                    This will remove all players and close the room. This cannot be undone.
                  </p>
                  <div className="flex flex-col gap-3">
                    <button
                      onClick={handleDisband}
                      className="w-full py-3 rounded-xl bg-[#9a3558] text-white font-bold text-base hover:bg-[#7e2b47] active:scale-95 transition-all"
                    >
                      Yes, Disband Room
                    </button>
                    <button
                      onClick={() => setMenuState("main")}
                      className={`w-full py-3 rounded-xl ${t.btnGhost} text-base`}
                    >
                      Cancel
                    </button>
                  </div>
                </>
              )}
            </div>
          </div>
        )}

        {/* Players */}
        <div className={`${t.bgSurface} rounded-2xl border ${t.borderSurface} shadow-xl p-6 mb-4`}>
          <div className="flex items-center justify-between mb-4">
            <h2 className="text-white font-bold text-xl">
              Players <span className={`${t.textCyan} font-mono`}>({nonHostPlayers.length})</span>
            </h2>
            <span className={`${t.textMuted} text-sm animate-pulse`}>Waiting for players...</span>
          </div>
          {nonHostPlayers.length === 0 ? (
            <p className={`${t.textMuted} text-center text-xl py-8`}>No players yet — share the room code!</p>
          ) : (
            <div className="flex flex-wrap gap-4">
              {nonHostPlayers.map((player) => (
                <PlayerAvatar
                  key={player.id}
                  player={player}
                  disconnected={(lobbyState?.disconnectedNicknames ?? []).includes(player.nickname)}
                />
              ))}
            </div>
          )}
        </div>

        {/* Game Settings */}
        <div className={`${t.bgSurface} rounded-2xl border ${t.borderSurface} shadow-xl p-6 mb-6`}>
          <h3 className={`${t.textMuted} text-sm uppercase tracking-widest mb-4`}>Game Settings</h3>
          <div className="flex flex-col gap-4">
            <SettingRow
              label="Questions"
              value={numQuestions}
              options={QUESTION_OPTIONS}
              onChange={(v) => { setNumQuestions(v); setHostPrompts((prev) => prev.slice(0, v)); }}
            />
            <SettingRow
              label="Answer time"
              value={phase1Time}
              options={TIME_OPTIONS}
              onChange={setPhase1Time}
            />
            <SettingRow
              label="Guess time"
              value={phase2Time}
              options={TIME_OPTIONS}
              onChange={setPhase2Time}
            />
            <div className="flex items-center gap-3">
              <span className="text-white text-sm font-medium whitespace-nowrap w-24 shrink-0">Questions by</span>
              <div className="flex gap-1.5 flex-1">
                {(["game_questions", "player_questions", "host_questions"] as const).map((mode) => {
                  const label = mode === "game_questions" ? "Game" : mode === "player_questions" ? "Players" : "Host";
                  return (
                    <button key={mode} onClick={() => setGameMode(mode)}
                      className={`flex-1 py-2 rounded-lg text-sm font-bold transition-all ${gameMode === mode ? "bg-[#7862FF] text-white" : `${t.btnGhost} ${t.textMuted}`}`}>
                      {label}
                    </button>
                  );
                })}
              </div>
            </div>
            <p className={`${t.textFaint} text-xs pl-[6.5rem]`}>
              {gameMode === "game_questions" && "Random questions from the built-in library"}
              {gameMode === "player_questions" && "Players submit questions before the game starts"}
              {gameMode === "host_questions" && "You enter all questions below before locking"}
            </p>
            {gameMode === "game_questions" && (
              <div className="flex items-center gap-3">
                <span className={`${t.textMuted} text-sm font-medium whitespace-nowrap w-24 shrink-0`}>Category</span>
                <div className="flex gap-1.5 flex-1">
                  {(["general", "coworkers", "hotseat"] as const).map((bank) => {
                    const meta = BANK_META[bank];
                    return (
                      <button key={bank} onClick={() => setQuestionBank(bank)}
                        className={`flex-1 py-2 rounded-lg text-sm font-bold transition-all ${questionBank === bank ? "bg-[#7862FF] text-white" : `${t.btnGhost} ${t.textMuted}`}`}>
                        {meta.emoji} {meta.label}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
            <div className="flex items-start gap-3">
              <span className="text-white text-sm font-medium whitespace-nowrap w-24 shrink-0 pt-0.5">Comeback</span>
              <button
                role="switch"
                aria-checked={comebackBoost}
                aria-label="Underdog Boost"
                onClick={() => setComebackBoost((v) => !v)}
                className={`w-10 h-6 rounded-full transition-colors relative shrink-0 ${comebackBoost ? "bg-[#7862FF]" : "bg-[#2a4a8a]"}`}
              >
                <span className={`absolute top-0.5 left-0.5 w-5 h-5 rounded-full bg-white shadow transition-transform ${comebackBoost ? "translate-x-4" : "translate-x-0"}`} />
              </button>
              <p className={`${t.textFaint} text-xs leading-snug`}>
                🔥 <span className="text-white font-semibold">Underdog Boost</span> — in the final rounds, last place earns ×{UNDERDOG_MULTIPLIER} points (bottom two with 6+ players)
              </p>
            </div>
          </div>
        </div>

        {gameMode === "host_questions" && (
          <HostQuestionPanel
            needed={numQuestions}
            questions={hostPrompts}
            onAdd={handleAddHostPrompts}
            onDelete={handleDeleteHostPrompt}
            onClear={handleClearHostPrompts}
            randomize={randomizeHostOrder}
            onToggleRandomize={() => setRandomizeHostOrder((v) => !v)}
          />
        )}

        {(() => {
          const notEnoughPlayers = nonHostPlayers.length < 2;
          const notEnoughHostQs = gameMode === "host_questions" && hostPrompts.length < numQuestions;
          const disabled = notEnoughPlayers || notEnoughHostQs;
          return (
            <>
              <button onClick={handleLock} disabled={disabled}
                className={`w-full py-4 rounded-2xl ${t.btnYellow} text-xl shadow-xl ${t.btnPrimaryDisabled}`}>
                Lock & Start Game
              </button>
              {notEnoughPlayers && (
                <p className={`${t.textFaint} text-sm text-center mt-2`}>Need at least 2 players to start</p>
              )}
              {!notEnoughPlayers && notEnoughHostQs && (
                <p className={`${t.textFaint} text-sm text-center mt-2`}>
                  Add {numQuestions - hostPrompts.length} more question{numQuestions - hostPrompts.length !== 1 ? "s" : ""} to start
                </p>
              )}
            </>
          );
        })()}
      </div>
    </main>
  );
}

function HostGuard() {
  const params = useParams();
  const roomCode = (params.roomCode as string).toUpperCase();
  const router = useRouter();

  // No token means this isn't a registered host session
  const token = useBrowserStorage("local", "consensus_host_token");
  const [checked, setChecked] = useState<"checking" | "ok" | "conflict" | "not_found">("checking");
  const status = token === undefined ? "checking" : !token ? "unauthorized" : checked;
  const setStatus = setChecked;

  useEffect(() => {
    if (!token) return;
    const savedRoom = (() => {
      try {
        const s = localStorage.getItem(HOST_SESSION_KEY);
        return s ? (JSON.parse(s) as { roomCode: string }).roomCode : null;
      } catch { return null; }
    })();

    // Check both Supabase (active flag) and PartyKit (in-memory host presence)
    fetch(`/api/room/${roomCode}`)
      .then((r) => r.json())
      .then((data: { exists: boolean; hostActive: boolean; active: boolean }) => {
        // Room was registered but someone else already has it active (different session)
        if (data.exists && data.hostActive) {
          // Allow through if this is our own saved session for this room
          if (savedRoom === roomCode) {
            setStatus("ok");
          } else {
            setStatus("conflict");
          }
          return;
        }
        // Room code has never been registered in Supabase
        if (data.active === false) {
          setStatus("not_found");
          return;
        }
        setStatus("ok");
      })
      .catch(() => setStatus("ok"));
  }, [roomCode, token, setStatus]);

  if (status === "checking") {
    return (
      <main className={`min-h-screen ${t.bgPage} flex items-center justify-center`}>
        <div className={`${t.textMuted} text-lg animate-pulse`}>Loading...</div>
      </main>
    );
  }

  if (status === "unauthorized") {
    return (
      <main className={`min-h-screen ${t.bgPage} flex flex-col items-center justify-center px-4`}>
        <div className={`w-full max-w-sm ${t.bgSurface} rounded-2xl border border-[#9a3558]/40 shadow-xl p-8 text-center`}>
          <p className="text-5xl mb-4">🔒</p>
          <h2 className="text-2xl font-black text-[#c94f7a] mb-2">Sign In Required</h2>
          <p className={`${t.textMuted} mb-6`}>You need to register before hosting a game.</p>
          <button
            onClick={() => router.push("/register")}
            className={`block w-full py-3 rounded-xl ${t.btnYellow} text-lg text-center`}
          >
            Go to Register
          </button>
        </div>
      </main>
    );
  }

  if (status === "not_found") {
    return (
      <main className={`min-h-screen ${t.bgPage} flex flex-col items-center justify-center px-4`}>
        <div className={`w-full max-w-sm ${t.bgSurface} rounded-2xl border border-[#9a3558]/40 shadow-xl p-8 text-center`}>
          <p className="text-5xl mb-4">🚫</p>
          <h2 className="text-2xl font-black text-[#c94f7a] mb-2">Room Not Found</h2>
          <p className={`${t.textMuted} mb-6`}>
            Room <span className="text-white font-mono font-bold">{roomCode}</span>{" "}doesn&apos;t exist or has ended.
          </p>
          <button
            onClick={() => router.push("/register")}
            className={`block w-full py-3 rounded-xl ${t.btnYellow} text-lg text-center`}
          >
            Create a New Room
          </button>
        </div>
      </main>
    );
  }

  if (status === "conflict") {
    return (
      <main className={`min-h-screen ${t.bgPage} flex flex-col items-center justify-center px-4`}>
        <div className={`w-full max-w-sm ${t.bgSurface} rounded-2xl border border-[#9a3558]/40 shadow-xl p-8 text-center`}>
          <p className="text-5xl mb-4">🚫</p>
          <h2 className="text-2xl font-black text-[#c94f7a] mb-2">Host Already Active</h2>
          <p className={`${t.textMuted} mb-6`}>
            Room <span className="text-white font-mono font-bold">{roomCode}</span> already has an active host.
          </p>
          <button
            onClick={() => router.push("/")}
            className={`block w-full py-3 rounded-xl ${t.btnYellow} text-lg text-center`}
          >
            Back to Home
          </button>
        </div>
      </main>
    );
  }

  return <HostContent roomCode={roomCode} />;
}

export default function HostPage() {
  return <HostGuard />;
}
