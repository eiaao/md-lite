/**
 * Runs `job` one at a time. Calls made while it runs share one more run after it, so what a call
 * waits for is never older than the call.
 */
export function merged(job) {
  let running = null;
  let next = null;
  const run = () => {
    if (!running) return (running = job().finally(() => { running = null; }));
    // The failure of the run under way belongs to those who asked for that one.
    next ??= running.then(() => {}, () => {}).then(() => { next = null; return run(); });
    return next;
  };
  return run;
}
