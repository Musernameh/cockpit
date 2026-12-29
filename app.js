import { icon } from './icons.js';
import * as nav from './nav.js';
import * as spotify from './spotify.js';

const $ = id => document.getElementById(id);
const show = (id, visible) => { $(id).hidden = !visible; };
const text = (id, value) => { if ($(id).textContent !== value) $(id).textContent = value; };

function make(tag, className, content) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (content !== undefined) node.textContent = content;
  return node;
}

for (const node of document.querySelectorAll('[data-icon]')) {
  node.insertAdjacentHTML('afterbegin', icon(node.dataset.icon));
}
for (const button of document.querySelectorAll('[data-close]')) {
  button.addEventListener('click', () => button.closest('dialog').close());
}

async function getJson(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(15000) });
  if (!response.ok) throw new Error('HTTP ' + response.status);
  return response.json();
}

// ---------- Zustand ----------

let position = null;      // { point: [Länge, Breite], accuracy, speed (m/s oder null), time }
let course = 0;           // letzte brauchbare Fahrtrichtung in Grad
let phase = 'idle';       // idle, calculating, preview, driving
let destination = null;   // { name, point }
let tracker = null;
let routeId = 0;          // verwirft Antworten auf überholte Anfragen
let rerouting = false;
let lastRequest = 0;
let offRoute = 0;
let spoken = new Set();
let muted = localStorage.getItem('muted') === 'yes';

// ---------- Karte ----------

let map = null;
let following = true;
let mapTheme = '';
let styleReady = false;
let marker = null;

const styleUrl = theme => `https://tiles.openfreemap.org/styles/${theme === 'dark' ? 'dark' : 'bright'}`;

function startMap() {
  mapTheme = document.documentElement.dataset.theme;
  try {
    map = new maplibregl.Map({
      container: 'map',
      style: styleUrl(mapTheme),
      center: [10.4, 51.2],
      zoom: 5,
      attributionControl: { compact: true },
    });
  } catch {
    hint('Die Karte kann auf diesem Gerät nicht angezeigt werden.');
    return;
  }
  // Nach jedem Stilwechsel (Tag/Nacht) muss die Route neu eingezeichnet werden.
  map.on('style.load', () => {
    styleReady = true;
    if (mapTheme === 'dark') brightenNight();
    drawRoute();
  });
  for (const event of ['dragstart', 'zoomstart', 'rotatestart', 'pitchstart']) {
    map.on(event, e => {
      if (e.originalEvent) { following = false; render(); }
    });
  }

  // Kurz warten: Beim Doppeltipp zum Zoomen soll kein Ziel gesetzt werden.
  let tapTimer = 0;
  map.on('click', event => {
    clearTimeout(tapTimer);
    tapTimer = setTimeout(() => pickOnMap(event), 300);
  });
  map.on('dblclick', () => clearTimeout(tapTimer));

  const car = make('div', 'car');
  car.innerHTML = '<svg viewBox="0 0 44 44"><circle cx="22" cy="22" r="20" fill="#fff"/><path d="M22 7l11 26-11-6-11 6z" fill="#0a6fe0"/></svg>';
  marker = new maplibregl.Marker({ element: car, rotationAlignment: 'map', pitchAlignment: 'map' });
}

/** Der dunkle Kartenstil ist zum Fahren zu kontrastarm: Straßen, Wasser und Namen aufhellen. */
function brightenNight() {
  const colors = {
    'line-color': {
      highway_path: '#3a3a40', highway_minor: '#4a4b52', highway_major_inner: '#666873',
      highway_major_subtle: '#666873', highway_motorway_inner: '#8a7440', highway_motorway_subtle: '#8a7440',
      waterway: '#1d3a57',
    },
    'fill-color': { water: '#1d3a57', landcover_wood: '#17261b', landuse_park: '#17261b', building: '#1b1b1f' },
  };
  for (const [property, layers] of Object.entries(colors)) {
    for (const [id, color] of Object.entries(layers)) {
      if (map.getLayer(id)) map.setPaintProperty(id, property, color);
    }
  }
  for (const layer of map.getStyle().layers) {
    if (layer.type !== 'symbol' || !layer.layout?.['text-field']) continue;
    map.setPaintProperty(layer.id, 'text-color', '#d6d6dc');
    map.setPaintProperty(layer.id, 'text-halo-color', '#000');
    map.setPaintProperty(layer.id, 'text-halo-width', 1.5);
  }
}

