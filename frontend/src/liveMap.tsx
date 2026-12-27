import { useEffect, useRef, useState } from "react";
import { drawRoute, type MapOptions } from "../../public/route-map.js";

export function LiveMap({ options, locationLabel }: { options: MapOptions; locationLabel: string }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [streetMap, setStreetMap] = useState(false);
  const [status, setStatus] = useState("Geographic preview · street map off");
  useEffect(() => {
    const element = canvas.current;
    if (!element) return;
    const render = () => drawRoute(element, { ...options, streetMap, onMapStatus: setStatus });
    render();
    const observer = new ResizeObserver(render);
    observer.observe(element);
    return () => observer.disconnect();
  }, [options, streetMap]);
  return <div className="live-map">
    <div className="live-map-toolbar">
      <strong>Live delivery map</strong>
      <button type="button" className={streetMap ? "secondary" : "primary"} aria-pressed={streetMap} onClick={() => setStreetMap(value => !value)}>
        {streetMap ? "Hide street map" : "Show street map"}
      </button>
    </div>
    <canvas ref={canvas} role="img" aria-label={locationLabel} />
    <div className="live-map-footer">
      <small>{status}. {locationLabel}</small>
      {streetMap && <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">© OpenStreetMap contributors</a>}
    </div>
    {!streetMap && <small className="muted">Select Show street map for real streets and landmarks. OpenStreetMap receives the approximate map area and your IP; the coordinate preview stays available without it.</small>}
  </div>;
}
