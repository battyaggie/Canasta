// Three or four players, each for themselves.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { applyAction, botAction, defaultConfig, mulberry32, newGame, playersOfSide, sideCount, sideOf, startNextHand, viewFor } from '../src/index.js';
import { act, c, checkConservation, scenario } from './helpers.js';

describe('everyone for themselves', () => {
  it('gives every player their own side, and keeps partnerships for 4 players by default', () => {
    for (const cfg of [defaultConfig(3), defaultConfig(4, { individual: true })]) {
      assert.equal(sideCount(cfg), cfg.players);
      for (let p = 0; p < cfg.players; p++) {
        assert.equal(sideOf(cfg, p), p);
        assert.deepEqual(playersOfSide(cfg, p), [p]);
      }
    }
    assert.equal(sideCount(defaultConfig(4)), 2);
    assert.equal(sideOf(defaultConfig(4), 2), 0);
  });

  it('deals 13 cards to 3 players and 11 to 4', () => {
    const three = newGame(defaultConfig(3), 5);
    assert.deepEqual(three.hands.map((h) => h.length), [13, 13, 13]);
    assert.equal(three.scores.length, 3);
    checkConservation(three);
    const four = newGame(defaultConfig(4, { individual: true }), 5);
    assert.deepEqual(four.hands.map((h) => h.length), [11, 11, 11, 11]);
    assert.equal(four.sides.length, 4);
    checkConservation(four);
  });

  it("the player opposite is no partner: their melds are not mine to add to", () => {
    const s = scenario({
      players: 4,
      individual: true,
      hands: [[c('K', 'D', 1), c('4', 'S'), c('5', 'S')], [c('6', 'S')], [c('7', 'S')], [c('8', 'S')]],
      melds: [[], [], [[c('K', 'S'), c('K', 'H'), c('K', 'C')]], []],
      phase: 'play',
    });
    assert.throws(() => act(s, 0, { type: 'meld', melds: [{ rank: 'K', cardIds: [c('K', 'D', 1)] }] }), /at least 3/);
  });

  it('scores every player separately when one goes out, and the single highest total wins', () => {
    const canasta = (['S', 'H', 'D', 'C'] as const).map((s) => c('K', s)).concat((['S', 'H', 'D'] as const).map((s) => c('K', s, 1)));
    const s = scenario({
      players: 3,
      hands: [[c('4', 'S')], [c('A', 'S')], [c('5', 'S')]],
      melds: [[canasta], [], [[c('Q', 'S'), c('Q', 'H'), c('Q', 'D')]]],
      scores: [4500, 100, 200],
      phase: 'play',
    });
    const end = act(s, 0, { type: 'discard', cardId: c('4', 'S') });
    assert.deepEqual(end.handResult!.sideScores.map((x) => x.total), [500 + 70 + 100, -20, 30 - 5]);
    assert.deepEqual(end.scores, [5170, 80, 225]);
    assert.equal(end.status, 'gameOver');
    assert.equal(end.winner, 0);
  });

  for (const [players, individual] of [[3, false], [4, true]] as const) {
    it(`computer players finish whole ${players}-player games with legal moves only`, () => {
      const wins = Array<number>(players).fill(0);
      for (let seed = 1; seed <= 60; seed++) {
        const rand = mulberry32(seed);
        let s = newGame(defaultConfig(players, { targetScore: 1500, individual }), seed);
        let hands = 1;
        for (let steps = 0; s.status !== 'gameOver'; steps++) {
          assert.ok(steps < 30000, `seed ${seed} did not finish`);
          if (s.status === 'handOver') s = startNextHand(s, seed * 31 + hands++);
          else s = applyAction(s, s.turn.player, botAction(viewFor(s, s.turn.player), 'normal', rand));
          checkConservation(s);
        }
        wins[s.winner!]!++;
      }
      assert.ok(wins.every((w) => w > 0), `every seat can win (${wins})`);
    });
  }
});
