/**
 * use-asr — orchestration hook tying ASR config + mic capture + WebSocket client
 * + fallback VAD into a small state machine the composer drives.
 *
 * Modes:
 *   - "push"       : single utterance. Partial text streams to the caller; the
 *                    final segment commits. Caller decides what to do with text.
 *   - "continuous" : hands-free. Local+server VAD segments speech; each finalized
 *                    segment is delivered via onUtterance so the caller can send.
 *
 * The caller wires onPartial → fill the draft live, and onUtterance → commit
 * (push: leave in draft; continuous: send).
 */
import { useCallback, useEffect, useRef, useState } from "react";

import { useAccountId } from "@/react-app/domains/auth/auth-provider";
import { isAsrConfigured, readAsrConfig } from "./asr-config";
import { startAsrAudioCapture, type AsrAudioCapture } from "./asr-audio";
import { openAsrClient, type AsrClient } from "./asr-client";
import { createVad } from "./asr-vad";
import { createAsrWavRecorder, isAsrWavDebugEnabled, type AsrWavRecorder } from "./asr-wav-debug";

export type AsrMode = "push" | "continuous";
export type AsrStatus = "idle" | "connecting" | "listening" | "error" | "unconfigured";

export type UseAsrOptions = {
  /** Live partial text for the current utterance (realtime display). */
  onPartial?: (text: string) => void;
  /** A finalized utterance segment (non-empty, trimmed). */
  onUtterance?: (text: string, mode: AsrMode) => void;
  onError?: (message: string) => void;
};

export type UseAsr = {
  status: AsrStatus;
  mode: AsrMode | null;
  configured: boolean;
  /** Begin a session in the given mode (idempotent for the same mode). */
  start: (mode: AsrMode) => Promise<void>;
  /** Stop the session and release the mic. */
  stop: () => void;
  /** Whether a session is active. */
  active: boolean;
};

// monotonic-ish clock without Date.now in hot paths is unnecessary here; use
// performance.now for VAD timing.
function now(): number {
  return typeof performance !== "undefined" ? performance.now() : 0;
}

export function useAsr(opts: UseAsrOptions): UseAsr {
  const accountId = useAccountId();
  const [status, setStatus] = useState<AsrStatus>("idle");
  const [mode, setMode] = useState<AsrMode | null>(null);
  const [configured, setConfigured] = useState(true);

  // Live refs (avoid stale closures inside long-lived audio/ws callbacks).
  const audioRef = useRef<AsrAudioCapture | null>(null);
  const clientRef = useRef<AsrClient | null>(null);
  const vadRef = useRef<ReturnType<typeof createVad> | null>(null);
  const modeRef = useRef<AsrMode | null>(null);
  const partialRef = useRef("");
  const finalRef = useRef("");
  const wavRef = useRef<AsrWavRecorder | null>(null);
  const optsRef = useRef(opts);
  optsRef.current = opts;

  // Reflect configuration state for the button's enabled/disabled look.
  useEffect(() => {
    let alive = true;
    void readAsrConfig(accountId).then((cfg) => {
      if (alive) setConfigured(isAsrConfigured(cfg.wsUrl));
    });
    return () => {
      alive = false;
    };
  }, [accountId]);

  const teardown = useCallback(() => {
    try {
      clientRef.current?.close();
    } catch {
      /* ignore */
    }
    clientRef.current = null;
    void audioRef.current?.stop();
    audioRef.current = null;
    vadRef.current = null;
    modeRef.current = null;
    partialRef.current = "";
    finalRef.current = "";
    wavRef.current = null;
  }, []);

  const stop = useCallback(() => {
    // Flush any trailing segment, then close everything.
    try {
      vadRef.current?.flush(now());
    } catch {
      /* ignore */
    }
    // Diagnostic: export exactly what we sent to the ASR server, for listening.
    try {
      if (wavRef.current && wavRef.current.sampleCount() > 0) wavRef.current.download();
    } catch {
      /* ignore */
    }
    teardown();
    setMode(null);
    setStatus("idle");
  }, [teardown]);

  /** Commit the current segment's text (offline-final preferred, else partial). */
  const commitSegment = useCallback(() => {
    const text = (finalRef.current || partialRef.current).trim();
    partialRef.current = "";
    finalRef.current = "";
    if (text) optsRef.current.onUtterance?.(text, modeRef.current ?? "push");
  }, []);

  const start = useCallback(
    async (nextMode: AsrMode) => {
      if (modeRef.current === nextMode && status === "listening") return;
      // Restart cleanly if switching modes.
      teardown();
      setStatus("connecting");

      const cfg = await readAsrConfig(accountId);
      if (!isAsrConfigured(cfg.wsUrl)) {
        setConfigured(false);
        setStatus("unconfigured");
        optsRef.current.onError?.("请在设置 → 系统设置配置语音识别地址");
        return;
      }
      setConfigured(true);
      modeRef.current = nextMode;
      setMode(nextMode);

      // VAD: in continuous mode it segments utterances; in push mode it only
      // helps detect the trailing silence to auto-finalize one utterance.
      vadRef.current = createVad({
        onEvent: (event) => {
          if (event === "speech-end") {
            clientRef.current?.endUtterance();
            // Give the server a moment to emit the offline-final; commit on the
            // next final, but also fall back to committing the partial here for
            // continuous mode so a missed final still sends.
            if (modeRef.current === "continuous") {
              // commit slightly deferred so a late offline-final can land first
              setTimeout(() => commitSegment(), 350);
            }
          }
        },
      });

      let client: AsrClient;
      try {
        client = await openAsrClient({
          wsUrl: cfg.wsUrl,
          callbacks: {
            onPartial: (text) => {
              partialRef.current = text;
              optsRef.current.onPartial?.(text);
            },
            onFinal: (text) => {
              if (text) finalRef.current = text;
              // push mode commits on the offline-final of its single utterance.
              if (modeRef.current === "push") commitSegment();
            },
            onVad: (speaking) => {
              vadRef.current?.setServerSpeaking(speaking, now());
            },
            onError: () => {
              optsRef.current.onError?.("语音识别连接出错");
              stop();
              setStatus("error");
            },
            onClose: () => {
              // Unexpected close while listening → surface as idle.
              if (modeRef.current) {
                teardown();
                setMode(null);
                setStatus("idle");
              }
            },
          },
        });
      } catch (error) {
        teardown();
        setMode(null);
        setStatus("error");
        optsRef.current.onError?.(
          error instanceof Error ? error.message : "无法连接语音识别服务",
        );
        return;
      }
      clientRef.current = client;

      // Diagnostic recorder: capture the exact 16k frames sent to the server.
      wavRef.current = isAsrWavDebugEnabled() ? createAsrWavRecorder() : null;

      try {
        audioRef.current = await startAsrAudioCapture({
          onFrame: (frame) => {
            clientRef.current?.sendFrame(frame);
            vadRef.current?.pushFrame(frame, now());
            wavRef.current?.push(frame);
          },
          onError: () => optsRef.current.onError?.("麦克风采集失败"),
        });
      } catch (error) {
        teardown();
        setMode(null);
        setStatus("error");
        optsRef.current.onError?.(
          error instanceof Error ? error.message : "无法访问麦克风",
        );
        return;
      }

      setStatus("listening");
    },
    [accountId, status, teardown, stop, commitSegment],
  );

  // Release everything on unmount.
  useEffect(() => () => teardown(), [teardown]);

  return {
    status,
    mode,
    configured,
    start,
    stop,
    active: status === "listening" || status === "connecting",
  };
}
