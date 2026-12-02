import { StatefulService } from 'services';
import clamp from 'lodash/clamp';
import { DragHandler } from 'util/DragHandler';
import { snapResizeAxis, touchesCanvasGuide } from 'util/editor-snapping';
import { readEditorGeometry } from 'util/editor-geometry';
import { SettingsService } from 'services/settings';
import * as obs from '../../obs-api';
import { Inject } from 'services/core/injector';
import { Scene, SceneItem, ScenesService, TSceneNode } from 'services/scenes';
import { EditMenu } from 'util/menus/EditMenu';
import { AnchorPoint, AnchorPositions, ScalableRectangle } from 'util/ScalableRectangle';
import { WindowsService } from 'services/windows';
import { SelectionService, Selection } from 'services/selection';
import { CustomizationService } from 'services/customization';

import { EditorCommandsService } from 'services/editor-commands';
import { mutation } from './core';
import { byOS, OS } from 'util/operating-systems';
import { TcpServerService } from './api/tcp-server';
import { Subject } from 'rxjs';
import { TDisplayType, VideoSettingsService } from './settings-v2';

/**
 * Examine scene items props
 * Examine second set of scene items for dual output
 */
interface IResizeRegion {
  name: string;
  x: number;
  y: number;
  width: number;
  height: number;
  cursor: string;
  item: SceneItem;
}

interface IResizeOptions {
  lockRatio: boolean; // preserve the aspect ratio (default: true)
  lockX: boolean; // prevent changes to the X scale (default: false)
  lockY: boolean; // lockY: prevent changes to the Y scale (default: false)
  anchor: AnchorPoint; // anchor: an AnchorPoint enum to resize around
}

interface IEditorServiceState {
  cursor: string;
  changingPositionInProgress: boolean;
}

export interface IMouseEvent {
  offsetX: number;
  offsetY: number;
  pageX: number;
  pageY: number;
  altKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
  metaKey: boolean;
  button: number;
  buttons: number;
  display: TDisplayType;
}

// RPC discovers service methods by their string keys. Guide writes belong to the active gesture.
const setSnapGuides = Symbol('setSnapGuides');

export class EditorService extends StatefulService<IEditorServiceState> {
  @Inject() private scenesService: ScenesService;
  @Inject() private settingsService: SettingsService;
  @Inject() private windowsService: WindowsService;
  @Inject() private selectionService: SelectionService;
  @Inject() private customizationService: CustomizationService;
  @Inject() private editorCommandsService: EditorCommandsService;
  @Inject() private tcpServerService: TcpServerService;
  @Inject() private videoSettingsService: VideoSettingsService;

  /**
   * emit this event when drag or resize have been finished
   */
  positionUpdateFinished = new Subject<void>();

  static initialState: IEditorServiceState = {
    cursor: 'default',
    changingPositionInProgress: false,
  };

  /**
   * Store data for both displays because the difference in dimensions
   * effects calculations.
   */
  renderedWidths = {
    horizontal: 0,
    vertical: 0,
  };
  renderedHeights = {
    horizontal: 0,
    vertical: 0,
  };
  renderedOffsetXs = {
    horizontal: 0,
    vertical: 0,
  };
  renderedOffsetYs = {
    horizontal: 0,
    vertical: 0,
  };

  /**
   * Store data for both displays for transform calculations
   */
  dragHandler: DragHandler;
  resizeRegion: IResizeRegion;
  currentX: number;
  currentY: number;
  isCropping: boolean;
  canDrag = true;

  messageActive = false;

  private editorDisplays: Partial<Record<TDisplayType, string>> = {};
  private gestureDisplay?: TDisplayType;
  private measureResize = false;
  private lastGuides: { x?: number; y?: number } = {};

  registerEditorDisplay(display: TDisplayType, name: string, attached: boolean) {
    if (!attached && this.editorDisplays[display] !== name) return;
    if (this.gestureDisplay === display) this.cancelGesture();
    if (attached) this.editorDisplays[display] = name;
    else delete this.editorDisplays[display];
  }