function drawRoute() {
  if (!styleReady) return;
  const data = {
    type: 'Feature',
    properties: {},
    geometry: { type: 'LineString', coordinates: tracker?.points ?? [] },
  };
  if (map.getSource('route')) {
    map.getSource('route').setData(data);
    return;
  }
  // Über allen Straßen, aber unter den Straßennamen.
  const labels = map.getStyle().layers.find(layer => layer['source-layer'] === 'transportation_name')?.id;
  const layout = { 'line-cap': 'round', 'line-join': 'round' };
  map.addSource('route', { type: 'geojson', data });
  map.addLayer({ id: 'route-edge', type: 'line', source: 'route', layout, paint: { 'line-color': '#fff', 'line-width': 13 } }, labels);
  map.addLayer({ id: 'route', type: 'line', source: 'route', layout, paint: { 'line-color': '#0a6fe0', 'line-width': 9 } }, labels);
}

let destinationMarker = null;
function drawDestination() {
  destinationMarker?.remove();
  destinationMarker = null;
  if (destination && map) {
    destinationMarker = new maplibregl.Marker({ color: '#d12c22', scale: 1.3 }).setLngLat(destination.point).addTo(map);
  }
}

function follow() {
  if (!map || !position || !following) return;
  const driving = phase === 'driving';
  const kmh = (position.speed ?? 0) * 3.6;
  map.easeTo({
    center: position.point,
    zoom: driving ? (kmh < 60 ? 16.5 : kmh < 100 ? 15.4 : 14.4) : 15,
    bearing: driving ? course : 0,
    pitch: driving ? 50 : 0,
    // Beim Fahren sitzt das Auto unten, damit mehr Straße voraus zu sehen ist.
    padding: { top: driving ? map.getContainer().clientHeight * 0.35 : 0, bottom: 0, left: 0, right: 0 },
    duration: 950,
    easing: t => t,
  });
}

function showWholeRoute() {
  if (!map || !tracker) return;
  const bounds = tracker.points.reduce(
    (box, point) => box.extend(point), new maplibregl.LngLatBounds(tracker.points[0], tracker.points[0]));
  map.easeTo({ bearing: 0, pitch: 0, padding: { top: 0, bottom: 0, left: 0, right: 0 }, duration: 0 });
  map.fitBounds(bounds, { padding: { top: 100, bottom: 150, left: 60, right: 60 }, duration: 800, maxZoom: 16 });
}

$('recenter').addEventListener('click', () => {
  following = true;
  render();
  follow();
});

// ---------- Standort ----------

function startLocation() {
  if (!navigator.geolocation) {
    hint('Dieses Gerät liefert keinen Standort.');
    return;
  }
  navigator.geolocation.watchPosition(onPosition, error => {
    if (error.code === error.PERMISSION_DENIED) {
      hint('Standort ist gesperrt. Erlaube ihn in den iPad-Einstellungen unter Datenschutz › Ortungsdienste › Safari-Websites und öffne Cockpit neu.');
    }
    // Kurze GPS-Ausfälle sind normal, das iPad versucht es von selbst weiter.
  }, { enableHighAccuracy: true, maximumAge: 0 });
}

function onPosition({ coords }) {
  const speed = coords.speed != null && coords.speed >= 0 ? coords.speed : null;
  position = {
    point: [coords.longitude, coords.latitude],
    accuracy: coords.accuracy,
    speed,
    time: Date.now(),
  };
  // Im Stand ist die Richtung unbrauchbar, dann bleibt die letzte bestehen.
  if (coords.heading != null && !Number.isNaN(coords.heading) && speed > 2) course = coords.heading;

  if (marker) marker.setLngLat(position.point).setRotation(course).addTo(map);
  if (phase === 'driving') guide();
  render();
  follow();
  updateWeather();
}

