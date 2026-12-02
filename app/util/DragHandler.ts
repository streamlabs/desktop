import { ISettingsValues, SettingsService } from 'services/settings';
import { Inject } from 'services/core/injector';
import { SceneItem } from 'services/scenes';
import { VideoSettingsService } from 'services/settings-v2';
import { WindowsService } from 'services/windows';
import { DualOutputService } from 'services/dual-output';
import { SelectionService } from 'services/selection';
import { EditorCommandsService } from 'services/editor-commands';
import type { IMouseEvent } from 'services/editor';
import { byOS, OS } from './operating-systems';
import { snapMoveAxis } from './editor-snapping';
import { readEditorGeometry } from './editor-geometry';

interface IDragHandlerOptions {
  displaySize: IVec2;
  displayOffset: IVec2;
  setGuides(x?: number, y?: number): void;
}

export class DragHandler {
  @Inject() private settingsService: SettingsService;
  @Inject() private videoSettingsService: VideoSettingsService;
  @Inject() private windowsService: WindowsService;
  @Inject() private selectionService: SelectionService;
  @Inject() private editorCommandsService: EditorCommandsService;
  @Inject() private dualOutputService: DualOutputService;

  private readonly origin: IVec2;
  private readonly anchor: IRectangle;
  private readonly selectionBounds: IRectangle;
  private readonly targets: IRectangle[];
  private readonly settings: ISettingsValues['General'];
  private readonly scale: IVec2;
  private readonly canvas: IVec2;

  constructor(
    private startEvent: IMouseEvent,
    private options: IDragHandlerOptions,
    private draggedSource: SceneItem,
  ) {
    this.settings = this.settingsService.views.values.General;
    const display = startEvent.display;
    const { baseWidth, baseHeight } = this.videoSettingsService.baseResolutions[display];
    this.canvas = { x: baseWidth, y: baseHeight };
    const factor = byOS({ [OS.Windows]: this.windowsService.state.main.scaleFactor, [OS.Mac]: 1 });
    this.scale = {
      x: (factor * baseWidth) / options.displaySize.x,
      y: (factor * baseHeight) / options.displaySize.y,
    };
    this.origin = { ...draggedSource.transform.position };
    const geometry = readEditorGeometry(this.selectionService.views.globalSelection, display);
    this.anchor = geometry.selected.get(draggedSource.id);
    this.selectionBounds = geometry.bounds;
    this.targets = geometry.targets;
  }

  get valid() {
    return !!this.anchor && Number.isFinite(this.scale.x) && Number.isFinite(this.scale.y);
  }

  move(event: IMouseEvent) {
    if (event.display !== this.startEvent.display) {
      this.options.setGuides();
      return false;
    }
    const dx = (event.pageX - this.startEvent.pageX) * this.scale.x;
    const dy = (event.pageY - this.startEvent.pageY) * this.scale.y;
    const { x, y, width, height } = this.selectionBounds;
    const { displayOffset } = this.options;
    if (
      this.dualOutputService.views.dualOutputMode &&
      (this.anchor.x + dx + this.anchor.width <= -displayOffset.x ||
        this.anchor.y + dy + this.anchor.height <= -displayOffset.y ||
        this.anchor.x + dx >= this.canvas.x + displayOffset.x ||
        this.anchor.y + dy >= this.canvas.y + displayOffset.y)
    ) {
      this.options.setGuides();
      return true;
    }

    const tolerance =
      this.settings.SnappingEnabled && !event.ctrlKey ? this.settings.SnapDistance : 0;
    const snapX = snapMoveAxis(
      x + dx,
      width,
      this.canvas.x,
      tolerance * this.scale.x,
      this.targets,
      'x',
      this.settings,
    );
    const snapY = snapMoveAxis(
      y + dy,
      height,
      this.canvas.y,
      tolerance * this.scale.y,
      this.targets,
      'y',
      this.settings,
    );
    this.editorCommandsService.executeCommand(
      'MoveItemsCommand',
      this.selectionService.views.globalSelection,
      {
        x: this.origin.x + dx + (snapX?.offset ?? 0) - this.draggedSource.transform.position.x,
        y: this.origin.y + dy + (snapY?.offset ?? 0) - this.draggedSource.transform.position.y,
      },
      event.display,
    );
    this.options.setGuides(snapX?.guide, snapY?.guide);
    return false;
  }
}
