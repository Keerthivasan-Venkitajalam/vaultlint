# Why the film is the way it is

Written after the film was finished, from the notes kept while it was made. Where they give no reason, the one here is what can be seen in the result. How to build it again is in [the README](README.md).

## What was asked for

A website and a film for vaultlint, in a style of their own. The film before it, for [Wicketgate](https://github.com/Keerthivasan-Venkitajalam/Wicketgate), is white paper in daylight. This one had to look like something else.

## The idea

A vault holds money, and its code looks fine until somebody looks at it in the right way. People do that with money already: they hold a banknote under an ultraviolet lamp. So the contract is a banknote, and vaultlint is the lamp.

| In the film | Why |
|---|---|
| A banknote | It is drawn from the contract's address, curve by curve. The same address always prints the same note, and no two are alike. It isn't decoration, it is a fingerprint |
| Daylight first | Every vault that was robbed looked fine. The film has to let you believe it for four seconds |
| The light goes off | The trick only works in the dark. It is also the moment that keeps people watching |
| The lamp | Only the lines that lost the money glow. That is what the tool does: it points at a line |
| A sheet of 28 notes | One robbed vault is a story, 28 are a record. The ones that stay dark are on the same sheet |
| Two empty places on the sheet, "room for" and "yours." | The question the film leaves you with |
| Names in the dark, two of them glowing | A check that shouts at everything is switched off by Friday. So it was run on vaults that nobody has drained |

## The style

- **Dark violet, one yellow-green glow, green and rust ink.** A lamp in a dark room, and the colours of printed money. It is the opposite of the film before it.
- **Caslon, with a typewriter-like face for the code.** The engraved look of old notes for the words, and letters of equal width where a line number has to be right.
- **Lower case everywhere.** Quiet, as if said across a table. The subject is loud enough.
- **1080 × 1350.** Portrait, because a feed is mostly read on a phone, and it takes up more of one than a square does.
- **The same code draws the notes here and on the website.** So what you see in the film is what you get when you paste an address.

## Scene by scene

| Seconds | What you see | Why it is there |
|---|---|---|
| 0 to 5 | A note in daylight, then the switch | The claim that is about to be broken. The switch clicks on the word "off" |
| 5 to 21 | YieldCore's vault under the lamp, two lines glowing | One real case, slowly. Anyone can follow it: the vault pays out somebody's money and never asks who is calling |
| 21 to 41 | The sheet: Cream, Resupply, Meta Pool, then all 28 | The largest loss, a wrong division, and shares for nothing: three different mistakes. Then the count, with the six it misses |
| 41 to 53 | An address is typed, the browser reads, a note is printed | What you can do, right after you have seen why |
| 53 to 63 | 22 vaults that were never drained | The other half of the proof: it stays quiet on twenty |
| 63 to 73 | "a new one can slip past. so can a stolen key." | What it can't do. "dark is not the same as safe" is the sentence to remember |
| 73 to 84 | A note, the light goes on again, the command and the website | Back to daylight. "hold yours up to it" |

## What each claim rests on

| The film says | Where it comes from |
|---|---|
| A real vault, April 2026, $399,000 | YieldCore's RWAVault, 28 April 2026. Sources are with the case in [`backtest/cases.json`](../../backtest/cases.json) |
| It burns the owner's shares and pays whoever you name | Lines 714 and 715 of the published contract, as printed on the note |
| Cream $130 million, Resupply $9.6 million | The same file, with links |
| Meta Pool, $27 million of shares, for free | The value of the shares that were made. About $25,000 could be taken out, because there was little to swap them for. That is why the film says "of shares" |
| 28 robbed vaults, 22 glow, six stay dark | `npm run backtest`, written up in [`docs/BACKTEST.md`](../../docs/BACKTEST.md) |
| Most of them it learned afterwards | Yes. The rules were written with nine in hand. Frozen and shown 19 new ones, they caught two |
| 22 vaults that nobody has drained, 20 with nothing serious | The same page. "As far as we know" belongs to it |
| Your browser reads the code and checks the settings | The website does it on your computer, from the public source and the chain |

Every line of code in the film is compared with the real source on its real line by `npm run backtest`.

## The voice

Two readings of the whole film, two of the lines that changed a day later. All four are in [`voice/`](voice), and [`voice/scripts.md`](voice/scripts.md) has the texts word for word.

- The film uses the second reading, because it brings the first sentence to a proper end.
- The picture was slowed down for it, from 80 to 84 seconds. Where the lamp rests on something, it waits until the sentence is over ([`beats.mjs`](beats.mjs)). A slower lamp is less noticeable than a hurried voice.
- Of the later lines the first reading is used. Both would do. Old and new lines are within 2 dB of each other.
- The finished mix was transcribed by a speech model, to check that every line is there and in its place.

## The sound

There are no samples in it. [`sound.mjs`](sound.mjs) works it out: a wall switch, a tube with two false starts and a hum, a glass note for every line that glows, paper, a press. The switch, the tube and the picture read the same list of moments, so they can't drift apart.

## What changed on the way

- **"Every vault hack" was wrong.** The first version showed nine robbed vaults and said that the cause glowed in six. Those nine were the ones the rules had been written from. So more were collected, by a stated rule, and the film was held back until the count was honest: 28 vaults, 15 at that time.
- **15 became 22.** Vaultlint learned to follow a vault into the contracts it asks, and to read its settings. The numbers and the sentences about them were changed, and those lines were recorded again.
- **"It knows the old mistakes" became "most old mistakes".** Six are still missed.
- **A scene about downloads was taken out.** The jump on npm was most likely mirrors and scanners. A number that doesn't mean people isn't worth showing.
- **Venus lost $716,000,** not the figure used before. Corrected on the website, from its own report.
- **Some names turned dark green** where the lamp was brightest. A colour ran out of range. The earlier cut has that fault.
- **The thumbnail has the website's address on it,** because a still has no link to click.
- **The post tells another story than the film** (Yearn, one wrong address, $11.6 million). Whoever has watched the film shouldn't have to read it again.

## What is stored, and what isn't

Here: the film with and without voice, captions, the stills, all four readings, every script, the post, and the code of every scene and sound. The version with 15 of 28 is in the history, at commit `4624983`.

Not here: the single frames, and the large copies of the film (about 63 MB each). `node make.mjs` puts both in `build/film`.
