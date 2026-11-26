/** Screen-space clustering keeps close pins usable without shifting individual coordinates. */
export type MapMarkerPoint = { id: string; x: number; y: number };
export type MapMarkerCluster = { key: string; ids: string[]; x: number; y: number };

/** Group markers that are less than `threshold` CSS pixels apart at the current zoom. */
export function clusterMapMarkers(points: readonly MapMarkerPoint[], threshold = 54): MapMarkerCluster[] {
  if (!Number.isFinite(threshold) || threshold <= 0) throw new Error('Некоректний розмір групування маркерів');
  const parent = points.map((_, i) => i);
  const root = (index: number): number => {
    while (parent[index] !== index) {
      parent[index] = parent[parent[index]];
      index = parent[index];
    }
    return index;
  };
  const join = (a: number, b: number) => {
    const ra = root(a);
    const rb = root(b);
    if (ra !== rb) parent[rb] = ra;
  };
  for (let i = 0; i < points.length; i++) {
    for (let j = i + 1; j < points.length; j++) {
      if (Math.hypot(points[i].x - points[j].x, points[i].y - points[j].y) < threshold) join(i, j);
    }
  }
  const groups = new Map<number, MapMarkerPoint[]>();
  points.forEach((point, i) => {
    const key = root(i);
    const group = groups.get(key) || [];
    group.push(point);
    groups.set(key, group);
  });
  return [...groups.values()].map(group => {
    const ids = group.map(point => point.id).sort();
    return {
      key: ids.join('|'),
      ids,
      x: group.reduce((sum, point) => sum + point.x, 0) / group.length,
      y: group.reduce((sum, point) => sum + point.y, 0) / group.length,
    };
  });
}

export type PopupPlacement = { left: number; top: number; below: boolean; width: number };
/** Keep popovers within the visible map rather than clipping them at its edges. */
export function placeMapPopup(x: number, y: number, viewportWidth: number, viewportHeight: number): PopupPlacement {
  const width = Math.min(300, Math.max(220, viewportWidth - 24));
  const popupHeight = 220;
  const left = Math.max(12 + width / 2, Math.min(viewportWidth - 12 - width / 2, x));
  const below = y - popupHeight - 68 < 8 && y + popupHeight + 20 < viewportHeight;
  return {
    left,
    top: below ? y + 22 : Math.max(8, y - 64 - popupHeight),
    below,
    width,
  };
}
