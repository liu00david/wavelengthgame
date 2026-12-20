"use client";

import { useState, useEffect, useRef, useCallback } from "react";
import usePartySocket from "partysocket/react";
import type { PartySocket } from "partysocket";
import type { LobbyState, GameState, ServerMessage, ClientMessage } from "./types";
import { noteServerTime } from "./serverClock";

const PARTYKIT_HOST =
  process.env.NEXT_PUBLIC_PARTYKIT_HOST ?? "127.0.0.1:1999";

type Send = (msg: ClientMessage) => void;

interface UsePartyReturn {
  socket: PartySocket;
  lobbyState: LobbyState | null;
  gameState: GameState | null;
  sendMsg: Send;
}

/**
 * Connects to the room's party server. `onOpen` runs on every (re)connect; it and
 * `onMessage` get a `send` function, so callers never reference sendMsg before it exists.
 */
export function useParty(
  roomCode: string,
  onOpen?: (send: Send) => void,
  onMessage?: (msg: ServerMessage, send: Send) => void,
): UsePartyReturn {
  const [lobbyState, setLobbyState] = useState<LobbyState | null>(null);
  const [gameState, setGameState] = useState<GameState | null>(null);

  // Keep callbacks in refs — usePartySocket calls these via its own ref, always current
  const onOpenRef = useRef(onOpen);
  const onMessageRef = useRef(onMessage);
  const sendRef = useRef<Send>(() => {});
  useEffect(() => { onOpenRef.current = onOpen; }, [onOpen]);
  useEffect(() => { onMessageRef.current = onMessage; }, [onMessage]);

  const socket = usePartySocket({
    host: PARTYKIT_HOST,
    room: roomCode,
    onOpen() {
      onOpenRef.current?.((msg) => sendRef.current(msg));
    },
    onMessage(event: MessageEvent) {
      try {
        const msg = JSON.parse(event.data as string) as ServerMessage;
        if (msg.type === "state") setLobbyState(msg.lobby);
        else if (msg.type === "game") {
          if (typeof msg.serverNow === "number") noteServerTime(msg.serverNow);
          setGameState(msg.game);
        }
        onMessageRef.current?.(msg, (m) => sendRef.current(m));
      } catch { /* ignore */ }
    },
  });

  const sendMsg = useCallback((msg: ClientMessage) => {
    socket.send(JSON.stringify(msg));
  }, [socket]);
  useEffect(() => { sendRef.current = sendMsg; }, [sendMsg]);

  return { socket, lobbyState, gameState, sendMsg };
}
