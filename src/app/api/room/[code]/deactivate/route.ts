import { NextRequest, NextResponse } from "next/server";
import { supabase } from "@/lib/supabase";

/** Marks a room inactive. Only the room's host (holding its host token) may do this. */
export async function POST(req: NextRequest, { params }: { params: Promise<{ code: string }> }) {
  const { code } = await params;
  const roomCode = code.toUpperCase();

  let hostToken: unknown;
  try {
    ({ hostToken } = (await req.json()) as { hostToken?: unknown });
  } catch {
    hostToken = undefined;
  }
  if (typeof hostToken !== "string" || !hostToken) {
    return NextResponse.json({ error: "Host token required." }, { status: 401 });
  }

  if (!supabase) return NextResponse.json({ ok: true }); // local dev: nothing to update

  const { data, error } = await supabase
    .from("hosts")
    .update({ active: false })
    .eq("room_code", roomCode)
    .eq("active", true)
    .eq("host_token", hostToken)
    .select("id");

  if (error) {
    console.error("Supabase deactivate error:", error);
    return NextResponse.json({ error: "Failed to deactivate room." }, { status: 500 });
  }
  if (!data || data.length === 0) {
    return NextResponse.json({ error: "Not the host of an active room." }, { status: 403 });
  }

  return NextResponse.json({ ok: true });
}
