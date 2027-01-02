# Credits

## The people who contributed to the first ABCC

Four people outside the project sent work to
[`agent-battle-command-center`](https://github.com/mrdushidush/agent-battle-command-center)
and had it merged. For most of that repository's life the README thanked five
upstream projects and zero humans, and closed with *"Built with ❤️ by the ABCC
community"*. That was an omission, and naming them here is the correction.

| | What they contributed to v1 |
|---|---|
| **Gonçalo Alves** | The keyboard-shortcut layer, the voice-pack plumbing and pack selection, the top bar, the task cards and queue, the shortcuts-help panel, and the UI skeleton components |
| **Mohit Hingorani** | `forceRecoverAll()` on the stuck-task recovery service, and work on the active-missions view |
| **Ayush Joshi** | The task queue component |
| **Karel Švancar** | The top bar and task card |

**Version 1.0 has none of their code any more, and that is not a slight.** Its
engine is a rewrite in Rust that began in a repository of its own, and its web
screen is new. What they built is in this repository's history, and complete
under the tag `legacy-final`. The three files with contributed lines whose
behaviour lives on were written again from what they do, a decision taken on
2026-08-27 so that no copyright question arises, before anyone measured how small
the affected surface was.

It turned out to be very small. In the voice-pack file, every one of the 95 voice
lines is David's own; the contributed lines are the interface declaration, four
signatures, and the event keys repeated across three packs. In the audio manager,
the queueing behaviour — the part that is not obvious — is David's; the
contributed lines are two accessors and two wrappers. In the recovery service, the
contribution is one method.

**So this is an acknowledgement, not a licence claim.** Credit is given here
because it is deserved, not because it is owed.

## Assets

The 96 voice lines and the identity are David's own work, generated or drawn for
v1 (the voices with [Bark](https://github.com/suno-ai/bark), on a graphics card at
home). They are in `web/public/voices/` as MP3; the originals and the scripts that
made them are under the tag `legacy-final`. The pictures of the war room in
`web/public/room/` were made for it in December 2026.

The sounds of the battle in `web/public/sounds/` are mixed from recordings of real
guns and explosions that their authors gave away without any conditions (CC0). They
don't ask to be named, and here they are anyway:

- [The Free Firearm Sound Library](https://opengameart.org/content/the-free-firearm-sound-library),
  recorded by Ben Jaszczak, Brian Nelson, Kevin Heras and Matthew Nanney: the rifles
  and shotguns in every gun
- [25 CC0 bang / firework SFX](https://opengameart.org/content/25-cc0-bang-firework-sfx)
  by rubberduck: most of the explosions
- [Gunshots](https://opengameart.org/content/gunshots) by kurt: the black powder under
  the cannons
- [Tiny Naval Battle Sounds Set](https://opengameart.org/content/tiny-naval-battle-sounds-set)
  by Iwan Gabovitch (qubodup): the largest explosions and the engines of the rockets. Its
  `ExplosionMetal` is not used, because its README is not sure where that one comes from

The music, `web/public/music/battle.mp3`, is by MintoDog, who gave it away in the same way
(CC0). It is made of the strongest parts of four songs, cut on the beat and evened out in
loudness, in this order:

- [Heavy Boss Battle 1](https://opengameart.org/content/heavy-boss-battle-1)
- [Heavy Boss Battle 2](https://opengameart.org/content/heavy-boss-battle-2)
- [Heavy Battle 2](https://opengameart.org/content/heavy-battle-2)
- [Heavy Battle 1](https://opengameart.org/content/heavy-battle-1)

The two fonts, [Orbitron](https://github.com/theleagueof/orbitron) and
[JetBrains Mono](https://github.com/JetBrains/JetBrainsMono), are under the SIL
Open Font License. Its text is beside them in `web/public/fonts/`.

The voice packs are `tactical`, `mission-control` and `field-command`; no
franchise naming from the original pull request survives, and none is used.

## Upstream

ABCC depends on the Rust ecosystem, and on llama.cpp and LM Studio for local
model serving. Its architecture was informed by reading three predecessor
codebases — ABCC v1, Claudette and battle-command-forge — as specification and as
a source of test cases. Where a design here is better than theirs, it is usually
because one of them shipped the defect first and left it where it could be
measured.

Three modules are not reimplementations but ports, from
[Claudette](https://github.com/mrdushidush/claudette) — David's own code, under
the same `MIT OR Apache-2.0` licence: the conversation compaction
(`crates/abcc-engine/src/compact.rs`), the stale tool-result eviction
(`crates/abcc-engine/src/evict.rs`) and the chat line editor
(`crates/abcc/src/line_editor.rs`), tests included. Each one's header names the
file it came from and lists what changed.
