export type AestheticMode = 'clean' | 'bloomberg';

export type ThemeId =
  | 'clean-dark'
  | 'clean-light'
  | 'parchment'
  | 'obsidianAmber'
  | 'cyberpunk'
  | 'mint'
  | 'nordic'
  | 'forest'
  | 'mono'
  | 'gfo';

export type CleanThemeId = 'clean-dark' | 'clean-light';
export type LayoutFeel = 'clean' | 'glass' | 'fluid' | 'crisp';
export type IconSize = 'md' | 'lg' | 'xl';

export interface UiPreferences {
  mode: AestheticMode;
  theme: ThemeId;
  feel: LayoutFeel;
  iconSize: IconSize;
  lastCleanTheme?: CleanThemeId;
  lastBloombergTheme?: ThemeId;
  lastBloombergFeel?: LayoutFeel;
}

export interface ThemeDefinition {
  id: ThemeId;
  name: string;
  tagline: string;
  isDark: boolean;
  modeGroup: AestheticMode;
  swatches: [string, string, string, string];
}

export const UI_PREFERENCES_STORAGE_KEY = 'osrs_ge_ui_prefs_v2';
export const THEME_CHANGE_EVENT = 'osrs-theme-change';

export const DEFAULT_UI_PREFERENCES: UiPreferences = {
  mode: 'clean',
  theme: 'clean-dark',
  feel: 'clean',
  iconSize: 'lg',
  lastCleanTheme: 'clean-dark',
  lastBloombergTheme: 'obsidianAmber',
  lastBloombergFeel: 'crisp',
};

export const THEMES: readonly ThemeDefinition[] = [
  {
    id: 'clean-dark',
    name: 'Clean Dark',
    tagline: 'Pure OLED black canvas, cool-slate cards & hyperlegible contrast',
    isDark: true,
    modeGroup: 'clean',
    swatches: ['#000000', '#0F1113', '#2563EB', '#7AF69A'],
  },
  {
    id: 'clean-light',
    name: 'Clean Light',
    tagline: 'Airy slate-white paper canvas with sharp hairlines & deep cobalt',
    isDark: false,
    modeGroup: 'clean',
    swatches: ['#F8FAFC', '#FFFFFF', '#1D4ED8', '#157A3A'],
  },
  {
    id: 'obsidianAmber',
    name: 'Obsidian Amber',
    tagline: 'Deep obsidian terminal with Bloomberg phosphor amber',
    isDark: true,
    modeGroup: 'bloomberg',
    swatches: ['#08080A', '#0D0D10', '#D97B18', '#F29A2E'],
  },
  {
    id: 'cyberpunk',
    name: 'Cyberpunk',
    tagline: 'Midnight neon teal & hot magenta-pink synthwave desk',
    isDark: true,
    modeGroup: 'bloomberg',
    swatches: ['#07080F', '#101325', '#00F0D4', '#FF2E97'],
  },
  {
    id: 'parchment',
    name: 'Warm Parchment',
    tagline: 'Cream canvas with charcoal ink & warm amber accents',
    isDark: false,
    modeGroup: 'bloomberg',
    swatches: ['#FAF7F2', '#FFFFFF', '#B45309', '#15803D'],
  },
  {
    id: 'mint',
    name: 'Mint Slate',
    tagline: 'Cool dark slate with crisp mint & seafoam telemetry',
    isDark: true,
    modeGroup: 'bloomberg',
    swatches: ['#081012', '#0F1A1D', '#34D399', '#2DD4BF'],
  },
  {
    id: 'nordic',
    name: 'Nordic Frost',
    tagline: 'Airy glacier-white surface with crisp fjord blue',
    isDark: false,
    modeGroup: 'bloomberg',
    swatches: ['#F3F6FA', '#FFFFFF', '#0284C7', '#16A34A'],
  },
  {
    id: 'forest',
    name: 'Deep Forest',
    tagline: 'Rich pine canopy with moss emerald & gold leaf',
    isDark: true,
    modeGroup: 'bloomberg',
    swatches: ['#08100C', '#0F1B15', '#4ADE80', '#D4A359'],
  },
  {
    id: 'mono',
    name: 'Monochrome',
    tagline: 'Pure neutral carbon & crisp studio white contrast',
    isDark: true,
    modeGroup: 'bloomberg',
    swatches: ['#09090B', '#121215', '#FAFAFA', '#A1A1AA'],
  },
  {
    id: 'gfo',
    name: 'Grand Flip Out',
    tagline: 'Near-black canvas, lilac accent, mint up & rose down',
    isDark: true,
    modeGroup: 'bloomberg',
    swatches: ['#0B0A10', '#13121C', '#A78BFA', '#5EEAD4'],
  },
] as const;

