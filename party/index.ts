import { Server, routePartykitRequest } from "partyserver";
import type { Connection, WSMessage } from "partyserver";
import { createClient } from "@supabase/supabase-js";
import { GameRoom, type GameRecord, type RoomIO, type RoomSnapshot } from "./room";

const STATE_KEY = "room";

/**
 * Durable Object wrapper around GameRoom (party/room.ts): sockets, storage, alarms
 * and Supabase. The room is saved after every change and its timers run on DO
 * alarms, so a deploy or eviction no longer wipes games in progress.
 */
export class GameServer extends Server<Env> {
  private room!: GameRoom;
  private validatedHostToken: string | null = null;
  private flushQueued = false;

  async onStart() {
    const saved = await this.ctx.storage.get<RoomSnapshot>(STATE_KEY);
    this.room = new GameRoom(this.io(), saved ?? null);
    if (saved) await this.flush(); // restore may have opened reconnect windows
  }

  private io(): RoomIO {
    return {
      roomName: () => this.name,
      now: () => Date.now(),
      send: (id, msg) => this.getConnection(id)?.send(JSON.stringify(msg)),
      broadcast: (msg) => this.broadcast(JSON.stringify(msg)),
      isConnected: (id) => this.getConnection(id) !== undefined,
      validateHostToken: (token) => this.validateHostToken(token),
      onChange: () => this.queueFlush(),
      onGameEnded: (record) => {
        this.saveGameToSupabase(record).catch((e) => console.error("[supabase] save failed:", e));
      },
      onHostExpired: () => {
        this.deactivateRoom().catch((e) => console.error("[supabase] deactivate failed:", e));
      },
    };
  }

  /** Coalesce every change in one turn into a single storage write + alarm update. */
  private queueFlush() {
    if (this.flushQueued) return;
    this.flushQueued = true;
    queueMicrotask(() => {
      this.flushQueued = false;
      this.flush().catch((e) => console.error("[storage] flush failed:", e));
    });
  }

  private async flush() {
    if (this.room.isDormant()) {
      await this.ctx.storage.delete(STATE_KEY);
    } else {
      await this.ctx.storage.put(STATE_KEY, this.room.snapshot());
    }
    const next = this.room.nextDeadline();
    if (next === null) await this.ctx.storage.deleteAlarm();
    else await this.ctx.storage.setAlarm(next);
  }

  onAlarm() {
    this.room.tick();
  }

  onConnect(conn: Connection) {
    this.room.connect(conn.id);
  }

  async onMessage(sender: Connection, message: WSMessage) {
    if (typeof message !== "string") return;
    await this.room.message(sender.id, message);
  }

  onClose(conn: Connection) {
    this.room.disconnect(conn.id);
  }

  async onRequest(req: Request) {
    if (req.method === "GET") {
      return new Response(JSON.stringify(this.room.info()), {
        headers: { "Content-Type": "application/json" },
      });
    }
    return new Response("Method not allowed", { status: 405 });
  }

  private supabase() {
    const url = this.env.SUPABASE_URL;
    const key = this.env.SUPABASE_SERVICE_ROLE_KEY;
    return url && key ? createClient(url, key) : null;
  }

  private async validateHostToken(token: string | undefined): Promise<boolean> {
    if (!token) return false;
    if (this.validatedHostToken !== null) return token === this.validatedHostToken;

    const supabase = this.supabase();
    // Local development without Supabase: accept any host, but only when explicitly
    // enabled. Production always has Supabase configured, so this can't apply there.
    if (!supabase) return this.env.DEV_ALLOW_UNVERIFIED_HOSTS === "1";

    const { data } = await supabase
      .from("hosts")
      .select("host_token")
      .eq("room_code", this.name)
      .eq("active", true)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();

    if (!data?.host_token) return false;
    this.validatedHostToken = data.host_token;
    return token === this.validatedHostToken;
  }

  private async deactivateRoom() {
    // Forget the cached token so a new registration for this code validates fresh
    this.validatedHostToken = null;
    const supabase = this.supabase();
    if (!supabase) return;
    await supabase.from("hosts").update({ active: false }).eq("room_code", this.name).eq("active", true);
  }

  private async saveGameToSupabase(record: GameRecord) {
    const supabase = this.supabase();
    if (!supabase) return;

    const { data: gameRow, error: gameError } = await supabase
      .from("games")
      .insert({
        room_code: this.name,
        host_name: record.hostName,
        started_at: new Date(record.startedAt).toISOString(),
        ended_at: new Date(record.endedAt).toISOString(),
        duration_seconds: Math.round((record.endedAt - record.startedAt) / 1000),
        player_count: record.playerCount,
        total_rounds: record.totalRounds,
        mode: record.mode,
        final_scores: record.leaderboard.map((p) => ({ nickname: p.nickname, emoji: p.emoji, total: p.total, rank: p.rank })),
      })
      .select("id")
      .single();

    if (gameError || !gameRow) {
      console.error("[supabase] games insert error:", gameError);
      return;
    }

    if (record.rounds.length > 0) {
      const { error } = await supabase.from("game_rounds").insert(
        record.rounds.map((r, i) => ({
          game_id: gameRow.id,
          round_number: i + 1,
          question_text: r.prompt.text,
          question_type: r.prompt.type,
          question_options: r.prompt.options ?? null,
          actual_result: String(r.actualResult),
          phase1_answers: r.phase1Answers,
          phase2_predictions: r.phase2Predictions,
          phase2_wagers: r.phase2Wagers,
          scores: r.scores,
        })),
      );
      if (error) console.error("[supabase] game_rounds insert error:", error);
    }

    if (record.customQuestions.length > 0) {
      const createdAt = new Date().toISOString();
      const { error } = await supabase.from("custom_questions").insert(
        record.customQuestions.map((q) => ({
          game_id: gameRow.id,
          submitted_by: q.submittedBy,
          text: q.text,
          question_type: q.type,
          options: q.options ?? null,
          label_low: q.labelLow ?? null,
          label_high: q.labelHigh ?? null,
          created_at: createdAt,
        })),
      );
      if (error) console.error("[supabase] custom_questions insert error:", error);
    }
  }
}

// Worker entry: routes /parties/main/<room> to the GameServer Durable Object
// (binding "Main" -> party "main", so existing client URLs keep working).
export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    return (await routePartykitRequest(request, env)) ?? new Response("Not Found", { status: 404 });
  },
} satisfies ExportedHandler<Env>;
