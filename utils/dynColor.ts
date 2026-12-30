/**
 * Dark-mode colours for styles that live in a module-level StyleSheet.create (no access to the theme there).
 * Those styles read their colour through a getter - `get backgroundColor() { return dyn('bg', '#fff'); }` - and RN reads
 * style props at render time, so the value follows the CURRENT mode. useAppTheme() keeps the flag up to date.
 * Light mode returns the original colour untouched.
 */
let dark = false;

export function setDarkMode(value: boolean) {
  dark = value;
}

export function isDarkMode() {
  return dark;
}

function parse(hex: string): [number, number, number] | null {
  let h = hex.trim().toLowerCase();
  if (h === 'white') h = '#ffffff';
  if (/^#[0-9a-f]{3}$/.test(h)) h = '#' + h.slice(1).split('').map((c) => c + c).join('');
  if (!/^#[0-9a-f]{6}$/.test(h)) return null;
  return [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
}

const hex2 = (n: number) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0');

/**
 * kind: 'bg' (background), 'text' (text / icon colour), 'line' (border).
 * Only neutrals and light tints are changed; brand / status colours and white-on-colour text stay as they are.
 */
export function dyn(kind: 'bg' | 'text' | 'line', hex: string): string {
  if (!dark) return hex;
  const rgb = parse(hex);
  if (!rgb) return hex;
  const [r, g, b] = rgb;
  const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  const sat = Math.max(r, g, b) - Math.min(r, g, b);
  if (kind === 'bg') {
    if (lum > 0.985 && sat < 8) return '#14171c';          // white card / sheet
    if (lum > 0.9 && sat < 16) return '#1e2228';            // light grey fill
    if (lum > 0.82 && sat >= 16) return '#' + hex2(r * 0.22) + hex2(g * 0.22) + hex2(b * 0.22); // light tint (status pill) -> dark tint
    return hex;
  }
  if (kind === 'line') {
    if (lum > 0.8 && sat < 28) return '#2b3038';
    return hex;
  }
  // text
  if (lum < 0.3 && sat < 48) return '#eceff3';
  if (lum < 0.5 && sat < 40) return '#9aa3b0';
  return hex;
}
