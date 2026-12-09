'use client';

/**
 * Testing aid for the first sign-in. The switch itself lives on the profile (Settings), so it works in
 * any browser. Finishing a test run shows the app until the next full page load.
 */
let finishedThisLoad = false;

export function finishedTestRun(): boolean {
  return finishedThisLoad;
}

export function finishTestOnboarding(): void {
  finishedThisLoad = true;
}
