// Rule configuration. Everything that differs between published rule sets
// (and between the 2-player and 4-player games) lives here, so variants can
// be switched without touching the engine.

export type PlayerCount = 2 | 3 | 4;

export interface RulesConfig {
  players: PlayerCount;
  /** 4 players, each for themselves instead of in two partnerships. Missing in games saved by older versions: partnerships. */
  individual?: boolean;
  /** Game ends when a side reaches this score at the end of a hand. */
  targetScore: number;
  /** Cards dealt to each player. */
  handSize: number;
  /** Cards drawn from the stock per turn. */
  drawCount: number;
  /** Canastas a side needs before a player may go out. */
  canastasToGoOut: number;
  naturalCanastaBonus: number;
  mixedCanastaBonus: number;
  redThreeBonus: number;
  /** Total for all four red threes (replaces 4 x redThreeBonus). */
  allRedThreesBonus: number;
  goOutBonus: number;
  concealedGoOutBonus: number;
}

export function defaultConfig(players: PlayerCount, overrides: Partial<RulesConfig> = {}): RulesConfig {
  const base: RulesConfig = {
    players,
    targetScore: 5000,
    handSize: players === 2 ? 15 : players === 3 ? 13 : 11,
    drawCount: 1,
    canastasToGoOut: 1,
    naturalCanastaBonus: 500,
    mixedCanastaBonus: 300,
    redThreeBonus: 100,
    allRedThreesBonus: 800,
    goOutBonus: 100,
    concealedGoOutBonus: 200,
  };
  return { ...base, ...overrides };
}

/** Minimum card-point value of a side's initial meld, by its score before the hand. */
export function initialMeldMinimum(scoreBeforeHand: number): number {
  if (scoreBeforeHand < 0) return 15;
  if (scoreBeforeHand < 1500) return 50;
  if (scoreBeforeHand < 3000) return 90;
  if (scoreBeforeHand < 7000) return 120;
  return 150;
}

/** Two partnerships (seats 0&2 vs 1&3)? Only with 4 players; otherwise everyone is a side of their own. */
export const isPartnership = (config: Pick<RulesConfig, 'players' | 'individual'>): boolean => config.players === 4 && !config.individual;

/** How many sides play against each other. */
export const sideCount = (config: Pick<RulesConfig, 'players' | 'individual'>): number => (isPartnership(config) ? 2 : config.players);

/** Which side a player belongs to. */
export function sideOf(config: Pick<RulesConfig, 'players' | 'individual'>, player: number): number {
  return isPartnership(config) ? player % 2 : player;
}

export function playersOfSide(config: RulesConfig, side: number): number[] {
  return isPartnership(config) ? [side, side + 2] : [side];
}
