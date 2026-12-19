import { useCallback, useEffect, useRef, useState } from "react";
import {
  ADAPTIVE_ANALYSIS_ALGORITHM,
  type FadeAnalysis,
  type Settings,
  type Track,
} from "@shared/types";
import { createGainCurves, planEnvelope } from "@/lib/envelope";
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

export function useBroadcastPlayer(
  queue: Track[],
  settings: Settings,
  analyze: (track: Track) => Promise<AnalysisResult>,
) {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const contextRef = useRef<AudioContext | null>(null);
  const toneFilterRef = useRef<BiquadFilterNode | null>(null);
  const gainRef = useRef<GainNode | null>(null);
  const echoRef = useRef<EndingEchoGraph | null>(null);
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
  }, [clearTimer, resetEcho, targetVolume]);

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
    const audio = audioRef.current;
    if (!audio) throw new Error("播放器尚未准备好");
    if (!contextRef.current) {
      const context = new AudioContext();
      const source = context.createMediaElementSource(audio);
      const toneFilter = context.createBiquadFilter();
      const gain = context.createGain();
      const limiter = context.createDynamicsCompressor();
      toneFilter.type = "lowpass";
      toneFilter.frequency.value = 20000;
      toneFilter.Q.value = 0.2;
      limiter.threshold.value = -1;
      limiter.knee.value = 0;
      limiter.ratio.value = 20;
      limiter.attack.value = 0.001;
      limiter.release.value = 0.12;
      source.connect(toneFilter);
      toneFilter.connect(gain);
      gain.connect(limiter);
      limiter.connect(context.destination);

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
      echoOutput.connect(limiter);
      delay.connect(damping);
      damping.connect(feedback);
      feedback.connect(delay);

      contextRef.current = context;
      toneFilterRef.current = toneFilter;
      gainRef.current = gain;
      echoRef.current = { input: echoInput, output: echoOutput, feedback };
    }
    if (contextRef.current.state === "suspended") await contextRef.current.resume();
  }, []);

  const playTrack = useCallback(async (track: Track) => {
    const generation = ++generationRef.current;
    clearPlaybackTimers();
    endingRef.current = false;
    audioRef.current?.pause();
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
      notice: null,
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
              reason: "fallback",
              analyzedAt: new Date().toISOString(),
              algorithm: ADAPTIVE_ANALYSIS_ALGORITHM,
            },
          };
          update({ notice: "智能分析不可用，本次使用 4 秒平滑安全收尾" });
        }
      }
      if (generation !== generationRef.current) return;
      currentTrackRef.current = { ...track, duration: result.duration, analysis: result.analysis };
      analysisRef.current = result.analysis;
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
      update({ status: "playing", enabled: true, duration: audio.duration || result.duration });
      scheduleEnvelope(false);
    } catch (cause) {
      if (generation !== generationRef.current) return;
      const message = cause instanceof Error ? cause.message : "音频播放失败";
      update({ error: message, status: "idle" });
    }
  }, [analyze, clearPlaybackTimers, ensureGraph, resetTone, scheduleEnvelope, silenceEcho, update]);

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
    audioRef.current?.pause();
    silenceEcho();
    update({ status: "paused" });
  }, [clearTimer, silenceEcho, update]);

  const resume = useCallback(async () => {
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
  }, [ensureGraph, scheduleEnvelope, update]);

  const seek = useCallback((time: number) => {
    const audio = audioRef.current;
    if (!audio || !currentTrackRef.current) return;
    const end = analysisRef.current?.effectiveEnd || audio.duration || 0;
    audio.currentTime = clamp(time, 0, Math.max(0, end - 0.05));
    update({ currentTime: audio.currentTime });
    resetTone();
    if (!audio.paused) {
      scheduleEnvelope(true);
    } else {
      silenceEcho();
    }
  }, [resetTone, scheduleEnvelope, silenceEcho, update]);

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
        if (envelopeChanged && snapshotRef.current.status === "playing") {
          scheduleEnvelopeRef.current(true);
        }
      }
    }
  }, [queue]);

  useEffect(() => {
    settingsRef.current = settings;
    if (snapshotRef.current.status === "playing") scheduleEnvelopeRef.current(true);
  }, [settings]);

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