  private [setSnapGuides](display: TDisplayType, x?: number, y?: number) {
    if (x === this.lastGuides.x && y === this.lastGuides.y) return;
    const name = this.editorDisplays[display];
    if (name) obs.NodeObs.OBS_content_setSnapGuides?.(name, x ?? null, y ?? null);
    this.lastGuides = { x, y };
  }

  cancelGesture() {
    this.canDrag = true;
    if (!this.gestureDisplay) return;
    this[setSnapGuides](this.gestureDisplay);
    this.gestureDisplay = undefined;
    this.dragHandler = null;
    this.resizeRegion = null;
    this.isCropping = false;
    this.SET_CHANGING_POSITION_IN_PROGRESS(false);
    this.positionUpdateFinished.next();
    this.tcpServerService.startRequestsHandling();
  }

  handleOutputResize(region: IRectangle, display: TDisplayType) {
    this.renderedWidths[display] = region.width;
    this.renderedHeights[display] = region.height;
    this.renderedOffsetXs[display] = region.x;
    this.renderedOffsetYs[display] = region.y;
  }

  /*****************
   * Mouse Handling *
   *****************/

  handleMouseDown(event: IMouseEvent) {
    if (this.activeSources.length > 0) {
      const overResize = this.isOverResize(event);

      if (overResize) {
        this.startResizing(event, overResize);
        return;
      }
    }

    // prevent dragging if the clicking is past the source
    if (!this.getOverSources(event).length) this.canDrag = false;

    this.updateCursor(event);
  }

  handleMouseDblClick(event: IMouseEvent) {
    const overSources = this.getOverSources(event);

    if (!overSources.length) return;

    const parent = overSources[0].getParent();

    if (
      this.customizationService.state.folderSelection &&
      (!parent || (parent && parent.isSelected()))
    ) {
      this.selectionService.views.globalSelection.select(overSources[0].id);
    } else if (parent) {
      this.selectionService.views.globalSelection.select(parent.id);
    }
  }

  startDragging(event: IMouseEvent, source: SceneItem) {
    // Folder selection can end with an empty folder. Anchor the drag to the
    // hovered item, and only start while it remains selected on this display.
    const draggedSource = this.selectionService.views.globalSelection
      .getVisualItems(event.display)
      .find(item => item.id === source?.id);
    if (!draggedSource) return;

    const dragHandler = new DragHandler(
      event,
      {
        setGuides: (x, y) => this[setSnapGuides](event.display, x, y),
        displaySize: {
          x: this.renderedWidths[event.display],
          y: this.renderedHeights[event.display],
        },
        displayOffset: {
          x: this.renderedOffsetXs[event.display],
          y: this.renderedOffsetYs[event.display],
        },
      },
      draggedSource,
    );

    if (!dragHandler.valid) return;
    this.gestureDisplay = event.display;
    this.dragHandler = dragHandler;
    this.SET_CHANGING_POSITION_IN_PROGRESS(true);
    this.tcpServerService.stopRequestsHandling(false);
  }

  startResizing(event: IMouseEvent, region: IResizeRegion) {
    const selection = this.selectionService.views.globalSelection;
    this.measureResize = false;
    if (!event.altKey && this.settingsService.views.values.General.SnappingEnabled) {
      const geometry = readEditorGeometry(selection, event.display);
      this.measureResize = selection.getItems(event.display).some(item => {
        const box = geometry.selected.get(item.id);
        if (!box) return false;
        const expected = item.getBoundingRect();
        return (
          item.transform.rotation % 90 !== 0 ||
          Math.abs(box.width - expected.width) > 0.01 ||
          Math.abs(box.height - expected.height) > 0.01 ||
          Math.abs(box.x - expected.x) > 0.01 ||
          Math.abs(box.y - expected.y) > 0.01
        );
      });
    }
    this.gestureDisplay = event.display;
    this.resizeRegion = region;
    this.currentX = event.pageX;
    this.currentY = event.pageY;

    if (event.altKey) this.isCropping = true;
    this.SET_CHANGING_POSITION_IN_PROGRESS(true);
    this.tcpServerService.stopRequestsHandling(false);
  }

