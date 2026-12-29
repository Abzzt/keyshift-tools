#ifndef AUDIOCORE_H
#define AUDIOCORE_H

// Plain-C API over the real-time audio engine, so Swift can call it without C++ interop.
// Everything named *_render runs on the Core Audio I/O thread: no locks, no allocation.

#include <stdbool.h>
#include <stdint.h>
#include <CoreAudio/CoreAudio.h>

#ifdef __cplusplus
extern "C" {
#endif

typedef struct TBEngine TBEngine;

/// Creates a stereo engine. `maxFrames` is the largest I/O buffer expected (bigger ones are chunked).
TBEngine *tb_engine_create(double sampleRate, int maxFrames);
void tb_engine_destroy(TBEngine *engine);

/// Thread-safe setters (picked up at the start of the next render call).
void tb_engine_set_semitones(TBEngine *engine, float semitones);
void tb_engine_set_preserve_formants(TBEngine *engine, bool preserve);

/// Latency added by the pitch shifter, in frames (0 while bypassed at 0 semitones).
int tb_engine_latency_frames(TBEngine *engine);

/// Render callback body (Float32 buffers, interleaved or planar, any channel count).
/// `in`: the aggregate device's input buffers; the tapped app audio starts at buffer `tapBufferIndex`
///       (earlier buffers belong to the output device's own inputs, e.g. a headset mic, and are ignored).
/// `out`: the output device's buffers. Frame count is taken from the output buffers.
void tb_engine_render(TBEngine *engine, const AudioBufferList *in, int tapBufferIndex, AudioBufferList *out);

/// Enables only the input streams from `firstEnabledStream` on for this IOProc, so the output
/// device's own microphone (e.g. AirPods) isn't opened. Returns a Core Audio status code.
OSStatus tb_set_input_stream_usage(AudioObjectID device, AudioDeviceIOProcID proc, int firstEnabledStream);

/// Copies the most recent `count` mono samples of the *original* (un-shifted) audio into `dst`,
/// for key detection. Returns the number copied (less than `count` only right after start).
int tb_engine_read_recent(TBEngine *engine, float *dst, int count);

/// Total frames received from the tap so far (lets the analyser skip when nothing new arrived).
uint64_t tb_engine_frames_received(TBEngine *engine);

/// Peak level of the input over the last render call (0…1), to tell "silent" from "playing".
float tb_engine_input_peak(TBEngine *engine);

/// Offline helper for tests: process planar stereo buffers directly.
void tb_engine_process_planar(TBEngine *engine, const float *inL, const float *inR,
                              float *outL, float *outR, int frames);

#ifdef __cplusplus
}
#endif

#endif
