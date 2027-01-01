// Two ways to talk to a game room:
//   WsTransport    - a WebSocket to the Cloudflare Durable Object (online play, auto-reconnect)
//   LocalTransport - the same Room logic running right here in the page (pass & play on one device)
// The rest of the app doesn't care which one it has.

import type { ClientMsg, ServerMsg } from '../shared/protocol.js';
import { Room, RoomError, defaultDeps, type RoomData } from '../server/room.js';
import { type PlayerCount, botAction, describeBotAction } from '../engine/src/index.js';

const OLD_SAVE_KEY = 'canasta.local.save'; // one game only, used by earlier versions
const SAVES_KEY = 'canasta.local.saves';
const MAX_LOCAL_SAVES = 5;

/** An unfinished game on this device (against the computer, or pass & play). */
export interface SavedLocal {
  id: string;
  data: RoomData;
}

const unfinished = (data: RoomData | null | undefined): boolean => !!data?.game && data.phase === 'playing';

function readSaves(): SavedLocal[] {
  let list: SavedLocal[] = [];
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(SAVES_KEY) ?? '[]');
    if (Array.isArray(raw)) list = raw.filter((e): e is SavedLocal => !!e && typeof e.id === 'string' && unfinished(e.data));
    // Carry over the single game an earlier version of the app kept.
    const old = localStorage.getItem(OLD_SAVE_KEY);
    if (old) {
      const data = JSON.parse(old) as RoomData;
      localStorage.removeItem(OLD_SAVE_KEY);
      if (unfinished(data)) {
        list.unshift({ id: `old-${data.createdAt ?? 0}`, data });
        writeSaves(list);
      }
    }
  } catch {
    /* unreadable or blocked storage: no saved games */
  }
  return list;
}

function writeSaves(list: SavedLocal[]): void {
  try {
    localStorage.setItem(SAVES_KEY, JSON.stringify(list.slice(0, MAX_LOCAL_SAVES)));
  } catch {
    // storage full or blocked: the game still works, it just can't be resumed
  }
}

/** Every unfinished game kept on this device, most recently played first. */
export function loadSavedLocals(): SavedLocal[] {
  return readSaves().sort((a, b) => (b.data.lastMoveAt ?? 0) - (a.data.lastMoveAt ?? 0));
}

export function loadSavedLocal(id: string): RoomData | null {
  return readSaves().find((e) => e.id === id)?.data ?? null;
}

export function clearSavedLocal(id: string): void {
  writeSaves(readSaves().filter((e) => e.id !== id));
}

function storeSavedLocal(id: string, data: RoomData): void {
  if (!unfinished(data)) return clearSavedLocal(id);
  writeSaves([{ id, data }, ...readSaves().filter((e) => e.id !== id)]);
}

const newSaveId = (): string => `${Date.now().toString(36)}-${Math.floor(Math.random() * 1e6).toString(36)}`;

export type Status = 'connecting' | 'open' | 'closed';

export interface Events {
  onMessage(msg: ServerMsg): void;
  onStatus(status: Status): void;
  /** A short line about what a computer player just did. */
  onNote?(text: string): void;
}

export interface Transport {
  send(msg: ClientMsg): void;
  close(): void;
}

export class WsTransport implements Transport {
  private ws: WebSocket | null = null;
  private closedByUs = false;
  private retry = 0;
  private timer: number | undefined;

  constructor(
    private code: string,
    private events: Events,
    private hello: () => ClientMsg,
  ) {
    this.connect();
  }

  private connect(): void {
    this.events.onStatus('connecting');
    const scheme = location.protocol === 'https:' ? 'wss' : 'ws';
    const ws = new WebSocket(`${scheme}://${location.host}/ws/${this.code}`);
    this.ws = ws;
    ws.addEventListener('open', () => {
      this.retry = 0;
      this.events.onStatus('open');
      ws.send(JSON.stringify(this.hello()));
    });
    ws.addEventListener('message', (e) => {
      try {
        this.events.onMessage(JSON.parse(String(e.data)) as ServerMsg);
      } catch {
        // ignore anything we can't read
      }
    });
    ws.addEventListener('close', () => {
      if (this.ws !== ws) return;
      this.events.onStatus('closed');
      if (this.closedByUs) return;
      const delay = Math.min(10_000, 1000 * 2 ** this.retry++);
      this.timer = window.setTimeout(() => this.connect(), delay);
    });
  }

  send(msg: ClientMsg): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(msg));
    else this.events.onMessage({ t: 'error', message: 'Not connected. Reconnecting…' });
  }

  close(): void {
    this.closedByUs = true;
    window.clearTimeout(this.timer);
    this.ws?.close();
  }
}

/** Options for a game against the computer on this device. */
export interface VsComputer {
  level: 'easy' | 'normal';
  /** Name for the human player (seat 1). */
  name?: string;
}

/** Pause before each computer move, so you can follow it. ?botdelay=0 makes the browser tests fast. */
function botDelay(): number {
  const raw = new URLSearchParams(location.search).get('botdelay');
  const ms = raw === null ? NaN : Number(raw);
  return Number.isFinite(ms) && ms >= 0 ? ms : 1000;
}

