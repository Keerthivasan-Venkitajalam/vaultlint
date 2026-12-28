# The film

84 seconds, 1080 by 1350. A lamp, a banknote that is really a contract, and 28 vaults that were robbed.

Why it looks and sounds the way it does, and what every claim in it rests on: [**`WHY.md`**](WHY.md).

| file | |
|---|---|
| `vaultlint.mp4` | the film, with a voice |
| `vaultlint-no-voice.mp4` | the same with its sound only, for places where captions do the talking |
| `preview.gif`, `poster.jpg` | the short loop in the README, the still on the website |
| `thumbnail.jpg` | what people see before they press play |
| `vaultlint.vtt`, `vaultlint.srt` | captions |
| `voice.md`, `voice/` | the words, two readings of them, and two of the lines that changed later (made with elevenlabs.io). `voice/scripts.md` has every script as it was recorded |
| `cues.mjs` | which sentence goes where |
| `post.md` | the text that goes with it |

`node make.mjs` makes all of it again (it needs ffmpeg, Microsoft Edge and `npm install` in this folder). The notes are printed by the same code as the website's, from the same cases, and `npm run backtest` checks every quoted line against the real source. The sound is arithmetic: `sound.mjs` has no samples in it. The best copy of each cut goes to `build/film`; the ones here are lighter.
