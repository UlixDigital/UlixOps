/**
 * Fire-and-forget work (approved bulk actions, deployments, syncs) must never become an
 * unhandled rejection: under Node 24 that kills the whole API (A225). Only the error name is
 * logged, never its message, so a stray secret in an error cannot reach the logs.
 */
export function logBackgroundError(label: string): (error: unknown) => void {
  return (error) => {
    console.error(
      JSON.stringify({
        level: "error",
        msg: `${label} failed`,
        error: error instanceof Error ? error.name : typeof error,
      }),
    );
  };
}
