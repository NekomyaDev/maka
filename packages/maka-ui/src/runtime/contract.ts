/*
 * Licensed to the Apache Software Foundation (ASF) under one
 * or more contributor license agreements.  See the NOTICE file
 * distributed with this work for additional information
 * regarding copyright ownership.  The ASF licenses this file
 * to you under the Apache License, Version 2.0 (the
 * "License"); you may not use this file except in compliance
 * with the License.  You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing,
 * software distributed under the License is distributed on an
 * "AS IS" BASIS, WITHOUT WARRANTIES OR CONDITIONS OF ANY
 * KIND, either express or implied.  See the License for the
 * specific language governing permissions and limitations
 * under the License.
 */

import {
  lookRadius,
  presetLooks,
  resolveTheme,
  resolveCornerRadius,
  type CornerRadiusRole,
  type ResolvedTheme,
  type SemanticPalette,
  type ThemeEnvironment,
} from '../tokens/index.ts';

/** Runtime contract version negotiated between UI roots and `@maka-agent/ui` consumers. */
export const UI_RUNTIME_CONTRACT_VERSION = 1 as const;

/**
 * Isolate-wide symbol storing a `WeakMap<contextFactory, Context>` so independently bundled
 * first-party and third-party plugins share the exact same NSH `Context` instance as the
 * active UI root while separate app instances / HMR get isolated reactive graphs.
 */
export const MAKA_UI_RUNTIME_CONTEXTS_KEY = Symbol.for('maka.ui.runtimeContexts');

/**
 * Isolate-wide symbol storing a `WeakMap<contextFactory, RuntimeRegistry>` for root-level
 * fallback lookup when a detached portal or overlay renders outside a nested provider subtree.
 */
export const MAKA_UI_FALLBACK_RUNTIMES_KEY = Symbol.for('maka.ui.fallbackRuntimes');

export interface UiRuntimeThemeColors {
  readonly background: string;
  readonly surface: string;
  readonly raised: string;
  readonly text: string;
  readonly secondary: string;
  readonly muted: string;
  readonly accent: string;
  readonly accentHover: string;
  readonly accentText: string;
  readonly onAccent: string;
  readonly action: string;
  readonly actionHover: string;
  readonly onAction: string;
  readonly brand: string;
  readonly warning: string;
  readonly danger: string;
  readonly line: string;
  readonly lineSoft: string;
  readonly pressed: string;
  readonly sidebar: string;
  readonly success: string;
  readonly added: string;
  readonly removed: string;
  readonly scrim: string;
  readonly shadow: string;
  readonly chrome: string;
  readonly panel: string;
  readonly sheet: string;
  readonly card: string;
  readonly cardRaised: string;
  readonly floating: string;
  readonly floatingRaised: string;
}

export interface UiRuntimeTheme {
  isDark(): boolean;
  readonly colors: UiRuntimeThemeColors;
  radius(n: number): number;
  lineWidth(): number;
  /** Reactive accessor returning the full `ResolvedTheme` snapshot from the host UI root. */
  resolved(): ResolvedTheme;
}

export interface UiRuntimeToastAction {
  readonly label: string;
  readonly primary?: boolean;
  readonly dismissOnPress?: boolean;
  onPress(): void;
}

export interface UiRuntimeToastDetails {
  readonly label?: string;
  readonly text: string;
}

export interface UiRuntimeToastOptions {
  readonly id?: string;
  readonly tone?: 'danger' | 'warning' | 'info';
  readonly title?: string;
  readonly message: string;
  readonly durationMs?: number;
  readonly details?: UiRuntimeToastDetails;
  readonly persistent?: boolean;
  readonly dismissible?: boolean;
  readonly actions?: readonly UiRuntimeToastAction[];
}

export interface UiRuntimeIconProps {
  readonly size?: number;
  readonly color?: string | (() => string);
  readonly filled?: boolean;
}

export interface UiRuntimeOverlays<Element = unknown> {
  toast(input: UiRuntimeToastOptions): void;
  dismissToast?(id: string): void;
  hasOpenModal?(insideDialog?: boolean): boolean;
  trackModalSurface?(): () => void;
  holdHoverSidebar?(): () => void;
  renderOverlay?(content: () => Element): Element;
}

export interface UiRuntimeSharedContext {
  readonly locale?: () => string;
  readonly isRtl?: () => boolean;
  readonly highContrast?: () => boolean;
  readonly reducedMotion?: () => boolean;
  readonly uiScale?: () => number;
  readonly isTouchIdiom?: () => boolean;
}