// ---------- Navigation ----------

let hintText = '';
let hintTimer = 0;
function hint(message, seconds = 0) {
  hintText = message;
  clearTimeout(hintTimer);
  if (seconds) hintTimer = setTimeout(() => hint(''), seconds * 1000);
  render();
}

function reset() {
  routeId++;
  phase = 'idle';
  destination = null;
  tracker = null;
  rerouting = false;
  offRoute = 0;
  spoken = new Set();
  following = true;
  drawRoute();
  drawDestination();
  render();
  follow();
  updateWeather();
}

async function requestRoute() {
  const id = ++routeId;
  lastRequest = Date.now();
  const target = destination.point;
  const base = `https://routing.openstreetmap.de/routed-car/route/v1/driving/${position.point.join()};${target.join()}?overview=full&geometries=geojson&steps=true`;
  // Während der Fahrt in Fahrtrichtung starten, damit die Route nicht sofort wenden will.
  const directed = position.speed > 3 ? `${base}&bearings=${Math.round(course) % 360},60;` : null;
  let result = null;
  if (directed) result = await getJson(directed).catch(() => null);
  if (!result?.routes?.length) result = await getJson(base);
  if (id !== routeId) return false;
  if (!result.routes?.length) throw new Error('Keine Route');
  tracker = new nav.RouteTracker(result.routes[0]);
  offRoute = 0;
  spoken = new Set();
  drawRoute();
  return true;
}

async function prepare(target) {
  reset();
  if (!position) {
    hint('Dein Standort ist noch nicht bekannt. Versuche es gleich noch einmal.', 6);
    return;
  }
  destination = target;
  phase = 'calculating';
  // Kartenausschnitt stehen lassen, bis die Route da ist.
  following = false;
  map?.stop();
  drawDestination();
  render();
  try {
    if (!await requestRoute()) return;
    phase = 'preview';
    following = false;
    render();
    showWholeRoute();
    updateWeather();
  } catch {
    if (destination !== target) return;
    reset();
    hint('Keine Route gefunden. Prüfe die Internetverbindung.', 6);
  }
}

function guide() {
  if (rerouting || position.accuracy > 100) return;
  const offset = tracker.advance(position.point);
  offRoute = offset > 50 + position.accuracy ? offRoute + 1 : 0;

  if (offRoute >= 4 && Date.now() - lastRequest > 10000) {
    rerouting = true;
    // Klappt es nicht, bleibt die alte Route und der nächste Versuch folgt nach 10 Sekunden.
    requestRoute().catch(() => {}).finally(() => { rerouting = false; render(); });
    return;
  }
  if (tracker.remaining < 30 && offset < 60) {
    say('Du hast dein Ziel erreicht.');
    reset();
    hint('Du hast dein Ziel erreicht.', 8);
    return;
  }
  // Neben der Route keine Abbiegehinweise geben, sie wären falsch.
  if (offRoute === 0) announce();
}

function announce() {
  const message = nav.announcement(tracker, position?.speed ?? 0, spoken);
  if (message) say(message);
}

function say(message) {
  if (muted || !window.speechSynthesis) return;
  const utterance = new SpeechSynthesisUtterance(message);
  utterance.lang = 'de-DE';
  speechSynthesis.speak(utterance);
}

$('go').addEventListener('click', () => {
  phase = 'driving';
  following = true;
  // Safari erlaubt Sprache erst nach einem Tipp, daher hier direkt etwas sagen.
  say('Die Navigation beginnt.');
  announce();
  render();
  follow();
});
$('cancelPreview').addEventListener('click', reset);
$('stop').addEventListener('click', () => {
  window.speechSynthesis?.cancel();
  reset();
});
$('mute').addEventListener('click', () => {
  muted = !muted;
  localStorage.setItem('muted', muted ? 'yes' : 'no');
  if (muted) window.speechSynthesis?.cancel();
  render();
});

// ---------- Suche ----------

