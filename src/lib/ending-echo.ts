export const ENDING_ECHO = {
  delaySeconds: 0.26,
  feedback: 0.18,
  wetGain: 0.16,
  dampingHz: 4800,
  tailSeconds: 1.1,
} as const;

export function planEndingEcho(remaining: number) {
  const safeRemaining = Math.max(0.05, remaining);
  const tailFadeStart = safeRemaining + ENDING_ECHO.tailSeconds - 0.25;
  return {
    flushSeconds: Math.min(0.34, safeRemaining * 0.25),
    mainEnd: safeRemaining,
    tailFadeStart,
    finishAt: safeRemaining + ENDING_ECHO.tailSeconds,
  };
}

export function endingEchoGainAfterRepeats(repeats: number): number {
  return ENDING_ECHO.wetGain * ENDING_ECHO.feedback ** Math.max(0, repeats);
}
