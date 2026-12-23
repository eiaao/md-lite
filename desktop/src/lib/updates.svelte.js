// Looking for a newer release, and getting it ready to install (macOS Updater, UpdateChecker).
// GitHub says which one is the newest; Rust downloads and checks it (update.rs).

const repository = 'eiaao/md-lite';
const DAY = 86_400_000;

export function newer(a, b) {
  const parse = (v) => v.split('-')[0].split('.').map((n) => Number(n) || 0);
  const x = parse(a), y = parse(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0);
  return false;
}

export class Updates {
  /** `{ name, version, page, fraction, message }`; the names are checking, current, available, downloading, ready and failed. */
  phase = $state.raw({ name: 'checking' });
  /** The version that is ready to install, or null. */
  ready = $state(null);
  /** The dialog is open (UpdateDialog.svelte). */
  open = $state(false);
  current = $state('');
  #working = false;

  constructor(wb) { this.wb = wb; }

  async init() {
    await this.wb.platform.listen('update-ready', ({ payload }) => { this.ready = payload.version; });
    await this.wb.platform.listen('update-progress', ({ payload }) => {
      if (this.phase.name === 'downloading') this.phase = { ...this.phase, fraction: payload.fraction };
    });
    this.current = await this.wb.invoke('app_version');
    this.ready = await this.wb.invoke('ready_update');
  }

  /** Once a day, when it is turned on. Quiet: what is ready shows in the status bar, and only a copy that cannot install it asks. */
  async checkDaily() {
    const { updates, lastUpdateCheck } = this.wb.prefs.values;
    if (!updates || Date.now() - lastUpdateCheck < DAY) return;
    await this.#check();
    if (this.phase.name === 'available') this.open = true;
  }

  /** "Check for updates": the dialog follows along. */
  async checkNow() {
    this.open = true;
    await this.#check();
  }

  async #check() {
    if (this.#working) return;
    if (this.ready) { this.phase = { name: 'ready', version: this.ready }; return; }
    this.#working = true;
    this.phase = { name: 'checking' };
    try {
      const response = await fetch(`https://api.github.com/repos/${repository}/releases/latest`, { headers: { Accept: 'application/vnd.github+json' } });
      if (response.status === 404) { this.phase = { name: 'none' }; return; }
      if (!response.ok) throw new Error(`GitHub: ${response.status}`);
      const release = await response.json();
      await this.wb.prefs.update({ lastUpdateCheck: Date.now() });
      const version = String(release.tag_name).replace(/^v/i, '');
      const page = release.html_url;
      if (!newer(version, this.current)) { this.phase = { name: 'current' }; return; }
      if (!(await this.wb.invoke('update_installable'))) { this.phase = { name: 'available', version, page }; return; }
      this.phase = { name: 'downloading', version, page, fraction: 0 };
      const ready = await this.wb.invoke('download_update');
      this.phase = ready ? { name: 'ready', version: ready } : { name: 'available', version, page };
    } catch (error) {
      this.phase = { name: 'failed', page: `https://github.com/${repository}/releases/latest`, message: error.message };
    } finally {
      this.#working = false;
    }
  }

  /** Every window saves or asks, as in a quit; then the new version starts with the same documents. */
  install() {
    this.open = false;
    return this.wb.invoke('request_quit', { reason: 'update' });
  }
}
