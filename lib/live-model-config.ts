// Central switchboard for the Gemini Live connection.
//
// Model A/B:  NEXT_PUBLIC_GEMINI_LIVE_MODEL=gemini-3.1-flash-live-preview
// Baseline:   NEXT_PUBLIC_GEMINI_LIVE_TUNING=baseline
//             Reverts every latency tuning below to the pre-tuning behavior
//             (dynamic thinking on, default VAD, unpinned compression) while
//             keeping the lib/latency-metrics.ts instrumentation — so honest
//             before/after numbers can be captured on the same build.
//
// NEXT_PUBLIC_ env vars are inlined at build time — restart `next dev` after
// changing them.

const DEFAULT_MODEL = "gemini-2.5-flash-native-audio-preview-12-2025";

// --- VAD (server-side end-of-speech detection) ---
// silence_duration_ms is the main latency knob: how long Gemini waits after the
// user goes quiet before committing the turn and starting to answer. Sweep
// 500/700/1000 against the latency meter; if the AI jumps into thinking pauses,
// raise it (or drop END sensitivity to LOW).
const VAD_SILENCE_DURATION_MS = 700;
const VAD_PREFIX_PADDING_MS = 300; // leading audio kept before detected speech — not a latency lever
const VAD_START_SENSITIVITY = "START_SENSITIVITY_HIGH";
const VAD_END_SENSITIVITY = "END_SENSITIVITY_HIGH";

// --- Context window compression ---
// Compression must stay armed (it lifts the ~15-min audio session cap), but an
// unpinned trigger lets the server run a synchronous compression pass whenever
// it likes — a mid-conversation latency spike. A 30-min interview reaches
// roughly 45-70k of the 128k native-audio window, so a 100k trigger keeps the
// cap lifted while the pass never actually fires.
const COMPRESSION_TRIGGER_TOKENS = 100_000;
const COMPRESSION_TARGET_TOKENS = 50_000;

export type MidSessionTextChannel = "client_content" | "realtime_input";

export interface LiveModelConfig {
    model: string;
    tuningEnabled: boolean;
    thinkingConfig: Record<string, unknown> | null;
    vadConfig: Record<string, unknown> | null;
    contextWindowCompression: Record<string, unknown>;
    midSessionTextChannel: MidSessionTextChannel;
}

export function getLiveModelConfig(): LiveModelConfig {
    const modelName = process.env.NEXT_PUBLIC_GEMINI_LIVE_MODEL || DEFAULT_MODEL;
    const tuningEnabled = process.env.NEXT_PUBLIC_GEMINI_LIVE_TUNING !== "baseline";
    const isV3 = modelName.startsWith("gemini-3");

    return {
        model: `models/${modelName}`,
        tuningEnabled,
        // 2.5 native audio runs dynamic thinking by default — the main source of
        // long-answer TTFT — so cap it to 0. 3.1 uses discrete levels; minimal is
        // its documented default, sent explicitly. If a future preview rejects
        // the field at setup, drop it here and rely on the model default.
        thinkingConfig: !tuningEnabled
            ? null
            : isV3
                ? { thinking_level: "minimal" }
                : { thinking_budget: 0 },
        vadConfig: !tuningEnabled
            ? null
            : {
                automatic_activity_detection: {
                    start_of_speech_sensitivity: VAD_START_SENSITIVITY,
                    end_of_speech_sensitivity: VAD_END_SENSITIVITY,
                    prefix_padding_ms: VAD_PREFIX_PADDING_MS,
                    silence_duration_ms: VAD_SILENCE_DURATION_MS,
                },
            },
        contextWindowCompression: !tuningEnabled
            ? { sliding_window: {} }
            : {
                trigger_tokens: COMPRESSION_TRIGGER_TOKENS,
                sliding_window: { target_tokens: COMPRESSION_TARGET_TOKENS },
            },
        // 2.5 accepts client_content turns throughout the session; 3.1 restricts
        // client_content to initial history — mid-session text must go through
        // realtime_input. (Phase 2 code snapshots will ride this same switch.)
        midSessionTextChannel: isV3 ? "realtime_input" : "client_content",
    };
}