  handleMouseUp(event: IMouseEvent) {
    this.canDrag = true;

    // If neither a drag or resize was initiated, it must have been
    // an attempted selection or right click.
    if (!this.dragHandler && !this.resizeRegion) {
      const overSources = this.getOverSources(event);

      // Find out if we are over any currently selected sources
      const overSelected = this.selectionService.views.globalSelection
        .getItems()
        .find(item => overSources.some(source => source.id === item.id));

      if (event.button === 0) {
        if (overSources.length) {
          let overNode: TSceneNode = overSources[0];
          if (this.customizationService.state.folderSelection) {
            overNode = overSources[0].hasParent() ? overSources[0].getParent() : overSources[0];
          }

          // Ctrl/Cmd adds or removes from a multiselection
          if (byOS({ [OS.Windows]: event.ctrlKey, [OS.Mac]: event.metaKey })) {
            if (overNode.isSelected()) {
              overNode.deselect();
            } else {
              overNode.addToSelection();
            }
          } else {
            if (overSelected && overSources.length > 1) {
              const currentIndex = overSources.findIndex(source => source.id === overSelected.id);

              overSources[(currentIndex + 1) % overSources.length].select();
            } else {
              overNode.select();
            }
          }
        } else {
          // Click was not over any sources so empty the selection
          this.selectionService.views.globalSelection.reset();
        }
      } else if (event.button === 2) {
        let menu: EditMenu;

        if (overSelected) {
          menu = new EditMenu({
            selectedSceneId: this.scene.id,
            showSceneItemMenu: true,
            selectedSourceId: overSelected.sourceId,
            display: event.display,
          });
        } else if (overSources.length) {
          this.selectionService.views.globalSelection.select(overSources[0].sceneItemId);
          menu = new EditMenu({
            selectedSceneId: this.scene.id,
            showSceneItemMenu: true,
            selectedSourceId: overSources[0].sourceId,
            display: event.display,
          });
        } else {
          menu = new EditMenu({ selectedSceneId: this.scene.id, display: event.display });
        }

        menu.popup({ window: this.windowsService.windows.main, x: event.pageX, y: event.pageY });
      }
    }

    this.cancelGesture();
    this.updateCursor(event);
  }

  handleMouseEnter(event: IMouseEvent) {
    if (event.buttons !== 1) {
      this.cancelGesture();
    }
  }

  handleMouseMove(event: IMouseEvent) {
    // We don't need to adjust mac coordinates for scale factor
    const factor = byOS({ [OS.Windows]: this.windowsService.state.main.scaleFactor, [OS.Mac]: 1 });
    const mousePosX = event.offsetX * factor - this.renderedOffsetXs[event.display];
    const mousePosY = event.offsetY * factor - this.renderedOffsetYs[event.display];

    const converted = this.convertScalarToBaseSpace(mousePosX, mousePosY, event.display);

    if (this.gestureDisplay && !event.buttons) this.cancelGesture();
    if (this.resizeRegion) {
      if (event.display !== this.gestureDisplay) {
        this[setSnapGuides](this.gestureDisplay);
        return;
      }
      const name = this.resizeRegion.name;

      // We choose an anchor point opposite the resize region
      const optionsMap = {
        nw: { anchor: AnchorPoint.SouthEast },
        sw: { anchor: AnchorPoint.NorthEast },
        ne: { anchor: AnchorPoint.SouthWest },
        se: { anchor: AnchorPoint.NorthWest },
        n: { anchor: AnchorPoint.South, lockX: true },
        s: { anchor: AnchorPoint.North, lockX: true },
        e: { anchor: AnchorPoint.West, lockY: true },
        w: { anchor: AnchorPoint.East, lockY: true },
      };

      const options = {
        // TODO: index
        // @ts-ignore
        ...optionsMap[name],
        lockRatio: !event.shiftKey,
      };

      if (this.isCropping) {
        this.crop(converted.x, converted.y, options, event.display);
      } else {
        this.resize(converted.x, converted.y, options, event.display, event.ctrlKey);
      }
    } else if (this.dragHandler) {
      // returns true if the drag handler is stopped to show error message
      return this.dragHandler.move(event);
    } else if (event.buttons === 1) {
      // We might need to start dragging
      const sourcesInPriorityOrder = this.activeSources
        .concat(this.sceneItems)
        .filter(item => item);

      const overSource = sourcesInPriorityOrder.find(source => {
        return this.isOverSource(event, source);
      });

      if (overSource && this.canDrag) {
        const overNode =
          !overSource.isSelected() && overSource.hasParent() ? overSource.getParent() : overSource;

        // Make this source active
        if (event.ctrlKey || overNode.isSelected()) {
          overNode.addToSelection();
        } else {
          overNode.select();
        }

        // Start dragging it
        this.startDragging(event, overSource);
      }
    }

    this.updateCursor(event);
  }

