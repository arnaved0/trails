// Popular hikes to include. `near` is a rough location (for trails: near the bottom);
// the destination is looked up by name in OpenStreetMap and the route is found automatically.
export const HIKES = [
  // North Shore
  { id: 'grouse-grind', name: 'Grouse Grind', region: 'North Vancouver', trail: 'Grouse Grind', near: [49.3711, -123.0989], radiusKm: 4, type: 'One way', note: 'Downhill hiking on the Grind isn’t allowed; most people take the gondola down.' },
  { id: 'lynn-peak', name: 'Lynn Peak', region: 'Lynn Headwaters', dest: 'Lynn Peak', near: [49.3739, -123.0012], radiusKm: 6 },
  { id: 'norvan-falls', name: 'Norvan Falls', region: 'Lynn Headwaters', dest: 'Norvan Falls', near: [49.4115, -123.0189], radiusKm: 8 },
  { id: 'quarry-rock', name: 'Quarry Rock', region: 'Deep Cove', dest: 'Quarry Rock', near: [49.3316, -122.9462], radiusKm: 4 },
  { id: 'dog-mountain', name: 'Dog Mountain', region: 'Mount Seymour', dest: 'Dog Mountain', near: [49.3715, -122.9598], radiusKm: 4 },
  { id: 'mount-seymour', name: 'Mount Seymour', region: 'Mount Seymour', dest: 'Mount Seymour', near: [49.3925, -122.9404], radiusKm: 5 },
  { id: 'st-marks', name: 'St. Mark’s Summit', region: 'Cypress', dest: 'St Marks Summit', near: [49.4253, -123.2006], radiusKm: 6 },
  { id: 'hollyburn', name: 'Hollyburn Mountain', region: 'Cypress', dest: 'Hollyburn Mountain', near: [49.3963, -123.1825], radiusKm: 5 },
  { id: 'black-mountain', name: 'Black Mountain', region: 'Cypress', dest: 'Black Mountain', near: [49.3854, -123.2141], radiusKm: 5 },
  { id: 'eagle-bluffs', name: 'Eagle Bluffs', region: 'Cypress', dest: 'Eagle Bluff', near: [49.3866, -123.2311], radiusKm: 5 },
  { id: 'mount-strachan', name: 'Mount Strachan', region: 'Cypress', dest: 'Mount Strachan', near: [49.4166, -123.1938], radiusKm: 5 },
  // Howe Sound
  { id: 'brunswick', name: 'Brunswick Mountain', region: 'Lions Bay', dest: 'Brunswick Mountain', near: [49.4874, -123.1972], radiusKm: 6 },
  { id: 'west-lion', name: 'The Lions (West Lion)', region: 'Lions Bay', dest: 'West Lion', near: [49.4577, -123.1864], radiusKm: 6, via: 'Binkert', note: 'The final scramble to the summit is exposed; many people stop at the viewpoint below it.' },
  { id: 'mount-harvey', name: 'Mount Harvey', region: 'Lions Bay', dest: 'Mount Harvey', near: [49.4754, -123.2001], radiusKm: 6 },
  { id: 'tunnel-bluffs', name: 'Tunnel Bluffs', region: 'Lions Bay', trail: 'Tunnel Bluffs', near: [49.4432, -123.2392], radiusKm: 6, orient: 'auto' },
  { id: 'deeks-lake', name: 'Deeks Lake', region: 'Porteau', dest: 'Deeks Lake', near: [49.5290, -123.2050], radiusKm: 7 },
  { id: 'mount-gardner', name: 'Mount Gardner', region: 'Bowen Island', dest: 'Mount Gardner', near: [49.3950, -123.4010], radiusKm: 5 },
  // Squamish & Garibaldi
  { id: 'stawamus-chief', name: 'Stawamus Chief (Second Peak)', region: 'Squamish', dest: 'Stawamus Chief 2nd Peak', near: [49.6838, -123.1363], radiusKm: 3 },
  { id: 'sea-to-summit', name: 'Sea to Summit', region: 'Squamish', trail: 'Sea to Summit', near: [49.6755, -123.1560], radiusKm: 4, type: 'One way', note: 'Most people ride the Sea to Sky Gondola down (ticket needed).' },
  { id: 'elfin-lakes', name: 'Elfin Lakes', region: 'Garibaldi Park', dest: 'Elfin Lakes', near: [49.7830, -123.0210], radiusKm: 11 },
  { id: 'garibaldi-lake', name: 'Garibaldi Lake', region: 'Garibaldi Park', dest: 'Garibaldi Lake', near: [49.9330, -123.0300], radiusKm: 10, note: 'A day-use pass is needed in summer.' },
  { id: 'black-tusk', name: 'Black Tusk', region: 'Garibaldi Park', dest: 'The Black Tusk', near: [49.9726, -123.0451], radiusKm: 10, note: 'The last section to the true summit is a loose scramble.' },
  { id: 'panorama-ridge', name: 'Panorama Ridge', region: 'Garibaldi Park', dest: 'Panorama Ridge', near: [49.9600, -123.0300], radiusKm: 11 },
  { id: 'wedgemount', name: 'Wedgemount Lake', region: 'Whistler', dest: 'Wedgemount Lake', near: [50.1580, -122.8020], radiusKm: 6 },
  { id: 'joffre-lakes', name: 'Joffre Lakes', region: 'Pemberton', dest: 'Upper Joffre Lake', near: [50.3440, -122.4720], radiusKm: 8, note: 'Free day-use pass needed in season.' },
  // Tri-Cities & Fraser Valley
  { id: 'diez-vistas', name: 'Diez Vistas', region: 'Buntzen Lake', trail: 'Diez Vistas', near: [49.3360, -122.8560], radiusKm: 5, orient: 'auto' },
  { id: 'lindeman-lake', name: 'Lindeman Lake', region: 'Chilliwack', dest: 'Lindeman Lake', near: [49.1060, -121.4440], radiusKm: 4 },
  { id: 'cheam-peak', name: 'Cheam Peak', region: 'Chilliwack', dest: 'Cheam Peak', near: [49.1800, -121.6870], radiusKm: 6, note: 'Needs a high-clearance vehicle to reach the trailhead.' },
];
