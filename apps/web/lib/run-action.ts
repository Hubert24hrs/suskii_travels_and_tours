/**
 * Runs what a button does. A request that never reaches the API (no network, a blocked call)
 * rejects instead of answering: without this the button stays busy and the visitor is told
 * nothing. `failed` shows the page's own "please try again" message; `settled` gives the button
 * back in every case. An action that leaves the page (a hosted payment page) passes no `settled`
 * and clears its busy state in `failed`, so the button stays busy until the next page opens.
 */
export async function runAction(
  action: () => Promise<void>,
  failed: () => void,
  settled?: () => void,
): Promise<void> {
  try {
    await action();
  } catch {
    failed();
  } finally {
    settled?.();
  }
}