/**
 * Pass & play: one device, everyone takes turns. The seat on screen is always the player whose turn it is.
 * Against the computer: you always sit in seat 1, the other seats are computer players
 * (4 players in teams: seat 3 is your computer partner), and the screen stays on your seat.
 */
export class LocalTransport implements Transport {
  private room: Room;
  private viewSeat = 0;
  private bots: number[];
  private botTimer: ReturnType<typeof setTimeout> | undefined;
  /** Which saved game on this device this is (each game has its own, so a new game never overwrites an old one). */
  private saveId: string;

  constructor(
    { players, individual = false }: { players: PlayerCount; individual?: boolean },
    private events: Events,
    saved?: SavedLocal | null,
    vs?: VsComputer,
  ) {
    // ?seed=123 makes the shuffles repeatable (used by the browser tests; harmless otherwise).
    let seed = Number(new URLSearchParams(location.search).get('seed'));
    const deps = Number.isInteger(seed) && seed > 0 ? { ...defaultDeps, randomSeed: () => seed++ } : undefined;
    // 'async' here only means "may look through the discard pile", which suits a shared screen.
    this.saveId = saved?.id ?? newSaveId();
    if (saved) {
      this.room = new Room(saved.data, deps ?? defaultDeps);
    } else {
      const bots = vs ? Array.from({ length: players - 1 }, (_, i) => i + 1) : undefined;
      const settings = { players, mode: 'async' as const, targetScore: 5000, ...(individual ? { individual } : {}), ...(vs ? { bots, botLevel: vs.level } : {}) };
      this.room = Room.create('LOCAL', settings, deps);
      for (let i = 0; i < players; i++) this.room.join(vs ? computerSeatName(players, i, vs.name, individual) : `Player ${i + 1}`, undefined);
      this.room.start(0);
    }
    this.bots = this.room.data.settings.bots ?? [];
    this.save();
    this.viewSeat = this.bots.length ? this.humanSeat() : this.room.data.game!.turn.player;
    setTimeout(() => {
      this.events.onStatus('open');
      this.events.onMessage({ t: 'welcome', seat: this.viewSeat, token: 'local' });
      this.emit();
      this.scheduleBot();
    }, 0);
  }

  private humanSeat(): number {
    for (let i = 0; i < this.room.data.settings.players; i++) if (!this.bots.includes(i)) return i;
    return 0;
  }

  /** If it is a computer player's turn, play its next action after a short pause. */
  private scheduleBot(): void {
    clearTimeout(this.botTimer);
    const game = this.room.data.game;
    if (!game || game.status !== 'playing' || !this.bots.includes(game.turn.player)) return;
    this.botTimer = setTimeout(() => this.playBot(), botDelay());
  }

  private playBot(): void {
    const game = this.room.data.game;
    if (!game || game.status !== 'playing') return;
    const seat = game.turn.player;
    if (!this.bots.includes(seat)) return;
    try {
      const action = botAction(this.room.viewFor(seat)!, this.room.data.settings.botLevel ?? 'normal');
      this.room.act(seat, action);
      this.events.onNote?.(describeBotAction(this.room.data.seats[seat]?.name ?? 'The computer', action));
    } catch (e) {
      // Should never happen (the bot only proposes legal moves); stop rather than loop.
      console.error('Computer player failed', e);
      this.events.onMessage({ t: 'error', message: 'The computer player got stuck. Please start a new game.' });
      return;
    }
    this.save();
    this.emit();
    this.scheduleBot();
  }

  private save(): void {
    storeSavedLocal(this.saveId, this.room.data);
  }

  private emit(): void {
    const everyone = this.room.data.seats.map(() => true);
    this.events.onMessage({
      t: 'update',
      you: this.viewSeat,
      room: this.room.info(everyone),
      view: this.room.viewFor(this.viewSeat),
    });
  }

  send(msg: ClientMsg): void {
    try {
      if (msg.t === 'action') this.room.act(this.viewSeat, msg.action);
      else if (msg.t === 'nextHand') this.room.nextHand();
      else if (msg.t === 'rematch') this.room.rematch();
      else return;
      const game = this.room.data.game!;
      if (game.status === 'playing' && !this.bots.length) this.viewSeat = game.turn.player;
      this.save();
      this.emit();
      this.scheduleBot();
    } catch (e) {
      const message = e instanceof RoomError ? e.message : 'Something went wrong.';
      this.events.onMessage({ t: 'error', message });
    }
  }

  close(): void {
    clearTimeout(this.botTimer);
  }
}

function computerSeatName(players: PlayerCount, seat: number, name?: string, individual = false): string {
  if (seat === 0) return name?.trim() || 'You';
  if (players === 2) return 'Computer';
  if (players === 3 || individual) return `Computer ${seat}`;
  return seat === 2 ? 'Partner' : `Computer ${seat === 1 ? 1 : 2}`;
}
