"use client";

export const dynamic = "force-dynamic";

import { useCallback, useEffect, useRef, useState } from "react";
import { useParams } from "next/navigation";
import { useParty } from "@/lib/useParty";
import { useCountdown } from "@/lib/useCountdown";
import { t, resolveAvatarColor, resolveEmoji } from "@/lib/theme";
import { useAudio } from "@/lib/useAudio";
import { DOUBLE_DOWN_THRESHOLD, FINAL_ROUND_DOUBLE_DOWN_MULTIPLIER, FINAL_ROUND_MULTIPLIER, UNDERDOG_MULTIPLIER, pickUnderdogs } from "@/lib/scoring";
import { podiumLayout } from "@/lib/podium";
import { COUNTDOWN_MS, FINAL_INTRO_MS, introStepAt, type IntroStep } from "@/lib/timing";
import type { GameState, PlayerScore } from "@/lib/types";

function joinNames(names: string[]): string {
  return names.length <= 1 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} & ${names[names.length - 1]}`;
}

/** "Last round — double points" announcement before the final question. */
function FinalRoundIntro({ game, onStart }: { game: GameState; onStart?: () => void }) {
  const secsLeft = useCountdown(game.phaseEndsAt);
  const pct = Math.min(100, Math.max(0, 100 - (secsLeft * 1000 / FINAL_INTRO_MS) * 100));
  // Sound once, when the announcement starts (not when the TV joins it late)
  const [live] = useState(() => secsLeft * 1000 > FINAL_INTRO_MS - 600);
  const playedRef = useRef(false);
  useEffect(() => {
    if (!live || playedRef.current) return;
    playedRef.current = true;
    onStart?.();
  }, [live, onStart]);

  return (
    <div className="flex flex-col flex-1 items-center justify-center gap-6 px-16 text-center">
      {/* JumpWord's letters start invisible and rely on this animation */}
      <style>{`
        @keyframes wordJump {
          0%   { transform: translateY(20px) scale(0.8); opacity: 0; }
          60%  { transform: translateY(-8px) scale(1.15); opacity: 1; }
          80%  { transform: translateY(3px) scale(0.97); opacity: 1; }
          100% { transform: translateY(0) scale(1); opacity: 1; }
        }
      `}</style>
      <p className="text-[#ffb870] text-2xl font-bold uppercase tracking-[0.3em]">
        Round {game.round} of {game.totalRounds}
      </p>
      <h2 className="text-8xl font-black leading-none">
        <JumpWord word="LAST ROUND" color="white" delay={100} />
      </h2>
      <p className={`${t.textYellow} text-5xl font-black`}>Worth double points</p>
      <div className="flex flex-wrap justify-center gap-4 mt-2">
        <span className="rounded-full border-2 border-[#f6dc53]/50 bg-[#f6dc53]/10 px-6 py-2 text-2xl font-bold text-white">
          🏁 Every point ×{FINAL_ROUND_MULTIPLIER}
        </span>
        <span className="rounded-full border-2 border-[#f6dc53]/50 bg-[#f6dc53]/10 px-6 py-2 text-2xl font-bold text-white">
          ⚡ Double Down pays ×{FINAL_ROUND_DOUBLE_DOWN_MULTIPLIER} ({DOUBLE_DOWN_THRESHOLD}+ pts)
        </span>
      </div>
      <div className="w-[28rem] h-2 rounded-full bg-white/10 overflow-hidden mt-6">
        <div className="h-full bg-[#f6dc53]" style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}

/** TV chip during the final question. */
function FinalRoundCallout({ game }: { game: GameState }) {
  if (game.round < game.totalRounds) return null;
  return (
    <div className="rounded-2xl border-2 border-[#f6dc53]/60 bg-[#f6dc53]/10 px-6 py-2">
      <p className={`${t.textYellow} text-2xl font-black`}>
        🏁 Last round: double points · ⚡ Double Down pays ×{FINAL_ROUND_DOUBLE_DOWN_MULTIPLIER}
      </p>
    </div>
  );
}

/** TV callout while the Underdog Boost is live this round. */
function UnderdogCallout({ game }: { game: GameState }) {
  if (game.underdogs.length === 0) return null;
  const firstComebackRound = game.round === game.comebackFromRound;
  return (
    <div className="rounded-2xl border-2 border-[#ff9f43]/60 bg-[#ff9f43]/15 px-6 py-2">
      <p className="text-[#ffb870] text-2xl font-black">
        🔥 {firstComebackRound ? "Comeback rounds! " : ""}Underdog Boost: {joinNames(game.underdogs)} ×{UNDERDOG_MULTIPLIER}
      </p>
    </div>
  );
}

function CircleTimer({ secs, total }: { secs: number; total: number }) {
  const pct = total > 0 ? secs / total : 0;
  const r = 44;
  const circ = 2 * Math.PI * r;
  const dash = circ * pct;
  const urgent = secs <= 5;

  return (
    <div className="relative w-28 h-28">
      <svg className="-rotate-90 w-full h-full" viewBox="0 0 112 112">
        <circle cx="56" cy="56" r={r} fill="none" stroke="#0f2660" strokeWidth="8" />
        <circle
          cx="56" cy="56" r={r} fill="none"
          stroke={urgent ? "#c94f7a" : t.timerNormal}
          strokeWidth="8"
          strokeDasharray={`${dash} ${circ}`}
          className="transition-all duration-300"
        />
      </svg>
      <span className={`absolute inset-0 flex items-center justify-center font-black text-3xl ${urgent ? "text-[#c94f7a]" : t.textPrimary}`}>
        {Math.ceil(secs)}
      </span>
    </div>
  );
}

function AnswerBar({ label, value, pct, color, isWinner, barHeight = "h-8", showIcon = true }: { label: string; value: number | string; pct: number; color: string; isWinner?: boolean; barHeight?: string; showIcon?: boolean }) {
  const safePct = Number.isFinite(pct) ? pct : 0;
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const timer = setTimeout(() => setWidth(safePct), 100);
    return () => clearTimeout(timer);
  }, [safePct]);

  return (
    <div className={`contents ${isWinner ? "opacity-100" : "opacity-60"}`}>
      <span className={`text-white font-bold text-xl text-right whitespace-nowrap self-center ${isWinner ? t.textTeal : ""}`}>
        {label}
      </span>
      <div className={`relative ${barHeight} bg-[#2a4a8a] rounded-xl overflow-hidden`}>
        <div
          className={`absolute left-0 top-0 h-full ${color} rounded-xl transition-all duration-1000 ease-out`}
          style={{ width: `${width}%` }}
        />
        <span className="absolute right-3 top-1/2 -translate-y-1/2 z-10 font-black text-xl text-white">
          {value}{safePct > 0 ? ` (${Math.round(safePct)}%)` : ""}
        </span>
      </div>
      <span className="w-12 text-center text-4xl self-center">
        {showIcon ? (isWinner ? <span className={t.textTeal}>✔</span> : <span className="text-[#e03060] -ml-0.5" style={{marginLeft: "-2px"}}>✗</span>) : null}
      </span>
    </div>
  );
}

