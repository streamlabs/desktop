export interface ISnapSettings {
  ScreenSnapping: boolean;
  CenterSnapping: boolean;
  SourceSnapping: boolean;
}

export interface ISnapMatch {
  offset: number;
  guide: number;
}

function match(from: number, to: number, distance: number): ISnapMatch | undefined {
  if (Math.abs(to - from) < distance) return { offset: to - from, guide: to };
}

// Axes are independent. Sources retain OBS scene order and the first matching edge
// wins over the center of that source, even if a later source is closer.
export function snapMoveAxis(
  start: number,
  size: number,
  canvas: number,
  distance: number,
  targets: IRectangle[],
  axis: 'x' | 'y',
  settings: ISnapSettings,
): ISnapMatch | undefined {
  if (distance <= 0) return;
  const end = start + size;
  const center = start + size / 2;
  if (settings.CenterSnapping && Math.abs(canvas - size) > distance) {
    const found = match(center, canvas / 2, distance);
    if (found) return found;
  }
  if (settings.ScreenSnapping) {
    const found = match(start, 0, distance) || match(end, canvas, distance);
    if (found) return found;
  }
  if (!settings.SourceSnapping) return;
  for (const rect of targets) {
    const near = rect[axis];
    const length = axis === 'x' ? rect.width : rect.height;
    const far = near + length;
    const middle = near + length / 2;
    const before = center < middle;
    const separate = Math.abs(center - middle) > (size + length) / 2 - distance;
    let edge: ISnapMatch | undefined;
    if (separate) {
      edge = before ? match(end, near, distance) : match(start, far, distance);
    } else {
      const alignStart = size > length ? center > middle : before;
      edge = alignStart ? match(start, near, distance) : match(end, far, distance);
    }
    const found = edge || match(center, middle, distance);
    if (found) return found;
  }
}

export function touchesCanvasGuide(start: number, size: number, canvas: number, guide?: number) {
  if (guide === undefined) return false;
  const position = guide === 0 ? start : guide === canvas ? start + size : start + size / 2;
  return Math.abs(position - guide) < 0.5;
}

// The opposite handle stays fixed. A center snap therefore needs twice the
// edge movement of a snap to the same coordinate at the moving handle.
export function snapResizeAxis(
  anchor: number,
  origin: number,
  size: number,
  scale: number,
  canvas: number,
  distance: number,
  settings: ISnapSettings,
) {
  if (origin === 0.5 || size <= 0) return;
  const direction = origin === 0 ? 1 : -1;
  const edge = anchor + direction * size * scale;
  const candidates = [
    { fraction: 1, guide: origin === 0 ? canvas : 0, enabled: settings.ScreenSnapping },
    {
      fraction: 0.5,
      guide: canvas / 2,
      enabled: settings.CenterSnapping && Math.abs(canvas - size * scale) > distance,
    },
  ];
  for (const { fraction, guide, enabled } of candidates) {
    const from = anchor + (edge - anchor) * fraction;
    if (enabled && Math.abs(from - guide) < distance) {
      const corrected = (guide - anchor) / (direction * size * fraction);
      if (corrected > 0) return { scale: corrected, guide };
    }
  }
}
