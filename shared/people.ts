// The people a player can choose to appear as at the 3D table. Each id is a model in web/avatars
// and a picture in web/portraits.
export const PEOPLE = [
  { id: 'woman-1', label: 'Pink shirt' },
  { id: 'woman-2', label: 'Pink jacket' },
  { id: 'woman-3', label: 'Long jacket' },
  { id: 'woman-4', label: 'Grey waistcoat' },
  { id: 'woman-5', label: 'Cardigan' },
  { id: 'woman-6', label: 'Blue blouse' },
  { id: 'man-1', label: 'Cream jumper' },
  { id: 'man-2', label: 'Beige waistcoat' },
  { id: 'man-3', label: 'Red jumper' },
  { id: 'man-4', label: 'Blue shirt' },
  { id: 'man-5', label: 'Denim jacket' },
  { id: 'man-6', label: 'Grey shirt' },
] as const;

export type PersonId = (typeof PEOPLE)[number]['id'];

/** What a player chose. Plain 'man' and 'woman' are choices made before there were twelve people: any man, any woman. */
export type Figure = PersonId | 'man' | 'woman';

export const isPerson = (v: unknown): v is PersonId => PEOPLE.some((p) => p.id === v);
export const isFigure = (v: unknown): v is Figure => v === 'man' || v === 'woman' || isPerson(v);

/** Who sits in each seat when nobody chose. */
const DEFAULTS: PersonId[] = ['man-4', 'woman-1', 'man-3', 'woman-6'];

/** The person shown in each seat: the one they chose, and for the others someone not at the table yet. */
export function seatPeople(figures: (Figure | undefined)[]): PersonId[] {
  const used = new Set<PersonId>(figures.filter(isPerson));
  return figures.map((f, seat) => {
    if (isPerson(f)) return f;
    const usual = DEFAULTS[seat % DEFAULTS.length]!;
    const kind = f ?? usual.split('-')[0]!;
    const options = [usual, ...DEFAULTS, ...PEOPLE.map((p) => p.id)].filter((id) => id.startsWith(`${kind}-`));
    const pick = options.find((id) => !used.has(id)) ?? options[0]!;
    used.add(pick);
    return pick;
  });
}
