# core/tracking — where in the score the player is

`ScoreTracker` (`tracker.ts`, DECISIONS P43) keeps the place of a player who is never held up and never
graded, from what they strike. It serves every input: a MIDI piano says which keys were struck, the
microphone's listener (`core/hearing`) how likely each key was. Pure and synchronous: no clock, no audio,
no DOM, no import from other modules.

```
strike(time, odds[88], more?) ─► a probability for every onset group ─► group (struck last), sure
seek(group)                       (a tap, or the start: that group is next)
```

It is a hidden Markov model whose places are all onset groups of the piece, updated once per strike. The two
rules everything else serves:

1. **No place is ever out of reach.** Every strike gives each place a small share, so whoever is elsewhere
   is found within a few strikes, wherever that is. There is no window around the place shown, and no
   threshold a strike must pass to count. (The followers before it had both, and got stuck.)
2. **Time alone moves nothing.** A held chord, a pause or a search for the next note is no strike.

What a strike may be, each with its chance: the next group; one further on, with those between left out; the
same group again (the rest of a rolled chord, or struck once more); no note of the score (a wrong key or a
noise; more likely right after another one, because whoever looks for a note goes on looking); nothing at all
(the listener is often unsure); or the beginning of something elsewhere: near where they were, at a bar line,
where they would be by now had they played on unheard, or where they went back to before.

- **One hand alone.** The same probabilities are kept for three ways of playing (both hands, either one), so a
  group without a note for the hand that plays is passed over.
- **Looking for a note.** Most wrong keys lie beside the right one (`close`). At the place shown they speak for
  staying there. Elsewhere they say nothing: a key that is nearly right for some other place must not lead there.
- **Slips.** A key beside the right one may also be the next group, played wrong in passing (`slip`). Both stay
  open until the next strike: one more wrong key is a search, the note after it is a slip.
- **Ornaments.** Where the score has a grace note, trill, mordent or turn (`TrackedGroup.ornament`, `running`), its
  strokes are as likely as playing on, in any number, and move nothing; one may also sound together with the
  next group.
- **What the piano, the room and the listener are like** is learned per key: how often it is missed (a group whose
  keys often are is stepped over more readily), how often it sounds unasked (`learn`), and which keys a crowd, a
  voice or a chime is taken for (`noise`: strikes that were still no note of the score a few strikes later). The
  share of such strikes is learned too.
- **A loud crowd** swallows notes and adds strikes of its own. The fainter the player's notes sound, the more of
  them go unheard (`faint`: a relation measured at five levels of crowd), so stepping over notes costs less. A share
  of noises that lasts means a noisy room, where wrong keys beside the right one are no sign of a search.
- **The pace** makes a strike that comes far too early less likely. It is learned only where the place is sure.
- **Doubt.** The listener passes on faint notes, and this module decides what to make of them: evidence far below
  what this player's notes usually have (`doubt`, learned with `lean`) was perhaps no strike at all.
- **Led away.** For a few notes after going to a far place, the one before stays likely (`home`): if the player never
  left it, or a tap was only a look, the next note there brings the view back.
- **Practicing a passage.** When the place goes back, the last 16 strikes are read backwards from it to find
  where the passage began and where they had left; both are remembered, and make the same way back likelier
  the next time (`restart`, `loop`).
- **What is shown** (`#settle`) follows the likeliest group at once when it is up to 6 groups on. Going further,
  or back, needs it to be clearly likelier than the present place (`sureAhead`, `sureBack`, `sureFar`), and
  two strikes in a row to say so unless it is nearly certain (`sureNow`): a view that flies off to another
  page for one stray note is worse than one that comes a note later.

Cost: one pass over the piece per strike, a fraction of a millisecond.

What it cannot do: tell two passages with the same notes apart before they differ. It then prefers playing on
and the places practiced before, and corrects itself at the first note that differs.

The numbers in the options were searched on simulated learners (13 pieces: slips, stops, going back, loops,
skips, one hand, hunting for notes), as MIDI and as sound rendered on pianos and in rooms the listener never
heard, and on the reference recording, with and without a crowd behind; half of the pieces were kept out as a
test. See DECISIONS P43.
