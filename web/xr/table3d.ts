// The 3D card table: three.js, on a normal screen (mouse or touch) or in a headset (WebXR, VR or passthrough).
// It holds no game state of its own. web/app.ts owns the connection and the game, calls update() with a
// snapshot whenever something changes, and gets the player's taps back through TableActions, so every move
// goes through the same checks as on a phone.
import * as THREE from 'three';
import { ALL_CARDS, isCanasta, isNaturalCanasta, isPartnership, isWild, sideCount, sideOf, type Meld, type MeldPlay, type PlayerView } from '../../engine/src/index.js';
import { Person, type Look } from './people.js';
import type { Figure } from '../../shared/protocol.js';
import { handGroup } from '../cardview.js';
import { CARD_H, CARD_W, cardBack, cardFace, disposeObject, textPanel } from './text.js';

export interface TableModel {
  view: PlayerView;
  seatNames: string[];
  seatOnline: boolean[];
  /** The figure each player chose for the 3D table (a man or a woman), if they chose one. */
  seatFigures?: (Figure | undefined)[];
  /** Hand already sorted the way the 2D app shows it, without staged cards. */
  hand: number[];
  selected: ReadonlySet<number>;
  /** Cards that came into the hand this turn (drawn or picked up), highlighted until the turn ends. */
  fresh: ReadonlySet<number>;
  staged: readonly MeldPlay[];
  target: MeldPlay['rank'] | null;
  canAddToMelds: boolean;
  canSkipDiscard: boolean;
  canLookThrough: boolean;
  scoreLine: string;
  hint: string;
  toast: string | null;
  connection: string | null;
  /** Pass & play: whose turn it is while the cards are hidden. */
  coveredFor: string | null;
  overlay: { title: string; lines: string[]; button: 'nextHand' | 'rematch' | null } | null;
  /** Voice chat button label (online tables only). */
  mic?: string | null;
}

export interface TableActions {
  tapCard(id: number): void;
  /** False when the picked cards do not fit this meld. */
  tapMeld(rank: MeldPlay['rank']): boolean;
  tapStock(): void;
  tapPile(): void;
  tapCloth(): void;
  layDown(): void;
  clear(): void;
  skipDiscard(): void;
  reveal(): void;
  nextHand(): void;
  rematch(): void;
  closeOverlay(): void;
  exit(): void;
  toggleMic?(): void;
}

type Hit =
  | { kind: 'card'; id: number }
  | { kind: 'meld'; rank: MeldPlay['rank'] }
  | { kind: 'stock' }
  | { kind: 'pile' }
  | { kind: 'cloth' }
  | { kind: 'button'; run: () => void };

// ------------------------------------------------------------------ layout (metres)
// The player sits at the origin looking down -z. The table top is at TABLE_Y, eyes at about EYE_Y.
const TABLE_Y = 0.72;
const EYE_Y = 1.22;
const TABLE_W = 1.9;
const TABLE_D = 1.25;
/** Table centre: the near edge stays just in front of the player. */
const TABLE_Z = -0.05 - TABLE_D / 2;
/** Cards lying on the table are drawn larger than real cards (like jumbo cards) so they are easy to read in a headset. */
const BIG = 1.6;
/** Players across the table sit back far enough that their hands do not hide their melds. */
const FAR_SEAT_Z = TABLE_Z - TABLE_D / 2 - 0.24;
const STOCK_X = -0.12;
const PILE_X = 0.12;
/** Width of one meld in a row, in card units (before the zone's scale). */
const MELD_GAP = CARD_W * 1.2;
/** How far each further card of a meld is moved down, in card units: the corner index stays visible. */
const MELD_STEP = 0.0195;

/** Where one side's melds lie: a row centred on x. The cards lean towards the player, like on a card rack. */
interface MeldZone {
  x: number;
  width: number;
  /** Far edge (mine, which grows towards me) or near edge (the others, which grow away from me). */
  farZ?: number;
  nearZ?: number;
  tilt: number;
  /** Turned about the vertical, so the melds at the sides face my seat. */
  yaw?: number;
  scale: number;
  caption?: string;
}
/** How long a card takes to glide to a new place, in seconds. */
const GLIDE_S = 0.35;
const LIFT = 0.0006; // keeps stacked flat cards from flickering into each other


interface AvatarParts {
  root: THREE.Group;
  body: THREE.Group;
  head: THREE.Group;
  left: THREE.Mesh;
  right: THREE.Mesh;
  /** Upper arm and forearm, left then right; re-aimed every frame from shoulder to hand. */
  arms: [THREE.Mesh, THREE.Mesh, THREE.Mesh, THREE.Mesh];
  elbows: [THREE.Mesh, THREE.Mesh];
  eyes: THREE.Mesh[];
  mouth: THREE.Mesh;
  nextBlink: number;
  /** The movement being acted out: from where the hand was, through these points (seat space), and back to rest. */
  move: { from: THREE.Vector3; via: { to: THREE.Vector3; at: number }[]; start: number } | null;
  /** The ready-made person, once its model has loaded; until then (or if it can't load) the simple figure shows. */
  person: Person | null;
  /** Which model this seat shows: the player's own choice, or the seat's default. */
  build: Figure;
  /** The simple figure's parts, hidden once the person is there. */
  simple: THREE.Object3D[];
  online: boolean;
  /** Height of their card holder above the table. */
  holderY: number;
}

/** A look for each seat: shirt, skin and hair, so the players are easy to tell apart. */
const LOOKS: ({ shirt: number; skin: number; hair: number; long: boolean } & { person: Look })[] = [
  { shirt: 0x3d7bd9, skin: 0xf1c9a5, hair: 0x5a3a22, long: false, person: { build: 'man', skin: 0xf8e6d8, hair: 0x6b4a2e, outfit: 0xb4c8ff } },
  { shirt: 0xc8553d, skin: 0xe0ac85, hair: 0xb8b8b8, long: true, person: { build: 'woman', skin: 0xf2dccc, hair: 0xd6d6d6, outfit: 0xffc4b4 } },
  { shirt: 0x47a86b, skin: 0xc68d63, hair: 0x1f1a17, long: false, person: { build: 'man', skin: 0xb98a6a, hair: 0x2a2420, outfit: 0xc0ecc4 } },
  { shirt: 0x8e4fc9, skin: 0xf3d2b8, hair: 0xc9963f, long: true, person: { build: 'woman', skin: 0xfff2e8, hair: 0xe0b060, outfit: 0xdcc4ff } },
];
/** The players' card holder, in seat space: on the table in front of them, a hand resting on either side. */
const HOLDER_Z = 0.28;
/** How high the cards stand in the holder across the table and in those at the sides: just above the melds that lie in front of it. */
const HOLDER_FAR_Y = 0.21;
const HOLDER_SIDE_Y = 0.14;
const PERSON_HAND_L = new THREE.Vector3(0.21, TABLE_Y + 0.045, 0.3);
const PERSON_HAND_R = new THREE.Vector3(-0.21, TABLE_Y + 0.045, 0.3);
/** Every move by another player looks the same, whichever cards are played. Times in seconds. */
const ACT_TAKE = 0.2; // the hand is at the card holder (or has reached the stock or pile)
const ACT_PUT = 0.62; // the card arrives
const ACT_END = 0.98; // the hand is back at rest
const SHOULDER_L = new THREE.Vector3(-0.19, 1.12, 0.02);
const SHOULDER_R = new THREE.Vector3(0.19, 1.12, 0.02);
const HAND_L = new THREE.Vector3(-0.21, TABLE_Y + 0.045, 0.3);
const HAND_R = new THREE.Vector3(0.21, TABLE_Y + 0.045, 0.3);
const UP = new THREE.Vector3(0, 1, 0);

/** Stretch a unit-height cylinder between two points. */
function aimLimb(limb: THREE.Mesh, a: THREE.Vector3, b: THREE.Vector3): void {
  const dir = new THREE.Vector3().subVectors(b, a);
  limb.position.copy(a).addScaledVector(dir, 0.5);
  limb.scale.set(1, Math.max(0.001, dir.length()), 1);
  limb.quaternion.setFromUnitVectors(UP, dir.normalize());
}

/** A simple elbow: halfway between shoulder and hand, dropped down and out a little. */
function elbowFor(shoulder: THREE.Vector3, hand: THREE.Vector3): THREE.Vector3 {
  const e = new THREE.Vector3().lerpVectors(shoulder, hand, 0.5);
  const reach = shoulder.distanceTo(hand);
  const bend = Math.max(0, 0.42 - reach) * 0.6 + 0.02;
  e.y -= bend;
  e.x += Math.sign(shoulder.x) * bend * 0.8;
  return e;
}

export async function xrSupport(): Promise<{ vr: boolean; ar: boolean }> {
  const xr = (navigator as Navigator & { xr?: { isSessionSupported(m: string): Promise<boolean> } }).xr;
  if (!xr) return { vr: false, ar: false };
  const [vr, ar] = await Promise.all([xr.isSessionSupported('immersive-vr').catch(() => false), xr.isSessionSupported('immersive-ar').catch(() => false)]);
  return { vr, ar };
}