  crop(x: number, y: number, options: IResizeOptions, display: TDisplayType) {
    const source = this.resizeRegion.item;
    const rect = new ScalableRectangle(source.rectangle);

    rect.normalized(() => {
      rect.withAnchor(options.anchor, () => {
        // There's probably a more generic way to do this math
        switch (options.anchor) {
          case AnchorPoint.East: {
            const croppableWidth = rect.width - rect.crop.right - 2;
            const distance = croppableWidth * rect.scaleX - (rect.x - x);

            rect.crop.left = Math.round(clamp(distance / rect.scaleX, 0, croppableWidth));
            break;
          }

          case AnchorPoint.West: {
            const croppableWidth = rect.width - rect.crop.left - 2;
            const distance = croppableWidth * rect.scaleX + (rect.x - x);

            rect.crop.right = Math.round(clamp(distance / rect.scaleX, 0, croppableWidth));
            break;
          }

          case AnchorPoint.South: {
            const croppableHeight = rect.height - rect.crop.bottom - 2;
            const distance = croppableHeight * rect.scaleY - (rect.y - y);

            rect.crop.top = Math.round(clamp(distance / rect.scaleY, 0, croppableHeight));
            break;
          }

          case AnchorPoint.North: {
            const croppableHeight = rect.height - rect.crop.top - 2;
            const distance = croppableHeight * rect.scaleY + (rect.y - y);
            rect.crop.bottom = Math.round(clamp(distance / rect.scaleY, 0, croppableHeight));
            break;
          }
        }
      });
    });

    this.editorCommandsService.executeCommand(
      'CropItemsCommand',
      new Selection(this.scene.id, source.sceneItemId),
      rect.crop,
      { x: rect.x, y: rect.y },
      display,
    );
  }

