# Trails

A hiking app for your phone, in the spirit of AllTrails, that runs in the browser and installs to your home screen.

- **Popular hikes**: a built-in list of full hikes around Vancouver, the North Shore, Sea-to-Sky and the Fraser Valley (data/hikes.json). Each one goes from the parking lot or trailhead to the summit, lake or viewpoint and back, and names where it starts.
- **Full hike for anything else**: search a peak and the app finds the route from the best parking lot. Open any trail and press **Full hike from parking** to add the approach and the way back. The route finder (js/router.js) follows mapped paths and quiet roads and prefers trails.
- **Explore**: search a trail, peak or place, or list the trails in the current map view. Each trail shows length, elevation gain, estimated time and difficulty.
- **Hike3D**: **Open in Hike3D** sends the route to the 3D terrain and print app, and Hike3D can send routes back.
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

## Updating the hike list

The popular hikes are built from OpenStreetMap with the same route finder the app uses:

```bash
NODE_USE_ENV_PROXY=1 node tools/build-hikes.mjs            # all hikes in tools/hike-list.mjs
NODE_USE_ENV_PROXY=1 node tools/build-hikes.mjs black-tusk # one hike
```

Add a hike to tools/hike-list.mjs with a rough location and the name of its destination as it appears in OpenStreetMap, or the name of the trail it follows.
