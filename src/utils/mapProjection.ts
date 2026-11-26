/** Web Mercator у пікселях світу: використовується тайловою мапою OpenStreetMap. */
export const projectMap = (lat: number, lng: number, zoom: number): {x:number;y:number} => {
  const scale = 256 * 2 ** zoom;
  const safeLat = Math.max(-85, Math.min(85, lat));
  const rad = safeLat * Math.PI / 180;
  return {
    x: (lng + 180) / 360 * scale,
    y: (1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2 * scale,
  };
};

export const unprojectMap = (x: number, y: number, zoom: number): [number, number] => {
  const scale = 256 * 2 ** zoom;
  const longitude = ((x / scale) * 360 - 180 + 540) % 360 - 180;
  const latitude = Math.atan(Math.sinh(Math.PI * (1 - 2 * y / scale))) * 180 / Math.PI;
  return [Math.max(-85, Math.min(85, latitude)), longitude];
};

export const MIN_MAP_ZOOM = 3;
export const MAX_MAP_ZOOM = 18;
export type MapCenter = [number, number];

export const clampMapZoom = (value: number): number =>
  Math.min(MAX_MAP_ZOOM, Math.max(MIN_MAP_ZOOM, value));

/** Географічні координати точки під курсором / пальцем на мапі. */
export const mapPointToCoordinates = (
  center: MapCenter,
  zoom: number,
  offsetX: number,
  offsetY: number,
): MapCenter => {
  const p = projectMap(center[0], center[1], zoom);
  return unprojectMap(p.x + offsetX, p.y + offsetY, zoom);
};

/** Зміна масштабу з нерухомою географічною точкою під курсором. */
export const zoomMapAtPoint = (
  center: MapCenter,
  oldZoom: number,
  requestedZoom: number,
  offsetX: number,
  offsetY: number,
): { center: MapCenter; zoom: number } => {
  const zoom = clampMapZoom(requestedZoom);
  const old = projectMap(center[0], center[1], oldZoom);
  const ratio = 2 ** (zoom - oldZoom);
  const newCenter = unprojectMap(
    (old.x + offsetX) * ratio - offsetX,
    (old.y + offsetY) * ratio - offsetY,
    zoom,
  );
  return { center: newCenter, zoom };
};

/** Відстань між двома GPS-точками у кілометрах (формула гаверсинусів). */
export const geoDistanceKm = (a: MapCenter, b: MapCenter): number => {
  const radians = (degrees: number) => degrees * Math.PI / 180;
  const dLat = radians(b[0] - a[0]);
  const dLng = radians(b[1] - a[1]);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(radians(a[0])) * Math.cos(radians(b[0])) * Math.sin(dLng / 2) ** 2;
  return 6371.0088 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(Math.max(0, 1 - h)));
};
