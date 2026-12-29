#include "AudioCore.h"

#include "signalsmith-stretch/signalsmith-stretch.h"

#include <algorithm>
#include <atomic>
#include <cmath>
#include <cstring>
#include <vector>

namespace {
constexpr int kChannels = 2;
constexpr int kAnalysisCapacity = 1 << 16; // ~1.4 s at 48 kHz; analysis reads the latest 32768
constexpr float kTonalityLimitHz = 8000.0f; // same default as the browser extension
} // namespace

struct TBEngine {
    signalsmith::stretch::SignalsmithStretch<float> stretch;
    double sampleRate;
    int maxFrames;

    // Planar scratch buffers (pre-allocated; render never allocates).
    std::vector<float> inL, inR, outL, outR;

    // Parameters written by the UI thread, read by the audio thread.
    std::atomic<float> targetSemitones{0.0f};
    std::atomic<bool> targetPreserve{false};
    float appliedSemitones = 0.0f;
    bool appliedPreserve = false;
    bool bypassed = true;

    // Single-producer (audio thread) / single-consumer (analysis) ring of mono samples.
    std::vector<float> ring;
    std::atomic<uint64_t> written{0};
    std::atomic<float> peak{0.0f};
};

extern "C" {

TBEngine *tb_engine_create(double sampleRate, int maxFrames) {
    auto *e = new TBEngine();
    e->sampleRate = sampleRate;
    e->maxFrames = std::max(256, maxFrames);
    e->inL.assign(e->maxFrames, 0.0f);
    e->inR.assign(e->maxFrames, 0.0f);
    e->outL.assign(e->maxFrames, 0.0f);
    e->outR.assign(e->maxFrames, 0.0f);
    e->ring.assign(kAnalysisCapacity, 0.0f);
    e->stretch.presetDefault(kChannels, float(sampleRate));
    e->stretch.setTransposeSemitones(0, kTonalityLimitHz / float(sampleRate));
    return e;
}

void tb_engine_destroy(TBEngine *e) { delete e; }

void tb_engine_set_semitones(TBEngine *e, float semitones) { e->targetSemitones.store(semitones); }
void tb_engine_set_preserve_formants(TBEngine *e, bool p) { e->targetPreserve.store(p); }

int tb_engine_latency_frames(TBEngine *e) {
    if (e->targetSemitones.load() == 0.0f) return 0;
    return e->stretch.inputLatency() + e->stretch.outputLatency();
}

uint64_t tb_engine_frames_received(TBEngine *e) { return e->written.load(std::memory_order_acquire); }
float tb_engine_input_peak(TBEngine *e) { return e->peak.load(std::memory_order_relaxed); }

int tb_engine_read_recent(TBEngine *e, float *dst, int count) {
    uint64_t end = e->written.load(std::memory_order_acquire);
    int n = int(std::min<uint64_t>({uint64_t(count), end, uint64_t(kAnalysisCapacity)}));
    uint64_t start = end - uint64_t(n);
    for (int i = 0; i < n; ++i) dst[i] = e->ring[(start + uint64_t(i)) % kAnalysisCapacity];
    return n;
}

// Applies parameter changes and processes one chunk (<= maxFrames) of planar audio.
static void processChunk(TBEngine *e, const float *inL, const float *inR, float *outL, float *outR, int frames) {
    // Feed the analysis ring with the original audio (mono) and track the input level.
    uint64_t w = e->written.load(std::memory_order_relaxed);
    float pk = 0.0f;
    for (int i = 0; i < frames; ++i) {
        float m = 0.5f * (inL[i] + inR[i]);
        e->ring[(w + uint64_t(i)) % kAnalysisCapacity] = m;
        pk = std::max(pk, std::fabs(m));
    }
    e->written.store(w + uint64_t(frames), std::memory_order_release);
    e->peak.store(pk, std::memory_order_relaxed);

    float semis = e->targetSemitones.load(std::memory_order_relaxed);
    bool preserve = e->targetPreserve.load(std::memory_order_relaxed);

    if (semis == 0.0f) {
        // Bypass: pass the original audio straight through (no added latency).
        if (outL != inL) std::memcpy(outL, inL, sizeof(float) * size_t(frames));
        if (outR != inR) std::memcpy(outR, inR, sizeof(float) * size_t(frames));
        e->bypassed = true;
        return;
    }
    if (e->bypassed) {
        e->stretch.reset(); // drop stale audio from before the bypass
        e->bypassed = false;
    }
    if (semis != e->appliedSemitones) {
        e->stretch.setTransposeSemitones(semis, kTonalityLimitHz / float(e->sampleRate));
        e->appliedSemitones = semis;
    }
    if (preserve != e->appliedPreserve) {
        e->stretch.setFormantSemitones(0, preserve);
        e->appliedPreserve = preserve;
    }
    const float *ins[kChannels] = {inL, inR};
    float *outs[kChannels] = {outL, outR};
    e->stretch.process(ins, frames, outs, frames);
}

void tb_engine_process_planar(TBEngine *e, const float *inL, const float *inR, float *outL, float *outR, int frames) {
    for (int off = 0; off < frames; off += e->maxFrames) {
        int n = std::min(e->maxFrames, frames - off);
        processChunk(e, inL + off, inR + off, outL + off, outR + off, n);
    }
}

// Reads tap channel `ch` (0 = left, 1 = right) into `dst`, walking buffers from `tapIndex`
// by their channel counts (works for interleaved and planar). Mono input is duplicated.
static void gatherInput(const AudioBufferList *in, int tapIndex, int ch, int offset, int frames, float *dst) {
    if (in && tapIndex < int(in->mNumberBuffers)) {
        int totalCh = 0;
        for (UInt32 bi = UInt32(tapIndex); bi < in->mNumberBuffers; ++bi) totalCh += std::max<int>(1, int(in->mBuffers[bi].mNumberChannels));
        int want = std::min(ch, totalCh - 1);
        int base = 0;
        for (UInt32 bi = UInt32(tapIndex); bi < in->mNumberBuffers; ++bi) {
            const AudioBuffer &b = in->mBuffers[bi];
            int nch = std::max<int>(1, int(b.mNumberChannels));
            if (want < base + nch) {
                const float *src = static_cast<const float *>(b.mData);
                if (!src) break;
                int c = want - base;
                for (int i = 0; i < frames; ++i) dst[i] = src[(offset + i) * nch + c];
                return;
            }
            base += nch;
        }
    }
    std::memset(dst, 0, sizeof(float) * size_t(frames));
}

// Writes L/R to the output buffers; extra channels (surround interfaces) get silence.
static void scatterOutput(AudioBufferList *out, const float *L, const float *R, int offset, int frames) {
    if (!out) return;
    int globalCh = 0;
    for (UInt32 bi = 0; bi < out->mNumberBuffers; ++bi) {
        AudioBuffer &b = out->mBuffers[bi];
        float *dst = static_cast<float *>(b.mData);
        int nch = std::max<int>(1, int(b.mNumberChannels));
        if (!dst) { globalCh += nch; continue; }
        for (int c = 0; c < nch; ++c, ++globalCh) {
            const float *src = globalCh == 0 ? L : globalCh == 1 ? R : nullptr;
            for (int i = 0; i < frames; ++i) dst[(offset + i) * nch + c] = src ? src[i] : 0.0f;
        }
    }
}

void tb_engine_render(TBEngine *e, const AudioBufferList *in, int tapIndex, AudioBufferList *out) {
    if (!out || out->mNumberBuffers == 0) return;
    const AudioBuffer &b0 = out->mBuffers[0];
    int frames = int(b0.mDataByteSize / (sizeof(float) * std::max<UInt32>(1, b0.mNumberChannels)));
    for (int off = 0; off < frames; off += e->maxFrames) {
        int n = std::min(e->maxFrames, frames - off);
        gatherInput(in, tapIndex, 0, off, n, e->inL.data());
        gatherInput(in, tapIndex, 1, off, n, e->inR.data());
        processChunk(e, e->inL.data(), e->inR.data(), e->outL.data(), e->outR.data(), n);
        scatterOutput(out, e->outL.data(), e->outR.data(), off, n);
    }
}

OSStatus tb_set_input_stream_usage(AudioObjectID device, AudioDeviceIOProcID proc, int firstEnabled) {
    AudioObjectPropertyAddress addr = {kAudioDevicePropertyIOProcStreamUsage, kAudioObjectPropertyScopeInput,
                                       kAudioObjectPropertyElementMain};
    UInt32 size = 0;
    OSStatus err = AudioObjectGetPropertyDataSize(device, &addr, 0, nullptr, &size);
    if (err != noErr) return err;
    std::vector<unsigned char> storage(size);
    auto *usage = reinterpret_cast<AudioHardwareIOProcStreamUsage *>(storage.data());
    usage->mIOProc = reinterpret_cast<void *>(proc);
    err = AudioObjectGetPropertyData(device, &addr, 0, nullptr, &size, usage);
    if (err != noErr) return err;
    for (UInt32 i = 0; i < usage->mNumberStreams; ++i) usage->mStreamIsOn[i] = int(i) >= firstEnabled ? 1 : 0;
    return AudioObjectSetPropertyData(device, &addr, 0, nullptr, size, usage);
}

} // extern "C"