export const CLEAN_THEMES: readonly ThemeDefinition[] = THEMES.filter(
  (t) => t.modeGroup === 'clean'
);

export const BLOOMBERG_THEMES: readonly ThemeDefinition[] = THEMES.filter(
  (t) => t.modeGroup === 'bloomberg'
);

const VALID_MODES = new Set<AestheticMode>(['clean', 'bloomberg']);
const VALID_THEMES = new Set<ThemeId>(THEMES.map((t) => t.id));
const VALID_CLEAN_THEMES = new Set<CleanThemeId>(['clean-dark', 'clean-light']);
const VALID_BLOOMBERG_THEMES = new Set<ThemeId>(BLOOMBERG_THEMES.map((t) => t.id));
const VALID_FEELS = new Set<LayoutFeel>(['clean', 'glass', 'fluid', 'crisp']);
const VALID_BLOOMBERG_FEELS = new Set<LayoutFeel>(['glass', 'fluid', 'crisp']);
const VALID_ICON_SIZES = new Set<IconSize>(['md', 'lg', 'xl']);

export function toggleAestheticMode(
  prefs: UiPreferences,
  targetMode?: AestheticMode
): UiPreferences {
  const nextMode: AestheticMode =
    targetMode ?? (prefs.mode === 'clean' ? 'bloomberg' : 'clean');

  if (nextMode === prefs.mode) {
    return prefs;
  }

  if (nextMode === 'clean') {
    const rememberedBloombergTheme = VALID_BLOOMBERG_THEMES.has(prefs.theme)
      ? prefs.theme
      : prefs.lastBloombergTheme && VALID_BLOOMBERG_THEMES.has(prefs.lastBloombergTheme)
        ? prefs.lastBloombergTheme
        : 'obsidianAmber';
    const rememberedBloombergFeel = VALID_BLOOMBERG_FEELS.has(prefs.feel)
      ? prefs.feel
      : prefs.lastBloombergFeel && VALID_BLOOMBERG_FEELS.has(prefs.lastBloombergFeel)
        ? prefs.lastBloombergFeel
        : 'crisp';
    const nextCleanTheme: CleanThemeId =
      prefs.lastCleanTheme && VALID_CLEAN_THEMES.has(prefs.lastCleanTheme)
        ? prefs.lastCleanTheme
        : 'clean-dark';

    return {
      ...prefs,
      mode: 'clean',
      theme: nextCleanTheme,
      feel: 'clean',
      lastCleanTheme: nextCleanTheme,
      lastBloombergTheme: rememberedBloombergTheme,
      lastBloombergFeel: rememberedBloombergFeel,
    };
  }

  const rememberedCleanTheme: CleanThemeId = VALID_CLEAN_THEMES.has(prefs.theme as CleanThemeId)
    ? (prefs.theme as CleanThemeId)
    : prefs.lastCleanTheme && VALID_CLEAN_THEMES.has(prefs.lastCleanTheme)
      ? prefs.lastCleanTheme
      : 'clean-dark';
  const nextBloombergTheme: ThemeId =
    prefs.lastBloombergTheme && VALID_BLOOMBERG_THEMES.has(prefs.lastBloombergTheme)
      ? prefs.lastBloombergTheme
      : 'obsidianAmber';
  const nextBloombergFeel: LayoutFeel =
    prefs.lastBloombergFeel && VALID_BLOOMBERG_FEELS.has(prefs.lastBloombergFeel)
      ? prefs.lastBloombergFeel
      : 'crisp';

  return {
    ...prefs,
    mode: 'bloomberg',
    theme: nextBloombergTheme,
    feel: nextBloombergFeel,
    lastCleanTheme: rememberedCleanTheme,
    lastBloombergTheme: nextBloombergTheme,
    lastBloombergFeel: nextBloombergFeel,
  };
}

