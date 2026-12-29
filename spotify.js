// Anmeldung (PKCE, ohne Geheimnis) und Fernsteuerung der Spotify-App über die Web-API.

const store = {
  get: key => { try { return localStorage.getItem('spotify.' + key); } catch { return null; } },
  set: (key, value) => { try { localStorage.setItem('spotify.' + key, value); } catch { /* privater Modus */ } },
  remove: key => { try { localStorage.removeItem('spotify.' + key); } catch { /* privater Modus */ } },
};

export const redirectUri = location.origin + location.pathname.replace(/index\.html$/, '');
export const getClientId = () => store.get('clientId') ?? '';
export const setClientId = id => store.set('clientId', id.trim());
export const isSignedIn = () => Boolean(store.get('refresh'));

export class SpotifyError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const NO_DEVICE = 'Spotify ist nirgends offen. Öffne kurz die Spotify-App, starte ein Lied und komm zurück.';

let access = { token: '', expires: 0 };
let refreshing = null;
let pausedUntil = 0;

const base64url = bytes =>
  btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
const random = length => base64url(crypto.getRandomValues(new Uint8Array(length)));

export async function signIn() {
  const verifier = random(48);
  const state = random(12);
  store.set('verifier', verifier);
  store.set('state', state);
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  location.href = 'https://accounts.spotify.com/authorize?' + new URLSearchParams({
    client_id: getClientId(),
    response_type: 'code',
    redirect_uri: redirectUri,
    code_challenge_method: 'S256',
    code_challenge: base64url(new Uint8Array(hash)),
    state,
    scope: 'user-read-playback-state user-modify-playback-state playlist-read-private playlist-read-collaborative',
  });
}

/** Nach der Rückkehr von Spotify: Code gegen Schlüssel tauschen. */
export async function finishSignIn() {
  const params = new URLSearchParams(location.search);
  if (!params.has('code') && !params.has('error')) return;
  history.replaceState(null, '', redirectUri);
  const verifier = store.get('verifier');
  const state = store.get('state');
  store.remove('verifier');
  store.remove('state');
  if (!params.has('code') || !verifier || params.get('state') !== state) {
    throw new SpotifyError(0, 'Die Anmeldung bei Spotify wurde nicht abgeschlossen.');
  }
  await requestToken({
    grant_type: 'authorization_code',
    code: params.get('code'),
    redirect_uri: redirectUri,
    client_id: getClientId(),
    code_verifier: verifier,
  });
}

export function signOut() {
  store.remove('refresh');
  access = { token: '', expires: 0 };
}

async function requestToken(form) {
  const response = await fetch('https://accounts.spotify.com/api/token', {
    method: 'POST',
    body: new URLSearchParams(form),
  });
  if (!response.ok) {
    throw new SpotifyError(response.status, 'Anmeldung fehlgeschlagen. Prüfe Client-ID und Redirect-URI.');
  }
  const token = await response.json();
  access = { token: token.access_token, expires: Date.now() + (token.expires_in - 60) * 1000 };
  if (token.refresh_token) store.set('refresh', token.refresh_token);
}

async function accessToken() {
  if (Date.now() < access.expires) return access.token;
  // Nur eine Erneuerung gleichzeitig: Spotify kann den alten Schlüssel dabei ungültig machen.
  refreshing ??= requestToken({
    grant_type: 'refresh_token',
    refresh_token: store.get('refresh') ?? '',
    client_id: getClientId(),
  }).finally(() => { refreshing = null; });
  try {
    await refreshing;
  } catch (error) {
    if (error.status === 400) {
      // Die Anmeldung läuft bei Spotify nach sechs Monaten ab.
      signOut();
      throw new SpotifyError(400, 'Bitte melde dich neu bei Spotify an.');
    }
    throw error;
  }
  return access.token;
}

async function call(method, path, body) {
  for (let attempt = 0; ; attempt++) {
    const token = await accessToken();
    const response = await fetch('https://api.spotify.com/v1' + path, {
      method,
      headers: { Authorization: 'Bearer ' + token, ...(body && { 'Content-Type': 'application/json' }) },
      body: body && JSON.stringify(body),
    });
    if (response.ok) {
      const text = await response.text();
      // Manche Befehle antworten leer oder mit Text statt JSON.
      try { return text ? JSON.parse(text) : null; } catch { return null; }
    }
    if (response.status === 401 && attempt === 0) {
      access.expires = 0;
      continue;
    }
    if (response.status === 429) {
      pausedUntil = Date.now() + (Number(response.headers.get('Retry-After')) || 30) * 1000;
      throw new SpotifyError(429, 'Spotify ist gerade überlastet. Bitte kurz warten.');
    }
    if (response.status === 404 && path.startsWith('/me/player')) throw new SpotifyError(404, NO_DEVICE);
    const detail = await response.json().catch(() => null);
    throw new SpotifyError(response.status, `Spotify meldet Fehler ${response.status}. ${detail?.error?.message ?? ''}`);
  }
}

/** Bevorzugt das aktive Gerät, dann ein Tablet, sonst irgendeines. */
async function findDevice() {
  const { devices } = await call('GET', '/me/player/devices');
  const usable = devices.filter(d => d.id);
  const device = usable.find(d => d.is_active) ?? usable.find(d => d.type?.toLowerCase() === 'tablet') ?? usable[0];
  if (!device) throw new SpotifyError(404, NO_DEVICE);
  return device.id;
}

export const isPaused = () => Date.now() < pausedUntil;
export const getPlayer = () => call('GET', '/me/player?additional_types=track,episode');
export const pause = () => call('PUT', '/me/player/pause');
export const next = () => call('POST', '/me/player/next');
export const previous = () => call('POST', '/me/player/previous');

export async function resume(hasPlayer) {
  if (hasPlayer) return call('PUT', '/me/player/play');
  return call('PUT', '/me/player', { device_ids: [await findDevice()], play: true });
}

export async function getPlaylists() {
  const page = await call('GET', '/me/playlists?limit=50');
  return page.items.filter(Boolean);
}

export async function playPlaylist(uri) {
  const device = await findDevice();
  return call('PUT', '/me/player/play?device_id=' + encodeURIComponent(device), { context_uri: uri });
}
