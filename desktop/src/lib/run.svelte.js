// The last script or code block run from a tab, and what it printed (macOS ScriptRunner). Rust
// runs it (terminal.rs).

const LIMIT = 400_000;

/** The shell that runs a code block in `language`; null for any other language. */
export function runnableShell(language) {
  const name = language.toLowerCase();
  if (['sh', 'bash', 'zsh', 'shell', 'console'].includes(name)) return 'shell';
  return ['powershell', 'pwsh', 'ps1'].includes(name) ? 'powershell' : null;
}

/** The shell that runs a file. Only its name counts: text that looks like a script is not offered to run. */
export function scriptShell(path) {
  if (/\.(sh|bash|zsh|command)$/i.test(path)) return 'shell';
  return /\.ps1$/i.test(path) ? 'powershell' : null;
}

export class Run {
  output = $state('');
  running = $state(true);
  /** The exit code; null while it runs, and when it was stopped. */
  status = $state(null);
  stopped = $state(false);

  constructor({ id = crypto.randomUUID(), title, ...rest }) {
    Object.assign(this, { id, title, ...rest });
  }

  append(text) {
    const at = this.output.lastIndexOf('\n') + 1;
    // Colours go, and a line written over with carriage returns shows what it ended as.
    const line = (this.output.slice(at) + text).replace(/\u001b\[[0-9;?]*[A-Za-z]/g, '').replace(/\r+\n/g, '\n').replace(/[^\n]*\r(?!$)/g, '');
    const output = this.output.slice(0, at) + line;
    this.output = output.length > LIMIT ? `…\n${output.slice(-LIMIT / 2)}` : output;
  }

  ended(status) {
    this.running = false;
    this.status = this.stopped ? null : status;
  }

  /** What goes with the tab to another window. */
  pack() {
    const { id, title, output, running, status, stopped } = this;
    return { id, title, output, running, status, stopped };
  }
}