  resize(
    // x & y are mouse positions in video space
    x: number,
    y: number,
    options: IResizeOptions,
    display: TDisplayType,
    bypassSnapping = false,
  ) {
    const selection = this.selectionService.views.globalSelection;
    let rect = selection.getBoundingRect(display);
    if (!rect || !rect.width || !rect.height) {
      this[setSnapGuides](display);
      return;
    }
    const origin = AnchorPositions[options.anchor];
    let anchorPosition = rect.getOffsetFromOrigin(origin);
    const moveX = origin.x !== 0.5 && !options.lockX;
    const moveY = origin.y !== 0.5 && !options.lockY;
    let scaleXDelta = moveX ? Math.abs(x - anchorPosition.x) / rect.width : 1;
    let scaleYDelta = moveY ? Math.abs(y - anchorPosition.y) / rect.height : 1;
    if (options.lockRatio) {
      const scale =
        moveX && moveY ? Math.max(scaleXDelta, scaleYDelta) : moveX ? scaleXDelta : scaleYDelta;
      scaleXDelta = scaleYDelta = scale;
    }

    const settings = this.settingsService.views.values.General;
    const snapping =
      settings.SnappingEnabled &&
      !bypassSnapping &&
      (settings.ScreenSnapping || settings.CenterSnapping);
    // Free stretching a rotated rectangle changes both world-space extents. Measure
    // the rendered result before applying a small correction around the opposite handle.
    const measure = this.measureResize && snapping;
    if (measure) {
      this.editorCommandsService.executeCommand(
        'ResizeItemsCommand',
        selection,
        { x: scaleXDelta, y: scaleYDelta },
        origin,
        display,
      );
      rect = readEditorGeometry(selection, display).bounds;
      if (!rect) {
        this[setSnapGuides](display);
        return;
      }
      anchorPosition = rect.getOffsetFromOrigin(origin);
      scaleXDelta = scaleYDelta = 1;
    }
    let guideX: number | undefined;
    let guideY: number | undefined;
    if (snapping) {
      const factor = byOS({
        [OS.Windows]: this.windowsService.state.main.scaleFactor,
        [OS.Mac]: 1,
      });
      const { baseWidth, baseHeight } = this.baseResolutions[display];
      const distance = settings.SnapDistance * factor;
      const sx = snapResizeAxis(
        anchorPosition.x,
        origin.x,
        rect.width,
        scaleXDelta,
        baseWidth,
        (distance * baseWidth) / this.renderedWidths[display],
        settings,
      );
      const sy = snapResizeAxis(
        anchorPosition.y,
        origin.y,
        rect.height,
        scaleYDelta,
        baseHeight,
        (distance * baseHeight) / this.renderedHeights[display],
        settings,
      );
      if ((options.lockRatio || measure) && (sx || sy)) {
        const closest =
          sx && sy
            ? Math.abs(sx.scale - scaleXDelta) <= Math.abs(sy.scale - scaleYDelta)
              ? sx
              : sy
            : sx || sy;
        scaleXDelta = scaleYDelta = closest.scale;
      } else {
        scaleXDelta = sx?.scale ?? scaleXDelta;
        scaleYDelta = sy?.scale ?? scaleYDelta;
      }
      if (sx && Math.abs(sx.scale - scaleXDelta) * rect.width < 0.01) guideX = sx.guide;
      if (sy && Math.abs(sy.scale - scaleYDelta) * rect.height < 0.01) guideY = sy.guide;
    }
    if (!measure || scaleXDelta !== 1 || scaleYDelta !== 1) {
      this.editorCommandsService.executeCommand(
        'ResizeItemsCommand',
        selection,
        { x: scaleXDelta, y: scaleYDelta },
        origin,
        display,
        measure ? anchorPosition : undefined,
      );
    }
    if (measure && (guideX !== undefined || guideY !== undefined)) {
      const actual = readEditorGeometry(selection, display).bounds;
      const { baseWidth, baseHeight } = this.baseResolutions[display];
      if (!actual || !touchesCanvasGuide(actual.x, actual.width, baseWidth, guideX))
        guideX = undefined;
      if (!actual || !touchesCanvasGuide(actual.y, actual.height, baseHeight, guideY))
        guideY = undefined;
    }
    this[setSnapGuides](display, guideX, guideY);
  }

  updateCursor(event: IMouseEvent) {
    if (this.dragHandler) {
      this.setCursor('-webkit-grabbing');
    } else if (this.resizeRegion) {
      this.setCursor(this.resizeRegion.cursor);
    } else {
      const overResize = this.isOverResize(event);

      if (overResize) {
        this.setCursor(overResize.cursor);
      } else {
        const overSource = this.getOverSources(event)[0];

        if (overSource) {
          this.setCursor('-webkit-grab');
        } else {
          this.setCursor('default');
        }
      }
    }
  }

  /**
   * Prevents running unnecessary mutations that get synced to every
   * window by only running a mutation if it would change the cursor.
   * @param cursor The cursor value to set
   */
  private setCursor(cursor: string) {
    if (this.state.cursor !== cursor) this.SET_CURSOR(cursor);
  }

  /**
   * Determine if the mouse is over the resize box
   * @remark
   * Takes the given mouse event, and determines if it is
   * over the given box in base resolution space.
   *
   * @param event - The mouse event
   * @param x - The x coordinate of the box
   * @param y - The y coordinate of the box
   * @param width - The width of the box
   * @param height - The height of the box
   * @param borderWidth - Optional, an invisible width of the border, primarily used for the vertical display
   * @returns - Boolean of whether or not it's over the box
   */

