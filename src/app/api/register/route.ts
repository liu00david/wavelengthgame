import { randomBytes, randomInt } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { devRoomsAllowed, supabase } from "@/lib/supabase";

const ROOM_CODE_CHARS = "BCDFGHJKLMNPQRSTVWXYZ";
const MAX_NAME = 40;

function generateRoomCode(): string {
  let code = "";
  for (let i = 0; i < 4; i++) code += ROOM_CODE_CHARS[randomInt(ROOM_CODE_CHARS.length)];
  return code;
}

function generateHostToken(): string {
  return randomBytes(24).toString("base64url"); // 32 chars, cryptographically random
}

export async function POST(req: NextRequest) {
  let body: { firstName?: unknown; lastName?: unknown; token?: unknown };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }
  const firstName = typeof body.firstName === "string" ? body.firstName.trim() : "";
  const lastName = typeof body.lastName === "string" ? body.lastName.trim() : "";
  const token = typeof body.token === "string" ? body.token.trim().slice(0, 100) : "";

  if (!firstName || !lastName) {
    return NextResponse.json({ error: "First and last name are required." }, { status: 400 });
  }
  if (firstName.length > MAX_NAME || lastName.length > MAX_NAME) {
    return NextResponse.json({ error: `Names can be at most ${MAX_NAME} characters.` }, { status: 400 });
  }

  const hostToken = generateHostToken();

  if (!supabase) {
    if (!devRoomsAllowed) {
      return NextResponse.json({ error: "Server is not configured." }, { status: 500 });
    }
    // Local development without a database: nothing to record
    return NextResponse.json({ roomCode: generateRoomCode(), hostToken });
  }

  // Sweep rooms older than 1 day — abandoned sessions where the host never disconnected
  // cleanly (no explicit disband, no party-server timeout). Time-based only.
  const oneDayAgo = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
  await supabase
    .from("hosts")
    .update({ active: false })
    .eq("active", true)
    .lt("created_at", oneDayAgo);

  // Generate a room code that isn't already active
  let roomCode = generateRoomCode();
  for (let i = 0; i < 10; i++) {
    const { data } = await supabase
      .from("hosts")
      .select("id")
      .eq("room_code", roomCode)
      .eq("active", true)
      .limit(1)
      .maybeSingle();
    if (!data) break;
    roomCode = generateRoomCode();
  }

  const { error } = await supabase.from("hosts").insert({
    first_name: firstName,
    last_name: lastName,
    token: token || null,
    host_token: hostToken,
    room_code: roomCode,
    active: true,
    created_at: new Date().toISOString(),
  });

  if (error) {
    console.error("Supabase insert error:", error);
    return NextResponse.json({ error: "Failed to save host record." }, { status: 500 });
  }

  return NextResponse.json({ roomCode, hostToken });
}
