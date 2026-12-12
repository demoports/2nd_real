// Included AFTER sr_trace.inc in hardware.cpp. Never advances mixer/guest state.
#include "gus_timing_trace.h"
extern unsigned int last_callback;

namespace srgustiming {
static bool initialized = false, active = false;
static unsigned range_start = 0xb4f0, range_end = 0x12897;
static unsigned long long slice = 0, callback = 0, frames = 0, serviced_frames = 0, consumed_frames = 0;
static bool callback_serviced = false;
static const MixerChannel *gus_mixer = nullptr;

static void cpu_state() {
    fprintf(srtrace::output,
        ",\"sliceId\":%llu,\"picTicks\":%llu,\"lastCallback\":%u,\"normalInstructions\":%llu"
        ",\"cpuCycles\":%lld,\"cpuCycleLeft\":%lld,\"cpuCycleMax\":%lld,\"cpuIoDelayRemoved\":%lld"
        ",\"observedIrqDepth\":%u,\"cs\":%u,\"ip\":%u,\"ds\":%u",
        slice, (unsigned long long)PIC_Ticks, last_callback, (unsigned long long)cycle_count,
        (long long)CPU_Cycles, (long long)CPU_CycleLeft, (long long)CPU_CycleMax,
        (long long)CPU_IODelayRemoved, (unsigned)srtrace::pending_irqs.size(),
        SegValue(cs), reg_eip, SegValue(ds));
}
static void mixer_state(const MixerChannel *channel) {
    fprintf(srtrace::output, ",\"nativeCallbackId\":%llu,\"callbackFramesCompleted\":%llu"
        ",\"generatorFramesMasterEnabled\":%llu,\"mixerNativeFramesConsumed\":%llu",
        callback, frames, serviced_frames, consumed_frames);
    if (!channel) { fputs(",\"mixer\":null", srtrace::output); return; }
    fprintf(srtrace::output,
        ",\"mixer\":{\"freqN\":%u,\"freqD\":%u,\"freqDOriginal\":%u,\"freqFraction\":%u"
        ",\"slewFraction\":%u,\"slewN\":%u,\"slewWantedN\":%u,\"currentLoaded\":%s"
        ",\"renderingToN\":%u,\"renderingToD\":%u,\"renderN\":%u,\"renderD\":%u"
        ",\"bufferRead\":%llu,\"bufferWrite\":%llu,\"lastSampleWrite\":%lld,\"enabled\":%s}",
        channel->freq_n, channel->freq_d, channel->freq_d_orig, channel->freq_f,
        channel->freq_fslew, channel->freq_nslew, channel->freq_nslew_want,
        channel->current_loaded ? "true" : "false", channel->rendering_to_n, channel->rendering_to_d,
        channel->rend_n, channel->rend_d, (unsigned long long)channel->msbuffer_i,
        (unsigned long long)channel->msbuffer_o, (long long)channel->last_sample_write,
        channel->enabled ? "true" : "false");
}
}

bool SRGusTimingEnabled() {
    using namespace srgustiming;
    if (!initialized) {
        initialized = true;
        const char *flag = getenv("SR_TRACE_GUS_TIMING");
        active = flag && strcmp(flag, "1") == 0;
        const char *range = getenv("SR_TRACE_GUS_TIMING_RANGE");
        if (active && range) {
            char *end = nullptr;
            range_start = (unsigned)strtoul(range, &end, 0);
            if (!end || *end != ':') E_Exit("Invalid SR_TRACE_GUS_TIMING_RANGE");
            range_end = (unsigned)strtoul(end + 1, &end, 0);
            if (*end || range_end <= range_start) E_Exit("Invalid SR_TRACE_GUS_TIMING_RANGE");
        }
        if (active && !srtrace::enabled()) E_Exit("SR_TRACE_GUS_TIMING needs SR_TRACE_FILE");
        if (active) {
            srtrace::begin("gus_timing_header");
            fprintf(srtrace::output, ",\"schema\":1,\"sliceRangeStart\":%u,\"sliceRangeEnd\":%u"
                ",\"guestWrites\":false,\"extraFillUpCalls\":0,\"baseIrqEnabled\":%s"
                ",\"baseProcessFilter\":%u,\"basePhysicalFilterAllowedCount\":%u",
                range_start, range_end, srtrace::irq_enabled ? "true" : "false",
                srtrace::user_process, (unsigned)srtrace::physical_filter_values.size());
            srtrace::finish();
        }
    }
    return active;
}
void SRGusTimingSlice() {
    using namespace srgustiming;
    if (!SRGusTimingEnabled()) return;
    ++slice;
    const unsigned physical = (SegValue(cs) << 4) + reg_eip;
    if (physical < range_start || physical >= range_end) return;
    srtrace::begin("gus_timing_slice");
    fprintf(srtrace::output, ",\"physical\":%u", physical);
    cpu_state(); srtrace::finish();
}
void SRGusTimingState(const char *phase, unsigned reg, unsigned value,
                      const unsigned *fields, const MixerChannel *channel) {
    if (!SRGusTimingEnabled()) return;
    srgustiming::gus_mixer = channel;
    static const char *names[] = {"channel", "activeChannels", "baseFrequency", "fixedRateOutput",
        "waveControl", "waveFrequency", "waveStart", "waveEnd", "waveAddress", "waveIncrement",
        "rampControl", "rampRate", "rampStart", "rampEnd", "rampVolume", "panPot",
        "volumeLeft", "volumeRight", "autoAmp", "masterVolumeMultiplier", "resetRegister"};
    srtrace::begin("gus_timing_state");
    fputs(",\"phase\":", srtrace::output); srtrace::string(phase);
    fprintf(srtrace::output, ",\"register\":%u,\"value\":%u", reg, value);
    for (unsigned i = 0; i < sizeof(names) / sizeof(names[0]); ++i)
        fprintf(srtrace::output, ",\"%s\":%u", names[i], fields[i]);
    srgustiming::cpu_state(); srgustiming::mixer_state(channel); srtrace::finish();
}
void SRGusTimingConsumed(const MixerChannel *channel) {
    // Count only actual loadCurrentSample calls for the bound GUS channel.
    // This counter is independent of the callback request/completion count.
    if (srgustiming::active && channel == srgustiming::gus_mixer)
        ++srgustiming::consumed_frames;
}
void SRGusTimingFrames(bool complete, unsigned length, unsigned active,
                       unsigned reset, unsigned frequency, const MixerChannel *channel) {
    using namespace srgustiming;
    if (!SRGusTimingEnabled()) return;
    if (!complete) {
        ++callback;
        callback_serviced = (reset & 1) != 0;
    } else {
        frames += length;
        if (callback_serviced) serviced_frames += length;
    }
    srtrace::begin(complete ? "gus_native_end" : "gus_native_begin");
    fprintf(srtrace::output, ",\"requestedLength\":%u,\"activeChannels\":%u,\"resetRegister\":%u,\"baseFrequency\":%u",
        length, active, reset, frequency);
    cpu_state(); mixer_state(channel); srtrace::finish();
}
