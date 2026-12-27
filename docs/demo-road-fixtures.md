# Synthetic road replay

The public evaluation console includes five small, offline road fixtures for
Bengaluru: JP Nagar, Indiranagar, Hebbal, Yeshwanthpur and HSR Layout.
They contain **public map coordinates**, not customer, restaurant or rider
records. The two- and five-order scenarios select one corridor, preferring a different
zone from the previous run. The default six-order fleet chooses three distinct
corridors at least 6 km apart, maximizing the number of fresh zones relative to
the previous run. Each receives its own synthetic restaurant and one rider;
two deliveries use the first and last dropoff nodes in the corridor. This
reduces but does not guarantee avoidance of concurrent demo interference.
The actual dispatch worker assigns all orders. An unexpected cross-zone
assignment is surfaced as an error rather than driving through unrecorded roads.

## Source and licensing

The recorded road geometry in `public/demo-roads-data.js` was obtained from
[OSRM's FOSSGIS routing service](https://routing.openstreetmap.de/about.html)
on 27 December 2026 using the car routing profile (GeoJSON step geometry;
adjacent synthetic waypoints in both directions). Nodes are the snapped
waypoints returned by the service, and every directed leg starts and ends on
those nodes. Source map data © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright),
available under the [Open Database License 1.0](https://opendatacommons.org/licenses/odbl/1-0/).
The ODbL applies to this derived road dataset, independently of the
application code's license. Routing geometry was computed by [OSRM](https://project-osrm.org/).

The stored fixture contains ten nodes per zone (three starting positions,
one shared pickup and six dropoff positions), with directed connections
between adjacent nodes. For each backend stop, the demo follows the recorded
legs to that node, splitting the path by distance without dropping bends.
The public location endpoint acknowledges each sample before the marker
animates along that interval. Every order transition still uses the actual
authenticated API. A retry can resume from an acknowledged intermediate
position; an unknown location is rejected rather than inventing a road.

The city overview shows separate rider zones; choosing a rider focuses its local road route and reveals its pickup and dropoff pins. No routing service is called at runtime. Only visible map tiles are fetched
externally when enabled; disabling tiles or a tile outage does not remove the
recorded route. No live traffic, turn-by-turn navigation, real travel time,
or global shortest-road-path guarantee is implied. The backend route order
and ETA remain geographic estimates. This limited directed corridor is for
the synthetic demo; actual customer tracking continues to display reported
rider GPS without snapping or synthetic replay.

For production, integrate a contracted or self-hosted routing service
separately from the dispatch transaction and its availability guarantees.
