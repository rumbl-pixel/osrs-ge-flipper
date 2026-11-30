export type ThemeId =
  | 'parchment'
  | 'obsidianAmber'
  | 'cyberpunk'
  | 'mint'
  | 'nordic'
  | 'forest'
  | 'mono';

export type LayoutFeel = 'glass' | 'fluid' | 'crisp';
export type IconSize = 'md' | 'lg' | 'xl';

export interface UiPreferences {
  theme: ThemeId;
  feel: LayoutFeel;
  iconSize: IconSize;
}

export interface ThemeDefinition {
  id: ThemeId;
  name: string;
  tagline: string;
  isDark: boolean;
  swatches: [string, string, string, string];
}

export const UI_PREFERENCES_STORAGE_KEY = 'osrs_ge_ui_prefs_v1';
export const THEME_CHANGE_EVENT = 'osrs-theme-change';

export const DEFAULT_UI_PREFERENCES: UiPreferences = {
  theme: 'cyberpunk',
  feel: 'glass',
  iconSize: 'lg',
};

export const THEMES: readonly ThemeDefinition[] = [
  {
    id: 'parchment',
    name: 'Warm Parchment',
    tagline: 'Cream canvas with charcoal ink & warm amber accents',
    isDark: false,
    swatches: ['#FAF7F2', '#FFFFFF', '#B45309', '#15803D'],
  },
  {
    id: 'obsidianAmber',
    name: 'Obsidian Amber',
    tagline: 'Deep obsidian terminal with Bloomberg phosphor amber',
    isDark: true,
    swatches: ['#08080A', '#0D0D10', '#D97B18', '#F29A2E'],
  },
  {
    id: 'cyberpunk',
    name: 'Cyberpunk',
    tagline: 'Midnight neon teal & hot magenta-pink synthwave desk',
    isDark: true,
    swatches: ['#07080F', '#101325', '#00F0D4', '#FF2E97'],
  },
  {
    id: 'mint',
    name: 'Mint Slate',
    tagline: 'Cool dark slate with crisp mint & seafoam telemetry',
    isDark: true,
    swatches: ['#081012', '#0F1A1D', '#34D399', '#2DD4BF'],
  },
  {
    id: 'nordic',
    name: 'Nordic Frost',
    tagline: 'Airy glacier-white surface with crisp fjord blue',
    isDark: false,
    swatches: ['#F3F6FA', '#FFFFFF', '#0284C7', '#16A34A'],
  },
  {
    id: 'forest',
    name: 'Deep Forest',
    tagline: 'Rich pine canopy with moss emerald & gold leaf',
    isDark: true,
    swatches: ['#08100C', '#0F1B15', '#4ADE80', '#D4A359'],
  },
  {
    id: 'mono',
    name: 'Monochrome',
    tagline: 'Pure neutral carbon & crisp studio white contrast',
    isDark: true,
    swatches: ['#09090B', '#121215', '#FAFAFA', '#A1A1AA'],
  },
] as const;

const VALID_THEMES = new Set<ThemeId>(THEMES.map((t) => t.id));
const VALID_FEELS = new Set<LayoutFeel>(['glass', 'fluid', 'crisp']);
const VALID_ICON_SIZES = new Set<IconSize>(['md', 'lg', 'xl']);

export function loadUiPreferences(): UiPreferences {
  if (typeof window === 'undefined') return { ...DEFAULT_UI_PREFERENCES };
  try {
    const raw = window.localStorage.getItem(UI_PREFERENCES_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_UI_PREFERENCES };
    const parsed = JSON.parse(raw) as Partial<UiPreferences>;
    return {
      theme: parsed.theme && VALID_THEMES.has(parsed.theme) ? parsed.theme : DEFAULT_UI_PREFERENCES.theme,
      feel: parsed.feel && VALID_FEELS.has(parsed.feel) ? parsed.feel : DEFAULT_UI_PREFERENCES.feel,
      iconSize:
        parsed.iconSize && VALID_ICON_SIZES.has(parsed.iconSize)
          ? parsed.iconSize
          : DEFAULT_UI_PREFERENCES.iconSize,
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

  root.setAttribute('data-theme', prefs.theme);
  root.setAttribute('data-feel', prefs.feel);
  root.setAttribute('data-icon-size', prefs.iconSize);
  root.classList.toggle('dark', themeDef.isDark);

  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event(THEME_CHANGE_EVENT));
  }
}
