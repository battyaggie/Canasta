import { ALL_CARDS, type Meld, type MeldPlay, isWild } from '../engine/src/index.js';

export type SplitResult = { plays: MeldPlay[] } | { error: string };

const isRedThree = (id: number): boolean => {
  const c = ALL_CARDS[id]!;
  return c.rank === '3' && (c.suit === 'H' || c.suit === 'D');
};

/**
 * Sort a handful of picked cards into melds, one per rank, so several melds can be laid down in one go.
 * `staged` are melds already set aside (kept as they are, and added to); `table` are the side's melds on
 * the table. Wild cards go first to melds that are still too short, then to the longest one with room.
 */
export function splitIntoMelds(ids: readonly number[], staged: readonly MeldPlay[], table: readonly Meld[]): SplitResult {
  if (ids.some(isRedThree)) return { error: 'Red threes are laid down automatically and cannot be melded.' };
  const plays = staged.map((p) => ({ rank: p.rank, cardIds: [...p.cardIds] }));
  const wilds: number[] = [];
  const picked = new Set<MeldPlay['rank']>();
  for (const id of ids) {
    const card = ALL_CARDS[id]!;
    if (isWild(card)) {
      wilds.push(id);
      continue;
    }
    const rank = card.rank as MeldPlay['rank'];
    picked.add(rank);
    const play = plays.find((p) => p.rank === rank);
    if (play) play.cardIds.push(id);
    else plays.push({ rank, cardIds: [id] });
  }
  if (wilds.length === 0) return { plays };

  const groups = plays.filter((p) => p.rank !== '3');
  if (groups.length === 0) {
    return {
      error: plays.length
        ? 'Black threes cannot be melded with wild cards.'
        : 'Wild cards need a natural card with them. To add them to a meld you already have, tap that meld on the table, then press Meld.',
    };
  }
  const onTable = (p: MeldPlay): readonly number[] => table.find((m) => m.rank === p.rank)?.cardIds ?? [];
  const size = (p: MeldPlay): number => onTable(p).length + p.cardIds.length;
  const hasRoom = (p: MeldPlay): boolean => {
    if (onTable(p).length >= 7) return false;
    const wildsIn = [...onTable(p), ...p.cardIds].filter((id) => isWild(ALL_CARDS[id]!)).length;
    return wildsIn < 3 && size(p) - wildsIn > wildsIn + 1;
  };
  for (const id of wilds) {
    const best = groups
      .filter(hasRoom)
      .sort((a, b) => Number(size(b) < 3) - Number(size(a) < 3) || Number(picked.has(b.rank)) - Number(picked.has(a.rank)) || size(b) - size(a))[0];
    // With only one meld it is clear where the card was meant to go: the rules say what is wrong with it.
    const play = best ?? (groups.length === 1 ? groups[0] : undefined);
    if (!play) return { error: 'Too many wild cards: each meld needs more natural cards than wild cards, and at most 3 wild cards.' };
    play.cardIds.push(id);
  }
  return { plays };
}

/** The first picked meld that is still too short to lie on the table by itself, if any. */
export function shortMeld(plays: readonly MeldPlay[], table: readonly Meld[]): MeldPlay | undefined {
  return plays.find((p) => p.cardIds.length < 3 && !table.some((m) => m.rank === p.rank));
}
