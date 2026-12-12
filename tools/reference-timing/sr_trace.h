// Read-only Second Reality execution tracing. Compiled into the reference emulator.
#ifndef SECOND_REALITY_REFERENCE_TRACE_H
#define SECOND_REALITY_REFERENCE_TRACE_H
void SRTraceFrame(const char *path, unsigned long long frame, unsigned width, unsigned height, unsigned bpp, unsigned flags, double fps);
void SRTraceAudio(const char *path, unsigned frequency, unsigned length, unsigned long long sample);
void SRTraceLatch(unsigned previous, unsigned current);
void SRTraceVertical(double scheduled);
void SRTraceRaster(bool split);
bool SRTraceGusEnabled();
void SRTraceGusRegister(unsigned reg, unsigned value, const unsigned *fields);
void SRTraceInterrupt(unsigned number, unsigned type, unsigned old_ip);
void SRTraceIret();
void SRTraceFarJump(unsigned selector, unsigned offset, unsigned old_ip);
void SRTraceExec(const char *name, unsigned flags, unsigned entry_cs, unsigned entry_ip, unsigned psp);
extern unsigned SRTraceWatchLine, SRTraceWatchParameters;
extern unsigned SRTraceUserWatchCount, SRTraceUserWatches[16];
static inline bool SRTraceUserHit(unsigned physical) {
    for (unsigned i = 0; i < SRTraceUserWatchCount; ++i) if (SRTraceUserWatches[i] == physical) return true;
    return false;
}
void SRTraceInstruction(unsigned physical);
void SRTraceFarCall(unsigned selector, unsigned offset);
void SRTraceFarReturn();
void SRTracePlaneMask(unsigned value);
void SRTraceDac(unsigned index, unsigned component, unsigned value, bool full_load);
void SRTraceSlice();
#endif
