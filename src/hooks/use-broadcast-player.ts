import { useCallback, useEffect, useRef, useState } from "react";
import {
  ADAPTIVE_ANALYSIS_ALGORITHM,
  type FadeAnalysis,
  type Settings,
  type Track,
} from "@shared/types";
import type { AudioFallbackReason } from "@shared/diagnostics";
import {
  createAudioDiagnosticReporter,
  diagnosticFileName,
  roundDiagnosticNumber,
} from "@/lib/audio-diagnostics";
import { createGainCurves, planEnvelope } from "@/lib/envelope";
import {
  AUDIO_WORKLET_FALLBACK_NOTICE,
  createBroadcastDspSettings,
  loadBroadcastDspNodeOrNull,
  planShortTermAutomation,
} from "@/lib/audio-enhancement";
import type { BroadcastDspWorkletOutputMessage } from "@/worklets/broadcast-dsp";
import { CONTROL_FADE_SECONDS } from "@/lib/control-fade";
import { ENDING_ECHO, planEndingEcho } from "@/lib/ending-echo";
import { planAutoGap } from "@/lib/transition";
import { clamp } from "@/lib/utils";

export type PlayerStatus = "idle" | "analyzing" | "playing" | "paused" | "gap" | "stopping";

export interface PlayerSnapshot {
  status: PlayerStatus;
  enabled: boolean;
  currentTrackId: string | null;
  currentTime: number;
  duration: number;
  gapRemaining: number;
  error: string | null;
  notice: string | null;
}

interface AnalysisResult {
  duration: number;
  analysis: FadeAnalysis;
}

interface EndingEchoGraph {
  input: GainNode;
  output: GainNode;
  feedback: GainNode;
}

const INITIAL_SNAPSHOT: PlayerSnapshot = {
  status: "idle",
  enabled: false,
  currentTrackId: null,
  currentTime: 0,
  duration: 0,
  gapRemaining: 0,
  error: null,
  notice: null,
};

function diagnosticErrorMessage(error: unknown): string | undefined {
  if (error === undefined) return undefined;
  const message = error instanceof Error ? error.message : String(error);
  return message.replace(/[\x00-\x1f\x7f]+/g, " ").trim().slice(0, 160) || undefined;
}

