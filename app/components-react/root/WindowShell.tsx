import React, { CSSProperties, useEffect, useRef, useState } from 'react';
import cx from 'classnames';
import * as remote from '@electron/remote';
import { Services } from '../service-provider';
import { useVuex } from '../hooks';
import { useRealmObject } from '../hooks/realm';
import { components } from '../index';
import { StatefulService } from '../../services/core/stateful-service';
import { getComponents, IWindowOptions } from '../../services/windows';
import { TApplicationTheme } from '../../services/customization';
import Utils from '../../services/utils';
import antdThemes, { Theme } from '../../styles/antd/index';
import mainStyles from '../windows/Main.m.less';
import childStyles from './ChildWindow.m.less';
import oneOffStyles from './OneOffWindow.m.less';

/**
 * React port of the Vue window shell (`app.ts` root, `components/windows/Main.tsx`,
 * `ChildWindow.tsx`, `OneOffWindow.vue`) and of the `ReactComponent` wrapper that used to
 * host every React window inside Vue.
 */

/** Window components that were registered without `wrapperStyles` in ReactComponentList */
const NO_WRAPPER_STYLES = ['Blank', 'MultistreamChatInfo', 'Loader', 'TitleBar'];

/**
 * Port of the Vue `ReactComponent` wrapper: a `div.react` (with the component's wrapper styles)
 * that contains the React component
 */
function ReactWindowComponent(p: {
  name: string;
  componentProps?: Dictionary<unknown>;
  className?: string;
  style?: CSSProperties;
  id?: string;
  title?: string;
}) {
  const Component = (components as Dictionary<React.ComponentType<any>>)[p.name];
  const wrapperStyles: CSSProperties = NO_WRAPPER_STYLES.includes(p.name) ? {} : { height: '100%' };
  return (
    <div
      className={cx('react', p.className)}
      style={{ ...wrapperStyles, ...p.style }}
      id={p.id}
      title={p.title}
    >
      {Component && <Component {...p.componentProps} key={p.name} />}
    </div>
  );
}

/** The React component name registered for a window component name */
function reactName(componentName: string) {
  return (getComponents() as Dictionary<string>)[componentName] || componentName;
}

function useUiReady() {
  return useVuex(
    () => !!(StatefulService.store.state.bulkLoadFinished && StatefulService.store.state.i18nReady),
  );
}

/** Same behavior as the `windowSizeHandler` of the Vue windows */
function useStyleBlockersOnResize(windowId: string) {
  const timeout = useRef<number | null>(null);
  return () => {
    const { WindowsService } = Services;
    if (!WindowsService.state[windowId]?.hideStyleBlockers) {
      WindowsService.actions.updateStyleBlockers(windowId, true);
    }
    if (timeout.current !== null) clearTimeout(timeout.current);
    timeout.current = window.setTimeout(
      () => WindowsService.actions.updateStyleBlockers(windowId, false),
      200,
    );
  };
}

/**
 * Port of `components/windows/Main.tsx`
 */
function MainWindow() {
  const { CustomizationService } = Services;
  const theme = useRealmObject(CustomizationService.state).theme as TApplicationTheme;
  const uiReady = useUiReady();

  useEffect(() => {
    antdThemes[theme].use();
  }, []);

  return (
    <div
      style={{ height: '100%', WebkitAppRegion: !uiReady ? 'drag' : 'no-drag' } as CSSProperties}
    >
      {uiReady && <ReactWindowComponent name="Main" />}
      {!uiReady && (
        <div
          className={cx(mainStyles.mainLoading, theme, {
            [mainStyles.initialLoading]: !uiReady,
          })}
          data-name="main-loading"
        >
          <ReactWindowComponent name="Loader" componentProps={{ className: theme }} />
        </div>
      )}
    </div>
  );
}

const goLiveThemeMap: Record<string, Theme> = {
  'night-theme': 'golive-night-theme',
  'day-theme': 'golive-day-theme',
  'prime-dark': 'golive-prime-dark',
  'prime-light': 'golive-prime-light',
};

/**
 * Port of `components/windows/ChildWindow.tsx`: keeps a stack of window components,
 * supports `preservePrevWindow` / `isPreserved` and the Go Live antd theme swap
 */
