/**
 * ASR WebSocket client (protocol per asrapi.docx).
 *
 * Lifecycle: connect → {type:"start", ...config} → repeated
 * {type:"infer", data:<base64 int16/16k/mono>} → {type:"ondefined"} at utterance
 * end → close. Server replies with {mode, text, text_online, interrupt, ...}:
 *   - mode "2pass-online"  → realtime partial (preferred for live display)
 *   - mode "2pass-offline" → stabilized final for the segment
 *   - interrupt:true       → server-side VAD detected human voice
 */

export type AsrStartConfig = {
  chunk_size?: number[];
  itn?: boolean;
  remove_duplicate?: boolean;
  ns_type?: number;
  offline_engine?: string;
  device_type?: string;
  voiceprint_enabled?: boolean;
};

// Aligned with the working官方 Python sample (asr_client_reconstruction…jiutian):
//   send {type:"start", offline_engine:"JiuTianProMax"}
//   then {type:"setting", ns_type:0, voiceprint_enabled:false}
// The sample keeps `start` minimal (engine only) and ALWAYS follows with a
// `setting` message — the server appears to need both to initialize decoding.
const DEFAULT_START_CONFIG: AsrStartConfig = {
  offline_engine: "JiuTianProMax",
};

const DEFAULT_SETTING = {
  ns_type: 0,
  voiceprint_enabled: false,
};

export type AsrClientCallbacks = {
  /** Realtime partial text (mode 2pass-online). */
  onPartial?: (text: string) => void;
  /** Stabilized final text for a segment (mode 2pass-offline). */
  onFinal?: (text: string) => void;
  /** Server VAD: speaking=true when human voice detected (interrupt). */
  onVad?: (speaking: boolean) => void;
  /** Socket open + start sent. */
  onOpen?: () => void;
  onError?: (error: Error) => void;
  onClose?: () => void;
};

function int16ToBase64(frame: Int16Array): string {
  const bytes = new Uint8Array(frame.buffer, frame.byteOffset, frame.byteLength);
  let binary = "";
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(binary);
}

type ServerMessage = {
  mode?: string;
  text?: string;
  text_online?: string;
  interrupt?: boolean;
  bg?: string;
  ed?: string;
};

export type AsrClient = {
  /** Send one 16k mono int16 frame. No-op until the socket is open. */
  sendFrame: (frame: Int16Array) => void;
  /** Signal end of the current utterance (server flushes the final segment). */
  endUtterance: () => void;
  /** Close the socket and release resources. */
  close: () => void;
  /** Whether the socket is open and `start` has been acknowledged-by-send. */
  isReady: () => boolean;
};

/**
 * Open an ASR session against `wsUrl`. Resolves once the socket is open and the
 * start command has been sent; rejects on connect failure / timeout.
 */
export function openAsrClient(opts: {
  wsUrl: string;
  config?: AsrStartConfig;
  callbacks: AsrClientCallbacks;
  connectTimeoutMs?: number;
}): Promise<AsrClient> {
  const { wsUrl, callbacks } = opts;
  return new Promise<AsrClient>((resolve, reject) => {
    let ws: WebSocket;
    try {
      ws = new WebSocket(wsUrl);
    } catch (error) {
      reject(error instanceof Error ? error : new Error("无法创建语音识别连接"));
      return;
    }
    ws.binaryType = "arraybuffer";

    let ready = false;
    let settled = false;
    const timeout = setTimeout(() => {
      if (settled) return;
      settled = true;
      try {
        ws.close();
      } catch {
        /* ignore */
      }
      reject(new Error("语音识别服务连接超时"));
    }, opts.connectTimeoutMs ?? 8000);

    const client: AsrClient = {
      sendFrame: (frame) => {
        if (ws.readyState !== WebSocket.OPEN) return;
        ws.send(JSON.stringify({ type: "infer", data: int16ToBase64(frame) }));
      },
      endUtterance: () => {
        if (ws.readyState !== WebSocket.OPEN) return;
        ws.send(JSON.stringify({ type: "ondefined" }));
      },
      close: () => {
        try {
          ws.close();
        } catch {
          /* ignore */
        }
      },
      isReady: () => ready && ws.readyState === WebSocket.OPEN,
    };

    ws.onopen = () => {
      clearTimeout(timeout);
      // Session init: start (engine) then setting — mirrors the working sample.
      ws.send(JSON.stringify({ type: "start", ...DEFAULT_START_CONFIG, ...opts.config }));
      ws.send(JSON.stringify({ type: "setting", ...DEFAULT_SETTING }));
      ready = true;
      callbacks.onOpen?.();
      if (!settled) {
        settled = true;
        resolve(client);
      }
    };

    ws.onmessage = (event: MessageEvent) => {
      if (typeof event.data !== "string") return;
      let msg: ServerMessage;
      try {
        msg = JSON.parse(event.data) as ServerMessage;
      } catch {
        return;
      }
      if (typeof msg.interrupt === "boolean") callbacks.onVad?.(msg.interrupt);
      const text = typeof msg.text === "string" ? msg.text : "";
      if (msg.mode === "2pass-offline") {
        callbacks.onFinal?.(text);
      } else if (msg.mode === "2pass-online") {
        callbacks.onPartial?.(text);
      }
    };

    ws.onerror = () => {
      const err = new Error("语音识别连接出错");
      callbacks.onError?.(err);
      if (!settled) {
        settled = true;
        clearTimeout(timeout);
        reject(err);
      }
    };

    ws.onclose = () => {
      clearTimeout(timeout);
      ready = false;
      callbacks.onClose?.();
    };
  });
}
