/** A title counts as watched once 95% of it has been played. */
export function isCompleted(positionSec: number, durationSec: number | null | undefined): boolean {
  if (!durationSec || durationSec <= 0) return false;
  return positionSec >= durationSec * 0.95;
}

/** Position to resume from: restart finished items and ignore the first few seconds. */
export function resumePosition(
  positionSec: number,
  durationSec: number | null | undefined,
  completed: boolean,
): number {
  if (completed || positionSec < 5) return 0;
  if (durationSec && positionSec > durationSec - 5) return 0;
  return positionSec;
}