function GameOverIntro({ onDone }: { onDone: () => void }) {
  const [step, setStep] = useState<"gameover" | "crossfade" | "consensus" | "fadeout">("gameover");

  useEffect(() => {
    const timers = [
      setTimeout(() => setStep("crossfade"), 2000),
      setTimeout(() => setStep("consensus"), 2500),
      setTimeout(() => setStep("fadeout"), 4500),
      setTimeout(() => onDone(), 5000),
    ];
    return () => timers.forEach(clearTimeout);
  }, [onDone]);

  const showGameOver = step === "gameover";
  const showConsensus = step === "consensus";

  return (
    <div
      className={`absolute inset-0 z-50 flex flex-col items-center justify-center ${t.bgPage} transition-opacity duration-500`}
      style={{ opacity: step === "fadeout" ? 0 : 1 }}
    >
      <div
        className="flex flex-col items-center gap-6 text-center transition-all duration-500"
        style={{ opacity: showGameOver ? 1 : 0, transform: showGameOver ? "translateY(0)" : "translateY(-20px)" }}
      >
        <p className="text-6xl">🏆</p>
        <p className={`font-black ${t.textYellow} text-center`} style={{ fontSize: "5rem", lineHeight: 1 }}>
          Game Over!
        </p>
      </div>
      <div
        className="absolute flex flex-col items-center gap-6 text-center transition-all duration-500"
        style={{ opacity: showConsensus ? 1 : 0, transform: showConsensus ? "translateY(0)" : "translateY(24px)" }}
      >
        <p className="text-6xl">🤔</p>
        <p className={`font-black text-white text-center`} style={{ fontSize: "3.5rem", lineHeight: 1.1 }}>
          Who figured out<br />the consensus?
        </p>
      </div>
    </div>
  );
}

const RULES = [
  { icon: "💬", color: "#7862FF", label: "Phase 1", title: "Answer", body: "Every round, answer the question honestly for yourself." },
  { icon: "🔮", color: "#4dd9d2", label: "Phase 2", title: "Predict", body: "Guess what the majority of the group answered." },
  { icon: "⚡", color: "#f6dc53", label: "Bonus", title: "Double Down", body: `One Double Down per game: score ${DOUBLE_DOWN_THRESHOLD}+ for ×2 points (×${FINAL_ROUND_DOUBLE_DOWN_MULTIPLIER} in the last round) — fall short and you get 0!` },
];

function JumpWord({ word, color, delay = 0 }: { word: string; color: string; delay?: number }) {
  return (
    <span className="inline-flex gap-[0.05em]" aria-label={word}>
      {word.split("").map((ch, i) => (
        <span
          key={i}
          className="inline-block font-black"
          style={{
            color,
            animation: `wordJump 0.5s ease-out forwards`,
            animationDelay: `${delay + i * 60}ms`,
            opacity: 0,
          }}
        >
          {ch === " " ? "\u00A0" : ch}
        </span>
      ))}
    </span>
  );
}

const SLIDE_STEPS: readonly IntroStep[] = ["rules0", "rules1", "rules2", "tagline_in"];

/**
 * Round-1 intro (rules slides, tagline, 3‑2‑1), timed from the server's countdown deadline, so a
 * TV that opens late or reloads joins at the right slide and the "1" ends as round 1 starts.
 */
function CountdownOverlay({ phaseEndsAt, onDigit, onSlide }: { phaseEndsAt: number | null; onDigit?: (d: 1 | 2 | 3) => void; onSlide?: () => void }) {
  const elapsed = COUNTDOWN_MS - useCountdown(phaseEndsAt) * 1000;
  const { step, startedAt } = introStepAt(elapsed);

  // Each step's sound plays once, and only if we reached it live (not when joining mid-step)
  const [entered, setEntered] = useState<{ step: IntroStep; live: boolean } | null>(null);
  if (entered?.step !== step) setEntered({ step, live: elapsed - startedAt < 400 });
  const playedRef = useRef<IntroStep | null>(null);
  useEffect(() => {
    if (!entered?.live || playedRef.current === entered.step) return;
    playedRef.current = entered.step;
    if (SLIDE_STEPS.includes(entered.step)) onSlide?.();
    else if (entered.step === "3" || entered.step === "2" || entered.step === "1") onDigit?.(Number(entered.step) as 1 | 2 | 3);
  }, [entered, onSlide, onDigit]);

  const ruleIndex = step === "rules0" ? 0 : step === "rules1" ? 1 : step === "rules2" ? 2 : null;
  const isRules = ruleIndex !== null || step === "rules_out";
  const isTagline = step === "tagline_in" || step === "tagline_out";
  const digit = step === "3" ? "3" : step === "2" ? "2" : step === "1" ? "1" : null;
  const rule = ruleIndex !== null ? RULES[ruleIndex] : null;

  if (step === "done") return null;

  return (
    <div className={`absolute inset-0 z-50 flex flex-col items-center justify-center ${t.bgPage} overflow-hidden`}>
      <style>{`
        @keyframes countdownPop {
          0%   { transform: scale(1.6); opacity: 0; }
          20%  { transform: scale(1.0); opacity: 1; }
          70%  { transform: scale(1.0); opacity: 1; }
          100% { transform: scale(0.7); opacity: 0; }
        }
        @keyframes ruleSlideIn {
          0%   { transform: translateY(40px) scale(0.95); opacity: 0; }
          100% { transform: translateY(0) scale(1); opacity: 1; }
        }
        @keyframes wordJump {
          0%   { transform: translateY(20px) scale(0.8); opacity: 0; }
          60%  { transform: translateY(-8px) scale(1.15); opacity: 1; }
          80%  { transform: translateY(3px) scale(0.97); opacity: 1; }
          100% { transform: translateY(0) scale(1); opacity: 1; }
        }
      `}</style>

      {/* Rules cards */}
      {isRules && rule && (
        <div
          key={ruleIndex}
          className="flex flex-col items-center gap-5 text-center px-16"
          style={{ animation: "ruleSlideIn 0.4s ease-out forwards" }}
        >
          {/* Card */}
          <div className="rounded-2xl px-14 py-8 flex flex-col items-center gap-4"
            style={{ background: `${rule.color}18`, border: `2px solid ${rule.color}44` }}>
            <span style={{ fontSize: "4rem" }}>{rule.icon}</span>
            <div>
              <p className="text-2xl font-bold uppercase tracking-widest mb-2" style={{ color: rule.color }}>{rule.label}</p>
              <p className="text-5xl mb-4" style={{ lineHeight: 1.1 }}>
                <JumpWord key={`${ruleIndex}-title`} word={rule.title} color="white" delay={200} />
              </p>
              <p className="text-2xl text-white max-w-xl leading-snug">{rule.body}</p>
            </div>
          </div>
          {/* Step dots */}
          <div className="flex gap-3">
            {RULES.map((_, i) => (
              <div key={i} className="w-3 h-3 rounded-full transition-all duration-300"
                style={{ background: i === ruleIndex ? rule.color : "#2a4a8a" }} />
            ))}
          </div>
        </div>
      )}

      {/* Tagline */}
      {isTagline && (
        <div
          className="flex flex-col items-center gap-4 transition-all duration-500"
          style={{
            opacity: step === "tagline_in" ? 1 : 0,
            transform: step === "tagline_in" ? "scale(1) translateY(0)" : "scale(0.9) translateY(-20px)",
          }}
        >
          <span className="text-8xl">🎯</span>
          <p className="text-5xl font-black text-white text-center leading-tight">
            Ready to read<br />the room?
          </p>
        </div>
      )}

      {/* Digit countdown */}
      {digit && (
        <div key={digit} className="flex items-center justify-center"
          style={{ animation: "countdownPop 0.9s ease-out forwards" }}>
          <span className="font-black leading-none" style={{
            fontSize: "20rem",
            color: digit === "3" ? "#7862FF" : digit === "2" ? "#4dd9d2" : "#f6dc53",
            textShadow: `0 0 80px ${digit === "3" ? "#7862FF88" : digit === "2" ? "#4dd9d288" : "#f6dc5388"}`,
          }}>
            {digit}
          </span>
        </div>
      )}
    </div>
  );
}

