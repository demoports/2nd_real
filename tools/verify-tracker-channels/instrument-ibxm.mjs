// Read-only observer methods injected into an in-memory copy, never production.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createHash } from 'node:crypto';

export async function instrumentedIbXm() {
  const original = fs.readFileSync(new URL('../../js/audio/IBXM.js', import.meta.url), 'utf8');
  let source = original;
  const replace = (before, after) => {
    assert.equal(source.split(before).length - 1, 1, `Unique observer site: ${before.slice(0, 60)}`);
    source = source.replace(before, after);
  };
  replace('\tthis.setSamplingRate( samplingRate );\n\tthis.setSequencePos( 0 );', `
  this.auditSnapshot = function() {
    return { order: seqPos, row: row, nextRow: nextRow, tickRemaining: tick,
      speed: speed, tempo: tempo, globalVolume: instance.globalVol,
      tickIndex: tickSchedulePosition, channels: channels.map(channel => channel.auditSnapshot()) };
  };
  this.auditAdvanceTick = function() {
    var length = nextTickLen();
    for (var channel of channels) channel.updateSampleIdx(length * 2, samplingRate * 2);
    seqTick();
    return length;
  };
\tthis.setSamplingRate( samplingRate );\n\tthis.setSequencePos( 0 );`);
  replace('\tthis.plRow = 0;\n\tthis.resample', `
  this.auditSnapshot = function() {
    return { channel: id, instrument: instrument.auditId ?? 0,
      sampleInstrument: sample.auditInstrument ?? 0, sampleIndex: sample.auditIndex ?? 0,
      keyOn, rowInput: { key: noteKey, instrument: noteIns, volume: noteVol, effect: noteEffect, parameter: noteParam },
      ...(typeof stmikInstrumentSelected === 'undefined' ? {} : { stmikInstrumentSelected, stmikSampleAvailable }),
      ...(typeof stmikChannelActive === 'undefined' ? {} : { stmikChannelActive, stmikSilentRows }),
      period, portamentoTargetPeriod: portaPeriod, frequencyHz: freq,
      selectedInstrumentC2Rate: instrument.samples[0].stmikC2Rate ?? null,
      ...(typeof stmikCurrentPeriod === 'undefined' ? {} : {
        sourceCurrentPeriod: stmikCurrentPeriod, sourceFrequencyHz: stmikSourceFrequency,
        sourceSpeed: stmikSpeed, sourceC2Rate: stmikC2Rate }),
      volume, panning, mixedAmplitude: ampl, mixedPan: pann,
      sampleOffset, samplePosition: sampleIdx, loopStart: sample.loopStart, loopLength: sample.loopLength,
      vibratoAdd, arpeggioAdd, tremoloAdd, vibratoPhase, vibratoSpeed, vibratoDepth,
      effectTick: fxCount, retriggerCount: retrigCount, retriggerTicks: retrigTicks, retriggerVolume: retrigVolume,
      effectMemory: { portaUpParam, portaDownParam, tonePortaParam, offsetParam, arpeggioParam, vslideParam,
        ...(typeof stmikLastEffectParam === 'undefined' ? {} : { stmikLastEffectParam }) } };
  };
  var auditEvent = function(type, fields) {
    if (typeof replay.auditEvent === 'function') replay.auditEvent({ channel: id, type, ...fields });
  };
\tthis.plRow = 0;\n\tthis.resample`);
  replace('\tthis.row = function( note ) {', '\tthis.row = function( note ) {\n\t\tauditEvent("row", { input: { key: note.key, instrument: note.instrument, volume: note.volume, effect: note.effect, parameter: note.param } });');
  replace('\t\t\tinstrument = replay.module.instruments[ noteIns ];', '\t\t\tinstrument = replay.module.instruments[ noteIns ];\n\t\t\tauditEvent("instrument", { instrument: noteIns });');
  replace('\t\t\tsampleOffset = offsetParam << 8;', '\t\t\tsampleOffset = offsetParam << 8;\n\t\t\tauditEvent("sample-offset", { offset: sampleOffset });');
  replace('\t\t\tif( noteKey > 96 ) {\n\t\t\t\tkeyOn = false;', '\t\t\tif( noteKey > 96 ) {\n\t\t\t\tauditEvent("key-off", { key: noteKey });\n\t\t\t\tkeyOn = false;');
  replace('\t\t\t\tif( !isPorta ) {\n\t\t\t\t\tif( replay.stmikGusSamples', '\t\t\t\tauditEvent("note-target", { key: noteKey, instrument: instrument.auditId ?? 0, period: portaPeriod, portamento: isPorta });\n\t\t\t\tif( !isPorta ) {\n\t\t\t\t\tif( replay.stmikGusSamples');
  replace('\t\t\t\t\tsampleIdx = sampleOffset;', '\t\t\t\t\tsampleIdx = sampleOffset;\n\t\t\t\t\tauditEvent("sample-start", { key: noteKey, instrument: sample.auditInstrument ?? 0, sample: sample.auditIndex ?? 0, offset: sampleIdx, effectTick: fxCount });');
  replace('\t\t\tretrigCount = sampleIdx = 0;', '\t\t\tretrigCount = sampleIdx = 0;\n\t\t\tauditEvent("retrigger", { offset: 0, volumeCommand: retrigVolume, interval: retrigTicks });');
  replace('\t\t\t\t\tsampleIdx = 0;', '\t\t\t\t\tsampleIdx = 0;\n\t\t\t\t\tauditEvent("retrigger", { offset: 0, effect: noteEffect });');
  const module = await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);
  return { ...module, sourceSha256: createHash('sha256').update(original).digest('hex'),
    instrumentedSha256: createHash('sha256').update(source).digest('hex') };
}

export function labelModule(module) {
  module.instruments.forEach((instrument, index) => {
    instrument.auditId = index;
    instrument.samples.forEach((sample, sampleIndex) => {
      sample.auditInstrument = index; sample.auditIndex = sampleIndex;
    });
  });
  return module;
}
