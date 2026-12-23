const PATHS = {
  check: 'M4 10.5l4 4 8-9',
  chevron: 'M5.5 8l4.5 4.5L14.5 8',
  close: 'M5 5l10 10M15 5L5 15',
  search: 'M9 3.8a5.2 5.2 0 100 10.4A5.2 5.2 0 009 3.8M13 13l3.8 3.8',
  plus: 'M10 4v12M4 10h12',
  undo: 'M7.5 4.5L4 8l3.5 3.5M4 8h7.5a4 4 0 010 8H8',
  trash: 'M4 5.5h12M8 5.5V3.8h4v1.7M5.6 5.5l.7 10.7h7.4l.7-10.7M8.6 8.6v4.6M11.4 8.6v4.6',
  open: 'M8 4.5H4.5v11h11V12M11.5 4.5h4v4M15.5 4.5L9 11',
  edit: 'M4 16l.8-3.4L13.2 4.2l2.6 2.6-8.4 8.4z',
  retry: 'M15.5 10a5.5 5.5 0 11-1.7-4M15.5 3.5V7H12',
  alert: 'M10 3a7 7 0 100 14 7 7 0 000-14M10 6.7v4M10 13.3v.1',
  wait: 'M10 3a7 7 0 100 14 7 7 0 000-14M10 6.2V10l2.6 1.8',
  busy: 'M10 3.5a6.5 6.5 0 106.5 6.5',
  settings: 'M3.5 6.5h7M14.5 6.5h2M3.5 13.5h2M9.5 13.5h7M12.5 4.5a2 2 0 100 4 2 2 0 000-4M7.5 11.5a2 2 0 100 4 2 2 0 000-4',
};

export function Icon({ name, size = 20 }: { name: keyof typeof PATHS; size?: number }) {
  return (
    <svg class={`icon icon-${name}`} width={size} height={size} viewBox="0 0 20 20" aria-hidden="true">
      <path d={PATHS[name]} pathLength={name === 'check' ? 1 : undefined} />
    </svg>
  );
}

export function Mark({ size = 30 }: { size?: number }) {
  return (
    <svg class="mark" width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
      <rect class="mark-back" x="8.5" y="2" width="13.5" height="13.5" rx="3" />
      <rect class="mark-front" x="2" y="8.5" width="13.5" height="13.5" rx="3" />
    </svg>
  );
}
