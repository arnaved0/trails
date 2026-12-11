# Trails

A hiking app for your phone, in the spirit of AllTrails, that runs in the browser and installs to your home screen.

- **Explore**: search a trail, peak or place, or list the trails in the current map view. Each trail shows length, elevation gain, estimated time and difficulty.
- **Trail page**: stats, an elevation profile you can touch to see that spot on the map, directions to the start, reverse direction, and GPX export.
- **Your location**: blue dot with accuracy ring and heading. Tap the arrow button to follow your position.
- **Navigate**: distance, time and climb left, a progress bar, your position on the elevation profile, an off-route warning (with vibration), and an arrival notice. The screen is kept awake while navigating.
- **Record**: track any hike and save it with distance, time, climb and a profile. Export it as GPX, or follow it again later.
- **Download for offline**: saves the trail, the terrain for the surrounding area, nearby trails, lakes and peak names. With no signal, the **Terrain** map is drawn on the phone from that data (shaded relief, contour lines, lakes, trails), and GPS still works.
- **GPX import**: open a GPX file from AllTrails, Strava, Garmin or similar and follow it.

## Limits

- **Background tracking**: web apps only get your location while the page is open with the screen on. Recording pauses while the phone is locked. A native wrapper (for example Capacitor) would be needed for background tracking.
- **Online-only map layers**: the Topo (OpenTopoMap) and Satellite layers don't allow bulk downloading, so only the Terrain map works offline.
- **Not your only navigation**: use it alongside a dedicated navigation app or a paper map in serious terrain. Phone GPS drifts in steep valleys and batteries run out.

## Data

Trails, peaks and lakes: © OpenStreetMap contributors (Nominatim for search; Overpass API, with the OpenStreetMap API as a backup). Elevation: AWS Terrain Tiles. Online maps: OpenTopoMap, Esri World Imagery.

## Run locally

```bash
python3 -m http.server 8000   # then open http://localhost:8000
```

Location and offline mode need https or localhost.
