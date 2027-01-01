import { test } from 'node:test';
import assert from 'node:assert/strict';
import { c, act, scenario } from '../../engine/test/helpers.js';
import { shortMeld, splitIntoMelds } from '../meldbuild.js';

const K = [c('K', 'S'), c('K', 'H'), c('K', 'D')];
const Q = [c('Q', 'S'), c('Q', 'H'), c('Q', 'D')];
const plays = (r: ReturnType<typeof splitIntoMelds>) => {
  assert.ok('plays' in r, 'error' in r ? r.error : '');
  return r.plays;
};

test('cards of two ranks picked together open with two melds in one go', () => {
  const melds = plays(splitIntoMelds([K[0]!, Q[0]!, K[1]!, Q[1]!, K[2]!, Q[2]!], [], []));
  assert.deepEqual(melds, [{ rank: 'K', cardIds: K }, { rank: 'Q', cardIds: Q }]);
  const s = scenario({ hands: [[...K, ...Q, c('4', 'S'), c('5', 'S')], [c('6', 'S')]], phase: 'play' });
  assert.equal(act(s, 0, { type: 'meld', melds }).sides[0]!.melds.length, 2);
});

test('wild cards go to the melds that need them, whatever the order of picking', () => {
  const joker = c('JOKER');
  const two = c('2', 'S');
  const melds = plays(splitIntoMelds([joker, ...K, two, Q[0]!, Q[1]!, c('9', 'S'), c('9', 'H')], [], []));
  assert.deepEqual(melds.map((m) => [m.rank, m.cardIds.length]), [['K', 3], ['Q', 3], ['9', 3]]);
  assert.equal(shortMeld(melds, []), undefined);
});

test('melds set aside earlier are kept and added to', () => {
  const first = [{ rank: 'K' as const, cardIds: K }];
  const melds = plays(splitIntoMelds(Q, first, []));
  assert.deepEqual(melds.map((m) => m.rank), ['K', 'Q']);
  assert.equal(first[0]!.cardIds.length, 3);
});

test('wild cards never go onto a finished canasta on the table', () => {
  const table = [{ rank: 'K' as const, cardIds: [...K, c('K', 'C'), c('K', 'S', 1), c('K', 'H', 1), c('K', 'D', 1)] }];
  const melds = plays(splitIntoMelds([c('K', 'C', 1), Q[0]!, Q[1]!, c('2', 'S')], [], table));
  assert.deepEqual(melds.map((m) => m.cardIds.length), [1, 3]);
});

test('clear messages for what cannot be melded', () => {
  assert.match((splitIntoMelds([c('2', 'S')], [], []) as { error: string }).error, /need a natural card/);
  assert.match((splitIntoMelds([c('3', 'H'), ...K], [], []) as { error: string }).error, /Red threes/);
  assert.match((splitIntoMelds([K[0]!, Q[0]!, c('2', 'S')], [], []) as { error: string }).error, /Too many wild/);
  assert.equal(shortMeld([{ rank: 'K', cardIds: K.slice(0, 2) }], [])?.rank, 'K');
  assert.equal(shortMeld([{ rank: 'K', cardIds: [K[0]!] }], [{ rank: 'K', cardIds: Q }]), undefined);
});
