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
    <canvas ref={canvas} role="img" aria-label={locationLabel} />
    <button type="button" className="secondary map-toggle" aria-pressed={streetMap} onClick={() => setStreetMap(value => !value)}>
      {streetMap ? "Hide street map" : "Show street map"}
    </button>
    <div className="live-map-footer">
      <small>{status}. {locationLabel}</small>
      {streetMap ? <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">© OpenStreetMap contributors</a> :
        <small>Turning on the street map shares the approximate map area and your IP address with OpenStreetMap.</small>}
    </div>
  </div>;
}