/**
 * Runtime UI contract provided by the active UI root via `UiContext.ui`.
 * Structurally compatible with `UiToolkit<Element>` in `@maka-agent/plugin-sdk`.
 */
export interface UiRuntimeContract<Element = unknown> {
  readonly contractVersion?: 1;
  readonly theme: UiRuntimeTheme;
  icon(name: string, props?: UiRuntimeIconProps): Element;
  hasIcon?(name: string): boolean;
  toast(input: UiRuntimeToastOptions): void;
  readonly overlays?: UiRuntimeOverlays<Element>;
  readonly shared?: UiRuntimeSharedContext;
}

/**
 * Looks up or creates an isolate-shared context slot keyed by the runtime's `context` factory.
 * Separate bundles in the same NSH isolate pass the same `context` function and therefore share
 * one Provider; separate app instances or HMR passes create distinct factories and stay isolated.
 */
export function resolveSharedContextSlot<Factory extends object, Slot>(
  globalHost: Record<symbol, unknown>,
  key: symbol,
  factory: Factory,
  create: () => Slot,
): Slot {
  let map = globalHost[key] as WeakMap<Factory, Slot> | undefined;
  if (!map) {
    map = new WeakMap<Factory, Slot>();
    globalHost[key] = map;
  }
  let slot = map.get(factory);
  if (!slot) {
    slot = create();
    map.set(factory, slot);
  }
  return slot;
}

/**
 * Stack-backed runtime registry so out-of-order root unmount/disposal never resurrects
 * an already-disposed runtime instance.
 */
export type RuntimeRegistry<T> = {
  register(runtime: T): () => void;
  current(): T | null;
  size(): number;
};

export function createRuntimeRegistry<T>(): RuntimeRegistry<T> {
  const stack: Array<{ readonly token: symbol; readonly runtime: T }> = [];
  return {
    register(runtime: T): () => void {
      const token = Symbol('maka.ui.runtimeEntry');
      stack.push({ token, runtime });
      let disposed = false;
      return () => {
        if (disposed) return;
        disposed = true;
        const idx = stack.findIndex((entry) => entry.token === token);
        if (idx !== -1) stack.splice(idx, 1);
      };
    },
    current(): T | null {
      return stack.length > 0 ? stack[stack.length - 1]!.runtime : null;
    },
    size(): number {
      return stack.length;
    },
  };
}

/**
 * Returns whether a BCP-47 locale tag uses a right-to-left script or language.
 * Matches NSH's `Locale::right_to_left()` and workbench host RTL detection.
 */
export function isRtlLocaleTag(tag: string | null | undefined): boolean {
  if (!tag) return false;
  const normalized = tag.trim().replaceAll('_', '-');
  if (!normalized) return false;
  const script = normalized
    .split('-')
    .slice(1)
    .find((part) => part.length === 4);
  return script
    ? /^(Arab|Hebr|Thaa|Syrc|Nkoo|Adlm|Rohg)$/i.test(script)
    : /^(ar|he|iw|fa|ur|ps|sd|ug|yi|dv|ckb|syr|ks)(-|$)/i.test(normalized);
}

/**
 * Resolves RTL layout direction for standalone surfaces without a host `MakaUiProvider`.
 * Checks the active NSH locale first, and falls back to the primary system language when
 * the negotiated catalog defaulted to English (matching workbench `isRtlLayout`).
 */
export function resolveStandaloneIsRtl(
  activeLocale: string | null | undefined,
  preferredLanguages?: readonly string[] | null,
): boolean {
  if (isRtlLocaleTag(activeLocale)) return true;
  const trimmed = activeLocale?.trim().toLowerCase() ?? '';
  if (trimmed === '' || trimmed === 'en' || trimmed.startsWith('en-')) {
    return isRtlLocaleTag(preferredLanguages?.[0]);
  }
  return false;
}

/**
 * Creates a lazy, key-cached `ResolvedTheme` reader for the standalone fallback runtime.
 * Unlike an owner-scoped NSH `computed()`, reading the underlying reactive signals inside the
 * returned function subscribes each caller directly to those signals so unmounting the first
 * consumer never disposes the cached reader or freezes later consumers on a stale theme.
 */