export function useBroadcastPlayer(
  queue: Track[],
  settings: Settings,
  analyze: (track: Track) => Promise<AnalysisResult>,
  onPlayStarted?: (track: Track) => void | Promise<void>,
) {
  const diagnosticsRef = useRef<ReturnType<typeof createAudioDiagnosticReporter> | null>(null);
  diagnosticsRef.current ??= createAudioDiagnosticReporter();
  const diagnostics = diagnosticsRef.current;
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const contextRef = useRef<AudioContext | null>(null);
  const toneFilterRef = useRef<BiquadFilterNode | null>(null);
  const shortTermGainRef = useRef<GainNode | null>(null);
  const gainRef = useRef<GainNode | null>(null);
  const echoRef = useRef<EndingEchoGraph | null>(null);
  const dspRef = useRef<AudioWorkletNode | null>(null);
  const fallbackLimiterRef = useRef<DynamicsCompressorNode | null>(null);
  const graphPromiseRef = useRef<Promise<void> | null>(null);
  const fallbackNoticeRef = useRef<string | null>(null);
  const workletFailureRef = useRef<{
    reason: AudioFallbackReason;
    message?: string;
  } | null>(null);
  const currentTrackRef = useRef<Track | null>(null);
  const analysisRef = useRef<FadeAnalysis | null>(null);
  const queueRef = useRef(queue);
  const settingsRef = useRef(settings);
  const snapshotRef = useRef(INITIAL_SNAPSHOT);
  const generationRef = useRef(0);
  const endingRef = useRef(false);
  const unlockedRef = useRef(false);
  const endTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const gapTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const gapTickerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const actionTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const playTrackRef = useRef<(track: Track) => Promise<void>>(async () => {});
  const finishTrackRef = useRef<() => void>(() => {});
  const scheduleEnvelopeRef = useRef<(resume?: boolean) => void>(() => {});
  const [snapshot, setSnapshot] = useState(INITIAL_SNAPSHOT);

  const update = useCallback((patch: Partial<PlayerSnapshot>) => {
    snapshotRef.current = { ...snapshotRef.current, ...patch };
    setSnapshot(snapshotRef.current);
  }, []);

  const clearTimer = useCallback((ref: { current: ReturnType<typeof setTimeout> | null }) => {
    if (ref.current) clearTimeout(ref.current);
    ref.current = null;
  }, []);

  const clearPlaybackTimers = useCallback(() => {
    clearTimer(endTimerRef);
    clearTimer(gapTimerRef);
    clearTimer(actionTimerRef);
    if (gapTickerRef.current) clearInterval(gapTickerRef.current);
    gapTickerRef.current = null;
  }, [clearTimer]);

  const targetVolume = useCallback(() => {
    const track = currentTrackRef.current;
    const baseVolume = clamp(track?.volume ?? settingsRef.current.globalVolume, 0, 1);
    const loudnessGain = 10 ** ((track?.analysis?.loudnessGainDb ?? 0) / 20);
    return baseVolume * loudnessGain;
  }, []);

  const resetTone = useCallback(() => {
    const context = contextRef.current;
    const filter = toneFilterRef.current;
    if (!context || !filter) return;
    filter.frequency.cancelScheduledValues(context.currentTime);
    filter.frequency.setValueAtTime(20000, context.currentTime);
  }, []);

  const handleDspMessage = useCallback((event: MessageEvent<BroadcastDspWorkletOutputMessage>) => {
    const message = event.data;
    if (message?.type === "configured") {
      if (!message.trackId) return;
      const track = currentTrackRef.current?.id === message.trackId
        ? currentTrackRef.current
        : queueRef.current.find((item) => item.id === message.trackId);
      diagnostics.report({
        event: "audio.config",
        trackId: message.trackId,
        fileName: diagnosticFileName(track?.originalName ?? "unknown"),
        audioEnhancementEnabled: message.audioEnhancementEnabled,
        shortTermLeveling: message.shortTermLeveling,
        busCompression: message.config.busCompression,
        multiband: message.config.multiband,
        deEsser: message.config.deEsser,
        highPassHz: message.config.highPassHz,
        widthGainDb: message.config.widthGainDb,
        truePeakCeilingDbtp: message.config.truePeakCeilingDbtp,
        latencySamples: message.latencySamples,
        latencyMs: roundDiagnosticNumber(message.latencySamples * 1000 / message.sampleRate),
        sampleRate: message.sampleRate,
      });
      return;
    }
    if (message?.type !== "metrics") return;
    const track = message.trackId === null
      ? null
      : currentTrackRef.current?.id === message.trackId
      ? currentTrackRef.current
      : queueRef.current.find((item) => item.id === message.trackId);
    const metrics = message.metrics;
    diagnostics.report({
      event: "dsp.metrics",
      trackId: message.trackId,
      ...(track ? { fileName: diagnosticFileName(track.originalName) } : {}),
      reason: message.reason,
      sampleRate: message.sampleRate,
      frames: metrics.frames,
      limiterGainReductionDb: roundDiagnosticNumber(metrics.limiterGainReductionDb),
      limiterMaxGainReductionDb: roundDiagnosticNumber(metrics.limiterMaxGainReductionDb),
      limiterActiveFrames: metrics.limiterActiveFrames,
      busGainReductionDb: roundDiagnosticNumber(metrics.busGainReductionDb),
      busMaxGainReductionDb: roundDiagnosticNumber(metrics.busMaxGainReductionDb),
      busActiveFrames: metrics.busActiveFrames,
      multibandGainReductionDb: roundDiagnosticNumber(metrics.multibandGainReductionDb),
      multibandMaxGainReductionDb: roundDiagnosticNumber(metrics.multibandMaxGainReductionDb),
      multibandActiveFrames: metrics.multibandActiveFrames,
      deEsserGainReductionDb: roundDiagnosticNumber(metrics.deEsserGainReductionDb),
      deEsserMaxGainReductionDb: roundDiagnosticNumber(metrics.deEsserMaxGainReductionDb),
      deEsserActiveFrames: metrics.deEsserActiveFrames,
      truePeakCeilingDbtp: metrics.truePeakCeilingDbtp,
      outputPeakDbfs: roundDiagnosticNumber(metrics.outputPeakDbfs),
      outputOverFullScaleFrames: metrics.outputOverFullScaleFrames,
    });
  }, [diagnostics]);

  const configureDsp = useCallback(() => {
    const dsp = dspRef.current;
    if (!dsp) return;
    const current = settingsRef.current;
    dsp.port.postMessage({
      type: "configure",
      config: createBroadcastDspSettings(current, analysisRef.current),
      trackId: currentTrackRef.current?.id ?? null,
      audioEnhancementEnabled: current.audioEnhancementEnabled,
      shortTermLeveling: current.shortTermLeveling,
    });
  }, []);

  const resetDsp = useCallback(() => {
    dspRef.current?.port.postMessage({ type: "reset" });
  }, []);

  const scheduleShortTermGain = useCallback(() => {
    const audio = audioRef.current;
    const context = contextRef.current;
    const shortTermGain = shortTermGainRef.current;
    const track = currentTrackRef.current;
    if (!context || !shortTermGain) return;
    const now = context.currentTime;
    shortTermGain.gain.cancelScheduledValues(now);
    if (!audio || !track) {
      shortTermGain.gain.setValueAtTime(1, now);
      return;
    }

    const currentTime = Number.isFinite(audio.currentTime) ? audio.currentTime : 0;
    const duration = Number.isFinite(audio.duration) ? audio.duration : track.duration ?? 0;
    const analyzedEnd = analysisRef.current?.effectiveEnd ?? 0;
    const effectiveEnd = analyzedEnd > currentTime ? analyzedEnd : duration;
    const points = planShortTermAutomation({
      settings: settingsRef.current,
      envelope: analysisRef.current?.shortTermGain,
      currentTime,
      effectiveEnd,
    });
    points.forEach((point, index) => {
      const at = now + Math.max(0, point.trackTime - currentTime);
      if (index === 0) {
        shortTermGain.gain.setValueAtTime(point.gain, at);
      } else {
        shortTermGain.gain.linearRampToValueAtTime(point.gain, at);
      }
    });
    let minimumGain = Number.POSITIVE_INFINITY;
    let maximumGain = Number.NEGATIVE_INFINITY;
    for (const point of points) {
      minimumGain = Math.min(minimumGain, point.gain);
      maximumGain = Math.max(maximumGain, point.gain);
    }
    diagnostics.report({
      event: "audio.shortTermGain",
      trackId: track.id,
      fileName: diagnosticFileName(track.originalName),
      points: points.length,
      minGainDb: roundDiagnosticNumber(20 * Math.log10(minimumGain)),
      maxGainDb: roundDiagnosticNumber(20 * Math.log10(maximumGain)),
      startTrackTime: roundDiagnosticNumber(points[0]?.trackTime ?? currentTime),
      endTrackTime: roundDiagnosticNumber(points.at(-1)?.trackTime ?? currentTime),
    });
  }, [diagnostics]);

  const silenceEcho = useCallback(() => {
    const context = contextRef.current;
    const echo = echoRef.current;
    if (!context || !echo) return;
    const now = context.currentTime;
    for (const param of [echo.input.gain, echo.output.gain, echo.feedback.gain]) {
      param.cancelScheduledValues(now);
      param.setValueAtTime(0, now);
    }
  }, []);

  const resetEcho = useCallback((flushSeconds: number) => {
    const context = contextRef.current;
    const echo = echoRef.current;
    if (!context || !echo) return;
    const now = context.currentTime;
    const restoredAt = now + flushSeconds;
    echo.input.gain.cancelScheduledValues(now);
    echo.input.gain.setValueAtTime(0, now);
    echo.feedback.gain.cancelScheduledValues(now);
    echo.feedback.gain.setValueAtTime(0, now);
    echo.feedback.gain.setValueAtTime(ENDING_ECHO.feedback, restoredAt);
    echo.output.gain.cancelScheduledValues(now);
    echo.output.gain.setValueAtTime(0, now);
    echo.output.gain.setValueAtTime(0, now + Math.max(0, flushSeconds - 0.03));
    echo.output.gain.linearRampToValueAtTime(1, restoredAt);
  }, []);

  const fadeEcho = useCallback((duration: number) => {
    const context = contextRef.current;
    const echo = echoRef.current;
    if (!context || !echo) return;
    const now = context.currentTime;
    echo.input.gain.cancelScheduledValues(now);
    echo.input.gain.setValueAtTime(0, now);
    for (const param of [echo.output.gain, echo.feedback.gain]) {
      const startGain = param.value;
      param.cancelScheduledValues(now);
      param.setValueAtTime(startGain, now);
      param.linearRampToValueAtTime(0, now + duration);
    }
  }, []);

  const nextTrack = useCallback(() => {
    const tracks = queueRef.current;
    const current = currentTrackRef.current;
    if (!current || tracks.length === 0) return null;
    const index = tracks.findIndex((track) => track.id === current.id);
    if (settingsRef.current.mode === "shuffle" && tracks.length > 1) {
      const candidates = tracks.filter((track) => track.id !== current.id);
      return candidates[Math.floor(Math.random() * candidates.length)];
    }
    if (index < 0) return tracks[0];
    if (index === tracks.length - 1 && settingsRef.current.mode === "sequence") return null;
    return tracks[(index + 1) % tracks.length];
  }, []);

  const scheduleEnvelope = useCallback((resume = false) => {
    const audio = audioRef.current;
    const context = contextRef.current;
    const toneFilter = toneFilterRef.current;
    const gain = gainRef.current;
    const track = currentTrackRef.current;
    if (!audio || !context || !toneFilter || !gain || !track || audio.paused) return;

    configureDsp();
    scheduleShortTermGain();
    clearTimer(endTimerRef);
    const now = context.currentTime;
    const duration = Number.isFinite(audio.duration) ? audio.duration : track.duration ?? 0;
    const analyzedEnd = analysisRef.current?.effectiveEnd ?? 0;
    const effectiveEnd = analyzedEnd > audio.currentTime ? analyzedEnd : duration;
    const remaining = Math.max(0.05, effectiveEnd - audio.currentTime);
    const echoPlan = planEndingEcho(remaining);
    resetEcho(echoPlan.flushSeconds);
    const plan = planEnvelope({
      remaining,
      targetGain: targetVolume(),
      fadeIn: track.fadeInSeconds ?? analysisRef.current?.suggestedFadeInSeconds ?? settingsRef.current.fadeInSeconds,
      currentGain: gain.gain.value,
      resume,
      analysis: analysisRef.current,
    });
    const curves = createGainCurves(
      plan,
      analysisRef.current?.reason ?? "fallback",
      analysisRef.current?.energyTrend,
    );

    gain.gain.cancelScheduledValues(now);
    gain.gain.setValueAtTime(plan.startGain, now);
    if (plan.attack > 0) {
      gain.gain.setValueCurveAtTime(curves.attack, now, plan.attack);
    }
    gain.gain.setValueCurveAtTime(
      curves.release,
      now + plan.fadeStart,
      plan.release,
    );

    const toneStart = clamp(toneFilter.frequency.value, 20, 20000);
    toneFilter.frequency.cancelScheduledValues(now);
    if (plan.toneEndHz) {
      toneFilter.frequency.setValueAtTime(toneStart, now);
      toneFilter.frequency.setValueAtTime(toneStart, now + plan.fadeStart);
      toneFilter.frequency.exponentialRampToValueAtTime(
        plan.toneEndHz,
        now + plan.fadeStart + plan.release,
      );
    } else {
      toneFilter.frequency.setValueAtTime(20000, now);
    }

    const echo = echoRef.current;
    if (echo) {
      const echoStart = now + plan.fadeStart;
      echo.input.gain.setValueAtTime(0, echoStart);
      echo.input.gain.linearRampToValueAtTime(1, echoStart + Math.min(0.05, plan.release));
      echo.input.gain.setValueAtTime(0, now + echoPlan.mainEnd);
      echo.output.gain.setValueAtTime(1, now + echoPlan.mainEnd);
      echo.output.gain.setValueAtTime(1, now + echoPlan.tailFadeStart);
      echo.output.gain.linearRampToValueAtTime(0, now + echoPlan.finishAt);
      echo.feedback.gain.setValueAtTime(ENDING_ECHO.feedback, now + echoPlan.tailFadeStart);
      echo.feedback.gain.linearRampToValueAtTime(0, now + echoPlan.finishAt);
    }

    endTimerRef.current = setTimeout(
      () => finishTrackRef.current(),
      echoPlan.finishAt * 1000 + 80,
    );
  }, [clearTimer, configureDsp, resetEcho, scheduleShortTermGain, targetVolume]);

  scheduleEnvelopeRef.current = scheduleEnvelope;

  const beginGap = useCallback((track: Track) => {
    clearTimer(gapTimerRef);
    if (gapTickerRef.current) clearInterval(gapTickerRef.current);
    const gap = planAutoGap(currentTrackRef.current, track, settingsRef.current.gapSeconds);
    const endsAt = Date.now() + gap * 1000;
    update({ status: "gap", gapRemaining: gap });
    if (gap <= 0) {
      void playTrackRef.current(track);
      return;
    }
    gapTickerRef.current = setInterval(() => {
      update({ gapRemaining: Math.max(0, (endsAt - Date.now()) / 1000) });
    }, 200);
    gapTimerRef.current = setTimeout(() => {
      if (gapTickerRef.current) clearInterval(gapTickerRef.current);
      gapTickerRef.current = null;
      update({ gapRemaining: 0 });
      void playTrackRef.current(track);
    }, gap * 1000);
  }, [clearTimer, update]);

  const finishTrack = useCallback(() => {
    if (endingRef.current || !currentTrackRef.current || snapshotRef.current.status === "gap") return;
    endingRef.current = true;
    clearTimer(endTimerRef);
    const audio = audioRef.current;
    const gain = gainRef.current;
    const context = contextRef.current;
    audio?.pause();
    if (gain && context) {
      gain.gain.cancelScheduledValues(context.currentTime);
      gain.gain.setValueAtTime(0, context.currentTime);
    }
    silenceEcho();
    update({ currentTime: analysisRef.current?.effectiveEnd ?? audio?.currentTime ?? 0 });
    const next = nextTrack();
    endingRef.current = false;
    if (next) {
      beginGap(next);
    } else {
      update({ status: "idle", gapRemaining: 0 });
    }
  }, [beginGap, clearTimer, nextTrack, silenceEcho, update]);

  finishTrackRef.current = finishTrack;

  const ensureGraph = useCallback(async () => {
    if (graphPromiseRef.current) return graphPromiseRef.current;
    const task = (async () => {
      const audio = audioRef.current;
      if (!audio) throw new Error("播放器尚未准备好");
      let context = contextRef.current;
      if (!context) {
        context = new AudioContext();
        const source = context.createMediaElementSource(audio);
        const toneFilter = context.createBiquadFilter();
        const shortTermGain = context.createGain();
        const gain = context.createGain();
        toneFilter.type = "lowpass";
        toneFilter.frequency.value = 20000;
        toneFilter.Q.value = 0.2;
        shortTermGain.gain.value = 1;
        source.connect(toneFilter);
        toneFilter.connect(shortTermGain);
        shortTermGain.connect(gain);

        const echoInput = context.createGain();
        const echoOutput = context.createGain();
        const delay = context.createDelay(1);
        const feedback = context.createGain();
        const damping = context.createBiquadFilter();
        const wet = context.createGain();
        echoInput.gain.value = 0;
        echoOutput.gain.value = 0;
        feedback.gain.value = 0;
        delay.delayTime.value = ENDING_ECHO.delaySeconds;
        damping.type = "lowpass";
        damping.frequency.value = ENDING_ECHO.dampingHz;
        damping.Q.value = 0.2;
        wet.gain.value = ENDING_ECHO.wetGain;
        gain.connect(echoInput);
        echoInput.connect(delay);
        delay.connect(wet);
        wet.connect(echoOutput);
        delay.connect(damping);
        damping.connect(feedback);
        feedback.connect(delay);

        contextRef.current = context;
        toneFilterRef.current = toneFilter;
        shortTermGainRef.current = shortTermGain;
        gainRef.current = gain;
        echoRef.current = { input: echoInput, output: echoOutput, feedback };
      }

      const gain = gainRef.current;
      const echo = echoRef.current;
      if (!gain || !echo) throw new Error("音频图初始化失败");
      // Start the gesture-gated resume before awaiting the Worklet module.
      if (context.state === "suspended") await context.resume();
      if (!dspRef.current && !fallbackLimiterRef.current) {
        const worklet = await loadBroadcastDspNodeOrNull(context, (reason, error) => {
          workletFailureRef.current = {
            reason,
            ...(diagnosticErrorMessage(error)
              ? { message: diagnosticErrorMessage(error) }
              : {}),
          };
        });
        if (worklet) {
          try {
            worklet.port.onmessage = handleDspMessage;
            gain.connect(worklet);
            echo.output.connect(worklet);
            worklet.connect(context.destination);
            dspRef.current = worklet;
            workletFailureRef.current = null;
            diagnostics.report({ event: "audio.worklet", sampleRate: context.sampleRate });
            configureDsp();
            resetDsp();
          } catch (error) {
            workletFailureRef.current = {
              reason: "worklet-connection-failed",
              ...(diagnosticErrorMessage(error)
                ? { message: diagnosticErrorMessage(error) }
                : {}),
            };
            try { gain.disconnect(worklet); } catch { /* The connection may not exist. */ }
            try { echo.output.disconnect(worklet); } catch { /* The connection may not exist. */ }
            try { worklet.disconnect(); } catch { /* The connection may not exist. */ }
            dspRef.current = null;
          }
        }
        if (!dspRef.current) {
          const limiter = context.createDynamicsCompressor();
          limiter.threshold.value = -1;
          limiter.knee.value = 0;
          limiter.ratio.value = 20;
          limiter.attack.value = 0.001;
          limiter.release.value = 0.12;
          gain.connect(limiter);
          echo.output.connect(limiter);
          limiter.connect(context.destination);
          fallbackLimiterRef.current = limiter;
          fallbackNoticeRef.current = AUDIO_WORKLET_FALLBACK_NOTICE;
          const existingNotice = snapshotRef.current.notice;
          update({
            notice: existingNotice && existingNotice !== AUDIO_WORKLET_FALLBACK_NOTICE
              ? `${AUDIO_WORKLET_FALLBACK_NOTICE}；${existingNotice}`
              : AUDIO_WORKLET_FALLBACK_NOTICE,
          });
          const failure = workletFailureRef.current;
          diagnostics.report({
            event: "audio.fallback",
            reason: failure?.reason ?? "worklet-unavailable",
            ...(failure?.message ? { message: failure.message } : {}),
            sampleRate: context.sampleRate,
          });
        }
      }
      if (context.state === "suspended") await context.resume();
      diagnostics.report({
        event: "audio.graph",
        state: context.state,
        sampleRate: context.sampleRate,
        baseLatency: Number.isFinite(context.baseLatency)
          ? roundDiagnosticNumber(context.baseLatency, 6)
          : null,
        outputLatency: Number.isFinite(context.outputLatency)
          ? roundDiagnosticNumber(context.outputLatency, 6)
          : null,
      });
    })();
    graphPromiseRef.current = task;
    try {
      await task;
    } finally {
      if (graphPromiseRef.current === task) graphPromiseRef.current = null;
    }
  }, [configureDsp, diagnostics, handleDspMessage, resetDsp, update]);

  const playTrack = useCallback(async (track: Track) => {
    const generation = ++generationRef.current;
    clearPlaybackTimers();
    endingRef.current = false;
    audioRef.current?.pause();
    resetDsp();
    silenceEcho();
    const previousContext = contextRef.current;
    const previousGain = gainRef.current;
    if (previousContext && previousGain) {
      previousGain.gain.cancelScheduledValues(previousContext.currentTime);
      previousGain.gain.setValueAtTime(0, previousContext.currentTime);
    }
    currentTrackRef.current = track;
    analysisRef.current = track.analysis;
    update({
      currentTrackId: track.id,
      status: "analyzing",
      currentTime: 0,
      duration: track.duration ?? 0,
      gapRemaining: 0,
      error: null,
      notice: fallbackNoticeRef.current,
    });

    try {
      await ensureGraph();
      let result: AnalysisResult;
      if (track.analysis?.algorithm === ADAPTIVE_ANALYSIS_ALGORITHM && track.duration) {
        result = { duration: track.duration, analysis: track.analysis };
      } else {
        try {
          result = await analyze(track);
        } catch {
          result = {
            duration: track.duration ?? 0,
            analysis: {
              effectiveEnd: track.duration ?? 0,
              fadeOutSeconds: 4,
              trailingSilence: 0,
              endingRms: 0,
              energyTrend: 0,
              startAt: 0,
              suggestedFadeInSeconds: settingsRef.current.fadeInSeconds,
              bpm: null,
              beatAligned: false,
              integratedLufs: null,
              truePeakDbtp: null,
              loudnessRange: null,
              loudnessGainDb: 0,
              audioLogoStart: null,
              audioLogoEnd: null,
              reason: "fallback",
              analyzedAt: new Date().toISOString(),
              algorithm: ADAPTIVE_ANALYSIS_ALGORITHM,
            },
          };
          const analysisNotice = "智能分析不可用，本次使用 4 秒平滑安全收尾";
          update({
            notice: fallbackNoticeRef.current
              ? `${fallbackNoticeRef.current}；${analysisNotice}`
              : analysisNotice,
          });
        }
      }
      if (generation !== generationRef.current) return;
      currentTrackRef.current = { ...track, duration: result.duration, analysis: result.analysis };
      analysisRef.current = result.analysis;
      configureDsp();
      update({ duration: result.duration });

      const audio = audioRef.current;
      const gain = gainRef.current;
      const context = contextRef.current;
      if (!audio || !gain || !context) return;
      resetTone();
      audio.src = `/api/media/${track.id}`;
      audio.load();
      gain.gain.cancelScheduledValues(context.currentTime);
      gain.gain.setValueAtTime(0, context.currentTime);
      const knownDuration = Number.isFinite(audio.duration) ? audio.duration : result.duration;
      const startAt = clamp(result.analysis.startAt ?? 0, 0, Math.max(0, knownDuration - 0.05));
      if (startAt > 0) audio.currentTime = startAt;
      await audio.play();
      if (generation !== generationRef.current) {
        audio.pause();
        return;
      }
      void onPlayStarted?.(currentTrackRef.current ?? track);
      update({ status: "playing", enabled: true, duration: audio.duration || result.duration });
      scheduleEnvelope(false);
    } catch (cause) {
      if (generation !== generationRef.current) return;
      const message = cause instanceof Error ? cause.message : "音频播放失败";
      update({ error: message, status: "idle" });
    }
  }, [analyze, clearPlaybackTimers, configureDsp, ensureGraph, onPlayStarted, resetDsp, resetTone, scheduleEnvelope, silenceEcho, update]);

  playTrackRef.current = playTrack;

  const enableAndPlay = useCallback(async (track: Track) => {
    if (unlockedRef.current) {
      await playTrack(track);
      return;
    }
    const generation = ++generationRef.current;
    update({ enabled: true, status: "analyzing", currentTrackId: track.id, error: null });
    try {
      await ensureGraph();
      const audio = audioRef.current;
      const gain = gainRef.current;
      const context = contextRef.current;
      if (!audio || !gain || !context) return;
      audio.src = `/api/media/${track.id}`;
      gain.gain.setValueAtTime(0, context.currentTime);
      await audio.play();
      audio.pause();
      audio.currentTime = 0;
      unlockedRef.current = true;
      if (generation === generationRef.current) await playTrack(track);
    } catch (cause) {
      update({
        enabled: false,
        status: "idle",
        error: cause instanceof Error ? cause.message : "浏览器未允许播放，请再次点击启用广播",
      });
    }
  }, [ensureGraph, playTrack, update]);

  const pause = useCallback(() => {
    clearTimer(endTimerRef);
    clearTimer(actionTimerRef);
    const audio = audioRef.current;
    const context = contextRef.current;
    const gain = gainRef.current;
    if (!audio || audio.paused) {
      silenceEcho();
      update({ status: "paused" });
      return;
    }
    if (!context || !gain) {
      audio.pause();
      silenceEcho();
      update({ status: "paused" });
      return;
    }
    const now = context.currentTime;
    const startGain = gain.gain.value;
    gain.gain.cancelScheduledValues(now);
    gain.gain.setValueAtTime(startGain, now);
    gain.gain.linearRampToValueAtTime(0, now + CONTROL_FADE_SECONDS);
    fadeEcho(CONTROL_FADE_SECONDS);
    update({ status: "paused" });
    const generation = generationRef.current;
    actionTimerRef.current = setTimeout(() => {
      if (generation !== generationRef.current) return;
      audio.pause();
      silenceEcho();
      actionTimerRef.current = null;
    }, CONTROL_FADE_SECONDS * 1000);
  }, [clearTimer, fadeEcho, silenceEcho, update]);

  const resume = useCallback(async () => {
    clearTimer(actionTimerRef);
    try {
      await ensureGraph();
      const audio = audioRef.current;
      if (!audio || !currentTrackRef.current) return;
      await audio.play();
      update({ status: "playing", error: null });
      scheduleEnvelope(true);
    } catch (cause) {
      update({ error: cause instanceof Error ? cause.message : "恢复播放失败" });
    }
  }, [clearTimer, ensureGraph, scheduleEnvelope, update]);

  const seek = useCallback((time: number) => {
    const audio = audioRef.current;
    const track = currentTrackRef.current;
    if (!audio || !track) return;
    const end = analysisRef.current?.effectiveEnd || audio.duration || 0;
    audio.currentTime = clamp(time, 0, Math.max(0, end - 0.05));
    resetDsp();
    diagnostics.report({
      event: "audio.seek",
      trackId: track.id,
      time: roundDiagnosticNumber(audio.currentTime),
    });
    update({ currentTime: audio.currentTime });
    resetTone();
    if (!audio.paused) {
      scheduleEnvelope(true);
    } else {
      scheduleShortTermGain();
      silenceEcho();
    }
  }, [diagnostics, resetDsp, resetTone, scheduleEnvelope, scheduleShortTermGain, silenceEcho, update]);

  const stop = useCallback(() => {
    const generation = ++generationRef.current;
    clearPlaybackTimers();
    const context = contextRef.current;
    const gain = gainRef.current;
    const audio = audioRef.current;
    if (!context || !gain || !audio || audio.paused) {
      audio?.pause();
      silenceEcho();
      update({ status: "idle", enabled: false, gapRemaining: 0 });
      return;
    }
    update({ status: "stopping", gapRemaining: 0 });
    fadeEcho(1);
    const now = context.currentTime;
    const startGain = gain.gain.value;
    gain.gain.cancelScheduledValues(now);
    gain.gain.setValueAtTime(startGain, now);
    gain.gain.linearRampToValueAtTime(0, now + 1);
    actionTimerRef.current = setTimeout(() => {
      if (generation !== generationRef.current) return;
      audio.pause();
      silenceEcho();
      update({ status: "idle", enabled: false });
    }, 1000);
  }, [clearPlaybackTimers, fadeEcho, silenceEcho, update]);

  const skip = useCallback(() => {
    const next = nextTrack();
    if (!next) {
      stop();
      return;
    }
    const generation = ++generationRef.current;
    clearPlaybackTimers();
    const context = contextRef.current;
    const gain = gainRef.current;
    const audio = audioRef.current;
    if (!context || !gain || !audio || audio.paused) {
      beginGap(next);
      return;
    }
    const now = context.currentTime;
    const startGain = gain.gain.value;
    gain.gain.cancelScheduledValues(now);
    gain.gain.setValueAtTime(startGain, now);
    gain.gain.linearRampToValueAtTime(0, now + 0.45);
    fadeEcho(0.45);
    update({ status: "stopping" });
    actionTimerRef.current = setTimeout(() => {
      if (generation !== generationRef.current) return;
      audio.pause();
      silenceEcho();
      beginGap(next);
    }, 450);
  }, [beginGap, clearPlaybackTimers, fadeEcho, nextTrack, silenceEcho, stop, update]);

  useEffect(() => {
    queueRef.current = queue;
    const current = currentTrackRef.current;
    if (current) {
      const fresh = queue.find((track) => track.id === current.id);
      if (fresh) {
        const analysis = current.analysis?.reason === "fallback"
          ? fresh.analysis ?? current.analysis
          : current.analysis ?? fresh.analysis;
        const envelopeChanged = current.volume !== fresh.volume
          || current.fadeInSeconds !== fresh.fadeInSeconds
          || current.analysis !== analysis;
        currentTrackRef.current = { ...fresh, analysis };
        analysisRef.current = analysis;
        if (envelopeChanged) {
          configureDsp();
          if (snapshotRef.current.status === "playing") {
            scheduleEnvelopeRef.current(true);
          } else {
            scheduleShortTermGain();
          }
        }
      }
    }
  }, [configureDsp, queue, scheduleShortTermGain]);

  useEffect(() => {
    settingsRef.current = settings;
    configureDsp();
    if (snapshotRef.current.status === "playing") {
      scheduleEnvelopeRef.current(true);
    } else {
      scheduleShortTermGain();
    }
  }, [configureDsp, scheduleShortTermGain, settings]);

  useEffect(() => {
    const audio = new Audio();
    audio.preload = "auto";
    audioRef.current = audio;
    const onEnded = () => {
      if (!snapshotRef.current.currentTrackId) return;
      clearTimer(endTimerRef);
      endTimerRef.current = setTimeout(
        () => finishTrackRef.current(),
        planEndingEcho(0).finishAt * 1000 + 80,
      );
    };
    const onError = () => {
      if (!snapshotRef.current.currentTrackId || snapshotRef.current.status === "idle") return;
      update({ error: "音频读取失败，将按播放规则继续" });
      finishTrackRef.current();
    };
    audio.addEventListener("ended", onEnded);
    audio.addEventListener("error", onError);
    const ticker = setInterval(() => {
      if (!audio.paused) {
        update({ currentTime: audio.currentTime, duration: audio.duration || snapshotRef.current.duration });
      }
    }, 250);
    return () => {
      generationRef.current += 1;
      clearTimer(endTimerRef);
      clearPlaybackTimers();
      clearInterval(ticker);
      audio.removeEventListener("ended", onEnded);
      audio.removeEventListener("error", onError);
      audio.pause();
      silenceEcho();
      void contextRef.current?.close();
    };
  }, [clearPlaybackTimers, clearTimer, silenceEcho, update]);

  return {
    ...snapshot,
    playTrack: enableAndPlay,
    pause,
    resume,
    seek,
    stop,
    skip,
  };
}