let searchId = 0;
let searchTimer = 0;

async function searchPhoton(query) {
  const near = position ? `&lat=${position.point[1].toFixed(2)}&lon=${position.point[0].toFixed(2)}` : '';
  const { features } = await getJson(`https://photon.komoot.io/api/?q=${encodeURIComponent(query)}&lang=de&limit=8${near}`);
  return features.map(({ properties: p, geometry }) => {
    const street = [p.street, p.housenumber].filter(Boolean).join(' ');
    const town = [p.postcode, p.city].filter(Boolean).join(' ');
    return {
      name: p.name || street || town,
      detail: [p.name ? street : '', town, p.country].filter(Boolean).join(', '),
      point: geometry.coordinates,
    };
  });
}

async function searchNominatim(query) {
  let near = '';
  if (position) {
    const [lon, lat] = position.point.map(value => Number(value.toFixed(2)));
    near = `&viewbox=${lon - 1},${lat + 0.7},${lon + 1},${lat - 0.7}`;
  }
  const places = await getJson(`https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(query)}&format=jsonv2&limit=8&accept-language=de${near}`);
  return places.map(place => {
    const parts = place.display_name.split(', ');
    return {
      name: place.name || parts.slice(0, 2).join(' '),
      detail: parts.slice(place.name ? 1 : 2).join(', '),
      point: [Number(place.lon), Number(place.lat)],
    };
  });
}

/** Beim Tippen sucht nur Photon. Nominatim ist der Ersatz nach „Suchen“, laut Regeln nicht beim Tippen. */
async function search(submitted) {
  const query = $('searchInput').value.trim();
  const id = ++searchId;
  if (query.length < 3) {
    $('searchResults').replaceChildren();
    text('searchStatus', '');
    return;
  }
  if (submitted) text('searchStatus', 'Suche läuft …');
  let results = await searchPhoton(query).catch(() => null);
  if (id !== searchId) return;
  if (submitted && !results?.length) {
    results = await searchNominatim(query).catch(() => null);
    if (id !== searchId) return;
  }
  if (!results) {
    text('searchStatus', submitted ? 'Die Suche ist nicht erreichbar. Prüfe die Internetverbindung.' : 'Tippe auf „Suchen“.');
    $('searchResults').replaceChildren();
    return;
  }
  text('searchStatus', results.length ? '' : submitted ? 'Nichts gefunden.' : 'Tippe auf „Suchen“.');
  $('searchResults').replaceChildren(...results.map(result => {
    const button = make('button');
    button.append(make('strong', '', result.name), make('span', '', result.detail));
    button.addEventListener('click', () => {
      $('searchDialog').close();
      prepare({ name: result.name, point: result.point });
    });
    return button;
  }));
}

$('searchButton').addEventListener('click', () => {
  $('searchInput').value = '';
  $('searchResults').replaceChildren();
  text('searchStatus', '');
  $('searchDialog').showModal();
  $('searchInput').focus();
});
$('searchInput').addEventListener('input', () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => search(false), 400);
});
$('searchForm').addEventListener('submit', event => {
  event.preventDefault();
  clearTimeout(searchTimer);
  $('searchInput').blur();
  search(true);
});

// ---------- Ziel auf der Karte antippen ----------

/** Name des angetippten Ortes, falls dort ein beschriftetes Symbol liegt. */
function placeAt({ x, y }) {
  const area = [[x - 18, y - 18], [x + 18, y + 18]];
  const place = map.queryRenderedFeatures(area).find(feature => feature.sourceLayer === 'poi' && feature.properties.name);
  return place && { name: place.properties.name, point: place.geometry.coordinates };
}

async function addressOf([lon, lat]) {
  const { address = {}, name } = await getJson(`https://nominatim.openstreetmap.org/reverse?lat=${lat}&lon=${lon}&format=jsonv2&accept-language=de`);
  const street = [address.road, address.house_number].filter(Boolean).join(' ');
  return street || name || address.village || address.town || address.city;
}

