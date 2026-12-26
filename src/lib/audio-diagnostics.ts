import type { ClientDiagnostic } from "@shared/diagnostics";

export const AUDIO_METRICS_MIN_INTERVAL_MS = 2_500;

type DiagnosticPost = (diagnostic: ClientDiagnostic) => void | Promise<void>;

async function postDiagnostic(diagnostic: ClientDiagnostic): Promise<void> {
  try {
    await fetch("/api/diagnostics", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(diagnostic),
      keepalive: true,
    });
  } catch {
    // Diagnostics are best-effort and must never interrupt audio playback.
  }
}

export function diagnosticFileName(name: string): string {
  const base = name.split(/[\\/]/).filter(Boolean).pop() ?? "unknown";
  const clean = base.replace(/[\x00-\x1f\x7f]/g, "").slice(0, 260);
  return clean || "unknown";
}

export function roundDiagnosticNumber(value: number, digits = 3): number {
  if (!Number.isFinite(value)) return 0;
  const scale = 10 ** digits;
  return Math.round(value * scale) / scale;
}

interface AudioDiagnosticReporterOptions {
  post?: DiagnosticPost;
  now?: () => number;
  metricsIntervalMs?: number;
}

export function createAudioDiagnosticReporter(options: AudioDiagnosticReporterOptions = {}) {
  const post = options.post ?? postDiagnostic;
  const now = options.now ?? (() => Date.now());
  const metricsIntervalMs = options.metricsIntervalMs ?? AUDIO_METRICS_MIN_INTERVAL_MS;
  const signatures = new Map<string, string>();
  let lastMetricsAt = Number.NEGATIVE_INFINITY;

  function send(diagnostic: ClientDiagnostic): void {
    try {
      void Promise.resolve(post(diagnostic)).catch(() => {
        // A rejected diagnostic request must remain invisible to playback.
      });
    } catch {
      // Even a synchronous transport failure is non-critical.
    }
  }

  return {
    report(diagnostic: ClientDiagnostic): boolean {
      if (diagnostic.event === "dsp.metrics") {
        const timestamp = now();
        if (
          diagnostic.reason === "interval" &&
          timestamp - lastMetricsAt < metricsIntervalMs
        ) {
          return false;
        }
        lastMetricsAt = timestamp;
      } else if (diagnostic.event !== "audio.seek") {
        const signature = JSON.stringify(diagnostic);
        if (signatures.get(diagnostic.event) === signature) return false;
        signatures.set(diagnostic.event, signature);
      }
      send(diagnostic);
      return true;
    },
  };
}

export type AudioDiagnosticReporter = ReturnType<typeof createAudioDiagnosticReporter>;