export function createStandaloneThemeReader(sources: {
  readonly colorScheme: () => string;
  readonly reduceMotion: () => boolean;
  readonly os: () => string;
  readonly idiom: () => string;
}): () => ResolvedTheme {
  let cachedKey: string | null = null;
  let cachedTheme: ResolvedTheme | null = null;
  return () => {
    const systemColorScheme = sources.colorScheme() === 'dark' ? 'dark' : 'light';
    const reducedMotion = Boolean(sources.reduceMotion());
    const os = sources.os();
    const idiom = sources.idiom();
    const key = `${systemColorScheme}|${reducedMotion ? 1 : 0}|${os}|${idiom}`;
    if (cachedTheme !== null && key === cachedKey) {
      return cachedTheme;
    }
    cachedKey = key;
    cachedTheme = resolveTheme({
      look: null,
      environment: {
        systemColorScheme,
        os,
        idiom,
      },
      accessibility: {
        reducedMotion,
      },
    });
    return cachedTheme;
  };
}

/**
 * Builds a complete, reactive `UiRuntimeTheme` adapter from any `() => ResolvedTheme` accessor.
 * Exposes both the full `resolved()` snapshot and the reactive `colors` / `isDark` / `radius` /
 * `lineWidth` surface expected by `UiContext.ui.theme`.
 */
export function createUiThemeAdapter(resolved: () => ResolvedTheme): UiRuntimeTheme {
  const palette = (): SemanticPalette => resolved().colors;
  const colors: UiRuntimeThemeColors = {
    get background() {
      return palette().background;
    },
    get surface() {
      return palette().surface;
    },
    get raised() {
      return palette().raised;
    },
    get text() {
      return palette().text;
    },
    get secondary() {
      return palette().secondary;
    },
    get muted() {
      return palette().muted;
    },
    get accent() {
      return palette().accent;
    },
    get accentHover() {
      return palette().accentHover;
    },
    get accentText() {
      return palette().accentText;
    },
    get onAccent() {
      return palette().onAccent;
    },
    get action() {
      return palette().action;
    },
    get actionHover() {
      return palette().actionHover;
    },
    get onAction() {
      return palette().onAction;
    },
    get brand() {
      return palette().brand;
    },
    get warning() {
      return palette().warning;
    },
    get danger() {
      return palette().danger;
    },
    get line() {
      return palette().line;
    },
    get lineSoft() {
      return palette().lineSoft;
    },
    get pressed() {
      return palette().pressed;
    },
    get sidebar() {
      return palette().sidebar;
    },
    get success() {
      return palette().success;
    },
    get added() {
      return palette().added;
    },
    get removed() {
      return palette().removed;
    },
    get scrim() {
      return palette().scrim;
    },
    get shadow() {
      return palette().shadow;
    },
    get chrome() {
      return resolved().surfaces.canvas.background;
    },
    get panel() {
      return resolved().surfaces.panel.background;
    },
    get sheet() {
      return resolved().surfaces.sheet.background;
    },
    get card() {
      return resolved().surfaces.group.background;
    },
    get cardRaised() {
      return resolved().surfaces.inline.background;
    },
    get floating() {
      return resolved().surfaces.floating.background;
    },
    get floatingRaised() {
      return resolved().surfaces.inline.background;
    },
  };

  return {
    isDark: () => resolved().dark,
    colors,
    radius: (n: number) => (resolved().terminal ? 0 : lookRadius(resolved().look, n)),
    lineWidth: () => resolved().geometry.lineWidth,
    resolved,
  };
}

/** Resolves a corner radius for `role` from the active Look. */
export function resolveThemeCornerRadius(theme: ResolvedTheme, role: CornerRadiusRole): number {
  return resolveCornerRadius(theme.look, role);
}

/** Scales an explicit nominal radius through the active Look. */
export function resolveThemeNominalRadius(theme: ResolvedTheme, nominal: number): number {
  if (theme.terminal) return 0;
  return lookRadius(theme.look, nominal);
}

/**
 * Resolves a full `ResolvedTheme` from `theme.resolved()`, falling back to the default
 * preset theme when no UI runtime theme is mounted.
 */
export function resolveThemeFromUiTheme(
  theme: UiRuntimeTheme | null | undefined,
  environment?: Partial<ThemeEnvironment>,
  accessibility?: { highContrast?: boolean; reducedMotion?: boolean; uiScale?: number },
): ResolvedTheme {
  if (theme) {
    return theme.resolved();
  }
  const dark = (environment?.systemColorScheme ?? 'light') === 'dark';
  return resolveTheme({
    look: presetLooks.default,
    environment: {
      systemColorScheme: dark ? 'dark' : 'light',
      colorSchemePreference: dark ? 'dark' : 'light',
      os: environment?.os ?? 'macos',
      idiom: environment?.idiom ?? 'desktop',
    },
    accessibility,
  });
}