function ChildWindow() {
  const { WindowsService, CustomizationService, AppService } = Services;
  const theme = useRealmObject(CustomizationService.state).theme as Theme;
  const appLoading = useVuex(() => AppService.state.loading);

  const [stack, setStack] = useState<IWindowOptions[]>([]);
  const stackRef = useRef<IWindowOptions[]>([]);
  const refreshingTimeout = useRef<number | undefined>(undefined);
  const isGoLiveActive = useRef(false);
  const activeGoLiveTheme = useRef<Theme | null>(null);
  const themeRef = useRef(theme);
  const windowSizeHandler = useStyleBlockersOnResize('child');
  const resizeHandlerRef = useRef(windowSizeHandler);

  function updateStack(newStack: IWindowOptions[]) {
    stackRef.current = newStack;
    setStack(newStack);
  }

  function setWindowTitle() {
    const current = stackRef.current[stackRef.current.length - 1];
    // A window opened without a title keeps the current one (production's call failed silently)
    if (current && typeof current.title === 'string') {
      remote.getCurrentWindow().setTitle(current.title);
    }
  }

  function addResizeListener() {
    window.addEventListener('resize', resizeHandlerRef.current);
  }

  function restoreAppTheme() {
    if (!isGoLiveActive.current || !activeGoLiveTheme.current) return;
    antdThemes[activeGoLiveTheme.current].unuse();
    antdThemes[themeRef.current as Theme].use();
    activeGoLiveTheme.current = null;
    isGoLiveActive.current = false;
  }

  function applyGoLiveThemeIfNeeded(componentName: string | undefined) {
    const isGoLive = componentName === 'GoLiveWindow' || componentName === 'EditStreamWindow';
    if (isGoLive && !isGoLiveActive.current) {
      const goLiveTheme = goLiveThemeMap[themeRef.current] ?? 'golive-night-theme';
      antdThemes[themeRef.current as Theme].unuse();
      antdThemes[goLiveTheme].use();
      activeGoLiveTheme.current = goLiveTheme;
      isGoLiveActive.current = true;
    } else if (!isGoLive && isGoLiveActive.current) {
      restoreAppTheme();
    }
  }

  function onWindowUpdatedHandler(options: IWindowOptions) {
    window.removeEventListener('resize', resizeHandlerRef.current);
    // Closing or replacing a window must also cancel a component that has not mounted yet.
    clearTimeout(refreshingTimeout.current);
    // If the window was closed, just clear the stack
    if (!options.isShown) {
      restoreAppTheme();
      updateStack([]);
      return;
    }

    applyGoLiveThemeIfNeeded(options.componentName);

    if (options.preservePrevWindow) {
      const prev = stackRef.current;
      updateStack([
        ...prev.slice(0, -1),
        ...prev.slice(-1).map(c => ({ ...c, isShown: false })),
        { ...options, isShown: true },
      ]);
      setWindowTitle();
      addResizeListener();
      return;
    }

    if (options.isPreserved) {
      const prev = stackRef.current.slice(0, -1);
      updateStack([...prev.slice(0, -1), ...prev.slice(-1).map(c => ({ ...c, isShown: true }))]);
      setWindowTitle();
      addResizeListener();
      return;
    }

    updateStack([]);

    // This is essentially a race condition, but make a best effort
    // at having a successful paint cycle before loading a component
    // that will do a bunch of synchronous IO.
    refreshingTimeout.current = window.setTimeout(() => {
      updateStack([...stackRef.current, { ...options, isShown: true }]);
      setWindowTitle();
      addResizeListener();
    }, 50);
  }

  useEffect(() => {
    antdThemes[theme].use();
    onWindowUpdatedHandler(WindowsService.state.child);
    const subscription = WindowsService.windowUpdated.subscribe(windowInfo => {
      if (windowInfo.windowId !== 'child') return;
      onWindowUpdatedHandler(windowInfo.options);
    });
    return () => {
      subscription.unsubscribe();
      clearTimeout(refreshingTimeout.current);
      window.removeEventListener('resize', resizeHandlerRef.current);
    };
  }, []);

  // @Watch('theme') of the Vue component
  useEffect(() => {
    const oldTheme = themeRef.current;
    themeRef.current = theme;
    if (oldTheme === theme) return;
    if (isGoLiveActive.current && activeGoLiveTheme.current) {
      // Swap to the Go Live variant matching the new app theme
      const newGoLiveTheme = goLiveThemeMap[theme] ?? 'golive-night-theme';
      antdThemes[activeGoLiveTheme.current].unuse();
      antdThemes[newGoLiveTheme].use();
      activeGoLiveTheme.current = newGoLiveTheme;
      return;
    }
    antdThemes[oldTheme as Theme].unuse();
    antdThemes[theme].use();
  }, [theme]);

  const componentsToRender = stack.filter(c => c.componentName && !appLoading);

  return (
    <div style={{ height: '100%' }} className={theme} id="mainWrapper">
      <ReactWindowComponent
        name="TitleBar"
        componentProps={{ windowId: 'child' }}
        className={childStyles.childWindowTitlebar}
      />
      <div className={childStyles.blankSlate}>
        <div className={childStyles.spinnerSpacer} />
        <i className="fa fa-spinner fa-pulse" />
        <div className={childStyles.spinnerSpacer} />
      </div>

      {componentsToRender.map((comp, index) => (
        <ReactWindowComponent
          key={`${comp.componentName}-${index}`}
          name={reactName(comp.componentName)}
          // v-show
          style={comp.isShown ? undefined : { display: 'none' }}
        />
      ))}
    </div>
  );
}

