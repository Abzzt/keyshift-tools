export const MIN_SEMITONES = -12;
export const MAX_SEMITONES = 12;

const INTERVALS = [
  'Original key',
  'Half step',
  'Whole step',
  'Minor 3rd',
  'Major 3rd',
  'Perfect 4th',
  'Tritone',
  'Perfect 5th',
  'Minor 6th',
  'Major 6th',
  'Minor 7th',
  'Major 7th',
  'Octave',
];

const SHARPS = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];
const FLATS = ['C', 'D♭', 'D', 'E♭', 'E', 'F', 'G♭', 'G', 'A♭', 'A', 'B♭', 'B'];

export function clampSemitones(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return Math.max(MIN_SEMITONES, Math.min(MAX_SEMITONES, Math.round(n)));
}

/** "+2", "−3", "0" (uses a real minus sign). */
export function formatSemitones(n: number): string {
  if (n > 0) return `+${n}`;
  if (n < 0) return `−${Math.abs(n)}`;
  return '0';
}

/** e.g. "Whole step up" */
export function intervalName(n: number): string {
  if (n === 0) return 'Original key';
  return `${INTERVALS[Math.abs(n)] ?? `${Math.abs(n)} semitones`} ${n > 0 ? 'up' : 'down'}`;
}

/** Example of the shift starting from C, e.g. "C → D". */
export function exampleShift(n: number): string {
  const names = n >= 0 ? SHARPS : FLATS;
  return `C → ${names[((n % 12) + 12) % 12] ?? '?'}`;
}

/** Guitar hint for playing along with the shifted audio using the original chord shapes. */
export function capoHint(n: number): string | null {
  if (n > 0 && n <= 9) return `Play original shapes with capo ${n}`;
  return null;
}
