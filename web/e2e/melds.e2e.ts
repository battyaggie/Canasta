// Opening with several melds in one go, the "Your turn!" flash, and 3 or 4 players each for themselves.
//   npm run build:web && npx tsx web/e2e/melds.e2e.ts
import { c, scenario } from '../../engine/test/helpers.js';
import type { GameState } from '../../engine/src/index.js';
import { createRequire } from 'node:module';
import { chromium, check, eventually, startStatic, watchErrors } from './util.js';

const PORT = 8131;
const SHOTS = process.env.SHOTS ?? '/tmp/canasta-shots';
const errors: string[] = [];
/** Meta's headset emulator, if installed (npm i -D iwer, or IWER_PATH): then the tables are also checked in VR. */
const iwer = ((): string | null => {
  if (process.env.IWER_PATH) return process.env.IWER_PATH;
  try {
    return createRequire(import.meta.url).resolve('iwer/build/iwer.min.js');
  } catch {
    return null;
  }
})();
const server = await startStatic(PORT);
const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });

/** Open a page on a saved game against the computer, with exactly these cards. */
async function open(game: GameState, botdelay = 100) {
  const { players, individual } = game.config;
  const names = ['Mark', 'Anna', 'Ben', 'Carla'].slice(0, players);
  const save = {
    code: 'LOCAL',
    settings: { players, mode: 'async', targetScore: 5000, bots: names.slice(1).map((_, i) => i + 1), botLevel: 'normal', ...(individual ? { individual } : {}) },
    seats: names.map((name) => ({ name, token: name })),
    phase: 'playing',
    game,
    lastMoveAt: 1,
    createdAt: 1,
  };
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 800 } })).newPage();
  watchErrors(page, `${players}p`, errors);
  await page.addInitScript((s: string) => localStorage.setItem('canasta.local.save', s), JSON.stringify(save));
  if (iwer) {
    await page.addInitScript({ path: iwer });
    await page.addInitScript(() => {
      const IWER = (window as any).IWER;
      const device = new IWER.XRDevice(IWER.metaQuest3);
      device.installRuntime({ forceInstall: true });
      device.position.set(0, 1.22, 0);
      device.quaternion.set(-0.27, 0, 0, 0.963); // looking down at the table
    });
  }
  await page.goto(`http://localhost:${PORT}/?nosw&botdelay=${botdelay}`);
  await page.click('#resume');
  await page.locator('#hand').waitFor();
  return page;
}
const suits = ['S', 'H', 'D', 'C'] as const;
const set = (rank: Parameters<typeof c>[0], n: number): number[] => Array.from({ length: n }, (_, i) => c(rank, suits[i % 4], i < 4 ? 0 : 1));
const names = (page: any): Promise<string[]> => page.evaluate(() => (window as any).__canasta3d?.names() ?? []);
const clickOn = async (page: any, name: string) => {
  const p = await page.evaluate((n: string) => (window as any).__canasta3d.point(n), name);
  if (!p) throw new Error(`nothing called ${name} on the table`);
  await page.mouse.click(p.x, p.y);
};
const to3d = async (page: any) => {
  await page.click('#enter-3d');
  await eventually(() => names(page), (n) => n.some((x) => x.startsWith('card:')), 'the 3D table opens');
};