export class Table3D {
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(62, 1, 0.02, 30);
  /** Everything at the table moves together when the player recentres in a headset. */
  private tableRoot = new THREE.Group();
  /** Rebuilt on every update(). */
  private dynamic = new THREE.Group();
  private room = new THREE.Group();
  private avatars = new Map<number, AvatarParts>();
  private hits: THREE.Object3D[] = [];
  private named = new Map<string, THREE.Object3D>();
  /** Name signs that turn to face the viewer. */
  private billboards: THREE.Object3D[] = [];
  private hovered = new Set<THREE.Object3D>();
  private raycaster = new THREE.Raycaster();
  private model: TableModel | null = null;
  private previous: TableModel | null = null;
  private resizeObserver: ResizeObserver;
  private controllers: { ray: THREE.Group; line: THREE.Line; source: XRInputSource | null }[] = [];
  private hands: { hand: THREE.Group; armed: boolean }[] = [];
  private session: XRSession | null = null;
  private needsRecentre = false;
  private framesInSession = 0;
  private lastToast: string | null = null;
  private pointerDown: { x: number; y: number; card: number | null } | null = null;
  /** Mouse position (normalised) while carrying cards with the mouse. */
  private pointerNdc = new THREE.Vector2();
  /** A trigger, pinch or grip held on a card in my hand that may turn into carrying it. */
  private pending: { source: THREE.Group; card: number; t: number; from: THREE.Vector3 } | null = null;
  /** Cards being carried by hand (or mouse), to be put down on the table. */
  private carry: { ids: number[]; source: THREE.Group | 'mouse'; by: 'select' | 'squeeze' | 'mouse'; group: THREE.Group } | null = null;
  private turnFlash: { panel: THREE.Mesh; t0: number } | null = null;
  private clock = new THREE.Clock();
  /** Cards on their way to a new place. */
  private glides: { obj: THREE.Object3D; fromPos: THREE.Vector3; fromQuat: THREE.Quaternion; toPos: THREE.Vector3; toQuat: THREE.Quaternion; t0: number; dur: number; back?: THREE.Object3D }[] = [];
  /** The cards standing in each other player's holder (backs towards me), rebuilt on every update. */
  private holders = new Map<number, THREE.Mesh[]>();
  /** Where each side's melds lie, for the players' hands to reach to. */
  private meldSpots = new Map<number, THREE.Vector3>();
  /** Where carried cards were let go, until the next rebuild. */
  private carried = new Map<number, { pos: THREE.Vector3; quat: THREE.Quaternion }>();

  constructor(
    private host: HTMLElement,
    private actions: TableActions,
  ) {
    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.xr.enabled = true;
    this.renderer.xr.setReferenceSpaceType('local-floor');
    host.appendChild(this.renderer.domElement);
    this.renderer.domElement.setAttribute('aria-label', '3D card table');

    this.scene.background = new THREE.Color(0x14231c);
    this.scene.add(new THREE.HemisphereLight(0xffffff, 0x334433, 2.2));
    const sun = new THREE.DirectionalLight(0xffffff, 1.4);
    sun.position.set(0.5, 2.5, 1);
    this.scene.add(sun);

    // On a flat screen the view is from a little higher and further back than a seated head,
    // so the whole table fits; in a headset the player's real head takes over.
    this.camera.position.set(0, 1.4, 0.34);
    this.camera.lookAt(0, TABLE_Y + 0.08, TABLE_Z - 0.1);
    this.scene.add(this.camera);

    this.buildRoom();
    this.tableRoot.add(this.buildTable());
    this.tableRoot.add(this.dynamic);
    this.scene.add(this.tableRoot);
    this.setupControllers();

    const canvas = this.renderer.domElement;
    canvas.addEventListener('pointerdown', this.onPointerDown);
    canvas.addEventListener('pointerup', this.onPointerUp);
    canvas.addEventListener('pointermove', this.onPointerMove);
    canvas.addEventListener('pointerleave', this.onPointerLeave);
    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(host);
    this.resize();
    this.renderer.setAnimationLoop(this.frame);

    // Browser tests click on things in the scene by name.
    (window as unknown as { __canasta3d?: unknown }).__canasta3d = {
      point: (name: string) => {
        this.finishGlides();
        return this.screenPoint(name);
      },
      /** True while cards are still gliding to their places. */
      gliding: () => this.glides.length > 0,
      /** Seats whose figure is acting out a move right now. */
      acting: () => [...this.avatars].filter(([, av]) => av.move).map(([seat]) => seat),
      /** How many cards stand in each other player's holder. */
      holders: () => [...this.holders].map(([seat, cards]) => ({ seat, cards: cards.length })),
      names: () => [...this.named.keys()],
      world: (name: string) => {
        this.finishGlides();
        return this.named.get(name)?.getWorldPosition(new THREE.Vector3()).toArray() ?? null;
      },
      presenting: () => this.renderer.xr.isPresenting,
      /** Which figure (man or woman) each other seat shows, and whether the model has loaded. */
      figures: () => [...this.avatars].map(([seat, av]) => ({ seat, build: av.build, loaded: !!av.person })),
      /** What a click at this screen point would hit (tests). */
      at: (x: number, y: number) => {
        this.finishGlides();
        const rect = this.renderer.domElement.getBoundingClientRect();
        const hit = this.ndcHit(new THREE.Vector2(((x - rect.left) / rect.width) * 2 - 1, -((y - rect.top) / rect.height) * 2 + 1));
        return hit ? ([...this.named].find(([, o]) => o === hit.object)?.[0] ?? (hit.object.userData.hit as Hit).kind) : null;
      },
      /** What the player's eye sees first when looking at a named thing (tests: is it hidden behind the hand?). */
      seenFirst: (name: string) => {
        this.finishGlides();
        const obj = this.named.get(name);
        if (!obj) return null;
        const eye = (this.renderer.xr.isPresenting ? this.renderer.xr.getCamera() : this.camera).getWorldPosition(new THREE.Vector3());
        const target = obj.getWorldPosition(new THREE.Vector3());
        this.raycaster.set(eye, target.sub(eye).normalize());
        const first = this.raycaster.intersectObjects(this.hits, false)[0]?.object;
        return first ? ([...this.named].find(([, o]) => o === first)?.[0] ?? (first.userData.hit as Hit).kind) : null;
      },
    };
  }

  // ---------------------------------------------------------------- public

  update(model: TableModel): void {
    this.previous = this.model;
    this.model = model;
    this.rebuild();
    this.animateAvatarsFromChanges();
    if (model.toast && model.toast !== this.lastToast) this.buzz();
    this.lastToast = model.toast;
  }

  /** In the headset: a big "Your turn!" in front of the player that flashes and fades, with a buzz in the controllers. */
  flashTurn(): void {
    this.endFlash();
    if (!this.session) return; // on a normal screen the page shows it
    const panel = textPanel('Your turn!', { width: 0.62, height: 0.16, size: 0.1, bold: true, bg: '#e0b22e', fg: '#111', border: '#ffffff' });
    panel.position.set(0, 1.0, -0.9); // below the message panel, above the cards
    panel.renderOrder = 20;
    (panel.material as THREE.MeshBasicMaterial).depthTest = false;
    this.tableRoot.add(panel);
    this.named.set('yourTurn', panel);
    this.turnFlash = { panel, t0: this.clock.getElapsedTime() };
    this.buzz(0.8);
  }

  private endFlash(): void {
    if (!this.turnFlash) return;
    this.tableRoot.remove(this.turnFlash.panel);
    disposeObject(this.turnFlash.panel);
    this.turnFlash = null;
    this.named.delete('yourTurn');
  }

  private animateFlash(t: number): void {
    if (!this.turnFlash) return;
    const s = t - this.turnFlash.t0;
    const v = this.model?.view;
    if (s > 2.6 || !v || v.status !== 'playing' || v.turn.player !== v.you) return this.endFlash();
    // Two flashes, then it stays for a moment and fades.
    const opacity = s < 1.2 ? 0.55 + 0.45 * Math.cos((s / 0.6) * Math.PI * 2) : s < 2 ? 1 : 1 - (s - 2) / 0.6;
    (this.turnFlash.panel.material as THREE.MeshBasicMaterial).opacity = Math.max(0, opacity);
  }

  async enterXR(mode: 'immersive-vr' | 'immersive-ar'): Promise<void> {
    const xr = (navigator as Navigator & { xr?: XRSystem }).xr;
    if (!xr || this.session) return;
    const session = await xr.requestSession(mode, { optionalFeatures: ['local-floor', 'hand-tracking'] });
    this.session = session;
    const passthrough = mode === 'immersive-ar';
    this.scene.background = passthrough ? null : new THREE.Color(0x14231c);
    this.room.visible = !passthrough;
    session.addEventListener('end', () => {
      this.session = null;
      this.scene.background = new THREE.Color(0x14231c);
      this.room.visible = true;
      this.tableRoot.position.set(0, 0, 0);
      this.tableRoot.rotation.set(0, 0, 0);
      this.rebuild();
    });
    await this.renderer.xr.setSession(session);
    this.needsRecentre = true;
    this.framesInSession = 0;
    this.rebuild();
  }

  dispose(): void {
    void this.session?.end().catch(() => undefined);
    this.renderer.setAnimationLoop(null);
    this.resizeObserver.disconnect();
    disposeObject(this.scene);
    this.renderer.dispose();
    this.renderer.domElement.remove();
    delete (window as unknown as { __canasta3d?: unknown }).__canasta3d;
  }

  /** Where a named object appears on screen, in CSS pixels (for tests). */
  screenPoint(name: string): { x: number; y: number } | null {
    const obj = this.named.get(name);
    if (!obj) return null;
    // Cards in a fan overlap: aim at the corner index, the part that is always visible.
    const isCard = (obj.userData.hit as Hit | undefined)?.kind === 'card';
    const p = isCard ? obj.localToWorld(new THREE.Vector3(-CARD_W * 0.35, CARD_H * 0.3, 0)) : obj.getWorldPosition(new THREE.Vector3());
    p.project(this.camera);
    const rect = this.renderer.domElement.getBoundingClientRect();
    return { x: rect.left + ((p.x + 1) / 2) * rect.width, y: rect.top + ((1 - p.y) / 2) * rect.height };
  }

