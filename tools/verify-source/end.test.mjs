import assert from 'node:assert/strict';
import fs from 'node:fs';
import { gunzipSync } from 'node:zlib';
import test from 'node:test';
import { createRenderer, expand, sha256 } from '../verify/common.mjs';
import { NATIVE_486_CLOCK_PROVENANCE } from '../../js/audio/SecondRealityNativeClock.js';
import { EndLogoEffect } from '../../js/parts/END.js';

test('END inherits the city, fades in and fades out at the native global music epochs', async () => {
  const metadata=JSON.parse(fs.readFileSync(new URL('../verify-end/fixtures/frames.json',import.meta.url)));
  const {render}=await createRenderer();
  for(const entry of [...metadata.frames,...metadata.frames.toReversed()]) {
    const expected=gunzipSync(fs.readFileSync(new URL(`../verify-end/fixtures/${entry.file}`,import.meta.url)));
    assert.equal(sha256(expected),entry.rgbSha256);
    const time=(metadata.provenance.dispatchPicMs+entry.processLocalMs-NATIVE_486_CLOCK_PROVENANCE.referenceEpochPicMs)/1000;
    assert.deepEqual(expand(render(time),entry.width,entry.height).rgb,expected,`${entry.capture}:${entry.frame}`);
  }
});

test('END native clock excludes standalone routes and other machines', async () => {
  const {demo}=await createRenderer(),effect=demo.effects.end;
  for(const options of [{pacing:'ideal'},{pacing:'386dx33'},{pacing:'486dx33',standalone:true}]) {
    assert.equal(new EndLogoEffect(effect.asset,null,{...options,normal486Scanout:true}).normal486Scanout,false);
  }
});
