# Cockpit

Web-App fürs iPad im Auto: Karte mit Navigation, Tempo, Wetter und Spotify-Steuerung auf einem Bildschirm.

Reine Webseite ohne Build-Schritt, veröffentlicht über GitHub Pages. `.nojekyll` sorgt dafür, dass der Ordner `vendor` mit ausgeliefert wird.

| Datei | Inhalt |
|---|---|
| `app.js` | Karte, Standort, Suche, Navigation, Wetter, Anzeige |
| `nav.js` | Reine Rechenlogik: Route verfolgen, Hinweise, Formate |
| `spotify.js` | Anmeldung (PKCE, ohne Geheimnis) und Steuerung |
| `vendor/` | MapLibre GL JS 5.24.2 (BSD-3-Clause) |

Daten: OpenFreeMap, OpenStreetMap, OSRM/FOSSGIS, Photon, Nominatim, Open-Meteo.