function pickOnMap(event) {
  // Während der Fahrt darf ein versehentlicher Tipp das Ziel nicht ändern.
  if (phase !== 'idle' && phase !== 'preview') return;
  const place = placeAt(event.point);
  const target = place ?? { name: 'Punkt auf der Karte', point: event.lngLat.toArray() };
  prepare(target);
  if (place) return;
  // Die Adresse kommt nach, die Route wartet nicht darauf.
  addressOf(target.point).then(name => {
    if (!name) return;
    target.name = name;
    render();
    renderWeather();
  }).catch(() => {});
}

// ---------- Wetter ----------

const newSlot = () => ({ point: null, forecast: null, success: 0, attempt: 0 });
let here = newSlot();
let there = newSlot();
let weatherFailed = false;

/** Neu laden: alle 10 Minuten oder nach 10 km, höchstens einmal pro Minute. */
async function refreshSlot(slot, point) {
  const now = Date.now();
  if (now - slot.attempt < 60000) return;
  if (slot.point && now - slot.success < 600000 && nav.distance(slot.point, point) < 10000) return;
  slot.attempt = now;
  try {
    slot.forecast = await getJson('https://api.open-meteo.com/v1/forecast?' + new URLSearchParams({
      latitude: point[1].toFixed(2),
      longitude: point[0].toFixed(2),
      current: 'temperature_2m,weather_code,is_day',
      hourly: 'temperature_2m,weather_code,is_day',
      daily: 'temperature_2m_max,temperature_2m_min,sunrise,sunset',
      timeformat: 'unixtime',
      timezone: 'auto',
      forecast_days: '3',
    }));
    slot.point = point;
    slot.success = Date.now();
    if (slot === here) weatherFailed = false;
  } catch {
    if (slot === here) weatherFailed = true;
  }
  renderWeather();
}

let weatherTarget = null;
function updateWeather() {
  if (position) refreshSlot(here, position.point);
  if (weatherTarget !== destination) {
    weatherTarget = destination;
    there = newSlot();
    renderWeather();
  }
  if (destination && phase !== 'calculating') refreshSlot(there, destination.point);
}

const arrival = () => new Date(Date.now() + (tracker?.remainingTime ?? 0) * 1000);

function renderWeather() {
  const { forecast } = here;
  show('weatherEmpty', !forecast);
  show('weatherNow', forecast);
  show('weatherHours', forecast);
  if (forecast) {
    const { current, hourly, daily } = forecast;
    const now = nav.weatherInfo(current.weather_code, current.is_day);
    $('nowIcon').innerHTML = icon(now.icon);
    text('nowTemperature', nav.formatTemperature(current.temperature_2m));
    text('nowText', now.text);
    text('nowRange', `${nav.formatTemperature(daily.temperature_2m_min[0])} bis ${nav.formatTemperature(daily.temperature_2m_max[0])}`);
    const upcoming = hourly.time.filter(time => time * 1000 > Date.now()).slice(0, 4);
    $('weatherHours').replaceChildren(...upcoming.map(time => {
      const hour = nav.weatherAt(forecast, time * 1000);
      const cell = make('div');
      const symbol = make('span', 'weatherIcon');
      if (hour) symbol.innerHTML = icon(hour.icon);
      cell.append(make('span', '', nav.formatTime(new Date(time * 1000))), symbol,
        make('b', '', hour ? nav.formatTemperature(hour.temperature) : '–'));
      return cell;
    }));
  } else if (weatherFailed) {
    text('weatherEmpty', 'Wetter ist gerade nicht erreichbar.');
  }

  const arriving = tracker && there.forecast ? nav.weatherAt(there.forecast, arrival().getTime()) : null;
  show('weatherDestination', Boolean(arriving));
  if (arriving) {
    $('destinationIcon').innerHTML = icon(arriving.icon);
    text('destinationName', destination.name);
    text('destinationText', `Ankunft ${nav.formatTime(arrival())} · ${arriving.text}`);
    text('destinationTemperature', nav.formatTemperature(arriving.temperature));
  }
  applyTheme();
}

