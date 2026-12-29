// Reine Rechenlogik ohne Bildschirm: Route verfolgen, Hinweise, Formate, Wettercodes.

// ---------- Geometrie ----------

/** Versatz in Metern (Ost, Nord). Punkte sind [Länge, Breite]. */
function vector(from, to) {
  return [
    (to[0] - from[0]) * 111320 * Math.cos(from[1] * Math.PI / 180),
    (to[1] - from[1]) * 111320,
  ];
}

export function distance(a, b) {
  return Math.hypot(...vector(a, b));
}

// ---------- Route ----------

/** Verfolgt, wie weit man auf der Route gekommen ist. */
export class RouteTracker {
  constructor(route) {
    this.points = route.geometry.coordinates;
    this.duration = route.duration;
    this.progress = 0;
    this.cumulative = [0];
    for (let i = 1; i < this.points.length; i++) {
      this.cumulative.push(this.cumulative[i - 1] + distance(this.points[i - 1], this.points[i]));
    }
    this.total = this.cumulative.at(-1);

    const steps = route.legs.flatMap(leg => leg.steps);
    const sum = steps.reduce((total, step) => total + step.distance, 0);
    const scale = sum > 0 ? this.total / sum : 1;
    this.maneuvers = [];
    let start = 0;
    for (const step of steps) {
      const hint = describe(step);
      if (hint) this.maneuvers.push({ ...hint, position: start });
      start += step.distance * scale;
    }
  }

  get remaining() {
    return Math.max(0, this.total - this.progress);
  }

  get remainingTime() {
    return this.total > 0 ? this.duration * this.remaining / this.total : 0;
  }

  get nextIndex() {
    return this.maneuvers.findIndex(m => m.position > this.progress + 5);
  }

  /** Setzt den Fortschritt und liefert den seitlichen Abstand zur Route in Metern. */
  advance(position) {
    // Zuerst nur in der Nähe suchen, damit kreuzende Straßen nicht verwirren.
    let best = this.#nearest(position, this.progress - 50, this.progress + 600);
    if (!best || best.offset > 60) best = this.#nearest(position, 0, this.total);
    if (!best) return Infinity;
    if (best.offset <= 60) this.progress = best.along;
    return best.offset;
  }

  #nearest(position, lower, upper) {
    let best = null;
    for (let i = 0; i < this.points.length - 1; i++) {
      if (this.cumulative[i + 1] < lower) continue;
      if (this.cumulative[i] > upper) break;
      const a = vector(position, this.points[i]);
      const b = vector(position, this.points[i + 1]);
      const dx = b[0] - a[0];
      const dy = b[1] - a[1];
      const squared = dx * dx + dy * dy;
      const t = squared > 0 ? Math.min(1, Math.max(0, -(a[0] * dx + a[1] * dy) / squared)) : 0;
      const offset = Math.hypot(a[0] + t * dx, a[1] + t * dy);
      if (!best || offset < best.offset) {
        best = { offset, along: this.cumulative[i] + t * (this.cumulative[i + 1] - this.cumulative[i]) };
      }
    }
    return best;
  }
}

const TURNS = {
  'left': 'Links abbiegen',
  'right': 'Rechts abbiegen',
  'slight left': 'Leicht links abbiegen',
  'slight right': 'Leicht rechts abbiegen',
  'sharp left': 'Scharf links abbiegen',
  'sharp right': 'Scharf rechts abbiegen',
  'uturn': 'Bitte wenden',
};

/** Macht aus einem OSRM-Schritt einen deutschen Hinweis, oder null, wenn nichts zu tun ist. */
export function describe(step) {
  const { type, modifier = '', exit } = step.maneuver;
  const side = modifier.includes('left') ? 'left' : modifier.includes('right') ? 'right' : '';
  const german = { left: 'links', right: 'rechts' }[side] ?? '';
  const towards = step.destinations ? 'Richtung ' + step.destinations.split(':').pop().split(',').slice(0, 2).map(s => s.trim()).join(', ') : '';
  const road = towards || step.name || step.ref || '';

  switch (type) {
    case 'arrive':
      return { phrase: german ? `Das Ziel liegt ${german}` : 'Du erreichst dein Ziel', road: '', icon: 'flag' };
    case 'roundabout':
    case 'rotary':
      return { phrase: exit ? `Im Kreisverkehr die ${exit}. Ausfahrt nehmen` : 'In den Kreisverkehr fahren', road, icon: 'roundabout' };
    case 'fork':
      return { phrase: german ? `${german === 'links' ? 'Links' : 'Rechts'} halten` : 'Geradeaus halten', road, icon: side || 'straight' };
    case 'on ramp':
      return { phrase: german ? `Auffahrt ${german} nehmen` : 'Auffahrt nehmen', road, icon: side || 'straight' };
    case 'off ramp':
      return { phrase: step.exits ? `Ausfahrt ${step.exits} nehmen` : german ? `Ausfahrt ${german} nehmen` : 'Ausfahrt nehmen', road, icon: side || 'straight' };
    case 'merge':
      return { phrase: german ? `Nach ${german} einfädeln` : 'Einfädeln', road, icon: side || 'straight' };
    case 'depart':
    case 'new name':
    case 'notification':
    case 'exit roundabout':
    case 'exit rotary':
      return null;
    default:
      if (!TURNS[modifier]) return null;
      return { phrase: TURNS[modifier], road, icon: modifier === 'uturn' ? 'uturn' : side };
  }
}

