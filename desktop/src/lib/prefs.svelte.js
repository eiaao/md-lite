// Preferences and recent files are kept by the native side and shared by every window.
// Each copy carries a revision; a copy older than the one already shown is ignored.

export const accents = { system: '#0a84ff', blue: '#0a84ff', teal: '#2a9fa8', purple: '#8e5cd9', pink: '#e0457b', orange: '#e8830c', green: '#2f9e44' };
export const widths = { narrow: '620px', normal: '780px', wide: '980px', full: '100%' };

export const SIDEBAR_WIDTH = 262;

export const defaults = { theme: 'system', width: 'normal', language: 'system', accent: 'blue', fontSize: 17, remote: false, updates: false, sidebar: true, sidebarWidth: SIDEBAR_WIDTH, recentOpen: false, mentionsOpen: false, outline: true,
  allFiles: false, showHidden: false, lineChanges: true, split: 0.5, paneRatio: 0.5, terminal: '', lastUpdateCheck: 0 };

const boolean = (v) => typeof v === 'boolean';

const valid = {
  theme: (v) => ['system', 'light', 'dark'].includes(v),
  width: (v) => v in widths,
  language: (v) => ['system', 'zh-Hans', 'en', 'es'].includes(v),
  accent: (v) => v in accents,
  fontSize: (v) => Number.isInteger(v) && v >= 12 && v <= 28,
  remote: boolean,
  updates: boolean,
  sidebar: boolean,
  sidebarWidth: (v) => Number.isInteger(v) && v >= 172,
  recentOpen: boolean,
  mentionsOpen: boolean,
  outline: boolean,
  allFiles: boolean,
  showHidden: boolean,
  lineChanges: boolean,
  split: (v) => typeof v === 'number' && v >= 0.25 && v <= 0.75,
  paneRatio: (v) => typeof v === 'number' && v >= 0.22 && v <= 0.78,
  terminal: (v) => typeof v === 'string',
  lastUpdateCheck: (v) => typeof v === 'number',
};

/** Entry check for stored values: anything missing, unknown or out of range takes its default. */
export function normalizePrefs(values) {
  const result = {};
  for (const key of Object.keys(defaults)) result[key] = valid[key](values?.[key]) ? values[key] : defaults[key];
  return result;
}

export class Prefs {
  values = $state({ ...defaults });
  rev = 0;
  #platform;

  constructor(platform) { this.#platform = platform; }

  /** A snapshot from the native side; older revisions than the current one are dropped. */
  apply({ rev, values }) {
    if (rev <= this.rev) return;
    this.rev = rev;
    this.values = normalizePrefs(values);
  }

  /** Shows the change right away, then takes the native side's merged copy. */
  async update(patch) {
    this.values = { ...this.values, ...patch };
    this.apply(await this.#platform.invoke('update_prefs', { patch }));
  }
}

export class Recent {
  files = $state([]);
  /** Working folders, newest first. */
  folders = $state([]);
  /** Files the user marked. */
  favorites = $state([]);
  rev = 0;

  apply({ rev, files, folders, favorites }) {
    if (rev <= this.rev) return;
    this.rev = rev;
    this.files = files;
    this.folders = folders;
    this.favorites = favorites;
  }
}