/**
 * Port of `components/windows/OneOffWindow.vue`
 */
function OneOffWindow() {
  const { WindowsService, CustomizationService } = Services;
  const windowId = Utils.getCurrentUrlParams().windowId;
  const options = useVuex(() => WindowsService.state[windowId]);
  const theme = useRealmObject(CustomizationService.state).theme as Theme;
  const uiReady = useUiReady();
  const windowSizeHandler = useStyleBlockersOnResize(windowId);
  const themeRef = useRef(theme);

  useEffect(() => {
    antdThemes[theme].use();
    window.addEventListener('resize', windowSizeHandler);
    return () => window.removeEventListener('resize', windowSizeHandler);
  }, []);

  // @Watch('theme') of the Vue component
  useEffect(() => {
    const oldTheme = themeRef.current;
    themeRef.current = theme;
    if (oldTheme === theme) return;
    antdThemes[oldTheme as Theme].unuse();
    antdThemes[theme].use();
  }, [theme]);

  return (
    <div style={{ height: '100%' }} className={theme}>
      {uiReady && !options?.isFullScreen && (
        <ReactWindowComponent
          name="TitleBar"
          componentProps={{ windowId }}
          className={oneOffStyles.childWindowTitlebar}
        />
      )}
      <div className={oneOffStyles.blankSlate}>
        <div className={oneOffStyles.spinnerSpacer} />
        <i className="fa fa-spinner fa-pulse" />
        <div className={oneOffStyles.spinnerSpacer} />
      </div>
      {uiReady && options && (
        <ReactWindowComponent
          name={reactName(options.componentName)}
          id="mainWrapper"
          title={options.title}
        />
      )}
    </div>
  );
}

let setRefreshing: (value: boolean) => void = () => {};

/**
 * Root of every window (port of the `new Vue({ render })` root in `app.ts`)
 */
function WindowRoot(p: { windowId: string }) {
  const [isRefreshing, setIsRefreshing] = useState(false);
  setRefreshing = setIsRefreshing;
  const uiReady = useUiReady();

  if (isRefreshing) return <ReactWindowComponent name="Blank" />;
  if (p.windowId === 'worker') return <ReactWindowComponent name="Blank" />;
  if (p.windowId === 'main') return <MainWindow />;
  if (p.windowId === 'child') {
    return uiReady ? <ChildWindow /> : <ReactWindowComponent name="Loader" />;
  }
  return <OneOffWindow />;
}

/**
 * Unmount all window components (destroys Displays) before the window is reloaded
 */
export function setWindowRefreshing() {
  setRefreshing(true);
}

export default WindowRoot;
