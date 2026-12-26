import { analyzePcm } from "../lib/audio-analysis";
import type {
  AudioAnalysisWorkerRequest,
  AudioAnalysisWorkerResponse,
} from "../lib/audio-analysis-offload";

const workerScope = self as unknown as {
  onmessage: ((event: MessageEvent<AudioAnalysisWorkerRequest>) => void) | null;
  postMessage: (message: AudioAnalysisWorkerResponse) => void;
};

workerScope.onmessage = (event) => {
  const request = event.data;
  try {
    const channels = request.channels.map((buffer) => new Float32Array(buffer));
    const result = analyzePcm(channels, request.sampleRate, request.duration);
    workerScope.postMessage({ type: "result", id: request.id, result });
  } catch (cause) {
    workerScope.postMessage({
      type: "error",
      id: request.id,
      error: cause instanceof Error ? cause.message : String(cause),
    });
  }
};