function applyTheme() {
  const theme = nav.isNight(here.forecast, new Date()) ? 'dark' : 'light';
  document.documentElement.dataset.theme = theme;
  if (map && theme !== mapTheme) {
    mapTheme = theme;
    styleReady = false;
    map.setStyle(styleUrl(theme), { diff: false });
  }
}

// ---------- Spotify ----------

let player = null;
let musicError = '';
let deviceMissing = false;

function renderMusic() {
  const signedIn = spotify.isSignedIn();
  const ready = Boolean(spotify.getClientId());
  show('musicSetup', !signedIn);
  show('musicPlayer', signedIn);
  text('musicSetupText', ready ? 'Spotify ist bereit zum Verbinden.' : 'Spotify ist noch nicht eingerichtet.');
  text('connect', ready ? 'Mit Spotify verbinden' : 'Einrichten');
  show('spotifySetup', !signedIn);
  show('spotifyConnected', signedIn);
  show('musicError', Boolean(musicError));
  text('musicError', musicError);

  const item = player?.item;
  const cover = (item?.album?.images ?? item?.images)?.[0]?.url;
  show('coverImage', Boolean(cover));
  if (cover && $('coverImage').src !== cover) $('coverImage').src = cover;
  text('trackName', item?.name ?? 'Keine Wiedergabe');
  text('trackArtist', item ? (item.artists?.map(a => a.name).join(', ') || item.show?.name || '') : 'Tippe auf Abspielen');
  $('progress').firstElementChild.style.width = item?.duration_ms ? `${Math.min(100, 100 * (player.progress_ms ?? 0) / item.duration_ms)}%` : '0';
  const playing = Boolean(player?.is_playing);
  $('playPause').innerHTML = icon(playing ? 'pause' : 'play');
  $('playPause').setAttribute('aria-label', playing ? 'Pause' : 'Abspielen');
}

async function refreshPlayer() {
  if (!spotify.isSignedIn() || spotify.isPaused() || document.hidden) return;
  try {
    player = await spotify.getPlayer();
    if (player && deviceMissing) {
      musicError = '';
      deviceMissing = false;
    }
  } catch (error) {
    // Im Funkloch bleibt der letzte Titel stehen.
    if (error instanceof spotify.SpotifyError) musicError = error.message;
  }
  renderMusic();
}

async function command(action) {
  musicError = '';
  try {
    await action();
    // Spotify braucht einen Moment, bis der neue Stand abrufbar ist.
    await new Promise(resolve => setTimeout(resolve, 500));
    await refreshPlayer();
  } catch (error) {
    deviceMissing = error.status === 404;
    if (deviceMissing) player = null;
    musicError = error instanceof spotify.SpotifyError ? error.message : 'Keine Verbindung zu Spotify.';
  }
  renderMusic();
}

$('playPause').addEventListener('click', () =>
  command(() => player?.is_playing ? spotify.pause() : spotify.resume(Boolean(player))));
$('next').addEventListener('click', () => command(spotify.next));
$('previous').addEventListener('click', () => command(spotify.previous));
$('connect').addEventListener('click', () => spotify.getClientId() ? spotify.signIn() : openSettings());

$('playlistsButton').addEventListener('click', async () => {
  $('playlistsDialog').showModal();
  $('playlists').replaceChildren();
  text('playlistsStatus', 'Playlists werden geladen …');
  try {
    const playlists = await spotify.getPlaylists();
    text('playlistsStatus', playlists.length ? '' : 'Keine Playlists gefunden.');
    $('playlists').replaceChildren(...playlists.map(playlist => {
      const button = make('button');
      const art = make('span', 'art');
      const url = playlist.images?.[0]?.url;
      if (url) {
        const image = make('img');
        image.src = url;
        image.alt = '';
        image.loading = 'lazy';
        art.append(image);
      } else {
        art.innerHTML = icon('note');
      }
      button.append(art, make('span', 'name', playlist.name));
      button.addEventListener('click', () => {
        $('playlistsDialog').close();
        command(() => spotify.playPlaylist(playlist.uri));
      });
      return button;
    }));
  } catch (error) {
    text('playlistsStatus', error instanceof spotify.SpotifyError ? error.message : 'Keine Verbindung zu Spotify.');
  }
});

