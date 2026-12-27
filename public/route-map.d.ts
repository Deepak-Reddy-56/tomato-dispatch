export type GeoPoint = { latitude: number; longitude: number };
export type MapOptions = {
  origin?: GeoPoint | null;
  rider?: GeoPoint | null;
  riders?: { point: GeoPoint; label: string }[];
  orders?: { id: string; dropoff: GeoPoint; label?: string }[];
  stops?: GeoPoint[];
  roadPaths?: { points: GeoPoint[]; color: string }[];
  motionPaths?: Record<string, GeoPoint[]>;
  delivered?: Set<string>;
  streetMap?: boolean;
  sessionKey?: string;
  onMapStatus?: (status: string) => void;
};
export function project(point: GeoPoint, zoom: number): { x: number; y: number };
export function drawRoute(canvas: HTMLCanvasElement, options: MapOptions): void;
export function pathLength(points: GeoPoint[]): number;
export function pointAlongPath(points: GeoPoint[], fraction: number): GeoPoint;
