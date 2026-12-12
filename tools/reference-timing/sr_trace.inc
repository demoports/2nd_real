// Included by hardware.cpp; observes ordinary RAM and emulator counters only.
// Enable with SR_TRACE_FILE=/absolute/path/events.jsonl. No guest state is written.
#include "cpu.h"
#include "regs.h"
#include "dos_inc.h"
#include "sr_trace.h"

extern unsigned long long mixer_sample_counter;
extern double mixer_start_pic_time;
extern Bitu cycle_count;
unsigned SRTraceWatchLine = 0, SRTraceWatchParameters = 0;
unsigned SRTraceUserWatchCount = 0, SRTraceUserWatches[16] = {};

namespace srtrace {
static FILE *output = nullptr;
static bool initialized = false;
static unsigned long long sequence = 0, frame_sequence = 0, process_sequence = 0;
static double vertical_time = 0, latch_time = 0;
static unsigned dis_segment = 0, dis_entry = 0, service_table = 0;
static unsigned stmik_pointer = 0, order_offset = 0, row_offset = 0, info_offset = 0, music_frame_offset = 0, copper_offset = 0;
static bool discovered = false;
static bool plz_enabled = false;
static bool irq_enabled = false;
static bool dac_enabled = false;
static bool planes_enabled = false;
static bool raster_enabled = false;
static bool gus_enabled = false;
static bool gus_upload_enabled = false;
static unsigned user_slice_start = 0, user_slice_end = 0;
static unsigned plz_copper = 0, plz_data = 0;
static std::string user_watch_names[16];
static unsigned user_process = 0, ds_offset = 0, ds_length = 0, cs_offset = 0, cs_length = 0, fs_offset = 0, fs_length = 0;
static int bp_offset = 0;
static unsigned bp_length = 0;
static unsigned ds_filter_offset = 0;
static std::vector<unsigned> ds_filter_values;
static unsigned physical_filter_address = 0;
static std::vector<unsigned> physical_filter_values;
struct PendingDis { unsigned function, ax, dx, cs, ip; };
static std::vector<PendingDis> pending;
struct PendingIrq { unsigned number, cs, ip, ss, sp; unsigned long long id; };
static std::vector<PendingIrq> pending_irqs;
static unsigned long long irq_sequence = 0;
static unsigned last_public_order = ~0u, last_public_row = ~0u, last_public_info = ~0u;
static unsigned last_sync = ~0u;

static bool enabled() {
    if (!initialized) {
        initialized = true;
        const char *path = getenv("SR_TRACE_FILE");
        if (path && *path) {
            output = fopen(path, "wb");
            if (!output) E_Exit("Cannot open SR_TRACE_FILE");
            setvbuf(output, nullptr, _IOFBF, 1024 * 1024);
            plz_enabled = getenv("SR_TRACE_PLZ") != nullptr;
            irq_enabled = getenv("SR_TRACE_IRQ") != nullptr;
            dac_enabled = getenv("SR_TRACE_DAC") != nullptr;
            planes_enabled = getenv("SR_TRACE_PLANES") != nullptr;
            raster_enabled = getenv("SR_TRACE_RASTER") != nullptr;
            gus_enabled = getenv("SR_TRACE_GUS") != nullptr;
            gus_upload_enabled = getenv("SR_TRACE_GUS_UPLOAD") != nullptr;
            const char *watches = getenv("SR_TRACE_WATCHES");
            if (watches) {
                char *copy = strdup(watches), *save = nullptr;
                for (char *token = strtok_r(copy, ",", &save); token; token = strtok_r(nullptr, ",", &save)) {
                    char *colon = strchr(token, ':');
                    if (!colon || SRTraceUserWatchCount >= 16) E_Exit("Invalid SR_TRACE_WATCHES");
                    *colon++ = 0; user_watch_names[SRTraceUserWatchCount] = token;
                    SRTraceUserWatches[SRTraceUserWatchCount++] = (unsigned)strtoul(colon, nullptr, 0);
                }
                free(copy);
            }
            const char *slice_range = getenv("SR_TRACE_SLICE_RANGE");
            if (slice_range) {
                char *end; user_slice_start = (unsigned)strtoul(slice_range, &end, 0);
                if (*end != ':') E_Exit("Invalid SR_TRACE_SLICE_RANGE");
                user_slice_end = (unsigned)strtoul(end + 1, nullptr, 0);
                if (user_slice_start >= user_slice_end || user_slice_end > 0xa0000) E_Exit("Invalid SR_TRACE_SLICE_RANGE");
            }
            const char *process = getenv("SR_TRACE_PROCESS");
            if (process) user_process = (unsigned)strtoul(process, nullptr, 0);
            const char *range = getenv("SR_TRACE_DS_RANGE");
            if (range) { char *end; ds_offset = (unsigned)strtoul(range, &end, 0); if (*end != ':') E_Exit("Invalid SR_TRACE_DS_RANGE"); ds_length = (unsigned)strtoul(end + 1, nullptr, 0); }
            range = getenv("SR_TRACE_CS_RANGE");
            if (range) { char *end; cs_offset = (unsigned)strtoul(range, &end, 0); if (*end != ':') E_Exit("Invalid SR_TRACE_CS_RANGE"); cs_length = (unsigned)strtoul(end + 1, nullptr, 0); }
            range = getenv("SR_TRACE_FS_RANGE");
            if (range) { char *end; fs_offset = (unsigned)strtoul(range, &end, 0); if (*end != ':') E_Exit("Invalid SR_TRACE_FS_RANGE"); fs_length = (unsigned)strtoul(end + 1, nullptr, 0); }
            range = getenv("SR_TRACE_BP_RANGE");
            if (range) { char *end; bp_offset = (int)strtol(range, &end, 0); if (*end != ':') E_Exit("Invalid SR_TRACE_BP_RANGE"); bp_length = (unsigned)strtoul(end + 1, nullptr, 0); }
            if (ds_length > 4096 || cs_length > 4096 || ds_offset + ds_length > 65536 || cs_offset + cs_length > 65536 || fs_length > 4096 || fs_offset + fs_length > 65536) E_Exit("Invalid SR_TRACE memory range");
            if (bp_length > 4096) E_Exit("Invalid SR_TRACE_BP_RANGE");
            const char *filter = getenv("SR_TRACE_DS_FILTER");
            if (filter) {
                char *copy = strdup(filter), *equal = strchr(copy, '=');
                if (!equal) E_Exit("Invalid SR_TRACE_DS_FILTER");
                *equal++ = 0; ds_filter_offset = (unsigned)strtoul(copy, nullptr, 0);
                char *save = nullptr;
                for (char *value = strtok_r(equal, "|", &save); value; value = strtok_r(nullptr, "|", &save)) ds_filter_values.push_back((unsigned)strtoul(value, nullptr, 0));
                free(copy);
            }
            filter = getenv("SR_TRACE_PHYSICAL_FILTER");
            if (filter) {
                char *copy = strdup(filter), *equal = strchr(copy, '=');
                if (!equal) E_Exit("Invalid SR_TRACE_PHYSICAL_FILTER");
                *equal++ = 0; physical_filter_address = (unsigned)strtoul(copy, nullptr, 0);
                if (physical_filter_address + 1 >= 0xa0000) E_Exit("Physical trace filter must read conventional RAM");
                char *save = nullptr;
                for (char *value = strtok_r(equal, "|", &save); value; value = strtok_r(nullptr, "|", &save)) physical_filter_values.push_back((unsigned)strtoul(value, nullptr, 0));
                free(copy);
            }
            fprintf(output, "{\"event\":\"trace_header\",\"schema\":1,\"clock\":\"emulated PIC milliseconds and mixer-generated stereo PCM sample frames\",\"guestWrites\":false}\n");
        }
    }
    return output != nullptr;
}
static unsigned byte(unsigned segment, unsigned offset) {
    return mem_readb((segment << 4) + (offset & 0xffff));
}
static unsigned word(unsigned segment, unsigned offset) {
    return byte(segment, offset) | (byte(segment, offset + 1) << 8);
}
static bool physical_filter_passes() {
    if (physical_filter_values.empty()) return true;
    const unsigned value = mem_readb(physical_filter_address) | (mem_readb(physical_filter_address + 1) << 8);
    for (unsigned expected : physical_filter_values) if (value == expected) return true;
    return false;
}
static bool match(unsigned segment, unsigned offset, std::initializer_list<unsigned> bytes) {
    for (unsigned b : bytes) if (byte(segment, offset++) != b) return false;
    return true;
}
static unsigned find(unsigned segment, unsigned start, unsigned length, std::initializer_list<unsigned> bytes) {
    for (unsigned offset = start; offset < start + length; ++offset) if (match(segment, offset, bytes)) return offset;
    return 0;
}
static void string(const char *value) {
    fputc('"', output);
    for (const unsigned char *p = (const unsigned char*)value; *p; ++p) {
        if (*p == '\\' || *p == '"') { fputc('\\', output); fputc(*p, output); }
        else if (*p < 32) fprintf(output, "\\u%04x", *p);
        else fputc(*p, output);
    }
    fputc('"', output);
}
static void begin(const char *event) {
    fprintf(output, "{\"event\":\"%s\",\"sequence\":%llu,\"picMs\":%.12f,\"mixedSamples\":%llu,\"mixerEpochMs\":%.12f,\"process\":%llu",
        event, sequence++, (double)PIC_FullIndex(), mixer_sample_counter, mixer_start_pic_time, process_sequence);
}
static void finish() { fputs("}\n", output); }

static void discover() {
    const unsigned entry = word(0, 0xfc * 4), segment = word(0, 0xfc * 4 + 2);
    if (segment == dis_segment && entry == dis_entry && discovered) return;
    if (segment >= 0xa000 || entry < 4 || word(segment, entry - 4) != 0xfc0 || word(segment, entry - 2) != 0xfc0) return;
    // DISINT.ASM: signed INT FC dispatch, call cs:service0[bx].
    unsigned call = find(segment, entry, 32, {0x2e, 0xff, 0x97});
    if (!call) return;
    unsigned table = word(segment, call + 3), muscode = word(segment, table + 12);
    unsigned framecode = word(segment, table + 18), waitcode = word(segment, table + 2);
    unsigned es = find(segment, muscode, 32, {0x2e, 0x8e, 0x06});
    unsigned info = find(segment, muscode, 48, {0x26, 0xa1});
    unsigned row = find(segment, muscode, 48, {0x26, 0x8b, 0x1e});
    unsigned order = find(segment, muscode, 48, {0x26, 0x8b, 0x0e});
    unsigned frame = find(segment, framecode, 48, {0x26, 0xa1});
    unsigned copper = find(segment, waitcode, 48, {0x2e, 0xa1});
    if (!es || !info || !row || !order || !frame || !copper) return;
    dis_segment = segment; dis_entry = entry; service_table = table;
    stmik_pointer = word(segment, es + 3); info_offset = word(segment, info + 2);
    row_offset = word(segment, row + 3); order_offset = word(segment, order + 3);
    music_frame_offset = word(segment, frame + 2); copper_offset = word(segment, copper + 2);
    discovered = true;
    begin("resident_layout");
    fprintf(output, ",\"segment\":%u,\"entry\":%u,\"serviceTable\":%u,\"stmikPointer\":%u,\"orderOffset\":%u,\"rowOffset\":%u,\"infoOffset\":%u,\"musicFrameOffset\":%u,\"copperOffset\":%u",
        segment, entry, table, stmik_pointer, order_offset, row_offset, info_offset, music_frame_offset, copper_offset);
    finish();
}
static void state() {
    if (physical_filter_address != 0) {
        fprintf(output, ",\"physicalFilterAddress\":%u,\"physicalFilterValue\":%u", physical_filter_address,
            (unsigned)(mem_readb(physical_filter_address) | (mem_readb(physical_filter_address + 1) << 8)));
    }
    fprintf(output, ",\"normalInstructions\":%llu,\"cpuCycles\":%lld,\"cpuCycleLeft\":%lld,\"cpuCycleMax\":%lld,\"cpuIoDelayRemoved\":%lld,\"irqDepth\":%u",
        (unsigned long long)cycle_count, (long long)CPU_Cycles, (long long)CPU_CycleLeft,
        (long long)CPU_CycleMax, (long long)CPU_IODelayRemoved, (unsigned)pending_irqs.size());
    fprintf(output, ",\"psp\":%u,\"cs\":%u,\"ip\":%u,\"ds\":%u,\"ss\":%u,\"sp\":%u,\"displayStart\":%u,\"requestedStart\":%u,\"lineCompare\":%u,\"pelPanning\":%u,\"verticalMs\":%.12f,\"latchMs\":%.12f",
        dos.psp(), SegValue(cs), reg_eip, SegValue(ds), SegValue(ss), reg_sp,
        (unsigned)vga.config.real_start, (unsigned)vga.config.display_start, (unsigned)vga.config.line_compare, (unsigned)vga.config.pel_panning, vertical_time, latch_time);
    fprintf(output, ",\"horizontalTotalMs\":%.12f,\"singlelineDelayMs\":%.12f,\"renderMax\":%u,\"renderStep\":%u,\"linesDone\":%u,\"addressLineTotal\":%u",
        vga.draw.delay.htotal, (double)vga.draw.delay.singleline_delay, (unsigned)vga.draw.render_max, (unsigned)vga.draw.render_step, (unsigned)vga.draw.lines_done, (unsigned)vga.draw.address_line_total);
    if (!discovered) return;
    const unsigned stmik = word(dis_segment, stmik_pointer);
    if (!stmik || stmik >= 0xa000) return;
    fprintf(output, ",\"residentSegment\":%u,\"stmikSegment\":%u,\"order\":%u,\"row\":%u,\"musicInfo\":%u,\"musicFrame\":%u,\"copperCounter\":%u",
        dis_segment, stmik, word(stmik, order_offset), word(stmik, row_offset), word(stmik, info_offset), word(stmik, music_frame_offset), word(dis_segment, copper_offset));
}
static void plz_state() {
    if (!plz_copper) return;
    fprintf(output, ",\"plzVectorFrame\":%u", word(plz_data, 0x2b3a));
    fprintf(output, ",\"plzCopperSegment\":%u,\"plzDataSegment\":%u,\"plzFrame\":%u,\"plzDrop\":%u,\"plzScroll\":%u,\"plzPompi\":%u,\"planeMask\":%u,\"l\":[",
        plz_copper, plz_data, word(plz_copper, 0xc), word(plz_copper, 0xe), word(plz_copper, 0x18), word(plz_copper, 0xd8), (unsigned)vga.seq.map_mask);
    for (unsigned i = 0; i < 4; ++i) fprintf(output, "%s%u", i ? "," : "", word(plz_data, 0x1aa + i * 2));
    fputs("],\"k\":[", output);
    for (unsigned i = 0; i < 4; ++i) fprintf(output, "%s%u", i ? "," : "", word(plz_data, 0x1b2 + i * 2));
    fputc(']', output);
}
static void memory_range(const char *name, unsigned segment, unsigned offset, unsigned length) {
    if (!length) return;
    fprintf(output, ",\"%sOffset\":%u,\"%s\":", name, offset, name);
    if (offset + length > 65536 || (segment << 4) + offset + length > 0xa0000) { fputs("null", output); return; }
    fputc('"', output);
    for (unsigned i = 0; i < length; ++i) fprintf(output, "%02x", byte(segment, offset + i));
    fputc('"', output);
}
}

