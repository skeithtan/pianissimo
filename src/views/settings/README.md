# src/views/settings — Settings overlay

`SettingsOverlay` is a full-height `Sheet` over the current view (the view stays mounted, so the
selected score and passage are never lost). Mounted once by `app/App.tsx`; open it with
`openSettings()`. Escape and the close button dismiss it, focus moves in and returns to the
opener, and it fades in and out. The landscape sheet uses 70% of the viewport width, up to
1,100 px. On phones the sheet fills the screen. The tab list sits on the left on wide
landscape screens and scrolls across the top on narrower or portrait screens. Four tabs, each a
column of sections (U143). All panels stay mounted so typed text survives
switching tabs, except the piano setup (`views/connection`, lazy), which is mounted only while its
tab is shown. `settingsTab` (`app/navigation.ts`) keeps the tab used last; `openConnection()` opens
Piano and sound, and `openNoteRules()` (the score's menu) opens Reading help with the Note names
rules in view and focused.

| Tab, section | Content | Applies |
| --- | --- | --- |
| Reading help, Note names | Off / Conditional / All; in Conditional a staff per clef (G and F first, then any other clef key in settings) with a draggable band over the notes that stay plain, and Reset (U201) | immediately (U189) |
| Reading help, Naming style | Letter / fixed do, si / ti, octave, *Always show effective accidentals* (default on), *Simplify enharmonic names* (default off); live examples (B♯4 in C♯ major, C♯4 in D major, F𝄪4, B♭4 in F major) computed with `core/naming` | immediately |
| Reading help, Hints | Automatic threshold 1 / 2 / 3 / custom positive integer / off; lifetime 10 / 20 / 30 / 60 s / custom / Until correct; fade duration (100–1000 ms, default 300); red flash; Rushing and Dragging indicators with cursor tint; a **Keep time** group (`KeepTimeGroup.tsx`, P13): the timing window Tight ±80 ms / Normal ±150 ms (default) / Loose ±250 ms with one line of explanation (a stored non-preset value shows "Now ±N ms." with no choice selected), and the sound delay (`SoundDelaySetting.tsx`, P45): tap along with 16 clicks, then the measured delay with Reset | immediately (a new Keep time window stops a Keep time attempt in progress, like a Note names change) |
| Piano and sound, Piano | The piano setup (`views/connection`): your piano, live input, playback to the piano, hint pedal with its action | see its README |
| Piano and sound, Sound | Destination: Auto (default) / Connected piano (MIDI) / Browser sound; browser volume; accompaniment level (only here); optional input monitoring | immediately |
| Piano and sound, Metronome | "Metronome click" (`metronome.enabled`, off: Listen, Wait, Follow), "Click in Keep time" (`metronome.keepTime`, on: the Keep time attempt after its count-in, P20) and one volume (disabled only when both are off; the Practice menu edits the switch that applies, U87), a remembered audio output where supported, and Test click (U114) | immediately |
| Piano and sound, Performance recording | The remembered audio input and *Choose again*, which forgets it (D20) | immediately |
| Piano and sound, Microphone | No control: says that Follow uses the microphone only without a connected piano (P37) and what it then does (no other hand, no metronome) | |
| App | Language; theme System / Light / Dark; score paper; suggestions toggle | immediately |
| Data, Backup and restore | Export backup (download), Restore from backup (confirm, then the merge report or why the file is not a backup, in place), storage status line. Uses its own `LibraryModel` and `LibraryDeps` from `views/library` (DECISIONS L7) | on Restore |
| Data, Recordings | *All recordings* opens the recordings list (lazy) over Settings | — |
| Data, About | Version, MusicXML-only import, data stays on this device, Salamander credit with CC-BY 3.0 link, this browser's capabilities | — |

## Note names settings (spec "Persistent score labels")

Every mode, rule and tied-note (U69) edit applies at once (U189, `labelEdits.ts`) through `applyLabelSettings`,
which runs the `onBeforeApplyLabels` hook (the practice session interrupts a scored attempt) and then updates
settings. In Conditional, `NoteBand` draws each clef's rule as a band over natural notes (`core/naming/band.ts`):
drag either end or tap where the nearer one should go; a drag applies when it ends, and one that turns into a
scroll is dropped. Each end is also a visually hidden range input for the keyboard and screen readers. The ends
can meet but not cross, and an end at the edge of the staff turns that condition off. A stored pitch between two
notes, or beyond the staff, stays until its end is moved; the words beside the clef always say the real one.
Reset restores `TREBLE_PRESET` and `BASS_PRESET`. A narrow staff shows fewer notes, never smaller names.

## Files

`SettingsOverlay.tsx` (sheet, tabs, the Reading help and Piano and sound panels, close handling),
`LabelsSection.tsx`, `NoteBand.tsx` + `bandOutlines.ts`, `labelEdits.ts`, `NamingSection.tsx` +
`namingExamples.ts`, `HintsSection.tsx` + `numbers.ts` + `KeepTimeGroup.tsx` + `SoundDelaySetting.tsx`, `SoundSection.tsx`
(Sound, Metronome, Performance recording, Microphone), `AppSection.tsx`, `DataPanel.tsx`
(`BackupSection.tsx`, recordings, `AboutSection.tsx`), `pedalSummary.ts` (used by the piano setup),
`parts.tsx` (layout), `settings.module.css`, `testkit.tsx` (test helpers).

## Decisions and open points

- **Custom from Off** (hint threshold) starts at 4 wrong attacks, and **custom from Until
  correct** (lifetime) at 45 s, so the custom field always has a valid starting value.
- **Fade duration** is limited to 100–1000 ms in the UI (the spec requires a smooth fade, not an
  instant one). The engine clamps it to the hint lifetime.
- **Input monitoring** (`sound.monitorInput`, default off) is in Sound because the
  setting exists in the contract; the playback module must implement it or the toggle should go.
- **Browser-sound download** is described as "about 2 MB" (30 MP3s, DECISIONS S1).

## Tests

`SettingsOverlay.test.tsx` (open/close/Escape/focus/tabs), `LabelsSection.test.tsx`
(hook order, the bands by slider and by drag, Reset, other clefs),
`Sections.test.tsx` (naming examples change with every switch, hints, Keep time window, sound,
app, about), `BackupSection.test.tsx` (export download, in-place restore with merge report, invalid file),
`helpers.test.ts`. Run: `npx vitest run src/views/settings`.
