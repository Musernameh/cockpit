// Alle Symbole als kleine Vektorgrafiken.
const line = d => `<path d="${d}" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>`;
const fill = d => `<path d="${d}" fill="currentColor"/>`;
const CLOUD = 'M7 18a4.2 4.2 0 0 1-.4-8.4A5.6 5.6 0 0 1 17.4 9 4.5 4.5 0 0 1 17 18z';
const HIGH_CLOUD = 'M7 15a4 4 0 0 1-.4-8A5.4 5.4 0 0 1 17 6.4 4.3 4.3 0 0 1 16.600 15z';
const RAYS = 'M12 2v2.500M12 19.500V22M2 12h2.500M19.500 12H22M4.900 4.900l1.800 1.800M17.300 17.300l1.800 1.800M4.900 19.100l1.800-1.800M17.300 6.700l1.800-1.800';
const sun = 'M12 7.500a4.500 4.500 0 1 0 0 9 4.500 4.500 0 0 0 0-9z';
const moon = 'M20 14.500A8.500 8.500 0 0 1 9.500 4a8.500 8.500 0 1 0 10.500 10.500z';
const sunColor = s => `<g color="var(--sun)">${s}</g>`;
const rainColor = s => `<g color="var(--rain)">${s}</g>`;

const ICONS = {
  sun: sunColor(fill(sun) + line(RAYS)),
  moon: sunColor(fill(moon)),
  cloud: fill(CLOUD),
  partly: sunColor('<circle cx="16.500" cy="7.500" r="4" fill="currentColor"/>') + fill('M7 20a4 4 0 0 1-.4-8 5.200 5.200 0 0 1 10-.6A4.300 4.300 0 0 1 16.500 20z'),
  partlyNight: sunColor(fill('M21 9.500A5.500 5.500 0 0 1 14.500 3a5.500 5.500 0 1 0 6.500 6.500z')) + fill('M7 20a4 4 0 0 1-.4-8 5.200 5.200 0 0 1 10-.6A4.300 4.300 0 0 1 16.500 20z'),
  rain: fill(HIGH_CLOUD) + rainColor(line('M8 18l-1 3M12.500 18l-1 3M17 18l-1 3')),
  sleet: fill(HIGH_CLOUD) + rainColor(line('M8 18l-1 3M17 18l-1 3M12.500 19.500v.01')),
  snow: fill(HIGH_CLOUD) + rainColor(line('M8 18.500v.01M12 21v.01M16 18.500v.01')),
  fog: fill(HIGH_CLOUD) + line('M5 18.500h14M8 21.500h8'),
  storm: fill(HIGH_CLOUD) + sunColor(fill('M13 13l-4 5.500h2.500L10.500 23l5-6H13l1.500-4z')),

  search: line('M10.500 4a6.500 6.500 0 1 0 0 13 6.500 6.500 0 0 0 0-13zM15.500 15.500L20.500 20.500'),
  gear: line('M4 7h9M19 7h1M4 17h1M11 17h9M16 4.500a2.500 2.500 0 1 0 0 5 2.500 2.500 0 0 0 0-5zM8 14.500a2.500 2.500 0 1 0 0 5 2.500 2.500 0 0 0 0-5z'),
  close: line('M6 6l12 12M18 6L6 18'),
  locate: fill('M21 3L3 10.500l7.500 3L13.500 21z'),
  sound: fill('M4 9.500v5h3.500L12 18.500v-13L7.500 9.500z') + line('M15.500 9a4.200 4.200 0 0 1 0 6M18 6.500a8 8 0 0 1 0 11'),
  mute: fill('M4 9.500v5h3.500L12 18.500v-13L7.500 9.500z') + line('M16 9.500l5 5M21 9.500l-5 5'),
  play: fill('M7 4.500v15l12.500-7.500z'),
  pause: fill('M6.500 5h4v14h-4zM13.500 5h4v14h-4z'),
  next: fill('M4 5v14l10-7zM16 5h3.500v14H16z'),
  previous: fill('M20 5v14l-10-7zM8 5H4.500v14H8z'),
  note: fill('M9 17.500a3 3 0 1 1-2-2.800V5l13-2v12.500a3 3 0 1 1-2-2.800V7.200L9 8.600z'),

  left: line('M18 21v-7a4 4 0 0 0-4-4H5M9.500 5.500L5 10l4.500 4.500'),
  right: line('M6 21v-7a4 4 0 0 1 4-4h9M14.500 5.500L19 10l-4.500 4.500'),
  straight: line('M12 21V4M6.500 9.500L12 4l5.500 5.500'),
  uturn: line('M18 21V9a5 5 0 0 0-10 0v7M4 12l4 4 4-4'),
  roundabout: line('M12 22v-5M12 7a5 5 0 1 0 5 5M12 7h6M15 3.500L18.500 7 15 10.500'),
  flag: line('M6 21V4') + fill('M6 4h13l-3 4.500 3 4.500H6z'),
};

export const icon = name => `<svg viewBox="0 0 24 24" aria-hidden="true">${ICONS[name] ?? ''}</svg>`;
