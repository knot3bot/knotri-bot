const HOUR_MS = 60 * 60 * 1000;

/**
 * Runs the sweep at startup and then at every interval; every API instance may run it, so sweeps
 * claim their work. One pass at a time: a tick that arrives while the last is still going is
 * dropped rather than queued. Stopping aborts the signal a running sweep was given and waits for
 * it to return.
 */
export function startSweep(
  intervalMs: number,
  sweep: (signal: AbortSignal) => Promise<void>,
  onError: (error: unknown) => void,
) {
  const stopping = new AbortController();
  let running: Promise<void> | undefined;
  const tick = () => {
    running ??= sweep(stopping.signal)
      .catch(onError)
      .finally(() => {
        running = undefined;
      });
  };
  const timer = setInterval(tick, intervalMs);
  timer.unref();
  tick();
  return async () => {
    clearInterval(timer);
    stopping.abort();
    await running;
  };
}

/** The hourly case of `startSweep`, which is what most retention and email passes want. */
export function startHourlySweep(
  sweep: (signal: AbortSignal) => Promise<void>,
  onError: (error: unknown) => void,
) {
  return startSweep(HOUR_MS, sweep, onError);
}