  isOverBox(
    event: IMouseEvent,
    x: number,
    y: number,
    width: number,
    height: number,
    borderWidth: number = 0,
  ): boolean {
    // We don't need to adjust mac coordinates for scale factor
    const factor = byOS({ [OS.Windows]: this.windowsService.state.main.scaleFactor, [OS.Mac]: 1 });

    const mouse = this.convertVectorToBaseSpace(
      event.offsetX * factor,
      event.offsetY * factor,
      event.display,
    );

    const box = { x, y, width, height };

    if (borderWidth > 0) {
      if (mouse.x < box.x - borderWidth && mouse.x < box.x) {
        return false;
      }

      if (mouse.y < box.y - borderWidth && mouse.y < box.y) {
        return false;
      }

      if (mouse.x > box.x + box.width + borderWidth && mouse.x > box.x + box.width) {
        return false;
      }

      if (mouse.y > box.y + box.height + borderWidth && mouse.y > box.y + box.height) {
        return false;
      }
    } else {
      if (mouse.x < box.x) {
        return false;
      }

      if (mouse.y < box.y) {
        return false;
      }

      if (mouse.x > box.x + box.width) {
        return false;
      }

      if (mouse.y > box.y + box.height) {
        return false;
      }
    }

    return true;
  }

  /**
   * Determines if the given mouse event is over the given source
   *
   * @remarks
   * Obs connects all of the scene items to each display, but only renders those
   * assigned to the display's context. This checks the scene item's display because
   * dual output scenes will have scene items assigned to the other context and the
   * mouse can access these scene items even though they are not rendered.
   *
   * @param event - The mouse event
   * @param source - The scene item
   * @returns Boolean representing if the mouse is over the source
   */
  isOverSource(event: IMouseEvent, source: SceneItem) {
    if (event.display !== source.display || !source.visible) {
      return false;
    }

    const rect = new ScalableRectangle(source.rectangle);
    rect.normalize();

    return this.isOverBox(event, rect.x, rect.y, rect.scaledWidth, rect.scaledHeight);
  }

  /**
   * returns the sources under the cursor
   */
  private getOverSources(event: IMouseEvent): SceneItem[] {
    return this.sceneItems.filter(source => {
      return this.isOverSource(event, source);
    });
  }

  /**
   * Determines if the given mouse event is over any of the active source's resize regions.
   *
   * @remarks
   * Obs connects all of the scene items to each display, but only renders those
   * assigned to the display's context. This checks the region's display because
   * dual output scenes will have scene items assigned to the other context and the
   * mouse can access these scene items even though they are not rendered. Additionally,
   * this expands the resize region's box for the vertical display because the scaling
   * can make it difficult to select.
   *
   * @param event - The mouse event
   * @returns Boolean representing if the mouse is over the resize box
   */
  isOverResize(event: IMouseEvent) {
    if (this.activeSources.length > 0) {
      return this.resizeRegions.find(region => {
        // obs connects all of the scene items to each display, but only renders those assigned to the display's context
        // prevent these other scene items from being selectable when they are the opposite context
        if (event.display !== region.item.display) {
          return false;
        }

        const borderWidth = event.display === 'vertical' ? 20 : 0;
        return this.isOverBox(event, region.x, region.y, region.width, region.height, borderWidth);
      });
    }

    return;
  }

  // Size (width & height) is a scalar value, and
  // only needs to be scaled when converting between
  // spaces.
  convertScalarToBaseSpace(x: number, y: number, display: TDisplayType = 'horizontal') {
    return {
      x: (x * this.baseResolutions[display].baseWidth) / this.renderedWidths[display],
      y: (y * this.baseResolutions[display].baseHeight) / this.renderedHeights[display],
    };
  }

  // Position is a vector value. When converting between
  // spaces, we have to add positional offsets.
  convertVectorToBaseSpace(x: number, y: number, display?: TDisplayType) {
    const movedX = x - this.renderedOffsetXs[display];
    const movedY = y - this.renderedOffsetYs[display];

    return this.convertScalarToBaseSpace(movedX, movedY, display);
  }

  // calculates the scale of sources for the vertical display
  // so elements retain the same proportions as the horizontal display
  calculateVerticalScale(itemSize: IVec2) {
    const x =
      Math.max(this.renderedWidths.horizontal, itemSize.x) /
      Math.min(this.renderedWidths.horizontal, itemSize.x);
    const y =
      Math.max(this.renderedHeights.vertical, itemSize.y) /
      Math.min(this.renderedHeights.vertical, itemSize.y);
    return {
      x,
      y,
    };
  }