try {
  const K = set('K', 3);
  const nines = set('9', 2);
  const two = c('2', 'S');
  const opening = () => scenario({ hands: [[...K, ...nines, two, c('4', 'S'), c('5', 'S')], set('7', 2)], phase: 'play', scores: [0, 0] });

  console.log('opening with two melds in one go (2D)');
  const page = await open(opening());
  check((await page.locator('.turn-flash').innerText()) === 'Your turn!', '"Your turn!" flashes when it is my turn');
  // Picked in a mixed-up order, with one wild card for the pair of nines: 30 + 20 + 20 = 70 points.
  for (const label of ['2 of spades', 'King of spades', '9 of hearts', 'King of hearts', '9 of spades', 'King of diamonds']) {
    await page.locator(`#hand .card[aria-label^="${label}"]`).first().click();
  }
  check(/So far: 70/.test(await page.locator('#hint').innerText()), 'the hint counts 70 points');
  await page.click('#meld');
  await eventually(() => page.locator('.meld').count(), (n) => n === 2, 'both melds are laid down with one press');
  await eventually(() => page.locator('.turn-flash').count(), (n) => n === 0, 'the flash goes away by itself');
  await page.locator('#hand .card').first().click();
  await page.click('#discard');
  await eventually(() => page.locator('.turn-flash').count(), (n) => n === 1, 'it flashes again when my next turn begins', 8000);
  await page.screenshot({ path: `${SHOTS}/melds-flash.png` });
  await page.context().close(); // each open 3D table keeps the processor busy

  console.log('opening on the 3D table');
  const p3 = await open(opening(), 2000);
  await to3d(p3);
  for (const id of K) await clickOn(p3, `card:${id}`);
  await clickOn(p3, 'button:layDown');
  await eventually(() => p3.locator('.toast').innerText().catch(() => ''), (t) => /30 of the 50 points so far/.test(t), 'too few points: the melds are set aside, with a clear message');
  for (const id of [...nines, two]) await clickOn(p3, `card:${id}`);
  await clickOn(p3, 'button:layDown');
  await eventually(() => names(p3), (n) => n.includes('meld:mine:K') && n.includes('meld:mine:9'), 'adding a second meld lays both down');
  const holders = () => p3.evaluate(() => (window as any).__canasta3d.holders()[0].cards as number);
  check((await holders()) === 2, "Anna's 2 cards stand in the holder in front of her");
  if (!iwer) {
    await clickOn(p3, `card:${c('4', 'S')}`);
    await clickOn(p3, 'pile');
  } else {
    await clickOn(p3, `card:${c('4', 'S')}`);
    await clickOn(p3, 'pile');
    await p3.click('#enter-vr');
    await eventually(() => names(p3), (n) => n.includes('button:recentre') && !n.includes('yourTurn'), 'in the headset, waiting for Anna to play');
  }
  await eventually(() => p3.evaluate(() => (window as any).__canasta3d.acting().length), (n) => n === 1, 'Anna acts out her move', 8000);
  await eventually(holders, (n) => n === 3, 'the card she draws goes into her holder', 8000);
  await eventually(holders, (n) => n === 2, 'the card she discards comes out of it', 8000);
  if (iwer) {
    await eventually(() => names(p3), (n) => n.includes('yourTurn'), '"Your turn!" appears in the headset when my turn comes', 12000);
    await p3.screenshot({ path: `${SHOTS}/melds-vr-flash.png` });
    await eventually(() => names(p3), (n) => !n.includes('yourTurn'), 'and goes away by itself');
  }
  await p3.context().close();

  console.log('the 3D table full of melds');
  const mine = [set('A', 4), [...set('J', 3), c('2', 'H')], set('8', 3)];
  const theirs = [set('Q', 7), set('10', 5), set('6', 3)];
  const base = { phase: 'play' as const, pile: [c('4', 'H'), c('5', 'H'), c('7', 'C', 1), c('7', 'D', 1), c('4', 'D'), c('5', 'D'), c('4', 'C'), c('5', 'C')] };
  const my = [c('K', 'S'), c('9', 'S'), c('5', 'S'), c('4', 'S'), c('JOKER')];
  const tables: [string, GameState][] = [
    ['2', scenario({ ...base, hands: [my, set('7', 3)], melds: [mine, theirs], redThrees: [[c('3', 'H')], [c('3', 'D')]] })],
    ['3', scenario({ ...base, players: 3, hands: [my, set('7', 3), [c('7', 'C')]], melds: [mine, theirs, [set('K', 4).slice(1), set('9', 4).slice(1)]], redThrees: [[], [c('3', 'D')], []] })],
    ['4i', scenario({ ...base, players: 4, individual: true, hands: [my, set('7', 3), [c('7', 'C')], [c('7', 'S', 1)]], melds: [mine, [theirs[0]!, theirs[2]!], [set('K', 4).slice(1), set('9', 4).slice(1)], [theirs[1]!]], redThrees: [[], [c('3', 'D')], [], []] })],
  ];
  for (const [name, game] of tables) {
    const t = await open(game);
    const sides = game.sides.length;
    check((await t.locator('.side').count()) === sides, `${name}: ${sides} separate score panels`);
    await eventually(() => t.locator('.turn-flash').count(), (n) => n === 0, 'flash over');
    await t.screenshot({ path: `${SHOTS}/melds-2d-${name}.png` });
    await t.locator('.topbar button', { hasText: 'Scores' }).click();
    check((await t.locator('.scores tr').count()) === sides, `${name}: the score list has ${sides} lines`);
    await t.click('#close-overlay');
    await to3d(t);
    for (const meld of ['A', 'J', '8']) {
      check((await t.evaluate((n: string) => (window as any).__canasta3d.names().includes(n), `meld:mine:${meld}`)), `${name}: my meld of ${meld}s is on the 3D table`);
    }
    await eventually(() => t.evaluate(() => (window as any).__canasta3d.figures().every((f: any) => f.loaded)), Boolean, 'the people are seated', 15000);
    await t.waitForTimeout(400);
    await t.screenshot({ path: `${SHOTS}/melds-3d-${name}.png` });
    if (iwer) {
      await t.click('#enter-vr');
      await eventually(() => names(t), (n) => n.includes('button:recentre'), 'the headset view starts');
      await t.waitForTimeout(1500);
      for (const thing of ['stock', 'pile', 'meld:mine:A', 'meld:mine:J', 'meld:mine:8']) {
        const seen = await t.evaluate((n: string) => (window as any).__canasta3d.seenFirst(n), thing);
        check(seen === thing || (thing.startsWith('meld') && seen === 'meld'), `${name}, headset: nothing hides ${thing} (${seen})`);
      }
      await t.screenshot({ path: `${SHOTS}/melds-vr-${name}.png` });
    }
    await t.context().close();
  }

  console.log('starting 3 and 4 player games against the computer');
  for (const [id, seats, cards] of [['#vs3', 3, 13], ['#vs4i', 4, 11]] as const) {
    const t = await (await browser.newContext({ viewport: { width: 390, height: 800 } })).newPage();
    watchErrors(t, id, errors);
    await t.goto(`http://localhost:${PORT}/?nosw&seed=11&botdelay=10`);
    await t.click(id);
    await eventually(() => t.locator('.side').count(), (n) => n === seats, `${id}: ${seats} players, each with their own melds`);
    check((await t.locator('#hand .card').count()) === cards, `${cards} cards each`);
    check((await t.locator('.chip .tag.team').count()) === 0, 'nobody is a partner');
    for (let i = 0; i < 2; i++) {
      await eventually(() => t.locator('#draw').isEnabled(), Boolean, 'my turn', 10000);
      await t.click('#draw');
      await t.locator('#hand .card').first().click();
      await t.click('#discard');
    }
    await t.screenshot({ path: `${SHOTS}/phone-${id.slice(1)}.png` });
    await t.context().close();
  }
  check(errors.length === 0, `no JavaScript errors (${errors.join('; ') || 'none'})`);
  console.log('\nPASS: melds');
} finally {
  await browser.close();
  server.close();
}