  // ---------------------------------------------------------------- fixed scenery

  private buildRoom(): void {
    const floor = new THREE.Mesh(new THREE.CircleGeometry(6, 48), new THREE.MeshStandardMaterial({ color: 0x3b2f27, roughness: 0.95 }));
    floor.rotation.x = -Math.PI / 2;
    this.room.add(floor);
    const wall = new THREE.Mesh(
      new THREE.CylinderGeometry(6, 6, 4, 48, 1, true),
      new THREE.MeshStandardMaterial({ color: 0x24382e, side: THREE.BackSide, roughness: 1 }),
    );
    wall.position.y = 2;
    this.room.add(wall);
    const lamp = new THREE.PointLight(0xffe2b0, 3, 4, 1.5);
    lamp.position.set(0, 2.1, TABLE_Z);
    this.room.add(lamp);
    this.scene.add(this.room);
  }

  private buildTable(): THREE.Group {
    const g = new THREE.Group();
    const felt = new THREE.Mesh(new THREE.BoxGeometry(TABLE_W, 0.03, TABLE_D), new THREE.MeshStandardMaterial({ color: 0x0f5c3a, roughness: 0.9 }));
    felt.position.set(0, TABLE_Y - 0.015, TABLE_Z);
    felt.userData.hit = { kind: 'cloth' } satisfies Hit;
    felt.userData.ownsGeometry = true;
    this.hits.push(felt);
    this.named.set('cloth', felt);
    const rim = new THREE.Mesh(new THREE.BoxGeometry(TABLE_W + 0.08, 0.05, TABLE_D + 0.08), new THREE.MeshStandardMaterial({ color: 0x5a3a22, roughness: 0.6 }));
    rim.position.set(0, TABLE_Y - 0.035, TABLE_Z);
    g.add(rim, felt);
    for (const [x, z] of [
      [-1, -1],
      [1, -1],
      [-1, 1],
      [1, 1],
    ] as const) {
      const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.025, TABLE_Y - 0.06), rim.material);
      leg.position.set((x * TABLE_W) / 2.2, (TABLE_Y - 0.06) / 2, TABLE_Z + (z * TABLE_D) / 2.2);
      g.add(leg);
    }
    g.userData.fixed = true;
    return g;
  }

  // ---------------------------------------------------------------- the game, rebuilt on each update

  /** Rebuild the table, then let every card that moved glide from where it was to its new place. */
  private rebuild(): void {
    const before = this.cardPlaces();
    for (const [id, place] of this.carried) if (!before.has(id)) before.set(id, place);
    this.carried.clear();
    this.buildScene();
    this.startGlides(before);
  }

  /** Where every face-up card is now (world space), by card id. */
  private cardPlaces(): Map<number, { pos: THREE.Vector3; quat: THREE.Quaternion }> {
    const places = new Map<number, { pos: THREE.Vector3; quat: THREE.Quaternion }>();
    // Cards still on their way are measured where they are now, so a new glide carries on from there.
    this.scene.updateMatrixWorld();
    const visit = (o: THREE.Object3D) => {
      const id = o.userData.cardId as number | undefined;
      if (id !== undefined) places.set(id, { pos: o.getWorldPosition(new THREE.Vector3()), quat: o.getWorldQuaternion(new THREE.Quaternion()) });
    };
    this.dynamic.traverse(visit);
    this.carry?.group.traverse(visit);
    this.glides = []; // those cards are about to be replaced
    return places;
  }

  private startGlides(before: Map<number, { pos: THREE.Vector3; quat: THREE.Quaternion }>): void {
    const now = this.model?.view;
    const prev = this.previous?.view;
    this.scene.updateMatrixWorld();
    const t0 = this.clock.getElapsedTime();
    // A card that has just come into my hand from the stock flies in from the top of the stock;
    // one the player before me has just discarded comes from their hand.
    const drew = !!now && !!prev && now.handNumber === prev.handNumber && now.stockCount < prev.stockCount && prev.turn.player === now.you;
    const stock = this.named.get('stock');
    // Another player's cards, discarded or melded, come out of their card holder in step with their hand.
    const actor = prev && now && now.handNumber === prev.handNumber && prev.turn.player !== now.you ? prev.turn.player : null;
    const holder = actor === null ? undefined : this.holders.get(actor);
    const slot = holder?.[Math.floor(holder.length / 2)] ?? (actor === null ? undefined : this.avatars.get(actor)?.root);
    const onTable = new Set<number>();
    if (now && actor !== null) {
      for (const id of now.sides[sideOf(now.config, actor)]!.melds.flatMap((x) => x.cardIds)) onTable.add(id);
      const top = now.pile[now.pile.length - 1];
      if (now.pile.length > prev!.pile.length && top !== undefined) onTable.add(top);
    }
    this.dynamic.traverse((o) => {
      const id = o.userData.cardId as number | undefined;
      if (id === undefined || !o.parent) return;
      let from = before.get(id);
      if (!from && drew && stock && o.userData.hit?.kind === 'card') from = { pos: stock.getWorldPosition(new THREE.Vector3()), quat: stock.getWorldQuaternion(new THREE.Quaternion()) };
      let back: THREE.Object3D | undefined;
      if (!from && slot && onTable.has(id)) {
        // It leaves the holder with its back to me and turns face up on the way.
        const pos = slot === this.avatars.get(actor!)?.root ? slot.localToWorld(new THREE.Vector3(0, TABLE_Y + 0.08, HOLDER_Z)) : slot.getWorldPosition(new THREE.Vector3());
        const quat = slot.getWorldQuaternion(new THREE.Quaternion()).multiply(new THREE.Quaternion().setFromAxisAngle(UP, Math.PI));
        from = { pos, quat };
        back = this.card(null);
        back.rotation.y = Math.PI;
        back.position.z = -0.0008;
        o.add(back);
      }
      if (!from) return;
      const to = o.getWorldPosition(new THREE.Vector3());
      if (to.distanceTo(from.pos) < 0.01) return;
      const parentQuat = o.parent.getWorldQuaternion(new THREE.Quaternion()).invert();
      this.glides.push({
        obj: o,
        fromPos: o.parent.worldToLocal(from.pos.clone()),
        fromQuat: parentQuat.clone().multiply(from.quat),
        toPos: o.position.clone(),
        toQuat: o.quaternion.clone(),
        t0: back ? t0 + ACT_TAKE : t0,
        dur: back ? ACT_PUT - ACT_TAKE : GLIDE_S,
        back,
      });
    });
    // A player draws: the new card in their holder comes from the stock.
    const drawn = holder?.[holder.length - 1];
    if (drawn?.parent && stock && now && prev && now.stockCount < prev.stockCount) {
      const parentQuat = drawn.parent.getWorldQuaternion(new THREE.Quaternion()).invert();
      this.glides.push({
        obj: drawn,
        fromPos: drawn.parent.worldToLocal(stock.getWorldPosition(new THREE.Vector3())),
        fromQuat: parentQuat.multiply(stock.getWorldQuaternion(new THREE.Quaternion())),
        toPos: drawn.position.clone(),
        toQuat: drawn.quaternion.clone(),
        t0: t0 + ACT_TAKE,
        dur: ACT_PUT - ACT_TAKE,
      });
    }
    this.moveGlides(t0);
  }

  /** Move gliding cards along (ease-out, about a third of a second). */
  private moveGlides(t: number): void {
    this.glides = this.glides.filter((g) => {
      const k = Math.min(1, Math.max(0, (t - g.t0) / g.dur));
      const e = 1 - (1 - k) ** 3;
      g.obj.position.lerpVectors(g.fromPos, g.toPos, e);
      g.obj.quaternion.slerpQuaternions(g.fromQuat, g.toQuat, e);
      if (k >= 1) g.back?.removeFromParent();
      return k < 1;
    });
  }

  /** Put every gliding card at its final place at once (before measuring positions, and for tests). */
  private finishGlides(): void {
    for (const g of this.glides) {
      g.back?.removeFromParent();
      g.obj.position.copy(g.toPos);
      g.obj.quaternion.copy(g.toQuat);
    }
    this.glides = [];
  }

  private buildScene(): void {
    const m = this.model;
    disposeObject(this.dynamic);
    this.dynamic.clear();
    this.hovered.clear();
    const cloth = this.named.get('cloth')!;
    this.hits = [cloth];
    this.billboards = [];
    this.named = new Map([['cloth', cloth]]);
    if (this.turnFlash) this.named.set('yourTurn', this.turnFlash.panel);
    if (!m) return;
    const v = m.view;
    const mySide = sideOf(v.config, v.you);
    const myPlay = v.status === 'playing' && v.turn.player === v.you && v.turn.phase === 'play';

    this.buildCenter(m);
    const sides = sideCount(v.config);
    this.buildMelds(m, mySide, { x: 0, width: sides === 4 ? 1 : 1.8, farZ: TABLE_Z + 0.16, tilt: 0.12, scale: 1.65 }, m.canAddToMelds);
    for (let rel = 1; rel < sides; rel++) {
      const side = (mySide + rel) % sides;
      const caption = isPartnership(v.config) ? 'Their melds' : `${m.seatNames[side] ?? `Seat ${side + 1}`}'s melds`;
      this.buildMelds(m, side, { ...this.meldZone(rel, sides), caption }, false);
    }
    this.buildAvatars(m);

    if (m.coveredFor) {
      this.addPanel(`Pass the headset to ${m.coveredFor}`, [], [[`I'm ${m.coveredFor}. Show my cards`, 'reveal', () => this.actions.reveal()]]);
    } else {
      this.buildHand(m);
      this.buildStaged(m);
    }

    // Information board, above the far side of the table.
    const lines = [m.scoreLine, m.hint].filter(Boolean).join('\n');
    const board = textPanel(lines, {
      width: 1.0,
      height: 0.24,
      size: 0.036,
      align: 'left',
      ...(v.status === 'playing' && v.turn.player === v.you ? { bg: 'rgba(224, 178, 46, 0.96)', fg: '#111' } : {}),
    });
    board.position.set(0, 1.85, TABLE_Z - TABLE_D / 2 - 0.35);
    board.rotation.x = 0.12;
    this.dynamic.add(board);
    const note = m.toast ?? m.connection;
    if (note) {
      const toast = textPanel(note, { width: 0.72, height: 0.11, size: 0.024, bg: m.toast ? 'rgba(140, 30, 30, 0.95)' : 'rgba(60, 60, 60, 0.95)' });
      toast.position.set(0, 1.22, -0.75);
      toast.rotation.x = -0.15;
      toast.renderOrder = 10;
      this.dynamic.add(toast);
      this.named.set('toast', toast);
    }

    // Buttons, to the right of the hand.
    const buttons: [string, string, () => void][] = [];
    const stagedCount = m.staged.length;
    if (myPlay && (m.selected.size > 0 || stagedCount > 0)) buttons.push([stagedCount ? `Lay down (${stagedCount})` : 'Lay down', 'layDown', () => this.actions.layDown()]);
    if (m.selected.size > 0 || stagedCount > 0 || m.target) buttons.push(['Clear', 'clear', () => this.actions.clear()]);
    if (m.canSkipDiscard) buttons.push(['Skip discard', 'skip', () => this.actions.skipDiscard()]);
    if (m.mic) buttons.push([m.mic, 'mic', () => this.actions.toggleMic?.()]);
    if (this.session) buttons.push(['Recentre', 'recentre', () => (this.needsRecentre = true)]);
    if (this.session) buttons.push(['Leave headset view', 'exit', () => void this.session?.end()]);
    buttons.forEach(([label, name, run], i) => {
      const b = textPanel(label, { width: 0.17, height: 0.045, size: 0.02, bold: true, bg: name === 'layDown' ? '#e0b22e' : 'rgba(240,240,240,0.95)', fg: '#111' });
      if (this.session) b.position.set(0.44, 0.9 - i * 0.055, -0.14);
      else b.position.set(0.42, 0.86 - i * 0.055, -0.12);
      b.rotation.set(-0.35, -0.45, 0, 'YXZ');
      this.addHit(b, { kind: 'button', run }, `button:${name}`);
    });

    if (m.overlay) {
      const extra: [string, string, () => void][] = [];
      if (m.overlay.button === 'nextHand') extra.push(['Deal the next hand', 'nextHand', () => this.actions.nextHand()]);
      if (m.overlay.button === 'rematch') extra.push(['Play again', 'rematch', () => this.actions.rematch()]);
      extra.push(['Look at the table', 'closeOverlay', () => this.actions.closeOverlay()]);
      this.addPanel(m.overlay.title, m.overlay.lines, extra);
    }
  }

  private addPanel(title: string, lines: string[], buttons: [string, string, () => void][]): void {
    const panel = textPanel([title, ...lines].join('\n'), { width: 0.62, height: 0.06 + lines.length * 0.034, size: 0.026, border: '#e0b22e' });
    panel.position.set(0, 1.18, -0.6);
    panel.renderOrder = 11;
    this.dynamic.add(panel);
    this.named.set('panel', panel);
    buttons.forEach(([label, name, run], i) => {
      const b = textPanel(label, { width: 0.4, height: 0.05, size: 0.022, bold: true, bg: i === 0 ? '#e0b22e' : 'rgba(240,240,240,0.95)', fg: '#111' });
      b.position.set((i - (buttons.length - 1) / 2) * 0.42, 1.18 - (0.06 + lines.length * 0.034) / 2 - 0.045, -0.6);
      b.renderOrder = 12;
      this.addHit(b, { kind: 'button', run }, `button:${name}`);
    });
  }

  private addHit(obj: THREE.Object3D, hit: Hit, name?: string, parent: THREE.Object3D = this.dynamic): void {
    obj.userData.hit = hit;
    obj.userData.baseScale = obj.scale.x;
    parent.add(obj);
    this.hits.push(obj);
    if (name) this.named.set(name, obj);
  }

  private card(id: number | null, opts: { selected?: boolean; ghost?: boolean } = {}): THREE.Mesh {
    const mat = new THREE.MeshBasicMaterial({
      map: id === null ? cardBack() : cardFace(id),
      alphaTest: 0.5,
      side: THREE.DoubleSide,
      color: opts.selected ? 0xfff09a : 0xffffff,
      transparent: !!opts.ghost,
      opacity: opts.ghost ? 0.8 : 1,
    });
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(CARD_W, CARD_H), mat);
    if (id !== null) mesh.userData.cardId = id;
    return mesh;
  }

  /** A card lying face up on the table, its top edge pointing away from the player. */
  private flatCard(id: number | null, x: number, z: number, layer: number): THREE.Mesh {
    const c = this.card(id);
    c.scale.setScalar(BIG);
    c.userData.baseScale = BIG;
    c.rotation.x = -Math.PI / 2;
    c.position.set(x, TABLE_Y + LIFT * (layer + 1), z);
    return c;
  }

  private buildCenter(m: TableModel): void {
    const v = m.view;
    // Stock: a squared stack of backs.
    const height = Math.max(0.002, v.stockCount * 0.0003);
    const stack = new THREE.Mesh(new THREE.BoxGeometry(CARD_W * BIG, height, CARD_H * BIG), new THREE.MeshStandardMaterial({ color: 0xf2f2f2 }));
    stack.position.set(STOCK_X, TABLE_Y + height / 2, TABLE_Z);
    this.dynamic.add(stack);
    const top = this.flatCard(null, STOCK_X, TABLE_Z, 0);
    top.position.y = TABLE_Y + height + LIFT;
    this.addHit(top, { kind: 'stock' }, 'stock');
    stack.userData.hit = { kind: 'stock' } satisfies Hit;
    this.hits.push(stack);
    this.label(`Stock ${v.stockCount}`, STOCK_X, TABLE_Z - 0.105);

    // Discard pile. Where the player may look through it, the cards are spread so every index shows.
    const pile = v.pile;
    if (pile.length === 0) {
      const empty = new THREE.Mesh(new THREE.PlaneGeometry(CARD_W * BIG, CARD_H * BIG), new THREE.MeshBasicMaterial({ color: 0x0a4029 }));
      empty.rotation.x = -Math.PI / 2;
      empty.position.set(PILE_X, TABLE_Y + LIFT, TABLE_Z);
      this.addHit(empty, { kind: 'pile' }, 'pile');
    } else {
      // With a player's melds on the right of the pile there is less room to spread it.
      const narrow = sideCount(v.config) === 4;
      const shown = m.canLookThrough ? pile.slice(narrow ? -7 : -20) : pile.slice(-1);
      shown.forEach((id, i) => {
        const c = this.flatCard(id, PILE_X + i * 0.026, TABLE_Z, i);
        // A frozen pile is marked, as at a real table, by a wild card turned sideways.
        if (v.pileFrozen && isWild(ALL_CARDS[id]!) && i === shown.length - 1) c.rotation.z = Math.PI / 2;
        this.addHit(c, { kind: 'pile' }, i === shown.length - 1 ? 'pile' : undefined);
      });
    }
    this.label(`Pile ${pile.length}${v.pileFrozen ? ' · frozen' : ''}`, PILE_X, TABLE_Z - 0.105);
  }

  /** A small upright label standing on the table. */
  private label(text: string, x: number, z: number, width = 0.17): void {
    const l = textPanel(text, { width, height: 0.04, size: 0.025 });
    l.position.set(x, TABLE_Y + 0.024, z);
    l.rotation.x = -0.5;
    this.dynamic.add(l);
  }

  /** The other sides' melds lie in front of their owner. */
  private meldZone(rel: number, sides: number): MeldZone {
    const far = { nearZ: TABLE_Z - 0.26, tilt: 0.75, scale: 2 };
    if (sides === 2) return { x: 0, width: 1.8, ...far };
    if (sides === 3) return { x: rel === 1 ? -0.47 : 0.47, width: 0.88, ...far };
    if (rel === 2) return { x: 0, width: 0.72, ...far };
    const x = rel === 1 ? -0.54 : 0.54;
    const nearZ = TABLE_Z + 0.07;
    return { x, width: 0.62, nearZ, tilt: 0.65, yaw: Math.atan2(-x, -nearZ), scale: 1.85 };
  }

  private buildMelds(m: TableModel, side: number, zone: MeldZone, clickable: boolean): void {
    const st = m.view.sides[side]!;
    // The row is laid out around its own origin, then turned as a whole.
    const row = new THREE.Group();
    row.position.set(zone.x, TABLE_Y, zone.nearZ ?? zone.farZ!);
    row.rotation.y = zone.yaw ?? 0;
    this.dynamic.add(row);
    row.updateMatrix();
    this.meldSpots.set(side, new THREE.Vector3(0, 0.06, zone.nearZ === undefined ? 0.1 : -0.1).applyMatrix4(row.matrix));
    const count = st.melds.length + (st.redThrees.length ? 1 : 0);
    if (!count) return;
    const scale = Math.min(zone.scale, zone.width / (count * MELD_GAP));
    const at = (i: number) => (i - (count - 1) / 2) * MELD_GAP * scale;
    st.melds.forEach((meld, i) => this.buildMeld(row, m, meld, at(i), zone, scale, clickable));
    if (st.redThrees.length) this.buildMeld(row, m, { rank: '3', cardIds: st.redThrees }, at(count - 1), zone, scale, false, 'Red 3');
    if (zone.caption) {
      const l = textPanel(zone.caption, { width: 0.34, height: 0.04, size: 0.026 });
      l.position.set(0, 0.016, 0.03);
      l.rotation.x = -0.9;
      row.add(l);
    }
  }

  /** One meld: its cards in a column on a bright backing, leaning towards me, with a large sign above it. */
  private buildMeld(row: THREE.Group, m: TableModel, meld: Meld, x: number, zone: MeldZone, scale: number, clickable: boolean, name?: string): void {
    const canasta = isCanasta(meld);
    const natural = canasta && isNaturalCanasta(meld);
    const n = meld.cardIds.length;
    const step = canasta ? 0.006 : Math.min(MELD_STEP, (zone.nearZ === undefined ? 0.078 : 0.064) / Math.max(1, n - 1)); // long melds close up, so they hide nothing behind them
    const length = CARD_H + step * (n - 1);
    const g = new THREE.Group();
    g.scale.setScalar(scale);
    g.rotation.x = -Math.PI / 2 + zone.tilt;
    // Mine grow towards me from the far edge; the others' grow away from me.
    g.position.set(x, 0.003, zone.nearZ === undefined ? length * scale * Math.cos(zone.tilt) : 0);
    row.add(g);

    const chosen = clickable && m.target === meld.rank;
    const color = chosen ? 0xffd54a : canasta ? (natural ? 0xd32f2f : 0x222222) : 0xf3e6bd;
    const edge = chosen ? 0.012 : 0.007;
    const base = new THREE.Mesh(new THREE.PlaneGeometry(CARD_W + edge, length + edge), new THREE.MeshBasicMaterial({ color, side: THREE.DoubleSide }));
    base.position.y = length / 2;
    const hit: Hit | null = clickable && meld.rank !== '3' ? { kind: 'meld', rank: meld.rank } : null;
    if (hit) this.addHit(base, hit, `meld:mine:${meld.rank}`, g);
    else g.add(base);
    const ids = [...meld.cardIds].sort((a, b) => Number(isWild(ALL_CARDS[a]!)) - Number(isWild(ALL_CARDS[b]!)));
    ids.forEach((id, j) => {
      const c = this.card(id);
      c.position.set(0, length - CARD_H / 2 - j * step, LIFT * (j + 1));
      if (hit) this.addHit(c, hit, undefined, g);
      else g.add(c);
    });
    const title = `${name ?? (meld.rank === '3' ? 'Black 3' : meld.rank)} ×${n}`;
    const signH = canasta ? 0.042 : 0.025;
    const sign = textPanel(canasta ? `${title}\ncanasta` : title, {
      width: (CARD_W + 0.007) * scale,
      height: signH * scale,
      size: (title.length > 6 || canasta ? 0.0125 : title.length > 4 ? 0.0155 : 0.018) * scale,
      bold: true,
      bg: canasta ? (natural ? '#d32f2f' : '#222') : '#f3e6bd',
      fg: canasta ? '#fff' : '#111',
    });
    sign.scale.setScalar(1 / scale); // drawn at its real size, so the letters stay sharp
    // The others' signs are turned a little further towards me than their cards. Mine lie flat, so they never hide the stock or the pile.
    const lean = zone.nearZ === undefined ? 0 : 0.4;
    sign.rotation.x = lean;
    sign.position.set(0, length + 0.006 + (signH / 2) * Math.cos(lean), 0.002 + (signH / 2) * Math.sin(lean));
    g.add(sign);
  }

  private buildHand(m: TableModel): void {
    const group = new THREE.Group();
    // In a headset the fan floats in front of you like a held hand; on a screen it lies lower, at the table's edge.
    // In a headset the hand rests low, just above the table edge and tilted towards your face, so the
    // stock, pile and melds stay visible above it: glance down at your cards, look up at the table.
    if (this.session) {
      group.position.set(0, 0.84, -0.12);
      group.rotation.x = -0.95;
    } else {
      group.position.set(0, 0.8, -0.06);
      group.rotation.x = -1.0;
    }
    this.dynamic.add(group);
    const n = m.hand.length;
    const radius = 0.38;
    // Black threes and wild cards sit a little apart from the ordinary cards (half a card's step).
    const groups = m.hand.map(handGroup);
    const gaps = groups.map((g, i) => (i > 0 && g !== groups[i - 1] ? 1 : 0)).reduce<number[]>((acc, x, i) => [...acc, (acc[i - 1] ?? 0) + x], []);
    const totalGap = gaps[n - 1] ?? 0;
    const step = Math.min(0.075, 1.5 / Math.max(1, n + totalGap * 0.6));
    const scale = 1.25;
    m.hand.forEach((id, i) => {
      const a = (i + gaps[i]! * 0.6 - (n - 1 + totalGap * 0.6) / 2) * step;
      const isNew = m.fresh.has(id);
      const lift = m.selected.has(id) ? 0.028 : isNew ? 0.016 : 0;
      const c = this.card(id, { selected: m.selected.has(id) });
      c.scale.setScalar(scale);
      c.position.set((radius + lift) * Math.sin(a), (radius + lift) * Math.cos(a) - radius, i * 0.0008);
      c.rotation.z = -a;
      if (isNew) {
        // A blue frame behind the card and a "new" tag above it, so a just-drawn card is easy to find.
        const frame = new THREE.Mesh(new THREE.PlaneGeometry(CARD_W * 1.14, CARD_H * 1.1), new THREE.MeshBasicMaterial({ color: 0x2f8fe0 }));
        frame.position.z = -0.0004;
        c.add(frame);
        const tag = textPanel('new', { width: 0.04, height: 0.016, size: 0.012, bold: true, bg: '#2f8fe0' });
        tag.position.set(-CARD_W * 0.22, CARD_H * 0.5 + 0.01, 0.0004);
        c.add(tag);
        this.named.set(`new:${id}`, c);
      }
      this.addHit(c, { kind: 'card', id }, `card:${id}`, group);
    });
  }

  private buildStaged(m: TableModel): void {
    m.staged.forEach((p, i) => {
      const x = -0.25 + i * 0.085;
      p.cardIds.forEach((id, j) => {
        const c = this.card(id, { ghost: true });
        c.rotation.x = -1.1;
        c.position.set(x, TABLE_Y + 0.05 + j * 0.002, -0.17 + j * 0.012);
        this.dynamic.add(c);
      });
    });
    if (m.staged.length) this.label('Ready to lay down', -0.25 + ((m.staged.length - 1) * 0.085) / 2, -0.24, 0.25);
  }

  // ---------------------------------------------------------------- avatars

  /** Where each other seat sits, relative to me (seat order runs clockwise, so the next player is on my left). */
  private seatPose(rel: number, players: number, sides: number): { x: number; z: number; ry: number } {
    if (players === 3) return { x: rel === 1 ? -0.5 : 0.5, z: FAR_SEAT_Z, ry: rel === 1 ? 0.3 : -0.3 };
    if (players === 2 || rel === 2) return { x: 0, z: FAR_SEAT_Z, ry: 0 };
    // With melds of their own lying at the sides, those players sit a little further along, behind them.
    const z = sides === 4 ? TABLE_Z - 0.2 : TABLE_Z;
    if (rel === 1) return { x: -TABLE_W / 2 - 0.24, z, ry: Math.PI / 2 };
    return { x: TABLE_W / 2 + 0.24, z, ry: -Math.PI / 2 };
  }

  private buildAvatars(m: TableModel): void {
    const v = m.view;
    const n = v.config.players;
    const keep = new Set<number>();
    this.holders.clear();
    for (let rel = 1; rel < n; rel++) {
      const seat = (v.you + rel) % n;
      keep.add(seat);
      let av = this.avatars.get(seat);
      const look = LOOKS[seat % LOOKS.length]!;
      const build = m.seatFigures?.[seat] ?? look.person.build;
      if (av && av.build !== build) {
        // The player chose the other figure: seat a new one.
        this.tableRoot.remove(av.root);
        disposeObject(av.root);
        this.avatars.delete(seat);
        av = undefined;
      }
      if (!av) {
        av = this.makeAvatar(look, build);
        this.avatars.set(seat, av);
        this.tableRoot.add(av.root);
      }
      const pose = this.seatPose(rel, n, sideCount(v.config));
      av.root.position.set(pose.x, 0, pose.z);
      av.root.rotation.y = pose.ry;
      const online = m.seatOnline[seat] ?? false;
      av.online = online;
      this.fadeAvatar(av);

      // The parts below change with the game, so they live in the rebuilt group, parented to the seat.
      const seatGroup = new THREE.Group();
      seatGroup.position.copy(av.root.position);
      seatGroup.rotation.copy(av.root.rotation);
      this.dynamic.add(seatGroup);
      const turn = v.status === 'playing' && v.turn.player === seat;
      const tag = textPanel(`${m.seatNames[seat] ?? `Seat ${seat + 1}`}${online ? '' : ' (away)'}`, {
        width: 0.36,
        height: 0.07,
        size: 0.036,
        bold: true,
        bg: turn ? '#e0b22e' : 'rgba(10,30,20,0.88)',
        fg: turn ? '#111' : '#fff',
        border: turn ? '#ffffff' : undefined,
      });
      // Above the head (which reaches about 1.48 m), turned to face the viewer every frame.
      tag.position.set(0, 1.575, 0);
      this.billboards.push(tag);
      seatGroup.add(tag);
      // Their cards stand in a holder on the table, backs towards me.
      const count = v.handSizes[seat] ?? 0;
      av.holderY = Math.abs(pose.ry) > 1 ? HOLDER_SIDE_Y : HOLDER_FAR_Y;
      this.holders.set(seat, this.buildHolder(seatGroup, count, av.holderY));
      const countTag = textPanel(`${m.seatNames[seat] ?? `Seat ${seat + 1}`} · ${count} cards`, { width: 0.4, height: 0.064, size: 0.034, bold: true, bg: 'rgba(255,255,255,0.95)', fg: '#111' });
      // A name badge on the chest as well, so names show even when the sign above the head is out of view.
      countTag.position.set(0, 1.07, 0.13);
      seatGroup.add(countTag);
      this.billboards.push(countTag);
    }
    for (const [seat, av] of this.avatars) {
      if (!keep.has(seat)) {
        this.tableRoot.remove(av.root);
        disposeObject(av.root);
        this.avatars.delete(seat);
      }
    }
  }

  /** A wooden card holder with the backs of `count` cards, in front of a player. Returns the cards. */
  private buildHolder(seat: THREE.Group, count: number, base: number): THREE.Mesh[] {
    const wood = new THREE.MeshStandardMaterial({ color: 0x8a5a34, roughness: 0.55 });
    const block = (w: number, h: number, d: number, y: number, z: number, x = 0) => {
      const b = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), wood);
      b.position.set(x, TABLE_Y + y, HOLDER_Z + z);
      seat.add(b);
    };
    const width = 0.29;
    block(width, 0.014, 0.075, 0.007, 0); // foot
    for (const x of [-0.09, 0.09]) block(0.02, base - 0.02, 0.022, base / 2, 0, x); // legs
    block(width, 0.012, 0.045, base - 0.008, 0); // shelf
    block(width, 0.03, 0.008, base + 0.005, 0.018); // lip on my side
    const shown = Math.min(count, 15);
    const step = Math.min(0.022, (width - CARD_W) / Math.max(1, shown - 1));
    return Array.from({ length: shown }, (_, i) => {
      const c = this.card(null);
      c.position.set((i - (shown - 1) / 2) * step, TABLE_Y + base + CARD_H / 2 - 0.002, HOLDER_Z + 0.004 - i * 0.0008);
      c.rotation.x = -0.14; // leaning back towards their owner
      seat.add(c);
      return c;
    });
  }

  /** A player who is away is drawn see-through. */
  private fadeAvatar(av: AvatarParts): void {
    av.root.traverse((o) => {
      const mat = (o as THREE.Mesh).material as THREE.MeshStandardMaterial | undefined;
      if (mat && 'opacity' in mat && o.userData.avatarPart) {
        mat.transparent = !av.online;
        mat.opacity = av.online ? 1 : 0.35;
      }
    });
  }

  /** Swap the simple figure for the ready-made person once its model has loaded. */
  private async addPerson(av: AvatarParts, look: Look): Promise<void> {
    let person: Person;
    try {
      person = await Person.create(look);
    } catch (e) {
      console.warn('3D table: keeping the simple figures, the people did not load', e);
      return;
    }
    if (![...this.avatars.values()].includes(av)) return; // the seat went away while loading
    av.root.add(person.root);
    for (const o of av.simple) o.visible = false;
    av.person = person;
    this.fadeAvatar(av);
  }

  private makeAvatar(look: (typeof LOOKS)[number], build: Figure): AvatarParts {
    const root = new THREE.Group();
    const body = new THREE.Group();
    root.add(body);
    const mat = (c: number, roughness = 0.75) => new THREE.MeshStandardMaterial({ color: c, roughness });
    const part = (geo: THREE.BufferGeometry, m: THREE.Material, parent: THREE.Object3D = body) => {
      const mesh = new THREE.Mesh(geo, m);
      mesh.userData.avatarPart = true;
      parent.add(mesh);
      return mesh;
    };
    const skin = mat(look.skin, 0.6);
    const shirt = mat(look.shirt, 0.85);
    const hair = mat(look.hair, 0.9);
    const trousers = mat(0x2d3340, 0.9);

    // Body: a torso that is wider at the shoulders, rounded shoulders, a neck, and legs under the table.
    const torso = part(new THREE.CylinderGeometry(0.17, 0.14, 0.46, 24), shirt);
    torso.position.y = 0.9;
    torso.scale.z = 0.62;
    const chest = part(new THREE.SphereGeometry(0.17, 24, 12, 0, Math.PI * 2, 0, Math.PI / 2), shirt);
    chest.position.y = 1.12;
    chest.scale.set(1.12, 0.35, 0.62);
    for (const x of [-0.19, 0.19]) {
      const shoulder = part(new THREE.SphereGeometry(0.055, 16, 12), shirt);
      shoulder.position.set(x, 1.11, 0.02);
    }
    const neck = part(new THREE.CylinderGeometry(0.045, 0.05, 0.1, 16), skin);
    neck.position.y = 1.2;
    for (const x of [-0.09, 0.09]) {
      const thigh = part(new THREE.CylinderGeometry(0.06, 0.06, 0.4, 12), trousers, root);
      thigh.rotation.x = Math.PI / 2;
      thigh.position.set(x, 0.55, 0.15);
      const shin = part(new THREE.CylinderGeometry(0.05, 0.05, 0.45, 12), trousers, root);
      shin.position.set(x, 0.3, 0.34);
    }

    // Head: slightly taller than wide, with ears, nose, eyes, eyebrows, mouth and hair.
    const head = new THREE.Group();
    head.position.y = 1.36;
    body.add(head);
    const skull = part(new THREE.SphereGeometry(0.1, 32, 24), skin, head);
    skull.scale.set(0.92, 1.1, 1);
    for (const x of [-0.093, 0.093]) {
      const ear = part(new THREE.SphereGeometry(0.022, 12, 8), skin, head);
      ear.position.set(x, 0, 0);
      ear.scale.set(0.5, 1, 0.8);
    }
    const nose = part(new THREE.ConeGeometry(0.016, 0.04, 12), skin, head);
    nose.position.set(0, -0.005, 0.1);
    nose.rotation.x = Math.PI / 2;
    const white = mat(0xffffff, 0.3);
    const iris = mat(0x3b2a20, 0.3);
    const eyes: THREE.Mesh[] = [];
    for (const x of [-0.035, 0.035]) {
      const eye = part(new THREE.SphereGeometry(0.016, 16, 12), white, head);
      eye.position.set(x, 0.02, 0.083);
      const pupil = part(new THREE.SphereGeometry(0.008, 12, 8), iris, eye);
      pupil.position.z = 0.012;
      eyes.push(eye);
      const brow = part(new THREE.BoxGeometry(0.036, 0.007, 0.01), hair, head);
      brow.position.set(x, 0.048, 0.093);
      brow.rotation.z = x < 0 ? 0.12 : -0.12;
    }
    const mouth = part(new THREE.BoxGeometry(0.04, 0.008, 0.01), mat(0x9c4a4a, 0.5), head);
    mouth.position.set(0, -0.045, 0.092);
    // Hair: a cap over the top and back of the head; longer hair falls to the shoulders.
    const cap = part(new THREE.SphereGeometry(0.106, 32, 16, 0, Math.PI * 2, 0, Math.PI * 0.55), hair, head);
    cap.scale.set(0.95, 1.12, 1.04);
    cap.rotation.x = -0.35;
    cap.position.set(0, 0.008, -0.008);
    if (look.long) {
      const back = part(new THREE.CylinderGeometry(0.1, 0.11, 0.18, 24, 1, true, Math.PI * 0.6, Math.PI * 0.8), hair, head);
      back.position.set(0, -0.07, -0.01);
      (back.material as THREE.MeshStandardMaterial).side = THREE.DoubleSide;
    }

    // Arms: upper arm and forearm, re-aimed every frame so the hands can reach across the table.
    const limb = (r: number) => part(new THREE.CylinderGeometry(r, r, 1, 12), shirt);
    const arms: [THREE.Mesh, THREE.Mesh, THREE.Mesh, THREE.Mesh] = [limb(0.042), limb(0.036), limb(0.042), limb(0.036)];
    const elbows: [THREE.Mesh, THREE.Mesh] = [part(new THREE.SphereGeometry(0.04, 12, 8), shirt), part(new THREE.SphereGeometry(0.04, 12, 8), shirt)];
    const left = part(new THREE.SphereGeometry(0.038, 16, 12), skin);
    const right = part(new THREE.SphereGeometry(0.038, 16, 12), skin);
    left.scale.set(0.8, 0.6, 1.2);
    right.scale.set(0.8, 0.6, 1.2);
    left.position.copy(HAND_L);
    right.position.copy(HAND_R);

    const wood = new THREE.MeshStandardMaterial({ color: 0x5a3a22 });
    const seat = new THREE.Mesh(new THREE.BoxGeometry(0.45, 0.05, 0.45), wood);
    seat.position.set(0, 0.45, -0.05);
    const back = new THREE.Mesh(new THREE.BoxGeometry(0.45, 0.55, 0.04), wood);
    back.position.set(0, 0.72, -0.27);
    root.add(seat, back);
    const simple = root.children.filter((o) => o !== seat && o !== back);
    const av: AvatarParts = { root, body, head, left, right, arms, elbows, eyes, mouth, nextBlink: Math.random() * 4, move: null, person: null, build, simple, online: true, holderY: HOLDER_FAR_Y };
    this.poseArms(av);
    void this.addPerson(av, { ...look.person, build });
    return av;
  }

  private poseArms(av: AvatarParts): void {
    const pairs: [THREE.Vector3, THREE.Mesh, number][] = [
      [SHOULDER_L, av.left, 0],
      [SHOULDER_R, av.right, 1],
    ];
    for (const [shoulder, hand, i] of pairs) {
      const elbow = elbowFor(shoulder, hand.position);
      aimLimb(av.arms[i * 2]!, shoulder, elbow);
      aimLimb(av.arms[i * 2 + 1]!, elbow, hand.position);
      av.elbows[i]!.position.copy(elbow);
    }
  }

  /** Phones send no movements, so avatars act out the moves the game reports, always with the same few movements. */
  private animateAvatarsFromChanges(): void {
    const now = this.model?.view;
    const before = this.previous?.view;
    if (!now || !before || now.handNumber !== before.handNumber) return;
    const actor = before.turn.player;
    const av = this.avatars.get(actor);
    if (!av) return;
    const side = sideOf(now.config, actor);
    const melded = (v: PlayerView) => v.sides[side]!.melds.reduce((n, m) => n + m.cardIds.length, 0);
    const seat = (v: THREE.Vector3) => av.root.worldToLocal(this.tableRoot.localToWorld(v.clone()));
    const holder = new THREE.Vector3(0, TABLE_Y + av.holderY + 0.05, HOLDER_Z - 0.03);
    const stock = seat(new THREE.Vector3(STOCK_X, TABLE_Y + 0.05, TABLE_Z));
    const pile = seat(new THREE.Vector3(PILE_X, TABLE_Y + 0.05, TABLE_Z));
    let path: [THREE.Vector3, THREE.Vector3];
    if (now.stockCount < before.stockCount) path = [stock, holder];
    else if (now.pile.length > before.pile.length) path = [holder, pile];
    else if (now.pile.length < before.pile.length) path = [pile, holder];
    else if (melded(now) > melded(before)) path = [holder, seat(this.meldSpots.get(side)!)];
    else return;
    av.move = { from: av.right.position.clone(), via: [{ to: path[0], at: ACT_TAKE }, { to: path[1], at: ACT_PUT }], start: this.clock.getElapsedTime() };
  }

  /** Where the moving hand is, `s` seconds into a movement; null once it is back at rest. */
  private handAt(move: NonNullable<AvatarParts['move']>, rest: THREE.Vector3, s: number): THREE.Vector3 | null {
    let from = move.from;
    let start = 0;
    for (const { to, at } of [...move.via, { to: rest, at: ACT_END }]) {
      if (s < at) {
        const k = (s - start) / (at - start);
        return new THREE.Vector3().lerpVectors(from, to, k * k * (3 - 2 * k));
      }
      from = to;
      start = at;
    }
    return null;
  }

  private animateAvatars(t: number): void {
    const v = this.model?.view;
    for (const [seat, av] of this.avatars) {
      const turn = !!v && v.status === 'playing' && v.turn.player === seat;
      // Lean in and look at the table on your turn; otherwise sit back and breathe.
      const lean = turn ? 0.18 : 0.02;
      av.body.rotation.x += (lean - av.body.rotation.x) * 0.06;
      av.body.position.y = Math.sin(t * 1.3 + seat) * 0.006;
      av.head.rotation.x = turn ? 0.35 : 0.1 + Math.sin(t * 0.5 + seat) * 0.05;
      av.head.rotation.y = Math.sin(t * 0.37 + seat * 2) * 0.25;
      // Blink every few seconds; the mouth moves a little, as if chatting.
      const blinking = t > av.nextBlink && t < av.nextBlink + 0.12;
      if (t > av.nextBlink + 0.12) av.nextBlink = t + 2.5 + Math.random() * 3;
      for (const eye of av.eyes) eye.scale.y = blinking ? 0.12 : 1;
      av.mouth.scale.y = 1 + Math.max(0, Math.sin(t * 2.1 + seat * 3)) * (turn ? 0.5 : 1.5);
      const rest = av.person ? PERSON_HAND_R : HAND_R;
      av.right.position.copy(rest);
      let stretch = 0;
      if (av.move) {
        const hand = this.handAt(av.move, rest, t - av.move.start);
        if (hand) {
          av.right.position.copy(hand);
          stretch = Math.min(1, Math.max(0, hand.z - rest.z) / 0.5);
        } else av.move = null;
      }
      // A real arm can't reach the middle of the table sitting up straight: lean over to reach it.
      if (av.person) av.person.pose([PERSON_HAND_L, av.right.position], av.body.rotation.x * 1.4 + stretch * 0.55, av.head.rotation.x * 0.7, av.head.rotation.y);
      else this.poseArms(av);
    }
  }

  // ---------------------------------------------------------------- input

  private setupControllers(): void {
    for (let i = 0; i < 2; i++) {
      const ray = this.renderer.xr.getController(i);
      const geo = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 0, -1)]);
      const line = new THREE.Line(geo, new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.7 }));
      line.scale.z = 2;
      ray.add(line);
      const entry = { ray, line, source: null as XRInputSource | null };
      ray.addEventListener('connected', (e) => (entry.source = (e as unknown as { data: XRInputSource }).data));
      ray.addEventListener('disconnected', () => (entry.source = null));
      ray.addEventListener('select', () => {
        // Letting go of the trigger or pinch while carrying puts the cards down, and is not a tap.
        if (this.carry?.source === ray) return this.dropCarry();
        this.pending = null;
        this.tapFrom(ray);
      });
      // Hold the trigger (or pinch) on a card in your hand and move: the card, with any others you picked, comes along.
      ray.addEventListener('selectstart', () => {
        const id = this.handCardFrom(ray);
        if (id !== null) this.pending = { source: ray, card: id, t: this.clock.getElapsedTime(), from: ray.getWorldPosition(new THREE.Vector3()) };
      });
      ray.addEventListener('selectend', () => {
        if (this.pending?.source === ray) this.pending = null;
        if (this.carry?.source === ray && this.carry.by === 'select') this.dropCarry();
      });
      // The grip button picks cards up straight away.
      ray.addEventListener('squeezestart', () => {
        const id = this.handCardFrom(ray);
        if (id !== null && !this.carry) this.startCarry(id, ray, 'squeeze');
      });
      ray.addEventListener('squeezeend', () => {
        if (this.carry?.source === ray) this.dropCarry();
      });
      this.scene.add(ray);
      this.controllers.push(entry);

      const hand = this.renderer.xr.getHand(i);
      this.scene.add(hand);
      this.hands.push({ hand, armed: true });
    }
  }

  private rayFrom(obj: THREE.Object3D): THREE.Intersection | undefined {
    const origin = new THREE.Vector3();
    const dir = new THREE.Vector3(0, 0, -1);
    obj.getWorldPosition(origin);
    dir.applyQuaternion(obj.getWorldQuaternion(new THREE.Quaternion()));
    this.raycaster.set(origin, dir);
    return this.raycaster.intersectObjects(this.hits, false)[0];
  }

  /** The card in my hand that a controller or pinch ray points at, if any. */
  private handCardFrom(ray: THREE.Group): number | null {
    const hit = this.rayFrom(ray)?.object.userData.hit as Hit | undefined;
    return hit?.kind === 'card' ? hit.id : null;
  }

  /** Pick up a card from the hand, together with the other cards already picked. */
  private startCarry(id: number, source: THREE.Group | 'mouse', by: 'select' | 'squeeze' | 'mouse'): void {
    const m = this.model;
    if (!m) return;
    this.pending = null;
    const ids = m.selected.has(id) ? [...m.selected] : [...m.selected, id];
    if (!m.selected.has(id)) this.actions.tapCard(id); // the grabbed card counts as picked
    const group = new THREE.Group();
    ids.forEach((cid, i) => {
      const c = this.card(cid);
      c.position.set((i - (ids.length - 1) / 2) * 0.022, 0, i * 0.0008);
      c.rotation.z = -(i - (ids.length - 1) / 2) * 0.06;
      group.add(c);
    });
    this.scene.add(group);
    this.carry = { ids, source, by, group };
    this.named.set('carry', group);
    this.buzz(0.3);
  }

  /** Where the carried cards would land: a meld of mine, the pile, or the cloth. */
  private dropTarget(): Hit | null {
    const c = this.carry;
    if (!c) return null;
    const hit = c.source === 'mouse' ? this.ndcHit(this.pointerNdc) : this.rayFrom(c.source);
    const h = hit?.object.userData.hit as Hit | undefined;
    if (!h) return null;
    if (h.kind === 'pile' || h.kind === 'cloth' || (h.kind === 'meld' && this.named.get(`meld:mine:${h.rank}`) === hit!.object)) return h;
    return null;
  }

  /** Let go: on a meld adds to it, on the cloth lays the cards down as a new meld, on the pile discards (or takes it). */
  private dropCarry(): void {
    const c = this.carry;
    if (!c) return;
    const target = this.dropTarget();
    // Remember where the carried cards were let go, so they glide from there to their place.
    if (target) {
      this.scene.updateMatrixWorld();
      c.group.traverse((o) => {
        const id = o.userData.cardId as number | undefined;
        if (id !== undefined) this.carried.set(id, { pos: o.getWorldPosition(new THREE.Vector3()), quat: o.getWorldQuaternion(new THREE.Quaternion()) });
      });
    }
    this.scene.remove(c.group);
    disposeObject(c.group);
    this.carry = null;
    this.named.delete('carry');
    if (!target) return; // back into the hand
    if (target.kind === 'pile') this.actions.tapPile();
    else if (target.kind === 'meld') {
      if (this.actions.tapMeld(target.rank)) this.actions.layDown();
    } else this.actions.layDown();
    this.buzz(0.4);
  }

  /** Each frame: start carrying after a short hold or a move, and keep the carried cards with the hand. */
  private updateCarry(): void {
    const p = this.pending;
    if (p && !this.carry) {
      const moved = p.source.getWorldPosition(new THREE.Vector3()).distanceTo(p.from);
      if (moved > 0.04 || this.clock.getElapsedTime() - p.t > 0.4) {
        this.startCarry(p.card, p.source, 'select');
      }
    }
    const c = this.carry;
    if (!c) return;
    const origin = new THREE.Vector3();
    const dir = new THREE.Vector3();
    let face: THREE.Vector3;
    if (c.source === 'mouse') {
      this.raycaster.setFromCamera(this.pointerNdc, this.camera);
      origin.copy(this.raycaster.ray.origin);
      dir.copy(this.raycaster.ray.direction);
      face = this.camera.getWorldPosition(new THREE.Vector3());
      c.group.position.copy(origin).addScaledVector(dir, 0.45);
    } else {
      c.source.getWorldPosition(origin);
      dir.set(0, 0, -1).applyQuaternion(c.source.getWorldQuaternion(new THREE.Quaternion()));
      face = this.renderer.xr.getCamera().getWorldPosition(new THREE.Vector3());
      c.group.position.copy(origin).addScaledVector(dir, 0.1);
    }
    c.group.lookAt(face);
    const target = this.dropTarget();
    // The cloth is never enlarged: it would rise above the cards lying on it.
    const over = target && target.kind !== 'cloth' ? this.hits.filter((o) => o.userData.hit === target) : [];
    this.setHover(over);
  }

  private tapFrom(obj: THREE.Object3D): void {
    const hit = this.rayFrom(obj);
    if (hit) this.run(hit.object.userData.hit as Hit);
  }

  private run(hit: Hit): void {
    switch (hit.kind) {
      case 'card':
        return this.actions.tapCard(hit.id);
      case 'meld':
        this.actions.tapMeld(hit.rank);
        return;
      case 'stock':
        return this.actions.tapStock();
      case 'pile':
        return this.actions.tapPile();
      case 'cloth':
        return this.actions.tapCloth();
      case 'button':
        return hit.run();
    }
  }

  private toNdc(e: PointerEvent): THREE.Vector2 {
    const rect = this.renderer.domElement.getBoundingClientRect();
    return new THREE.Vector2(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
  }

  private ndcHit(ndc: THREE.Vector2): THREE.Intersection | undefined {
    this.raycaster.setFromCamera(ndc, this.camera);
    return this.raycaster.intersectObjects(this.hits, false)[0];
  }

  private screenHit(e: PointerEvent): THREE.Intersection | undefined {
    return this.ndcHit(this.toNdc(e));
  }

  private onPointerDown = (e: PointerEvent): void => {
    const hit = this.screenHit(e)?.object.userData.hit as Hit | undefined;
    this.pointerDown = { x: e.clientX, y: e.clientY, card: hit?.kind === 'card' ? hit.id : null };
    this.pointerNdc.copy(this.toNdc(e));
  };

  private onPointerUp = (e: PointerEvent): void => {
    const down = this.pointerDown;
    this.pointerDown = null;
    if (this.carry?.source === 'mouse') {
      this.pointerNdc.copy(this.toNdc(e));
      return this.dropCarry();
    }
    if (!down || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 12) return;
    const hit = this.screenHit(e);
    if (hit) this.run(hit.object.userData.hit as Hit);
  };

  private onPointerMove = (e: PointerEvent): void => {
    this.pointerNdc.copy(this.toNdc(e));
    // Drag a card out of the hand (mouse or touch): it is carried like in the headset.
    const down = this.pointerDown;
    if (down && down.card !== null && !this.carry && Math.hypot(e.clientX - down.x, e.clientY - down.y) > 12) this.startCarry(down.card, 'mouse', 'mouse');
    if (this.carry) return;
    if (e.pointerType !== 'mouse') return;
    const hit = this.screenHit(e);
    this.setHover(hit && hit.object.userData.hit.kind !== 'cloth' ? [hit.object] : []);
    this.renderer.domElement.style.cursor = hit && hit.object.userData.hit.kind !== 'cloth' ? 'pointer' : '';
  };

  private onPointerLeave = (): void => this.setHover([]);

  /** Hover makes a thing slightly bigger. It never moves it, so a resting pointer cannot make it flicker. */
  private setHover(objs: THREE.Object3D[]): void {
    const next = new Set(objs);
    for (const o of this.hovered) if (!next.has(o)) o.scale.setScalar(o.userData.baseScale ?? 1);
    for (const o of next) o.scale.setScalar((o.userData.baseScale ?? 1) * 1.07);
    this.hovered = next;
  }

  /** Fingertip touch: tapping a card in the fan (or a button) with the index finger, no controller needed. */
  private pokeHands(): void {
    const tip = new THREE.Vector3();
    const local = new THREE.Vector3();
    for (const h of this.hands) {
      const joint = (h.hand as THREE.Group & { joints?: Record<string, THREE.Object3D> }).joints?.['index-finger-tip'];
      if (!joint || !joint.visible) continue;
      joint.getWorldPosition(tip);
      let best: THREE.Object3D | null = null;
      let bestOrder = -Infinity;
      for (const o of this.hits) {
        const hit = o.userData.hit as Hit;
        if (hit.kind !== 'card' && hit.kind !== 'button') continue;
        const mesh = o as THREE.Mesh;
        const geo = mesh.geometry as THREE.PlaneGeometry;
        const { width, height } = geo.parameters;
        local.copy(tip);
        mesh.worldToLocal(local);
        if (Math.abs(local.z) < 0.012 && Math.abs(local.x) < width / 2 && Math.abs(local.y) < height / 2) {
          // The card on top wins: later cards in the fan lie over earlier ones.
          const order = mesh.position.z;
          if (order > bestOrder) {
            best = o;
            bestOrder = order;
          }
        }
      }
      if (best && h.armed) {
        h.armed = false;
        this.run(best.userData.hit as Hit);
        this.buzz(0.2);
      } else if (!best) h.armed = true;
    }
  }

  private drawHandJoints(): void {
    for (const h of this.hands) {
      const joints = (h.hand as THREE.Group & { joints?: Record<string, THREE.Object3D> }).joints;
      if (!joints) continue;
      for (const [name, joint] of Object.entries(joints)) {
        if (joint.userData.dot) continue;
        const r = name.endsWith('tip') ? 0.007 : 0.009;
        const dot = new THREE.Mesh(new THREE.SphereGeometry(r, 10, 8), new THREE.MeshStandardMaterial({ color: name === 'index-finger-tip' ? 0xffd54a : 0xf0d6c0 }));
        joint.add(dot);
        joint.userData.dot = true;
      }
    }
  }

  private buzz(strength = 0.6): void {
    for (const c of this.controllers) {
      const actuator = (c.source?.gamepad as (Gamepad & { hapticActuators?: { pulse(v: number, ms: number): void }[] }) | undefined)?.hapticActuators?.[0];
      try {
        actuator?.pulse(strength, 60);
      } catch {
        // not every controller can vibrate
      }
    }
  }

  private recentre(): void {
    const cam = this.renderer.xr.getCamera();
    const pos = new THREE.Vector3();
    cam.getWorldPosition(pos);
    const dir = new THREE.Vector3();
    cam.getWorldDirection(dir);
    const yaw = Math.atan2(-dir.x, -dir.z);
    this.tableRoot.position.set(pos.x, pos.y - EYE_Y, pos.z);
    this.tableRoot.rotation.set(0, yaw, 0);
  }

  // ---------------------------------------------------------------- loop

  private resize(): void {
    const w = this.host.clientWidth || window.innerWidth;
    const h = this.host.clientHeight || window.innerHeight;
    if (this.renderer.xr.isPresenting) return;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    // On a narrow phone-shaped window, step back a little so the whole table fits.
    this.camera.fov = w / h < 1 ? 86 : 70;
    this.camera.updateProjectionMatrix();
  }

  private frame = (): void => {
    const t = this.clock.getElapsedTime();
    if (this.renderer.xr.isPresenting) {
      this.framesInSession++;
      // Wait a few frames for the headset pose before putting the table in front of the player.
      if (this.needsRecentre && this.framesInSession > 5) {
        this.recentre();
        this.needsRecentre = false;
      }
      const rayHits: THREE.Object3D[] = [];
      for (const c of this.controllers) {
        const hit = c.source ? this.rayFrom(c.ray) : undefined;
        c.line.scale.z = hit ? hit.distance : 2;
        if (hit && (hit.object.userData.hit as Hit).kind !== 'cloth') rayHits.push(hit.object);
      }
      if (!this.carry) this.setHover(rayHits);
      this.drawHandJoints();
      this.pokeHands();
    }
    this.moveGlides(t);
    this.updateCarry();
    this.animateAvatars(t);
    this.animateFlash(t);
    const eye = (this.renderer.xr.isPresenting ? this.renderer.xr.getCamera() : this.camera).getWorldPosition(new THREE.Vector3());
    for (const b of this.billboards) {
      // Turn about the vertical only, so the sign stays upright.
      const p = b.getWorldPosition(new THREE.Vector3());
      b.lookAt(eye.x, p.y, eye.z);
    }
    this.renderer.render(this.scene, this.camera);
  };
}