  // getters

  get activeSources(): SceneItem[] {
    return this.selectionService.views.globalSelection.getItems().filter(item => {
      return item.isVisualSource;
    });
  }

  get sceneItems(): SceneItem[] {
    const scene = this.scenesService.views.activeScene;
    if (scene) {
      return scene.getItems().filter(source => {
        return source.isVisualSource && source.visible;
      });
    }

    return [];
  }

  get scene(): Scene {
    return this.scenesService.views.activeScene;
  }

  get baseResolutions() {
    return this.videoSettingsService.baseResolutions;
  }
  // Using a computed property since it is cached
  get resizeRegions(): IResizeRegion[] {
    let regions: IResizeRegion[] = [];

    this.selectionService.views.globalSelection.getItems().forEach(item => {
      regions = regions.concat(this.generateResizeRegionsForItem(item));
    });

    return regions;
  }

  generateResizeRegionsForItem(item: SceneItem): IResizeRegion[] {
    const renderedRegionRadius = 5;
    // We don't need to adjust mac coordinates for scale factor
    const factor = byOS({ [OS.Windows]: this.windowsService.state.main.scaleFactor, [OS.Mac]: 1 });

    const radiusLowerBound = Math.min(
      this.baseResolutions[item.display ?? 'horizontal'].baseWidth,
      this.baseResolutions[item.display ?? 'horizontal'].baseHeight,
    );
    const radiusUpperBound = Math.max(
      this.baseResolutions[item.display ?? 'horizontal'].baseWidth,
      this.baseResolutions[item.display ?? 'horizontal'].baseHeight,
    );

    const regionRadius = (renderedRegionRadius * factor * radiusUpperBound) / radiusLowerBound;
    const width = regionRadius * 2;
    const height = regionRadius * 2;

    const rect = new ScalableRectangle(item.rectangle);
    rect.normalize();

    return [
      {
        item,
        width,
        height,
        name: 'nw',
        x: rect.x - regionRadius,
        y: rect.y - regionRadius,
        cursor: 'nwse-resize',
      },
      {
        item,
        width,
        height,
        name: 'n',
        x: rect.x + rect.scaledWidth / 2 - regionRadius,
        y: rect.y - regionRadius,
        cursor: 'ns-resize',
      },
      {
        item,
        width,
        height,
        name: 'ne',
        x: rect.x + rect.scaledWidth - regionRadius,
        y: rect.y - regionRadius,
        cursor: 'nesw-resize',
      },
      {
        item,
        width,
        height,
        name: 'e',
        x: rect.x + rect.scaledWidth - regionRadius,
        y: rect.y + rect.scaledHeight / 2 - regionRadius,
        cursor: 'ew-resize',
      },
      {
        item,
        width,
        height,
        name: 'se',
        x: rect.x + rect.scaledWidth - regionRadius,
        y: rect.y + rect.scaledHeight - regionRadius,
        cursor: 'nwse-resize',
      },
      {
        item,
        width,
        height,
        name: 's',
        x: rect.x + rect.scaledWidth / 2 - regionRadius,
        y: rect.y + rect.scaledHeight - regionRadius,
        cursor: 'ns-resize',
      },
      {
        item,
        width,
        height,
        name: 'sw',
        x: rect.x - regionRadius,
        y: rect.y + rect.scaledHeight - regionRadius,
        cursor: 'nesw-resize',
      },
      {
        item,
        width,
        height,
        name: 'w',
        x: rect.x - regionRadius,
        y: rect.y + rect.scaledHeight / 2 - regionRadius,
        cursor: 'ew-resize',
      },
    ];
  }

  @mutation()
  SET_CURSOR(cursor: string) {
    this.state.cursor = cursor;
  }

  @mutation()
  SET_CHANGING_POSITION_IN_PROGRESS(enabled: boolean) {
    this.state.changingPositionInProgress = enabled;
  }
}
