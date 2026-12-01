---
name: ffx-sound-design
description: Plan sound effects, music bed and ducking that match what is happening on screen. Use together with ffx-scene-plan; part of gate G3.
---

# Sound design

- Every sound has a `reason` tied to a visual event (count-up tick-roll, chart draw swell, card pop, transition whoosh, subtle impact on key stat). No sound without a reason; no ticking loops under narration.
- Hierarchy: narration first. Music bed at `musicBedDb` (default -24 dB) with ducking of at least 4 dB under speech and 150-300 ms eased ramps. One-shots never land on top of key spoken words.
- Density cap: at most 5 one-shots in any 1 s window; do not repeat the same asset twice in a row (rotate pools).
- Align hits to the frame of the visual event; a transition sound should peak one frame before the cut.
- Sources: synthesized or CC0/licence-checked assets only; record each licence in `sound_plan`.
- Tooling: `ffx mix-audio` places events and mixes; `ffx qa-video` checks loudness, silence and peaks on the final file. Sound effects are original or CC0 files stored under the run's `sfx/` folder; record each file's origin and license in `sound_plan`.
- Validate with `ffx validate sound_plan`.

## Mixing
Once the user approves the sound plan, `node factory/bin/ffx.mjs mix-audio ...` places narration and every SFX event at exact sample offsets (frame -> samples at 48 kHz), ducks the music bed under narration with a side-chain compressor (`depthDb` selects the compressor ratio, so the real depth is approximate), and loudness-normalises the result to the target in `config/pipeline.json`. Listen to it before G4; the loudness number does not tell you whether it sounds good.

## Automatic path (patch 45)
`ffx sfx-render --out sfx/` -> `ffx sound-plan --plan plan.json --voice voice.json --timings t.json --sfx-dir sfx/ --out sound_plan.json` -> `ffx sound-check ...` -> `ffx mix-audio`. The sound kit (`config/sound/kit.json`) decides which motion gets which sound; change the kit, not the code. The report next to the sound plan lists what was dropped for density and which motions are silent on purpose. A person still listens before G4.

## Patch 46 rules (supersede the density numbers above)
- Sound only where it carries meaning: key figure lands, chart finishes, scene change. Everything else is silent (the kit's `skip` list). One sound per beat, 8 per minute at most, never longer than 400 ms.
- Levels are dB relative to the narration, never absolute. Effects sit about 21-26 dB under the voice; music about 11 dB under it between sentences and 17 dB while the narrator speaks.
- Listen first: run the `Sound Preview` workflow (confirm PREVIEW), open `timeline.html`, listen to `mix.m4a` and `phone.m4a`. Tune the kit data from what you hear; do not edit code.

## Patch 51 rules (kit v3, supersede older numbers)
- Our own sounds only, synthesised from `config/sound/kit.json`; no downloaded packs. A new family is a new kit file.
- Timing comes from `src/motion/cues.mjs` (same windows as the picture). Never hand-place a sound at a frame; change the cue table instead.
- Placement is by sample: start = cue frame sample - the sound's measured hit moment (manifest `onsetSec`/`peakSec`). The mixer audits it; any `alignment` warning is a bug.
- How many sounds: kit `profile` (minimal / balanced / rich). Too busy: use minimal. Too quiet: raise cue `relDb` (ceiling), not the floor.
- Pitched sounds stay in the music's key (kit `tuning`); hit sounds keep out of 2-5 kHz so they never fight consonants.
