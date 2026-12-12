// Timing inputs come from production replay/state, never captured commands.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { createGunzip, createGzip } from 'node:zlib';
import { createInterface } from 'node:readline';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { StmikDriverTiming } from './stmik-driver-timing.mjs';
import { StmikGusDriver } from '../../js/audio/StmikGusDriver.js';
import { IBXMModule, IBXMReplay } from '../../js/audio/IBXM.js';
import { prepareStmikGusSamples } from '../../js/audio/StmikGusSamples.js';
import { extractSecondRealityPack, prepareSecondRealityModule } from '../../js/audio/SecondRealitySoundtrack.js';
import { native486StmikInitialChannels } from '../../js/audio/SecondRealityReplay.js';
import { NATIVE_486_SONGS, native486SongSchedule } from '../../js/audio/SecondRealityNativeClock.js';

const root = fileURLToPath(new URL('../../', import.meta.url));
const directory = path.resolve(process.argv[2] ?? path.join(root,'.verification/stmik-driver-timing'));
fs.mkdirSync(directory,{recursive:true});
const cache = path.join(root,'.verification/stmik-driver-prototype/ticks.jsonl.gz');
const sha = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
assert.equal(sha(cache),'84035a49b39b298a651df4244693407c962c70ff410f9d4d7439645554536281');
const sources = extractSecondRealityPack(fs.readFileSync(path.join(root,'data/MAIN/DATA/REALITY.FC'))).map(prepareSecondRealityModule);
const modules = sources.map(bytes => {
  const module = new IBXMModule(new Int8Array(bytes)); module.stmikGusSamples = prepareStmikGusSamples(bytes); return module;
});
const driver = new StmikGusDriver(), model = new StmikDriverTiming(), retained = new Map();
const input = fs.createReadStream(cache), gunzip = createGunzip();
input.on('error',error => gunzip.destroy(error));
const lines = createInterface({input:input.pipe(gunzip),crlfDelay:Infinity});
const output = path.join(directory,'predictions.jsonl.gz'), gzip = createGzip();
const finished = pipeline(gzip,fs.createWriteStream(output));
const counts = {ticks:0,writes:0,shutdowns:0,shutdownWrites:0,stateFields:0,instructions:0,ioCycles:0,zeroWriteTicks:0};
const songTicks = [], examples = [];
let currentSong=-1,replay,schedule;
const commandTuple = c => [c.voice,c.register,c.value,c.sourceIp];
async function check(logical, target, song, tick, shutdown=false) {
  const result = model.run(logical,driver.getState(),{shutdown});
  const generated = shutdown ? driver.shutdown() : driver.commit(logical);
  assert.deepEqual(result.commands.map(commandTuple),generated.commands.map(commandTuple),`Production values ${song}:${tick}`);
  assert.deepEqual(result.commands.map(commandTuple),target,`Original values ${song}:${tick}`);
  const {statistics,...expectedState}=driver.getState(); assert.deepEqual(result.state,expectedState,`Driver carry ${song}:${tick}`);
  counts.stateFields+=65; counts.instructions+=result.instructions; counts.ioCycles+=result.ioCycles;
  if(shutdown){counts.shutdowns++;counts.shutdownWrites+=target.length;}
  else{counts.ticks++;counts.writes+=target.length;if(!target.length)counts.zeroWriteTicks++;}
  const record={song,tick,shutdown,...result};delete record.state;
  if(examples.length<2)examples.push(record);
  if(!gzip.write(JSON.stringify(record)+'\n'))await once(gzip,'drain');
}
for await(const line of lines){
  const tick=JSON.parse(line);
  if(tick.song!==currentSong){
    assert.equal(tick.song,currentSong+1);currentSong=tick.song;songTicks.push(0);driver.reset();
    const song=NATIVE_486_SONGS[currentSong];schedule=native486SongSchedule(currentSong);
    replay=new IBXMReplay(modules[song.moduleIndex],44100,{stmikCompatibility:true,...schedule,
      stmikGusSamples:modules[song.moduleIndex].stmikGusSamples,
      stmikInitialChannels:native486StmikInitialChannels(modules,currentSong,retained)});
    replay.setSequencePos(song.startOrder);
  }
  assert.equal(tick.tick,songTicks[currentSong]++);
  if(tick.tick)assert.equal(replay.advanceStmikTick(),schedule.tickFrames[tick.tick-1]);
  const logical=replay.getStmikDriverInputs();
  await check(logical,tick.actual,tick.song,tick.tick);
  if(tick.shutdownActual.length)await check(logical,tick.shutdownActual,tick.song,tick.tick,true);
}
gzip.end();await finished;
assert.deepEqual(songTicks,NATIVE_486_SONGS.map(s=>s.tickCount));
assert.equal(counts.writes+counts.shutdownWrites,924290);
const files=['js/audio/IBXM.js','js/audio/StmikGusDriver.js','js/audio/StmikGusSamples.js',
  'js/audio/SecondRealityReplay.js','js/audio/SecondRealityNativeClock.js',
  'tools/verify-gus/stmik-driver-timing.mjs','tools/verify-gus/stmik-driver-microcode.json',
  'tools/verify-gus/build-driver-microcode.py','tools/verify-gus/compare-driver-microprogram.mjs'];
const report={schemaVersion:1,scope:'All normal-route source driver paths, uninterrupted normal-core accounting only. Production replay/state inputs; original commands are targets. No captured timestamps determine offsets.',
  counts,songTicks,exactValuesAndState:true,timingCompared:false,
  provenance:Object.fromEntries(files.map(f=>[f,sha(path.join(root,f))])),
  originalCacheSha256:sha(cache),predictionsSha256:sha(output),examples};
fs.writeFileSync(path.join(directory,'report.json'),JSON.stringify(report,null,2)+'\n');
console.log(JSON.stringify({counts,songTicks,exactValuesAndState:true,timingCompared:false}));
