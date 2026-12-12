// The normal GUS loader route from MAIN/U2.ASM and released STMIK call sites.
// No fixture, captured timestamp or captured register is read here.
import {
  stmikGusProbeWrites, stmikGusHardwareInitializeWrites, stmikGusClearVoiceWrites,
  stmikGusPanWrites, stmikGusColdLogicalClearWrites, stmikGusResetWrites,
} from '../../js/audio/StmikGusInitialization.js';

export function normalStmikGusInitializationRoute() {
  const groups = [];
  const add = (routine, caller, commands) => groups.push({ routine, caller, commands });
  const clear = caller => add('clearVoices', caller, stmikGusClearVoiceWrites());
  const pan = caller => add('pan', caller, stmikGusPanWrites(true));
  // _zinit: autodetect 6354 and configured-port initialize 63AF each probe.
  add('probe', '6354 -> 72C8', stmikGusProbeWrites());
  add('probe', '63AF -> 72C8', stmikGusProbeWrites());
  add('initialize', '63F0 -> 6486', stmikGusHardwareInitializeWrites(0));
  clear('63F3 -> 64FC');
  // MAIN restartmus calls zshutup even before the first module is loaded.
  add('coldLogicalClear', '25F6 -> 5614 -> 5781 -> 6FA7', stmikGusColdLogicalClearWrites());
  clear('module0: 243F -> 56BC -> 569A -> 7386 -> 64FC');
  // _zsoundon has both a header refresh and an explicit output-mode refresh.
  pan('soundon: 22C1 -> 5424 -> 5345 -> 2A2C -> 65D0');
  pan('soundon: 22CD -> 2B9F -> 2A2C -> 65D0');
  add('initialize', 'soundon: 2B9F -> 6569 -> 6486', stmikGusHardwareInitializeWrites(15));
  clear('soundon: 6584 -> 64FC');
  pan('soundon: 658D -> 65D0');
  for (let song = 0; song < 3; song++) {
    if (song) clear(`module${song}: 243F -> 56BC -> 569A -> 7386 -> 64FC`);
    pan(`play${song}: 258B -> 5424 -> 5345 -> 2A2C -> 65D0`);
    clear(`play${song}: 258E -> 56BC -> 569A -> 7386 -> 64FC`);
  }
  // Logical shutdown is generated separately by StmikGusDriver.shutdown().
  clear('soundoff: 231A -> 2BD2 -> 6591 -> 64FC');
  add('reset', 'soundoff: 6599 -> 6470', stmikGusResetWrites(15));
  return groups;
}