void SRTraceFrame(const char *path, unsigned long long frame, unsigned width, unsigned height, unsigned bpp, unsigned flags, double fps) {
    using namespace srtrace; if (!enabled()) return; discover(); begin("video_frame");
    fprintf(output, ",\"frameSequence\":%llu,\"file\":", frame_sequence++); string(path);
    fprintf(output, ",\"frame\":%llu,\"width\":%u,\"height\":%u,\"bpp\":%u,\"flags\":%u,\"fps\":%.12f", frame, width, height, bpp, flags, fps);
    state(); plz_state(); finish();
}
void SRTraceAudio(const char *path, unsigned frequency, unsigned length, unsigned long long sample) {
    using namespace srtrace; if (!enabled()) return; begin("audio_block");
    fputs(",\"file\":", output); string(path);
    fprintf(output, ",\"sample\":%llu,\"length\":%u,\"rate\":%u", sample, length, frequency); finish();
}
void SRTraceLatch(unsigned previous, unsigned current) {
    using namespace srtrace; if (!enabled()) return; latch_time = (double)PIC_FullIndex();
    if (previous == current) return; discover(); begin("page_latch");
    fprintf(output, ",\"previous\":%u,\"current\":%u", previous, current); state(); finish();
}
void SRTraceVertical(double scheduled) {
    using namespace srtrace; if (!enabled()) return; vertical_time = scheduled;
}
void SRTraceRaster(bool split) {
    using namespace srtrace; if (!enabled() || !raster_enabled) return;
    if (user_process && process_sequence != user_process) return;
    if (!physical_filter_passes()) return;
    begin(split ? "vga_split" : "vga_scanout");
    fprintf(output, ",\"drawAddress\":%u,\"drawPanning\":%u,\"splitLine\":%u,\"addressAdd\":%u,\"addressLine\":%u,\"attributeMode\":%u",
        (unsigned)vga.draw.address, (unsigned)vga.draw.panning, (unsigned)vga.draw.split_line,
        (unsigned)vga.draw.address_add, (unsigned)vga.draw.address_line, (unsigned)vga.attr.mode_control);
    state(); finish();
}
bool SRTraceGusEnabled() {
    using namespace srtrace;
    return enabled() && gus_enabled && (!user_process || process_sequence == user_process);
}
void SRTraceGusRegister(unsigned reg, unsigned value, const unsigned *fields) {
    using namespace srtrace;
    if (!SRTraceGusEnabled()) return;
    static const char *names[] = {"channel", "activeChannels", "baseFrequency", "fixedRateOutput",
        "waveControl", "waveFrequency", "waveStart", "waveEnd", "waveAddress", "waveIncrement",
        "rampControl", "rampRate", "rampStart", "rampEnd", "rampVolume", "panPot",
        "volumeLeft", "volumeRight", "autoAmp", "masterVolumeMultiplier"};
    begin("gus_register");
    fprintf(output, ",\"register\":%u,\"value\":%u,\"cs\":%u,\"ip\":%u,\"ds\":%u",
        reg, value, SegValue(cs), reg_eip, SegValue(ds));
    for (unsigned index = 0; index < sizeof(names) / sizeof(names[0]); ++index)
        fprintf(output, ",\"%s\":%u", names[index], fields[index]);
    finish();
}
void SRTraceInterrupt(unsigned number, unsigned type, unsigned old_ip) {
    using namespace srtrace;
    if ((number != 0xfc && type != 0) || !enabled()) return;
    if (type == 0 && !cpu.pmode && (plz_copper || (irq_enabled && (!user_process || user_process == process_sequence) && physical_filter_passes()))) {
        PendingIrq irq = {number, SegValue(cs), old_ip, SegValue(ss), reg_sp, irq_sequence++};
        pending_irqs.push_back(irq);
        begin("hardware_irq_enter");
        fprintf(output, ",\"irqId\":%llu,\"number\":%u,\"resumeCs\":%u,\"resumeIp\":%u,\"resumeSs\":%u,\"resumeSp\":%u",
            irq.id, irq.number, irq.cs, irq.ip, irq.ss, irq.sp);
        state(); plz_state(); finish();
    }
    if (number != 0xfc) return;
    discover(); if (!discovered || cpu.pmode) return;
    PendingDis call = {reg_bx, reg_ax, reg_dx, SegValue(cs), old_ip}; pending.push_back(call);
    if (plz_enabled && call.function == 7 && call.ax == 1 && reg_cx == 0x72
        && reg_dx >= 0xe48 && match(reg_dx, 0x72, {0xba, 0xd4, 0x03, 0xb0, 0x0d})
        && match(reg_dx, 0x91, {0x60, 0x1e, 0x2e, 0xff, 0x06, 0x0c, 0x00})) {
        const unsigned base = reg_dx - 0xe48, code = base + 0xfe;
        if (match(code, 0xc618, {0xc8, 0x00, 0x00, 0x00, 0x8b, 0x46, 0x06})
            && match(code, 0xc000, {0xc8, 0x00, 0x00, 0x00, 0x1e, 0x06, 0x56, 0x57})) {
            plz_copper = reg_dx; plz_data = base + 0x2ee0;
            SRTraceWatchLine = (code << 4) + 0xc000;
            SRTraceWatchParameters = (code << 4) + 0xc618;
            begin("plz_layout"); fprintf(output, ",\"base\":%u,\"linePhysical\":%u,\"parametersPhysical\":%u", base, SRTraceWatchLine, SRTraceWatchParameters); plz_state(); finish();
        }
    }
    if (call.function == 4 || call.function == 7 || (call.function == 9 && call.ax != 0)) {
        begin("dis_enter"); fprintf(output, ",\"function\":%u,\"inputAx\":%u,\"inputDx\":%u,\"cx\":%u,\"type\":%u", call.function, call.ax, call.dx, reg_cx, type); state(); finish();
    }
}
void SRTraceIret() {
    using namespace srtrace; if (!enabled()) return;
    if (!pending_irqs.empty()) {
        const PendingIrq irq = pending_irqs.back();
        if (SegValue(cs) == irq.cs && reg_eip == irq.ip && SegValue(ss) == irq.ss && reg_sp == irq.sp) {
            pending_irqs.pop_back();
            begin("hardware_irq_return");
            fprintf(output, ",\"irqId\":%llu,\"number\":%u", irq.id, irq.number);
            state(); plz_state(); finish();
        }
    }
    if (pending.empty()) return;
    const PendingDis call = pending.back();
    if (SegValue(cs) != call.cs || reg_eip != call.ip) return;
    pending.pop_back();
    if (call.function == 6) {
        if (reg_ax == last_public_info && reg_bx == last_public_row && reg_cx == last_public_order) return;
        last_public_info = reg_ax; last_public_row = reg_bx; last_public_order = reg_cx;
    } else if (call.function == 10) {
        if (reg_ax == last_sync) return; last_sync = reg_ax;
    } else if (call.function != 1 && call.function != 4 && call.function != 7 && call.function != 9 && call.function != 0) return;
    begin("dis_return");
    fprintf(output, ",\"function\":%u,\"inputAx\":%u,\"inputDx\":%u,\"ax\":%u,\"bx\":%u,\"cx\":%u,\"dx\":%u", call.function, call.ax, call.dx, reg_ax, reg_bx, reg_cx, reg_dx); state(); finish();
}
void SRTraceFarJump(unsigned selector, unsigned offset, unsigned old_ip) {
    using namespace srtrace;
    if (cpu.pmode || reg_bp != 0xfcfc || reg_si != 0xfcfc || reg_di != 0x10 || reg_ax != 0 || reg_bx != 0 || reg_cx != 0xff || !enabled()) return;
    discover(); ++process_sequence;
    plz_copper = plz_data = SRTraceWatchLine = SRTraceWatchParameters = 0;
    begin("loader_dispatch");
    fprintf(output, ",\"targetCs\":%u,\"targetIp\":%u,\"callerIp\":%u,\"entryBytes\":\"", selector, offset, old_ip);
    for (unsigned i = 0; i < 32; ++i) fprintf(output, "%02x", byte(selector, offset + i));
    fputc('"', output); state(); finish();
}
void SRTraceExec(const char *name, unsigned flags, unsigned entry_cs, unsigned entry_ip, unsigned psp) {
    using namespace srtrace; if (!enabled()) return; begin("dos_exec"); fputs(",\"file\":", output); string(name);
    fprintf(output, ",\"flags\":%u,\"targetCs\":%u,\"targetIp\":%u,\"targetPsp\":%u", flags, entry_cs, entry_ip, psp); state(); finish();
}
void SRTraceInstruction(unsigned physical) {
    using namespace srtrace; if (!enabled()) return;
    if (physical != SRTraceWatchLine && physical != SRTraceWatchParameters) {
        if (user_process && process_sequence != user_process) return;
        if (!physical_filter_passes()) return;
        if (!ds_filter_values.empty()) {
            const unsigned value = word(SegValue(ds), ds_filter_offset);
            bool found = false; for (unsigned expected : ds_filter_values) if (value == expected) found = true;
            if (!found) return;
        }
        unsigned index = 0; while (index < SRTraceUserWatchCount && SRTraceUserWatches[index] != physical) ++index;
        if (index == SRTraceUserWatchCount) return;
        begin("instruction"); fputs(",\"label\":", output); string(user_watch_names[index].c_str());
        fprintf(output, ",\"physical\":%u,\"ax\":%u,\"eax\":%u,\"bx\":%u,\"cx\":%u,\"dx\":%u,\"si\":%u,\"di\":%u,\"bp\":%u,\"es\":%u,\"fs\":%u", physical, reg_ax, (unsigned)reg_eax, reg_bx, reg_cx, reg_dx, reg_si, reg_di, reg_bp, SegValue(es), SegValue(fs));
        state(); memory_range("dsBytes", SegValue(ds), ds_offset, ds_length); memory_range("csBytes", SegValue(cs), cs_offset, cs_length); memory_range("fsBytes", SegValue(fs), fs_offset, fs_length);
        memory_range("bpBytes", SegValue(ss), (reg_bp + bp_offset) & 0xffff, bp_length);
        // Released STMIK upload call: DS:SI input, CX length, EBX GUS address.
        // No guest writes, mixer advance, or generic memory-range expansion.
        if (gus_upload_enabled && SegValue(cs) == 0xb4f && reg_eip == 0x7234
                && match(SegValue(cs), 0x7234, {0xe8, 0x05, 0x00})) {
            if (reg_si != 0 || reg_cx > 64064) E_Exit("Unexpected STMIK sample upload range");
            fprintf(output, ",\"gusUploadAddress\":%u,\"gusUploadLength\":%u", (unsigned)reg_ebx, (unsigned)reg_cx);
            memory_range("sampleBytes", SegValue(ds), reg_si, reg_cx);
            memory_range("instrumentBytes", SegValue(es), 0, 80);
        }
        finish(); return;
    }
    if (!plz_copper) return;
    begin(physical == SRTraceWatchLine ? "plz_line" : "plz_parameters");
    fprintf(output, ",\"physical\":%u,\"arguments\":[", physical);
    for (unsigned i = 0; i < 4; ++i) fprintf(output, "%s%u", i ? "," : "", word(SegValue(ss), reg_sp + 4 + i * 2));
    fputc(']', output); state(); plz_state(); finish();
}
void SRTraceFarCall(unsigned selector, unsigned offset) {
    using namespace srtrace; if (!plz_copper || selector != plz_copper || !enabled()) return;
    begin("plz_copper_enter"); fprintf(output, ",\"targetCs\":%u,\"targetIp\":%u", selector, offset); state(); plz_state(); finish();
}
void SRTraceFarReturn() {
    using namespace srtrace; if (!plz_copper || SegValue(cs) != plz_copper || !enabled()) return;
    begin("plz_copper_return"); state(); plz_state(); finish();
}
void SRTracePlaneMask(unsigned value) {
    using namespace srtrace; if (!enabled()) return;
    if (plz_copper) {
        begin("plz_plane_mask"); fprintf(output, ",\"value\":%u", value); state(); plz_state(); finish();
    }
    if (planes_enabled && (!user_process || user_process == process_sequence) && physical_filter_passes()) {
        begin("plane_mask"); fprintf(output, ",\"value\":%u", value); state(); finish();
    }
}
void SRTraceDac(unsigned index, unsigned component, unsigned value, bool full_load) {
    using namespace srtrace; if (!enabled() || !dac_enabled) return;
    if (user_process && process_sequence != user_process) return;
    if (!physical_filter_passes()) return;
    begin("dac_write");
    fprintf(output, ",\"index\":%u,\"component\":%u,\"value\":%u,\"fullLoad\":%s",
        index, component, value, full_load ? "true" : "false");
    state(); finish();
}
void SRTraceSlice() {
    using namespace srtrace; if (!enabled() || CPU_Cycles <= 0) return;
    const unsigned physical = (SegValue(cs) << 4) + reg_eip;
    if (physical >= user_slice_start && physical < user_slice_end &&
        (!user_process || user_process == process_sequence) && physical_filter_passes()) {
        begin("core_slice"); fprintf(output, ",\"physical\":%u", physical); state(); finish();
    }
    if (!plz_copper || physical < SRTraceWatchLine || physical >= SRTraceWatchParameters) return;
    begin("plz_slice"); fprintf(output, ",\"physical\":%u", physical);
    state(); plz_state(); finish();
}
