export function hostOf(url: string): string {
  return URL.canParse(url) ? new URL(url).hostname.replace(/^www\./, '') : '';
}

export const SHORTCUT = /Mac/.test(navigator.platform) ? 'Option+S' : 'Alt+S';

/** Counts nights, not hours: a clip from late last evening is from yesterday. */
export function daysAgo(time: number, now = Date.now()): string {
  const nights = Math.round((new Date(now).setHours(0, 0, 0, 0) - new Date(time).setHours(0, 0, 0, 0)) / 864e5);
  return new Intl.RelativeTimeFormat('en', { numeric: 'auto' }).format(-nights, 'day');
}