// Pre-computed pseudo-random values (avoids clustering from simple modulo math)
const FLOAT_QS = [
  // Left band: 1–20%
  { id:  0, left: "2%",  size: "1.2rem", duration: "7.1s", delay: "-1.3s", opacity: 0.22 },
  { id:  1, left: "8%",  size: "3.4rem", duration: "5.8s", delay: "-4.1s", opacity: 0.30 },
  { id:  2, left: "14%", size: "2.0rem", duration: "8.3s", delay: "-2.7s", opacity: 0.20 },
  { id:  3, left: "5%",  size: "4.2rem", duration: "6.4s", delay: "-5.9s", opacity: 0.15 },
  { id:  4, left: "17%", size: "1.6rem", duration: "9.0s", delay: "-0.8s", opacity: 0.28 },
  { id:  5, left: "11%", size: "2.8rem", duration: "6.9s", delay: "-3.5s", opacity: 0.35 },
  { id:  6, left: "3%",  size: "0.9rem", duration: "7.6s", delay: "-6.2s", opacity: 0.18 },
  { id:  7, left: "19%", size: "3.8rem", duration: "5.3s", delay: "-1.9s", opacity: 0.25 },
  { id:  8, left: "7%",  size: "1.4rem", duration: "8.7s", delay: "-4.6s", opacity: 0.32 },
  { id:  9, left: "15%", size: "2.5rem", duration: "6.1s", delay: "-7.0s", opacity: 0.19 },
  { id: 10, left: "10%", size: "4.5rem", duration: "7.4s", delay: "-2.2s", opacity: 0.14 },
  { id: 11, left: "4%",  size: "1.9rem", duration: "5.6s", delay: "-5.3s", opacity: 0.27 },
  // Right band: 80–98%
  { id:100, left: "98%", size: "2.1rem", duration: "6.8s", delay: "-3.1s", opacity: 0.23 },
  { id:101, left: "83%", size: "3.7rem", duration: "8.1s", delay: "-0.5s", opacity: 0.31 },
  { id:102, left: "91%", size: "1.1rem", duration: "7.3s", delay: "-5.7s", opacity: 0.20 },
  { id:103, left: "86%", size: "4.0rem", duration: "5.9s", delay: "-2.4s", opacity: 0.16 },
  { id:104, left: "96%", size: "2.6rem", duration: "9.2s", delay: "-6.8s", opacity: 0.29 },
  { id:105, left: "81%", size: "1.7rem", duration: "6.5s", delay: "-1.1s", opacity: 0.36 },
  { id:106, left: "94%", size: "3.2rem", duration: "7.8s", delay: "-4.4s", opacity: 0.17 },
  { id:107, left: "88%", size: "0.9rem", duration: "5.4s", delay: "-7.2s", opacity: 0.24 },
  { id:108, left: "80%", size: "2.9rem", duration: "8.6s", delay: "-3.8s", opacity: 0.33 },
  { id:109, left: "93%", size: "1.5rem", duration: "6.2s", delay: "-0.3s", opacity: 0.21 },
  { id:110, left: "85%", size: "4.3rem", duration: "7.0s", delay: "-5.1s", opacity: 0.13 },
  { id:111, left: "97%", size: "2.3rem", duration: "5.7s", delay: "-2.9s", opacity: 0.26 },
];

function FloatingQuestionMarks() {
  return (
    <div className="absolute inset-0 overflow-hidden pointer-events-none" aria-hidden>
      <style>{`
        @keyframes floatQ {
          0%   { transform: translateY(-10vh) rotate(-8deg); opacity: 0; }
          10%  { opacity: 1; }
          60%  { opacity: 1; }
          100% { transform: translateY(-70vh) rotate(8deg); opacity: 0; }
        }
      `}</style>
      {FLOAT_QS.map((q) => (
        <span
          key={q.id}
          className="absolute bottom-0 font-black select-none"
          style={{
            left: q.left,
            fontSize: q.size,
            color: `rgba(120,98,255,${q.opacity})`,
            animation: `floatQ ${q.duration} ${q.delay} ease-in-out infinite`,
          }}
        >?</span>
      ))}
    </div>
  );
}

function QuestionSubmissionView({ game }: { game: GameState }) {
  return (
    <div className="relative flex flex-col items-center justify-center flex-1 gap-6 text-center px-8">
      <FloatingQuestionMarks />
      <p className={`${t.textCyan} text-3xl font-bold uppercase tracking-widest`}>Submit your best questions!</p>
      <div className="flex items-baseline gap-3">
        <span className={`font-black ${t.textYellow}`} style={{ fontSize: "10rem", lineHeight: 1 }}>
          {game.submittedQuestionCount}
        </span>
        <span className="text-white font-black text-5xl">/ {game.totalRounds}</span>
      </div>
      <p className={`${t.textMuted} text-xl`}>questions submitted</p>
    </div>
  );
}

