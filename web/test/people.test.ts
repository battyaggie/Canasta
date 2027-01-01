import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { describe, it } from 'node:test';
import { PEOPLE, seatPeople } from '../../shared/people.js';

describe('people at the 3D table', () => {
  it('has a model and a picture for everyone on the list', () => {
    for (const { id } of PEOPLE) {
      assert.ok(existsSync(`web/avatars/${id}.glb`), `${id}.glb`);
      assert.ok(existsSync(`web/portraits/${id}.jpg`), `${id}.jpg`);
    }
  });

  it('seats four different people when nobody chose', () => {
    assert.equal(new Set(seatPeople([undefined, undefined, undefined, undefined])).size, 4);
  });

  it('keeps every choice, and never gives a chosen person to someone who did not choose', () => {
    assert.deepEqual(seatPeople(['woman-3', 'woman-3']), ['woman-3', 'woman-3']);
    const all = seatPeople([undefined, 'man-4', undefined, 'man-3']);
    assert.equal(all[1], 'man-4');
    assert.equal(all[3], 'man-3');
    assert.equal(new Set(all).size, 4);
  });

  it('honours the older plain choices of a man or a woman', () => {
    const [a, b] = seatPeople(['woman', 'man']);
    assert.match(a!, /^woman-/);
    assert.match(b!, /^man-/);
  });
});
