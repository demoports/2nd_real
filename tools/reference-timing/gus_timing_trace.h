// Optional read-only GUS timing extension; separate from the frozen base observer.
#ifndef SECOND_REALITY_GUS_TIMING_TRACE_H
#define SECOND_REALITY_GUS_TIMING_TRACE_H
class MixerChannel;
bool SRGusTimingEnabled();
void SRGusTimingSlice();
void SRGusTimingConsumed(const MixerChannel *channel);
void SRGusTimingState(const char *phase, unsigned reg, unsigned value,
                      const unsigned *fields, const MixerChannel *channel);
void SRGusTimingFrames(bool complete, unsigned length, unsigned active,
                       unsigned reset, unsigned frequency, const MixerChannel *channel);
#endif
