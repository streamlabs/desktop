import type { Selection } from 'services/selection';
import type { TDisplayType } from 'services/settings-v2';
import * as obs from '../../obs-api';
import { Rect } from './rect';

export function readEditorGeometry(selection: Selection, display: TDisplayType) {
  const scene = selection.getScene();
  const items = scene.getItems().filter(item => (item.display ?? 'horizontal') === display);
  const byId = new Map(items.map(item => [item.obsSceneItemId, item] as const));
  const selectedIds = new Set(selection.getIds());
  const selected = new Map<string, IRectangle>();
  const targets: IRectangle[] = [];
  let left = Infinity,
    top = Infinity,
    right = -Infinity,
    bottom = -Infinity;

  // Older OSN packages can still move items while the next native package is staged.
  const boxes: Array<IRectangle & { id: number; visible: boolean }> = obs.NodeObs
    .OBS_content_getSceneItemBounds
    ? obs.NodeObs.OBS_content_getSceneItemBounds(scene.id)
    : items
        .filter(item => item.video)
        .map(item => ({
          ...item.getBoundingRect(),
          id: item.obsSceneItemId,
          visible: item.visible,
        }));
  for (const box of boxes) {
    const item = byId.get(box.id);
    if (!item || box.width <= 0 || box.height <= 0) continue;
    if (selectedIds.has(item.id)) {
      selected.set(item.id, box);
      left = Math.min(left, box.x);
      top = Math.min(top, box.y);
      right = Math.max(right, box.x + box.width);
      bottom = Math.max(bottom, box.y + box.height);
    } else if (box.visible) {
      targets.push(box);
    }
  }
  const bounds = selected.size
    ? new Rect({ x: left, y: top, width: right - left, height: bottom - top })
    : null;
  return { selected, targets, bounds };
}
