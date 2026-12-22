// Turn-latency instrumentation: measures the user-perceived gap between the
// moment the user stops speaking and the first AI audio chunk of the reply.
//
// "User stopped speaking" is a client-side proxy (server VAD isn't observable):
// the timestamp of the last mic chunk whose RMS cleared VOICE_RMS_THRESHOLD
// after VOICE_CHUNK_STREAK consecutive voiced chunks (~130ms of sustained voice
// at the worklet's ~43ms cadence — filters keyboard clicks and one-off pops).
//
// The measured number therefore INCLUDES Gemini's end-of-speech silence window
// (silence_duration_ms in the VAD config) — intentionally: it's the gap a
// candidate actually feels.

export const VOICE_RMS_THRESHOLD = 0.015;
export const VOICE_CHUNK_STREAK = 3;

export interface TurnLatency {
    turn: number;
    ms: number;
}

export function createTurnLatencyMeter() {
    let lastVoiceActivityTs = 0;
    let userSpokeSinceLastAiTurn = false;
    let streak = 0;
    const turns: TurnLatency[] = [];

    return {
        // Call on EVERY mic chunk. Voice is only tracked during the user's turn:
        // chunks while the AI speaks or the mic is muted reset the streak, so
        // echo or keyboard noise during playback can't move the timestamp.
        recordMicChunk(rms: number, aiSpeaking: boolean, muted: boolean) {
            if (aiSpeaking || muted) {
                streak = 0;
                return;
            }
            if (rms > VOICE_RMS_THRESHOLD) {
                streak++;
                if (streak >= VOICE_CHUNK_STREAK) {
                    lastVoiceActivityTs = performance.now();
                    userSpokeSinceLastAiTurn = true;
                }
            } else {
                streak = 0;
            }
        },

        // Call when the FIRST audio chunk of an AI turn arrives. No-ops for AI
        // turns with no preceding user speech (intro, reconnect nudge).
        markAiAudioStart() {
            if (!userSpokeSinceLastAiTurn || lastVoiceActivityTs === 0) return;
            const ms = Math.round(performance.now() - lastVoiceActivityTs);
            turns.push({ turn: turns.length + 1, ms });
            userSpokeSinceLastAiTurn = false;
            streak = 0;
            console.log(`⏱ Turn ${turns.length}: ${ms} ms (user stopped speaking → first AI audio)`);
        },

        getTurns(): TurnLatency[] {
            return [...turns];
        },

        logSummary() {
            if (turns.length === 0) {
                console.log("⏱ Latency summary: no measured turns this session");
                return;
            }
            const sorted = turns.map(t => t.ms).sort((a, b) => a - b);
            const avg = Math.round(sorted.reduce((a, b) => a + b, 0) / sorted.length);
            const pick = (p: number) =>
                sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))];
            console.table(turns);
            console.log(
                `⏱ Latency summary — turns: ${turns.length}, avg: ${avg} ms, p50: ${pick(50)} ms, p90: ${pick(90)} ms, max: ${sorted[sorted.length - 1]} ms`
            );
        },
    };
}