// ---------- Einstellungen ----------

const standalone = navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;

function openSettings() {
  $('clientId').value = spotify.getClientId();
  $('settingsDialog').showModal();
}
show('installHint', !standalone);
text('redirect', spotify.redirectUri);
$('settingsButton').addEventListener('click', openSettings);
$('clientId').addEventListener('input', () => {
  spotify.setClientId($('clientId').value);
  renderMusic();
});
$('settingsConnect').addEventListener('click', () => {
  if (spotify.getClientId()) spotify.signIn();
  else $('clientId').focus();
});
$('signOut').addEventListener('click', () => {
  spotify.signOut();
  player = null;
  renderMusic();
});
$('copyRedirect').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(spotify.redirectUri);
    text('copyRedirect', 'Kopiert');
  } catch {
    getSelection().selectAllChildren($('redirect'));
  }
});

// ---------- Anzeige ----------

function render() {
  const driving = phase === 'driving';
  show('searchButton', phase === 'idle');
  show('hint', Boolean(hintText) || phase === 'calculating');
  text('hint', hintText || 'Route wird berechnet …');
  show('banner', driving);
  show('preview', phase === 'preview');
  show('trip', driving);
  show('recenter', !following && (phase === 'idle' || phase === 'driving'));

  // Ohne neue GPS-Daten (Tunnel) soll kein veraltetes Tempo stehen bleiben.
  const fresh = position && position.speed != null && Date.now() - position.time < 5000;
  const kmh = fresh ? Math.round(position.speed * 3.6) : null;
  $('speed').firstElementChild.textContent = kmh == null ? '–' : kmh < 2 ? '0' : String(kmh);

  if (phase === 'preview') {
    text('previewName', destination.name);
    text('previewInfo', `${nav.formatDuration(tracker.remainingTime)} · ${nav.formatDistance(tracker.remaining)}`);
    const [lon, lat] = destination.point;
    $('appleMaps').href = `https://maps.apple.com/?daddr=${lat},${lon}&dirflg=d`;
  }
  if (driving) {
    const next = tracker.maneuvers[tracker.nextIndex];
    $('bannerIcon').innerHTML = icon(next?.icon ?? 'straight');
    text('bannerDistance', rerouting ? 'Neue Route …' : nav.formatDistance(next ? next.position - tracker.progress : tracker.remaining));
    text('bannerPhrase', next?.phrase ?? 'Dem Straßenverlauf folgen');
    text('bannerRoad', next?.road ?? '');
    text('tripArrival', nav.formatTime(arrival()));
    text('tripTime', nav.formatDuration(tracker.remainingTime));
    text('tripDistance', nav.formatDistance(tracker.remaining));
    $('mute').innerHTML = icon(muted ? 'mute' : 'sound');
    $('mute').setAttribute('aria-label', muted ? 'Ansagen einschalten' : 'Ansagen ausschalten');
  }
}

// ---------- Bildschirm anlassen ----------

let wakeLock = null;
async function keepAwake() {
  if (document.hidden || (wakeLock && !wakeLock.released)) return;
  try { wakeLock = await navigator.wakeLock?.request('screen'); } catch { /* nächster Tipp versucht es erneut */ }
}
document.addEventListener('pointerdown', keepAwake);
document.addEventListener('visibilitychange', () => {
  keepAwake();
  refreshPlayer();
});

// ---------- Start ----------

function tick() {
  text('clock', nav.formatTime(new Date()));
  render();
}

applyTheme();
startMap();
startLocation();
tick();
renderMusic();
keepAwake();
spotify.finishSignIn()
  .catch(error => { musicError = error instanceof spotify.SpotifyError ? error.message : 'Keine Verbindung zu Spotify.'; })
  .finally(() => { renderMusic(); refreshPlayer(); });
setInterval(tick, 2000);
setInterval(refreshPlayer, 5000);
setInterval(() => { updateWeather(); renderWeather(); }, 30000);