export function toggleCleanPolarity(prefs: UiPreferences): UiPreferences {
  const nextCleanTheme: CleanThemeId =
    prefs.theme === 'clean-light' ? 'clean-dark' : 'clean-light';
  return {
    ...prefs,
    mode: 'clean',
    theme: nextCleanTheme,
    feel: 'clean',
    lastCleanTheme: nextCleanTheme,
  };
}

/** Value equality for UI preferences (cheap - all fields are short strings). */
export function sameUiPreferences(a: UiPreferences, b: UiPreferences): boolean {
  return (
    a.mode === b.mode &&
    a.theme === b.theme &&
    a.feel === b.feel &&
    a.iconSize === b.iconSize &&
    a.lastCleanTheme === b.lastCleanTheme &&
    a.lastBloombergTheme === b.lastBloombergTheme &&
    a.lastBloombergFeel === b.lastBloombergFeel
  );
}

export function loadUiPreferences(): UiPreferences {
  if (typeof window === 'undefined') return { ...DEFAULT_UI_PREFERENCES };
  try {
    const raw = window.localStorage.getItem(UI_PREFERENCES_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_UI_PREFERENCES };
    const parsed = JSON.parse(raw) as Partial<UiPreferences>;
    const mode: AestheticMode =
      parsed.mode && VALID_MODES.has(parsed.mode) ? parsed.mode : DEFAULT_UI_PREFERENCES.mode;
    const theme: ThemeId =
      parsed.theme && VALID_THEMES.has(parsed.theme)
        ? parsed.theme
        : mode === 'clean'
          ? 'clean-dark'
          : 'obsidianAmber';
    const feel: LayoutFeel =
      parsed.feel && VALID_FEELS.has(parsed.feel)
        ? parsed.feel
        : mode === 'clean'
          ? 'clean'
          : 'crisp';
    const iconSize: IconSize =
      parsed.iconSize && VALID_ICON_SIZES.has(parsed.iconSize)
        ? parsed.iconSize
        : DEFAULT_UI_PREFERENCES.iconSize;
    const lastCleanTheme: CleanThemeId =
      parsed.lastCleanTheme && VALID_CLEAN_THEMES.has(parsed.lastCleanTheme)
        ? parsed.lastCleanTheme
        : VALID_CLEAN_THEMES.has(theme as CleanThemeId)
          ? (theme as CleanThemeId)
          : 'clean-dark';
    const lastBloombergTheme: ThemeId =
      parsed.lastBloombergTheme && VALID_BLOOMBERG_THEMES.has(parsed.lastBloombergTheme)
        ? parsed.lastBloombergTheme
        : VALID_BLOOMBERG_THEMES.has(theme)
          ? theme
          : 'obsidianAmber';
    const lastBloombergFeel: LayoutFeel =
      parsed.lastBloombergFeel && VALID_BLOOMBERG_FEELS.has(parsed.lastBloombergFeel)
        ? parsed.lastBloombergFeel
        : VALID_BLOOMBERG_FEELS.has(feel)
          ? feel
          : 'crisp';

    return {
      mode,
      theme,
      feel,
      iconSize,
      lastCleanTheme,
      lastBloombergTheme,
      lastBloombergFeel,
    };
  } catch {
    return { ...DEFAULT_UI_PREFERENCES };
  }
}

export function saveUiPreferences(prefs: UiPreferences): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(UI_PREFERENCES_STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // Ignore storage write errors
  }
}

export function applyUiPreferences(prefs: UiPreferences): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  const themeDef = THEMES.find((t) => t.id === prefs.theme) ?? THEMES[0];

  root.setAttribute('data-mode', prefs.mode);
  root.setAttribute('data-theme', prefs.theme);
  root.setAttribute('data-feel', prefs.feel);
  root.setAttribute('data-icon-size', prefs.iconSize);
  root.classList.toggle('dark', themeDef.isDark);

  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event(THEME_CHANGE_EVENT));
  }
}