function Phase1View({ game }: { game: GameState }) {
  const total = game.phase1Duration;
  const countdown = useCountdown(game.phaseEndsAt);
  const frozenSecs = game.paused ? (game.pausedTimeRemaining ?? 0) / 1000 : countdown;

  return (
    <div className="flex flex-col items-center justify-center flex-1 gap-4 px-8 text-center">
      <div className="flex flex-col items-center gap-2">
        <p className="text-[#a99dff] text-3xl font-bold uppercase tracking-widest">Phase One: Answer</p>
        <h2 className="text-3xl font-semibold text-white leading-tight max-w-2xl mt-2">
          {game.prompt!.text}
        </h2>
      </div>
      <FinalRoundCallout game={game} />
      <UnderdogCallout game={game} />

      {game.prompt!.type === "binary" && (
        <p className="text-4xl font-black tracking-widest mt-1">
          <span className="text-[#e03060]">NO</span>
          <span className="text-white mx-3">/</span>
          <span className="text-[#25a59f]">YES</span>
        </p>
      )}

      {game.prompt!.type === "multiple_choice" && (
        <div className="flex flex-col gap-3 w-full max-w-lg mt-2">
          {game.prompt!.options!.map((opt, i) => {
            const c = t.answerChoiceColors[i % t.answerChoiceColors.length];
            return (
              <div key={i} className={`${c.bg} rounded-2xl px-6 py-3 text-xl font-semibold flex items-center gap-3`}>
                <span className={`${c.text} opacity-40 font-black text-2xl shrink-0`}>{String.fromCharCode(65 + i)}.</span>
                <span className={c.text}>{opt}</span>
              </div>
            );
          })}
        </div>
      )}

      {game.prompt!.type === "scale" && (
        <div className="w-full max-w-2xl mt-6 mb-4">
          <div className="flex justify-between mb-2 px-1">
            <span className={`${t.textMuted} text-xl font-semibold`}>1 — {game.prompt!.labelLow ?? ""}</span>
            <span className={`${t.textMuted} text-xl font-semibold`}>{game.prompt!.labelHigh ?? ""} — 10</span>
          </div>
          <div className="h-3 bg-[#2a4a8a] rounded-full" />
        </div>
      )}

      <div className={`flex flex-col items-center gap-3 ${game.prompt!.type !== "multiple_choice" ? "mt-6" : ""}`}>
        <div className="relative">
          <CircleTimer secs={frozenSecs} total={total} />
          {game.paused && (
            <div className="absolute inset-0 flex items-center justify-center">
              <span className={`text-3xl font-black ${t.textYellow} animate-pulse`}>⏸</span>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function Phase2View({ game }: { game: GameState }) {
  const total = game.phase2Duration;
  const countdown = useCountdown(game.phaseEndsAt);
  const frozenSecs = game.paused ? (game.pausedTimeRemaining ?? 0) / 1000 : countdown;

  return (
    <div className="flex flex-col items-center justify-center flex-1 gap-4 px-8 text-center">
      <div className="flex flex-col items-center gap-2">
        <p className={`${t.textCyan} text-3xl font-bold uppercase tracking-widest`}>Phase Two: Predict</p>
        <h2 className="text-3xl font-semibold text-white leading-tight max-w-2xl mt-2">
          {game.prompt!.text}
        </h2>
      </div>
      <FinalRoundCallout game={game} />
      <UnderdogCallout game={game} />

      {game.prompt!.type === "scale" && (
        <div className="w-full max-w-2xl mt-6 mb-4">
          <div className="flex justify-between mb-2 px-1">
            <span className={`${t.textMuted} text-xl font-semibold`}>1 — {game.prompt!.labelLow ?? ""}</span>
            <span className={`${t.textMuted} text-xl font-semibold`}>{game.prompt!.labelHigh ?? ""} — 10</span>
          </div>
          <div className="h-3 bg-[#2a4a8a] rounded-full" />
        </div>
      )}

      <div className="relative mt-6">
        <CircleTimer secs={frozenSecs} total={total} />
        {game.paused && (
          <div className="absolute inset-0 flex items-center justify-center">
            <span className={`text-3xl font-black ${t.textYellow} animate-pulse`}>⏸</span>
          </div>
        )}
      </div>
    </div>
  );
}

function Phase3View({ game }: { game: GameState }) {
  const result = game.roundResult!;
  const prompt = result.prompt;
  const N = game.phase1AnsweredCount || game.N;

  if (game.phase1AnsweredCount === 0) {
    return (
      <div className="flex flex-col flex-1 items-center justify-center gap-6 px-8 text-center">
        <span className="text-7xl">🦗</span>
        <h2 className="text-3xl font-semibold text-white leading-tight max-w-2xl">
          {prompt.text}
        </h2>
        <p className={`${t.textMuted} text-2xl`}>Nobody answered this round.</p>
      </div>
    );
  }

  if (prompt.type === "binary") {
    const yesCount = Number(result.actualResult);
    const noCount = N - yesCount;
    const yesPct = N > 0 ? (yesCount / N) * 100 : 0;
    const noPct = N > 0 ? (noCount / N) * 100 : 0;

    return (
      <div className="flex flex-col flex-1 items-center px-8 py-8 gap-4">
        <div className="text-center">
          <p className={`${t.textYellow} text-3xl font-black uppercase tracking-widest mb-2`}>The Consensus Was...</p>
          <h2 className="text-3xl font-semibold text-white leading-tight max-w-2xl mx-auto">
            {prompt.text}
          </h2>
        </div>

        <div className="grid gap-3 w-full max-w-xl mx-auto mt-6" style={{ gridTemplateColumns: "auto 1fr auto" }}>
          <AnswerBar label="YES" value={yesCount} pct={yesPct} color="bg-[#25a59f]" isWinner={yesCount >= noCount} barHeight="h-12" showIcon={false} />
          <AnswerBar label="NO" value={noCount} pct={noPct} color="bg-[#9a3558]" isWinner={noCount > yesCount} barHeight="h-12" showIcon={false} />
        </div>

        <p className="text-white text-3xl text-center">
          <span className={`${t.textYellow} font-black`}>{yesCount}</span> <span className="font-normal">out of</span> <span className={`${t.textYellow} font-black`}>{N}</span> <span className="font-normal">said YES</span>
        </p>

        <ResultFooter result={result} />
      </div>
    );
  }

  if (prompt.type === "multiple_choice") {
    const counts: Record<string, number> = {};
    prompt.options!.forEach((opt) => { counts[opt] = 0; });
    Object.values(result.phase1Answers).forEach((v) => {
      if (counts[String(v)] !== undefined) counts[String(v)]++;
    });
    const winners = new Set(String(result.actualResult).split("|"));

    return (
      <div className="flex flex-col flex-1 items-center px-8 py-8 gap-8">
        <div className="text-center">
          <p className={`${t.textYellow} text-3xl font-black uppercase tracking-widest mb-2`}>The Consensus Was...</p>
          <h2 className="text-3xl font-semibold text-white leading-tight max-w-2xl mx-auto">
            {prompt.text}
          </h2>
        </div>

        <div className="grid gap-4 w-full max-w-xl mx-auto mt-1" style={{ gridTemplateColumns: "auto 1fr auto" }}>
          {prompt.options!.map((opt, i) => {
            const count = counts[opt] ?? 0;
            const pct = N > 0 ? (count / N) * 100 : 0;
            return (
              <AnswerBar
                key={opt}
                label={opt}
                value={count}
                pct={pct}
                color={t.answerBarColors[i % t.answerBarColors.length]}
                isWinner={winners.has(opt)}
                barHeight="h-10"
              />
            );
          })}
        </div>

        <ResultFooter result={result} />
      </div>
    );
  }

  // Scale
  const avg = Number(result.actualResult);

  return (
    <div className="flex flex-col flex-1 items-center px-8 py-8 gap-8">
      <div className="text-center">
        <p className={`${t.textYellow} text-3xl font-black uppercase tracking-widest mb-2`}>The Consensus Was...</p>
        <h2 className="text-3xl font-semibold text-white leading-tight max-w-2xl mx-auto">
          {prompt.text}
        </h2>
      </div>

      <div className="max-w-2xl mx-auto w-full mt-0">
        <div className="flex justify-between mb-2 px-1">
          <span className={`${t.textMuted} text-xl font-semibold`}>{prompt.labelLow ?? "1"}</span>
          <span className={`${t.textMuted} text-xl font-semibold`}>{prompt.labelHigh ?? "10"}</span>
        </div>
        <div className="relative h-12 bg-[#2a4a8a] rounded-2xl overflow-hidden">
          <ScaleBar avg={avg} />
        </div>
        <div className="text-center mt-8">
          <p className={`${t.textMuted} text-2xl uppercase tracking-widest mb-1`}>Average Answer:</p>
          <span className={`${t.textYellow} text-6xl font-black`}>{avg.toFixed(1)}</span>
          <span className={`${t.textMuted} text-2xl`}> / 10</span>
        </div>
      </div>

      <ResultFooter result={result} />
    </div>
  );
}

function ScaleBar({ avg }: { avg: number }) {
  const pct = ((avg - 1) / 9) * 100;
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const timer = setTimeout(() => setWidth(pct), 200);
    return () => clearTimeout(timer);
  }, [pct]);
  // Gradient always spans full 1–10 range; clip to actual avg position
  // So at 5/10 (50%) the fill ends halfway through the purple→yellow gradient
  return (
    <div
      className="absolute left-0 top-0 h-full rounded-2xl transition-all duration-1500 ease-out overflow-hidden"
      style={{ width: `${width}%` }}
    >
      <div className="absolute inset-y-0 left-0 rounded-2xl" style={{ width: `${10000 / Math.max(pct, 1)}%`, background: "linear-gradient(to right, #7862FF, #f6dc53)" }} />
    </div>
  );
}

function ResultFooter({ result }: { result: NonNullable<GameState["roundResult"]> }) {
  const topScorers = Object.entries(result.scores)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3);

  const boosted = (result.underdogs ?? []).filter((n) => (result.scores[n] ?? 0) > 0);

  return (
    <div className="flex flex-wrap items-start gap-6 mt-2">
      {result.finalRound && (
        <div className="rounded-2xl border border-[#f6dc53]/50 bg-[#f6dc53]/10 px-5 py-3">
          <p className={`${t.textYellow} text-sm uppercase tracking-widest mb-2`}>🏁 Last round</p>
          <p className="text-white font-semibold text-lg">All points ×{FINAL_ROUND_MULTIPLIER}</p>
        </div>
      )}
      {boosted.length > 0 && (
        <div className="rounded-2xl border border-[#ff9f43]/50 bg-[#ff9f43]/10 px-5 py-3">
          <p className="text-[#ffb870] text-sm uppercase tracking-widest mb-2">🔥 Underdog Boost</p>
          <p className="text-white font-semibold text-lg">
            {boosted.map((n) => `${n} +${result.scores[n]}`).join(" · ")}
          </p>
        </div>
      )}
      {topScorers.length > 0 && (
        <div className={`${t.bgSurface}/50 border ${t.borderSurface} rounded-2xl px-5 py-3 flex-1`}>
          <p className={`${t.textMuted} text-sm uppercase tracking-widest mb-2`}>Top This Round</p>
          <div className="flex gap-4 flex-wrap">
            {topScorers.map(([name, pts]) => (
              <div key={name} className="flex items-center gap-2">
                <div className={`${resolveAvatarColor(name)} w-8 h-8 rounded-full flex items-center justify-center text-lg`}>
                  {resolveEmoji(name)}
                </div>
                <span className="text-white font-semibold text-lg">{name}</span>
                <span className={`${t.textTeal} font-black text-lg`}>+{pts}</span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function useCountUp(target: number, from: number, duration = 2000, delay = 1400): number {
  // Value is tagged with the animation it belongs to, so a new target restarts from `from`
  const key = `${from}->${target}`;
  const [state, setState] = useState({ key, value: from });

  useEffect(() => {
    let raf: number | null = null;
    let start: number | null = null;
    const step = (ts: number) => {
      if (start === null) start = ts;
      const progress = Math.min((ts - start) / duration, 1);
      const eased = 1 - Math.pow(1 - progress, 3);
      setState({ key: `${from}->${target}`, value: Math.round(from + (target - from) * eased) });
      if (progress < 1) raf = requestAnimationFrame(step);
    };
    const timer = setTimeout(() => { raf = requestAnimationFrame(step); }, delay);
    return () => {
      clearTimeout(timer);
      if (raf !== null) cancelAnimationFrame(raf);
    };
  }, [target, from, duration, delay]);

  return state.key === key ? state.value : from;
}

// rem, not px, so rows scale with the TV zoom (root font-size)
const ROW_H = 5;
const ROW_GAP = 0.75;

function LeaderboardRow({
  player,
  newRankIndex,
  prevRankIndex,
  sorted,
  countUpDelay,
  onScoreTick,
  boosted,
}: {
  player: GameState["leaderboard"][0];
  boosted: boolean;
  newRankIndex: number;
  prevRankIndex: number;
  sorted: boolean;
  countUpDelay: number;
  onScoreTick?: () => void;
}) {
  const prevTotal = player.total - player.roundScore;
  const animatedTotal = useCountUp(player.total, prevTotal, 1800, countUpDelay);
  const prevAnimatedRef = useRef(prevTotal);
  useEffect(() => {
    if (animatedTotal !== prevAnimatedRef.current) {
      prevAnimatedRef.current = animatedTotal;
      onScoreTick?.();
    }
  }, [animatedTotal, onScoreTick]);
  const isTop = newRankIndex === 0;

  const prevY = prevRankIndex * (ROW_H + ROW_GAP);
  const newY = newRankIndex * (ROW_H + ROW_GAP);
  const moved = prevRankIndex !== newRankIndex;

  return (
    <div
      style={{
        position: "absolute",
        top: 0,
        left: 0,
        right: 0,
        height: `${ROW_H}rem`,
        transform: `translateY(${sorted ? newY : prevY}rem)`,
        transition: sorted && moved ? "transform 0.7s cubic-bezier(0.4,0,0.2,1)" : "none",
        zIndex: sorted && moved ? 2 : 1,
      }}
    >
      <div
        className={`flex items-center gap-4 rounded-2xl px-6 h-full ${
          isTop
            ? "bg-[#7862FF]/20 border-2 border-[#7862FF]/60"
            : `${t.bgSurface}/60 border ${t.borderSurface}`
        }`}
      >
        <span className={`font-black text-2xl w-8 ${isTop ? "text-white" : t.textMuted}`}>
          #{player.rank}
        </span>
        <div className={`${resolveAvatarColor(player.nickname, player.emoji)} w-12 h-12 rounded-full flex items-center justify-center text-2xl`}>
          {resolveEmoji(player.nickname, player.emoji)}
        </div>
        <span className={`font-bold text-xl flex-1 text-white`}>
          {player.nickname}
        </span>
        {player.roundScore > 0 && (
          <span className={`${t.textTeal} font-bold text-lg`}>
            {boosted && <span className="text-[#ffb870] mr-1" title={`Underdog Boost ×${UNDERDOG_MULTIPLIER}`}>🔥</span>}
            +{player.roundScore}
          </span>
        )}
        <span className={`font-black text-2xl tabular-nums text-white`}>
          {animatedTotal}
        </span>
      </div>
    </div>
  );
}

function LeaderboardView({ game, title, onScoreTick }: { game: GameState; title: string; onScoreTick?: () => void }) {
  const board = game.leaderboard;

  // Rows start in last round's order (total - roundScore), then slide to the new order
  const prevOrder = [...board]
    .sort((a, b) => (b.total - b.roundScore) - (a.total - a.roundScore))
    .map((p) => p.nickname);
  const boardKey = board.map((p) => p.nickname + p.total).join(",");
  const [sortedKey, setSortedKey] = useState<string | null>(null);
  const sorted = sortedKey === boardKey;

  useEffect(() => {
    const id = setTimeout(() => setSortedKey(boardKey), 2000);
    return () => clearTimeout(id);
  }, [boardKey]);

  // Preview who the server will boost next round (same rule, same standings)
  const nextUnderdogs =
    game.comebackBoost && game.round + 1 >= game.comebackFromRound && game.round < game.totalRounds
      ? pickUnderdogs(board)
      : [];
  const totalH = board.length * ROW_H + Math.max(0, board.length - 1) * ROW_GAP;

  return (
    <div className="flex flex-col flex-1 px-16 py-8 gap-6">
      <h2 className={`text-4xl font-black ${t.textCyan} text-center`}>{title}</h2>

      <div className="max-w-2xl mx-auto w-full" style={{ position: "relative", height: `${totalH}rem` }}>
        {board.map((player) => {
          const prevRankIndex = prevOrder.indexOf(player.nickname);
          const newRankIndex = board.indexOf(player);
          return (
            <LeaderboardRow
              key={player.nickname}
              player={player}
              newRankIndex={newRankIndex}
              prevRankIndex={prevRankIndex === -1 ? newRankIndex : prevRankIndex}
              sorted={sorted}
              countUpDelay={2100}
              onScoreTick={onScoreTick}
              boosted={(game.roundResult?.underdogs ?? []).includes(player.nickname)}
            />
          );
        })}
      </div>

      {game.phase === "leaderboard" && nextUnderdogs.length > 0 && (
        <p className="text-[#ffb870] text-center text-2xl font-black mt-2">
          🔥 {game.round + 1 === game.comebackFromRound ? "Comeback rounds begin! " : ""}
          {joinNames(nextUnderdogs)} {nextUnderdogs.length === 1 ? "gets" : "get"} ×{UNDERDOG_MULTIPLIER} next round
        </p>
      )}
      {game.phase === "leaderboard" && (
        game.round + 1 === game.totalRounds ? (
          <p className={`${t.textYellow} text-center text-2xl font-black mt-2 animate-pulse`}>
            🏁 Up next: the last round — worth double points!
          </p>
        ) : (
          <p className={`${t.textFaint} text-center text-lg mt-2 animate-pulse`}>
            Round {game.round + 1} starting soon...
          </p>
        )
      )}
    </div>
  );
}

const TV_RANK_STYLE: Record<number, { color: string; label: string; emoji: string; height: string; bg: string }> = {
  1: { color: t.textYellow,       label: "1st", emoji: "🏆", height: "h-36", bg: "bg-[#f6dc53]/20 border border-[#f6dc53]/40" },
  2: { color: "text-[#7a96c8]",   label: "2nd", emoji: "🥈", height: "h-24", bg: "bg-[#7a96c8]/10 border border-[#7a96c8]/20" },
  3: { color: "text-[#cd853f]",   label: "3rd", emoji: "🥉", height: "h-20", bg: "bg-[#cd853f]/10 border border-[#cd853f]/20" },
};

function Confetti() {
  useEffect(() => {
    const container = document.createElement("div");
    container.style.cssText = "position:fixed;inset:0;pointer-events:none;z-index:100;overflow:hidden";
    document.body.appendChild(container);

    const colors = ["#7862FF","#f6dc53","#4dd9d2","#c94f7a","#25a59f","#ffffff","#eebf2d"];
    const pieces: HTMLDivElement[] = [];

    for (let i = 0; i < 120; i++) {
      const el = document.createElement("div");
      const color = colors[i % colors.length];
      const size = 8 + Math.random() * 8;
      const left = Math.random() * 100;
      const delay = Math.random() * 1.5;
      const duration = 2.5 + Math.random() * 2;
      const rotation = Math.random() * 720;
      const isRect = Math.random() > 0.5;
      el.style.cssText = `
        position:absolute;
        left:${left}%;top:-20px;
        width:${isRect ? size * 0.5 : size}px;
        height:${size}px;
        background:${color};
        border-radius:${isRect ? "2px" : "50%"};
        opacity:0;
        animation: confettiFall ${duration}s ease-in ${delay}s forwards;
        --rot: ${rotation}deg;
      `;
      container.appendChild(el);
      pieces.push(el);
    }

    const style = document.createElement("style");
    style.textContent = `
      @keyframes confettiFall {
        0%   { transform: translateY(0) rotate(0deg); opacity: 1; }
        80%  { opacity: 1; }
        100% { transform: translateY(110vh) rotate(var(--rot)); opacity: 0; }
      }
    `;
    document.head.appendChild(style);

    const cleanup = setTimeout(() => {
      container.remove();
      style.remove();
    }, 5000);

    return () => {
      clearTimeout(cleanup);
      container.remove();
      style.remove();
    };
  }, []);

  return null;
}

function Fireworks() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    canvas.width = canvas.offsetWidth;
    canvas.height = canvas.offsetHeight;

    const COLORS = ["#f6dc53", "#7862FF", "#25a59f", "#e03060", "#ffffff", "#ff9f43"];
    type Spark = { x: number; y: number; vx: number; vy: number; alpha: number; color: string; size: number };
    const sparks: Spark[] = [];

    function launchBurst(side: "left" | "right") {
      const x = side === "left"
        ? canvas!.width * (0.05 + Math.random() * 0.12)
        : canvas!.width * (0.83 + Math.random() * 0.12);
      const y = canvas!.height * (0.1 + Math.random() * 0.6);
      const color = COLORS[Math.floor(Math.random() * COLORS.length)];
      const count = 18 + Math.floor(Math.random() * 14);
      for (let i = 0; i < count; i++) {
        const angle = (Math.PI * 2 * i) / count + (Math.random() - 0.5) * 0.4;
        const speed = 1.5 + Math.random() * 3;
        sparks.push({
          x, y,
          vx: Math.cos(angle) * speed,
          vy: Math.sin(angle) * speed,
          alpha: 1,
          color,
          size: 2 + Math.random() * 2.5,
        });
      }
    }

    let animId: number;
    const intervals = [
      setInterval(() => launchBurst("left"),  600),
      setInterval(() => launchBurst("right"), 700),
    ];
    // stagger initial burst
    launchBurst("left");
    setTimeout(() => launchBurst("right"), 300);

    function draw() {
      ctx!.clearRect(0, 0, canvas!.width, canvas!.height);
      for (let i = sparks.length - 1; i >= 0; i--) {
        const s = sparks[i];
        s.x += s.vx;
        s.y += s.vy;
        s.vy += 0.06; // gravity
        s.alpha -= 0.018;
        if (s.alpha <= 0) { sparks.splice(i, 1); continue; }
        ctx!.globalAlpha = s.alpha;
        ctx!.fillStyle = s.color;
        ctx!.beginPath();
        ctx!.arc(s.x, s.y, s.size, 0, Math.PI * 2);
        ctx!.fill();
      }
      ctx!.globalAlpha = 1;
      animId = requestAnimationFrame(draw);
    }
    draw();

    return () => {
      intervals.forEach(clearInterval);
      cancelAnimationFrame(animId);
    };
  }, []);

  return <canvas ref={canvasRef} className="absolute inset-0 w-full h-full pointer-events-none" />;
}

function TVPodiumSlot({ p }: { p: PlayerScore }) {
  const style = TV_RANK_STYLE[p.rank ?? 1];
  return (
    <div className="flex flex-col items-center gap-2 w-full max-w-[10rem]">
      <div className={`${resolveAvatarColor(p.nickname, p.emoji)} w-20 h-20 rounded-full flex items-center justify-center text-4xl shadow-xl flex-shrink-0`}>
        {resolveEmoji(p.nickname, p.emoji)}
      </div>
      <p className="text-white text-xl text-center truncate w-full px-1">{p.nickname}</p>
      <p className={`${style.color} text-lg`}>{p.total} pts</p>
      <div className={`w-full ${style.height} rounded-t-2xl flex flex-col items-center justify-start pt-2 gap-1 ${style.bg}`}>
        <span className="text-3xl">{style.emoji}</span>
        <span className={`${style.color} text-lg font-black`}>{style.label}</span>
      </div>
    </div>
  );
}

function EndedView({ game }: { game: GameState }) {
  const lb = game.leaderboard;

  const { left: leftSlot, center: centerSlot, right: rightSlot, rest } = podiumLayout(lb);
  const restPlayers = rest.slice(0, 2);

  return (
    <div className="flex flex-col flex-1 px-16 py-4 gap-4 relative overflow-y-auto">
      <Fireworks />
      <div className="text-center">
        <p className={`${t.textTeal} text-2xl uppercase tracking-widest`}>Our Consensus</p>
      </div>

      {/* Podium — shift down when no 4th/5th rows to fill the space */}
      <div className={`flex flex-col items-center${restPlayers.length === 0 ? " mt-12" : ""}`}>
        <div className="flex items-end justify-center gap-1">
          <div className="flex flex-col items-center w-40 min-w-0">
            {leftSlot && <TVPodiumSlot p={leftSlot} />}
          </div>
          <div className="flex flex-col items-center w-40 min-w-0">
            {centerSlot && <TVPodiumSlot p={centerSlot} />}
          </div>
          <div className="flex flex-col items-center w-40 min-w-0">
            {rightSlot && <TVPodiumSlot p={rightSlot} />}
          </div>
        </div>
        <div className="w-[31rem] h-4 bg-[#2a4a8a] rounded-b-xl shadow-lg" />
      </div>

      {/* 4th & 5th place */}
      {restPlayers.length > 0 && (
        <div className="flex gap-4 justify-center max-w-2xl mx-auto w-full">
          {restPlayers.map((p) => (
            <div key={p.nickname} className={`flex items-center gap-3 ${t.bgSurface}/60 rounded-xl px-5 py-3 flex-1`}>
              <span className={`${t.textMuted} text-xl font-black w-10 shrink-0`}>{p.rank === 4 ? "4th" : "5th"}</span>
              <div className={`${resolveAvatarColor(p.nickname, p.emoji)} w-11 h-11 rounded-full flex items-center justify-center text-2xl shrink-0`}>
                {resolveEmoji(p.nickname, p.emoji)}
              </div>
              <span className="text-white text-xl font-semibold flex-1 truncate">{p.nickname}</span>
              <span className={`${t.textMuted} text-lg font-bold shrink-0`}>{p.total} pts</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export default function TVGamePage() {
  const params = useParams();
  const roomCode = (params.roomCode as string).toUpperCase();

  const { play, syncPhase, muted, toggleMute, audioStarted, startAudio } = useAudio();
  const [roomNotFound, setRoomNotFound] = useState(false);
  const [showGameOver, setShowGameOver] = useState(false);
  const [endedVisible, setEndedVisible] = useState(false);
  const [prevPhase, setPrevPhase] = useState<string | null>(null);
  const prevAnsweredRef = useRef<number>(-1);
  const onDigit = useCallback((d: 1 | 2 | 3) => play(`countdown_${d}` as "countdown_1" | "countdown_2" | "countdown_3"), [play]);
  const onSlide = useCallback(() => play("slide_in"), [play]);
  // Throttle score ticks: multiple rows count up simultaneously, only play one tick per frame
  const scoreTickFrameRef = useRef<number | null>(null);
  useEffect(() => () => { if (scoreTickFrameRef.current !== null) cancelAnimationFrame(scoreTickFrameRef.current); }, []);
  const onScoreTick = useCallback(() => {
    if (scoreTickFrameRef.current !== null) return;
    scoreTickFrameRef.current = requestAnimationFrame(() => {
      scoreTickFrameRef.current = null;
      play("score_tick");
    });
  }, [play]);

  const { gameState } = useParty(roomCode, undefined, (msg) => {
    if (msg.type === "room_not_found" || msg.type === "disbanded") {
      setRoomNotFound(true);
    }
  });

  useEffect(() => {
    fetch(`/api/room/${roomCode}`)
      .then((r) => r.json())
      .then((data: { exists: boolean }) => {
        if (!data.exists) setRoomNotFound(true);
      })
      .catch(() => setRoomNotFound(true));
  }, [roomCode]);

  // When game resets to lobby (host starts a new game), reload TV lobby page
  useEffect(() => {
    if (gameState?.phase === "lobby") {
      window.location.href = `/tv/${roomCode}`;
    }
  }, [gameState?.phase, roomCode]);

  // Show Game Over intro when transitioning to ended phase (React's "previous value" pattern)
  const currPhase = gameState?.phase ?? null;
  if (currPhase !== prevPhase) {
    setPrevPhase(currPhase);
    if (currPhase === "ended") {
      if (prevPhase === null) {
        // page loaded already in ended state (e.g. refresh) — skip intro
        setEndedVisible(true);
      } else {
        setShowGameOver(true);
        setEndedVisible(false);
      }
    }
  }

  useEffect(() => {
    if (audioStarted) syncPhase(gameState?.phase ?? null);
  }, [gameState?.phase, syncPhase, audioStarted]);

  // Pop sound each time a new answer arrives (phase1 or phase2);
  // chime when the last answer comes in
  useEffect(() => {
    const count = gameState?.answeredCount ?? 0;
    const phase = gameState?.phase;
    if ((phase === "phase1" || phase === "phase2") && count > prevAnsweredRef.current && prevAnsweredRef.current !== -1) {
      play("answer_in");
    }
    prevAnsweredRef.current = count;
  }, [gameState?.answeredCount, gameState?.phase, gameState?.N, gameState?.phase1AnsweredCount, play]);

  // Timer ticks for TV (fires for both phase1 and phase2)
  const tvTickRef = useRef(-1);
  // Reset the seen-tick tracker only when phase changes, not on every phaseEndsAt update
  // (pause/resume changes phaseEndsAt but should not re-fire already-heard ticks)
  const tvPhaseRef = useRef<string | null>(null);
  useEffect(() => {
    const phase = gameState?.phase;
    if ((phase !== "phase1" && phase !== "phase2") || !gameState?.phaseEndsAt || gameState.paused) return;
    if (phase !== tvPhaseRef.current) {
      tvPhaseRef.current = phase;
      tvTickRef.current = -1;
    }
    const phaseEndsAt = gameState.phaseEndsAt;
    const id = setInterval(() => {
      const secs = Math.max(0, (phaseEndsAt - Date.now()) / 1000);
      if (secs > 5) return;
      const tick = Math.ceil(secs);
      if (tick > 0 && tick !== tvTickRef.current) {
        tvTickRef.current = tick;
        play("timer_tick", { urgency: Math.max(0, 1 - secs / 5) });
      }
    }, 100);
    return () => clearInterval(id);
  }, [gameState?.phase, gameState?.phaseEndsAt, gameState?.paused, play]);

  if (roomNotFound) {
    return (
      <main className={`min-h-screen ${t.bgPage} flex flex-col items-center justify-center`}>
        <div className={`${t.bgSurface} border border-[#9a3558]/40 rounded-2xl p-12 text-center max-w-md`}>
          <p className="text-6xl mb-6">📺</p>
          <h2 className="text-3xl font-black text-[#c94f7a] mb-3">Room Not Found</h2>
          <p className={`${t.textMuted} text-lg`}>
            No active game for room <span className="text-white font-mono font-black">{roomCode}</span>.
          </p>
          <p className={`${t.textFaint} text-base mt-2`}>Ask the host to create a new room.</p>
        </div>
      </main>
    );
  }

  const phase = gameState?.phase ?? "lobby";
  const answeredCount = gameState?.answeredCount ?? 0;
  const N = gameState?.N ?? 0;

  return (
    <main className={`min-h-screen flex flex-col relative overflow-hidden transition-colors duration-500 ${phase === "phase1" ? t.bgPhase1 : phase === "phase2" ? t.bgPhase2 : t.bgPage}`}>
      {phase === "countdown" && (
        <CountdownOverlay phaseEndsAt={gameState?.phaseEndsAt ?? null} onDigit={onDigit} onSlide={onSlide} />
      )}
      {showGameOver && (
        <GameOverIntro onDone={() => { setShowGameOver(false); setEndedVisible(true); }} />
      )}
      {/* Click-to-start overlay */}
      {!audioStarted && (
        <div
          onClick={startAudio}
          className="absolute inset-0 z-50 flex flex-col items-center justify-center cursor-pointer"
          style={{ background: "rgba(8,28,72,0.82)", backdropFilter: "blur(6px)" }}
        >
          <div className="flex flex-col items-center gap-4 select-none">
            <p className="text-4xl font-black text-white tracking-tight">Click to Start</p>
          </div>
        </div>
      )}
      {/* Mute button */}
      <button
        onClick={toggleMute}
        className="absolute bottom-5 right-5 z-40 w-10 h-10 rounded-full bg-white/10 hover:bg-white/20 flex items-center justify-center text-white/60 hover:text-white transition-colors"
        title={muted ? "Unmute" : "Mute"}
      >
        {muted ? "🔇" : "🔊"}
      </button>
      {/* Background decoration */}
      <div className="absolute inset-0 pointer-events-none">
        <div className="absolute top-0 left-1/4 w-96 h-96 bg-[#7862FF]/5 rounded-full blur-3xl" />
        <div className="absolute bottom-0 right-1/4 w-96 h-96 bg-[#25a59f]/5 rounded-full blur-3xl" />
      </div>

      {/* Top bar */}
      <div className={`relative z-10 flex items-center justify-between px-4 sm:px-10 pt-4 sm:pt-6 pb-3 sm:pb-4 border-b border-[#2a4a8a]`}>
        <div>
          <h1 className={`text-lg sm:text-2xl font-black text-white tracking-tight`}>CONSENSUS</h1>
          <span className="text-[#4dd9d2] text-sm tracking-widest hidden sm:block">Wisdom of the Crowds</span>
        </div>
        {gameState && (
          <div className="flex items-center gap-4 sm:gap-8">
            {gameState.phase !== "question_submission" && (
              <div className="text-center">
                <p className={`${t.textFaint} text-sm uppercase tracking-widest`}>Round</p>
                <p className="text-white font-black text-xl xl:text-3xl leading-tight">{gameState.round}<span className={`${t.textFaint} text-base xl:text-xl`}> / {gameState.totalRounds}</span></p>
              </div>
            )}
            <div className="text-center">
              <p className={`${t.textFaint} text-sm uppercase tracking-widest`}>Room</p>
              <p className={`${t.textYellow} font-black text-xl xl:text-3xl font-mono leading-tight`}>{roomCode}</p>
            </div>
          </div>
        )}
      </div>

      {/* Content */}
      <div className="relative z-10 flex flex-col flex-1 pt-6">
        {!gameState || phase === "lobby" || phase === "countdown" ? (
          <div className="flex flex-col items-center justify-center flex-1 text-center">
            <p className={`${t.textTeal} text-3xl font-black animate-pulse`}>Waiting for game to start...</p>
          </div>
        ) : phase === "question_submission" ? (
          <QuestionSubmissionView game={gameState} />
        ) : phase === "final_round" ? (
          <FinalRoundIntro game={gameState} onStart={onSlide} />
        ) : phase === "phase1" ? (
          <Phase1View game={gameState} />
        ) : phase === "phase2" ? (
          <Phase2View game={gameState} />
        ) : phase === "phase3" ? (
          <Phase3View game={gameState} />
        ) : phase === "leaderboard" ? (
          <LeaderboardView game={gameState} title={`Round ${gameState.round} Results`} onScoreTick={onScoreTick} />
        ) : (
          <div
            className="flex flex-col flex-1 transition-all duration-700"
            style={{ opacity: endedVisible ? 1 : 0, transform: endedVisible ? "translateY(0)" : "translateY(40px)" }}
          >
            {endedVisible && <Confetti />}
            <EndedView game={gameState} />
          </div>
        )}
      </div>

      {/* Answered count badge (phase1/phase2 only) */}
      {(phase === "phase1" || phase === "phase2") && gameState && (
        <div className={`fixed bottom-6 left-6 ${t.bgSurface}/80 backdrop-blur text-white px-6 py-3 rounded-full text-xl font-bold z-20 border ${t.borderSurface}`}>
          {answeredCount} / {phase === "phase2" ? (gameState.phase1AnsweredCount || N) : N} answered
        </div>
      )}
    </main>
  );
}