/** Entscheidet, ob jetzt eine Ansage fällig ist. `spoken` merkt sich bereits Gesagtes. */
export function announcement(tracker, speed, spoken) {
  const index = tracker.nextIndex;
  if (index < 0) return null;
  const maneuver = tracker.maneuvers[index];
  const ahead = maneuver.position - tracker.progress;
  const text = maneuver.road ? `${maneuver.phrase}, ${maneuver.road}` : maneuver.phrase;
  if (ahead <= Math.max(50, speed * 8)) {
    if (spoken.has(`${index} jetzt`)) return null;
    spoken.add(`${index} jetzt`).add(`${index} bald`);
    return `Jetzt: ${text}`;
  }
  if (ahead <= Math.max(400, speed * 40) && !spoken.has(`${index} bald`)) {
    spoken.add(`${index} bald`);
    return `In ${spokenDistance(ahead)}: ${text}`;
  }
  return null;
}

// ---------- Formate ----------

const roundMeters = m => {
  const step = m < 100 ? 10 : 50;
  return Math.round(Math.max(0, m) / step) * step;
};

export function formatDistance(m) {
  if (roundMeters(m) < 1000) return `${roundMeters(m)} m`;
  const km = m / 1000;
  return `${km.toLocaleString('de-DE', { minimumFractionDigits: km < 10 ? 1 : 0, maximumFractionDigits: km < 10 ? 1 : 0 })} km`;
}

export function spokenDistance(m) {
  if (roundMeters(m) < 1000) return `${roundMeters(m)} Metern`;
  const km = Math.round(m / 500) / 2;
  return km === 1 ? 'einem Kilometer' : `${km.toLocaleString('de-DE')} Kilometern`;
}

export function formatDuration(seconds) {
  const minutes = Math.max(1, Math.round(seconds / 60));
  return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

export const formatTime = date =>
  date.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });

export const formatTemperature = value => `${Math.round(value) || 0}°`;

// ---------- Wetter ----------

const CODES = [
  [[0], 'Klar', 'sun'],
  [[1], 'Meist klar', 'partly'],
  [[2], 'Teils bewölkt', 'partly'],
  [[3], 'Bedeckt', 'cloud'],
  [[45, 48], 'Nebel', 'fog'],
  [[51, 53, 55], 'Nieselregen', 'rain'],
  [[56, 57, 66, 67], 'Gefrierender Regen', 'sleet'],
  [[61], 'Leichter Regen', 'rain'],
  [[63], 'Regen', 'rain'],
  [[65], 'Starker Regen', 'rain'],
  [[71, 73, 75, 77], 'Schnee', 'snow'],
  [[80, 81, 82], 'Regenschauer', 'rain'],
  [[85, 86], 'Schneeschauer', 'snow'],
  [[95, 96, 99], 'Gewitter', 'storm'],
];

export function weatherInfo(code, isDay) {
  const [, text, icon] = CODES.find(([codes]) => codes.includes(code)) ?? [null, 'Unbekannt', 'cloud'];
  const night = { sun: 'moon', partly: 'partlyNight' };
  return { text, icon: isDay ? icon : night[icon] ?? icon };
}

/** Vorhersage zur Stunde, die `time` (ms) am nächsten liegt. */
export function weatherAt(forecast, time) {
  const { hourly } = forecast;
  let best = -1;
  hourly.time.forEach((t, i) => {
    if (best < 0 || Math.abs(t * 1000 - time) < Math.abs(hourly.time[best] * 1000 - time)) best = i;
  });
  if (best < 0 || Math.abs(hourly.time[best] * 1000 - time) > 3600e3 || hourly.temperature_2m[best] == null) return null;
  return { temperature: hourly.temperature_2m[best], ...weatherInfo(hourly.weather_code[best], hourly.is_day[best]) };
}

/** Nacht zwischen Sonnenuntergang und Sonnenaufgang, ohne Wetterdaten nach Uhrzeit. */
export function isNight(forecast, date) {
  const time = date.getTime() / 1000;
  const daily = forecast?.daily;
  if (daily && time < daily.sunset.at(-1)) {
    return !daily.sunrise.some((rise, i) => time >= rise && time < daily.sunset[i]);
  }
  return date.getHours() < 7 || date.getHours() >= 19;
}
