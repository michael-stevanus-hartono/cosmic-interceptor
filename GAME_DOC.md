# Cosmic Interceptor — Game Document

## 1. What the game is

**Cosmic Interceptor** is a Galaga-style arcade shoot-'em-up built in React + Canvas (TypeScript). You fly a jet along the bottom of the screen, clear three waves of enemies, each with its own formation, then fight a mothership boss with a two-part attack pattern.

It began as a portfolio 404 page, was promoted to a standalone game, and now ships as a static site on Vercel.

### Why it isn't called "Space Invaders"

**SPACE INVADERS is a live registered trademark of Taito Corporation** (USPTO serial 88984221, registered 2022-10-04) covering *Education & Entertainment Services* — the class a browser game falls into. Taito also holds registrations on the alien sprite bitmaps themselves. The name is not usable.

Rejected alternatives, all verified by search:

| Candidate | Why not |
|---|---|
| Void Invaders | Existing Steam shoot-'em-up (2015, VoidDev), same genre |
| Orbital Decay | Existing Steam title |
| Galaxy Shooter / Galaxy Raiders | Both heavily used; "Galaxy" also sits beside Namco's Galaxian/Galaga |
| Nova Strike | 2023 Nacon/Sanuk Steam release — vertical shooter, waves, final boss |
| Space Aircraft / Void Shooter | Trademark-safe but generic; "aircraft" is also wrong for vacuum |

**The sprites carry no resemblance to Taito's aliens.** Theirs are 8×8–12×8 single-colour organisms with tentacles, claws and splayed legs, plus a flat wide saucer. Ours are 30×19 to 56×64 multi-colour *vehicles* — a delta-wing jet, a swept-wing fighter, a narrow dive bomber, a four-rotor drone, and a legged mech. The boss is 0.88:1 portrait where Taito's mystery ship is 2.3:1 landscape.

Retitling is a one-line change to `TITLE`; `"\n"` splits lines and the block auto-fits.

---

## 2. Screens

| Screen | Behaviour |
|---|---|
| **Entry** | Wordmark over the starfield only — no HUD, no ship, no waves. Terminal-style `PRESS ENTER TO START` (`TAP TO START` on touch screens, whichever way they're held) with a blinking block cursor. Enter, Space or a tap begins the run. |
| **Play** | Waves 1–3, then the boss. HUD returns: score and multiplier top-left, wave top-centre, lives top-right. |
| **Game over** | `GAME OVER` in red, `SCORE`, `REACHED WAVE n` / `FINAL BOSS`, `BEST` (or `NEW BEST!`), `PLAY AGAIN?` with YES / NO, and a 15-second countdown back to the entry screen. |
| **Win** | `MISSION COMPLETE` in gold, `LIVES LEFT` and `SPEED BONUS` with what they're worth, `SCORE`, `BEST`, same prompt and countdown. |

Both endings share one renderer (`drawResultScreen`), one countdown and one restart path, differing only in wordmark, palette and stat rows. Neither uses a DOM overlay — everything is drawn on the canvas.

The countdown is measured in **simulation ticks**, which run at a fixed 60 Hz on any display and stop while the tab is hidden, so it can't run out on a score nobody has seen. It ends on the entry screen, not in another run: an unattended game used to replay itself forever, with sound.

An ending ignores confirms for its first half second, and ignores keys still held down from the fight.

### Wordmark rendering

A 5×7 blocky font (`FONT5X7`, uppercase A–Z plus space) drawn in two passes, matching the Claude Code wordmark:

1. **Outline pass** — an offset copy drawn as a *hollow silhouette*: each lit cell contributes only the edges facing a dark neighbour, so adjacent cells fuse into a single contour. Unfilled, so the background reads through it.
2. **Fill pass** — the solid glyph on top, cells inset by `gap` so the block grid stays visible.

Only the down-right sliver of the outline survives, which is what produces the poster look. No digits in the font — everything else on screen uses the lettering below.

### Lettering

All other text is set in **Coin-op**, a 7×7 alphabet drawn for this game (`LETTERS`: A–Z, 0–9 and `: ! ? + - x`) in the style of early arcade machines: one flat colour, uprights two pixels thick and bars one, and a dark copy one pixel down and right that keeps it readable with a ship behind it. The shapes live in the code, so there is no font file to load or license.

- **Size** — one letter pixel is always a whole number of screen pixels, or the letters would blur. `letterPx()` takes the smallest that gives at least 88% of the size asked for, and stops shrinking at 10px.
- **Position** — that makes letters rarely exactly the height asked for, so `hudRows()` stacks the rows at the top from their real heights. On a narrow phone the text shrinks until it clears the boss bar, and `BREACH! -1 LIFE` moves to a line of its own if it doesn't fit beside the score.
- **Colour** — labels, the prompt and the countdown are `#8aa0c8` (`LABEL`). The `#5a6b88` they used to be was too dim to read at that size.

**Decided** from five hand-drawn sets. Not picked: Chrome, Vector, Turbo and Mainframe. Replaced or turned down before that, for being hard to read or not retro enough: Silkscreen, Pixelify Sans, Public Pixel, Jersey, Departure Mono, Geist Pixel, Tektur and Chakra Petch.

---

## 3. Controls

- **Move** — arrow keys or A/D on desktop; drag on a touch screen, upright or sideways (the ship eases toward your finger at `0.30`). It follows the finger that has been down longest; a second one changes nothing.
- **Fire** — automatic *while a control is held*: a move/fire key on desktop (arrows, A/D, Space, ArrowUp), or a finger on a touch screen. Releasing everything stops the shooting.
- **Mute** — the speaker button left of the score, or the **M** key.
- Click the game once so it has keyboard focus.

Held keys are released on `blur` and `visibilitychange`, and touch is released on `touchcancel` — without these, focus lost mid-hold leaves a key stuck down and pins the ship to a wall.

---

## 4. Audio

Synthesized with Web Audio — **no asset files**, so the component stays portable. One lazily-created `AudioContext`, resumed on the first keypress or on unmute, since browsers block audio before a user gesture.

| Cue | Sound |
|---|---|
| Player shot | Square wave, 880→320 Hz over 70 ms |
| Enemy / boss shot | Sawtooth, 240→90 Hz over 120 ms. Boss side cannons fire one cue per salvo, not per barrel |
| Diver peeling off | Falling whistle — the warning that one is coming |
| Your shot on armour or the boss | A short clank: a square blip plus a click of noise |
| Your shot on the boss's shield | A dull "tink", no crunch |
| You lose a heart | Falling buzz with a burst of noise |
| Explosions | Noise through a closing low-pass filter over a square-wave thump, in three sizes: fighter, gunship, and your ship / each of the boss's three parts |
| Beam charging | A whine that climbs for exactly as long as the warning lasts |
| Beam firing | Two low saws a few Hz apart so they throb, under a wash of noise |
| Win | Rising C–E–G–C arpeggio, last note held |
| Lose | Two detuned voices sliding to the floor — a power-down |
| Entry screen | An arpeggiated loop over Am–F–C–G, cut the instant a run starts |

Cues are fire-and-forget. The beam and the music are *held*: the game states what it wants every tick (`setBeam`, `setBgmWanted`) and the sound follows, so neither can be left running. Everything plays through one gain node, so muting is instant even mid-beam, and a hidden tab suspends the whole context.

---

## 5. Waves and enemies

| Wave | Formation | Enemies |
|---|---|---|
| 1 | **The block** — two rows of five | 10 fighters |
| 2 | **The wedge** — an arrowhead with divers along its back row | 11 fighters, 4 divers |
| 3 | **The escort** — a ring circling two gunships | 8 fighters, 4 divers, 2 gunships |

| Enemy | Hits | What it does |
|---|---|---|
| **Fighter** (`grunt`) | 1 | Holds formation and fires straight down |
| **Diver** | 1 | Peels off, swoops at you with one aimed shot, leaves by the bottom edge and rejoins from the top. It stops steering on the way in, so a late sidestep works |
| **Gunship** | 4 | A four-rotor drone. Fires three spread shots every three seconds, one from each lower pod and one from its core. Flashes white when hit |

Each formation marches side to side and sinks toward you. If one of them gets past your line, that's a **breach**: it costs a heart, the HUD says `BREACH! -1 LIFE`, and the formation pulls back up to where it started. Colliding with an enemy also costs a heart and destroys it, for no points.

A wave has the same enemies on every screen size. Anything that flies up or down the screen is paced by the screen's *height*, so a tall phone and a wide desktop give you the same time to see a shot coming.

---

## 6. Boss attack — two parts, split at 50 % HP

- **Part 1 · SIDE CANNONS (>50 %)** — the two red side cannons fire aimed red bolts.
- **The switch** — when the first bar empties, the boss is shielded for 5 s and fires its first beam at once.
- **Part 2 · OVERDRIVE (<50 %)** — the cannons fire faster *and*, every few seconds, the boss stops to charge. Three lanes light up, the core flares, and arrows in the two gaps point the way it is about to sweep. Then all three beams fire for 2 s while the boss slides across a third of the screen, cannons still shooting.

**The answer to the beam:** the gaps move with the boss. Get into one and keep pace with it, or get clear of the outer lanes. Standing still under the boss always costs a heart, and one beam can cost two at most (`INVULN`).

The sweep heads for your side of the boss, unless there's no room for it there and more on the other. The warning, the beam and the damage all read `BEAM_LANES`, so what you see is exactly what hits.

---

## 7. Scoring

| What | Points |
|---|---|
| Fighter / diver / gunship | 10 / 20 / 50 |
| Any enemy shot in mid-dive | double |
| Each hit on the boss | 5 |
| Destroying the boss | 500 |
| Win: each heart left | 100 |
| Win: each second of fighting under a minute | 10 |

Every five scoring hits without losing a heart raise the **multiplier**, up to ×4. Losing a heart resets it. The pips under the score show how close the next step is. The multiplier covers everything except the boss's 500 and the win bonuses.

A flawless run is worth about 4,000, the same on a phone as on a desktop. The best score is kept in `localStorage` and shown on the end screens only.

---

## 8. Customizable parameters

### Waves and enemies
| Parameter | Meaning |
|---|---|
| `WAVES` | One entry per wave. `rows` draws the formation in text, one character per half column: `G` fighter, `D` diver, `S` gunship, anything else empty. `ring` adds enemies circling it |
| `WAVES[n].sinkSecs` 12.4 / 18 / 20 | Seconds until the lowest enemy reaches your line if you never fire |
| `WAVES[n].fireCD` 55 / 42 / 48 | Frames between shots from the formation. **The first knob to turn for difficulty** |
| `WAVES[n].diveCD` 0 / 75 / 90 | Frames between dives, 0 = nobody dives |
| `KINDS` | Each enemy's sprite frames, hits, points and hit box |
| `DIVE_VX`, `DIVE_VY`, `DIVE_COMMIT` | Diving speed, and how far above your line a diver stops steering |
| `GUNSHIP_CD = 180`, `FAN = 70` | Frames between a gunship's volleys, and how far apart the three shots land |
| `GUNSHIP_GUNS` | Where those three shots leave the ship, measured from its middle |
| `FAN_TURN = 4` | Frames between the two positions of its rotors |

### Boss
| Parameter | Meaning |
|---|---|
| `BOSS_PX = 3.6 * sc` | Boss sprite pixel scale; everything boss-related is in `bp` units |
| `hp/maxHp = 30` | Boss health in hits; the 50 % split is `hp/maxHp` |
| `bossPart()` `0.5` threshold | HP fraction where Part 2 begins |
| `PART2_IMMUNE = 300` | Shield length when the first bar empties (5 s) |
| `sideCD` 32 / 22 | Side-cannon interval (frames), Part 1 / Part 2. Lower = faster |
| `BEAM_SIDE_CD = 40` | The same while the beam is firing |
| `CANNON_FRAMES = 63` | How long a cannon bolt takes to reach your line, on any screen |
| `CORE_CHARGE = 55` | Beam charge / telegraph length (frames) |
| `BEAM_TIME = 120` | Beam duration (~2 s) |
| `BEAM_LANES` | Where each beam starts and how wide it is — the only place either is defined |
| `BEAM_SWEEP = 0.32`, `BEAM_RAMP = 24` | Share of the screen's width the beam sweeps across, and the frames it takes to reach full speed |
| `BEAM_COOL = [3, 4.5]` | Seconds between beams, picked at random |

### Scoring
| Parameter | Meaning |
|---|---|
| `STREAK_STEP = 5`, `STREAK_MAX = 4` | Hits per multiplier step, and its ceiling |
| `DIVE_BONUS = 2` | Multiplies an enemy's points in mid-dive |
| `BOSS_HIT = 5`, `BOSS_KILL = 500` | Points per hit on the boss, and for destroying it |
| `LIFE_BONUS = 100` | Win bonus per heart left |
| `PAR_SECS = 60`, `SPEED_BONUS = 10` | Win bonus per second of fighting under par. "GET READY" time doesn't count |

### Player & feel
| Parameter | Meaning |
|---|---|
| `SPEED = 1.5` | **Global speed multiplier** — scales move, bullets, boss drift, wave march, dives and fire rate. `1` = original pace. (Sink and cannon bolts are set by the clock instead) |
| `MAX_LIVES = 5` | Starting lives (hearts) |
| `INVULN = 60` | Player i-frames after any hit (frames) |
| `SHIP_BOXES` | The ship's hit area: fuselage and wings, not the empty space around them |
| `fireCD = round(14 / SPEED)` | Auto-fire interval (frames); lower = faster |
| `spd = 5*sc*SPEED` | Keyboard move speed |
| pointer ease `0.30` | Mobile drag follow speed (higher = snappier) |
| `bspd = 9*pace`, `espd = 4*pace` | Player-bullet / enemy-bullet base speed |

### Presentation
| Parameter | Meaning |
|---|---|
| `TITLE` | Wordmark text; `"\n"` splits lines, block auto-fits width and height |
| `TITLE_FILL` / `TITLE_EDGE` | `#db6d24`, the player jet's own orange. Same value — the offset copy is outline-only |
| `OVER_FILL` / `WIN_FILL` | `#ff2e4d` danger red / `#e8b53a` victory gold |
| `LETTERS` | The Coin-op alphabet as text pictures. A character added here works in any text |
| `GAMEOVER_SECS = 15` | Countdown on both endings before they return to the entry screen |
| `END_GUARD = 30` | Frames an ending ignores confirms, so a shot fired as you died can't skip it |
| `MUTE_BTN = 30` | Speaker button size in CSS px at `sc = 1`; `muteBox()` scales it and the score clears it |
| `VISUAL_PAUSE` | `false` = play. `true` = static preview with the ◀▶ wave/boss switcher (dev tool) |

### Layout
| Parameter | Meaning |
|---|---|
| `scaleFor()` | The `sc` scale: sizes, and anything moving sideways. Shared by `initGame` and the render pass so the DOM button lines up with the canvas HUD |
| desktop `sc = min(W/900, H/560)` | Fits width and height so a wide window doesn't oversize sprites |
| mobile `sc = (W/360)*0.85` | Mobile scale |
| `paceFor()` = `H/560` | The `pace` scale: anything moving up or down |
| `driftFor()` | Formations and boss drift sideways at 0.6× in the tall layout, where they turn around far more often |
| `dimsFor()` | Measures the container: size, layout (`mobile` = the tall one), whether it's played by `touch`, and pixel density |
| `MAX_DPR = 3` | The canvas has one pixel per real screen pixel, up to this density |

The entry screen pins the wordmark near the top and the prompt near the bottom (`32px` up on mobile, `H*0.09` on desktop), with the ship 48 px above the prompt.

---

## 9. Files

Single-source-of-truth build. `Invaders.tsx` is the **only** game file.

- **`Invaders.tsx`** — the entire game. `VISUAL_PAUSE = false`. Passes `tsc --strict`.
- **`src/main.tsx`** — Vite entry. Imports `../Invaders.tsx` **with the extension on purpose**: Vite's resolver tries `.jsx` before `.tsx`, so a bare `"../Invaders"` would silently bundle a `.jsx` twin if one ever reappears. Do not drop the extension.
- **`index.html`**, **`vite.config.ts`**, **`tsconfig.json`** — Vite scaffold.
- **`GAME_DOC.md`** — this document.
- **`COMMITS.md`** — the pre-git checkpoint log. Git history is authoritative for everything after the initial import.

The earlier `.jsx` twin, `Invaders_Framer.*`, `Invaders_Demo.*` and `BossArena.*` were **deleted** once the project committed to a single-file Vercel deploy — they had diverged and the `.jsx` twin was a live resolver hazard. Recover any of them from git history if needed, e.g. `git show b6b0285:Invaders_Framer.tsx`.

---

## 10. Development notes

```bash
npm run dev
```

```bash
npm run build
```

Two traps worth knowing:

- **`useRef` survives Vite Fast Refresh.** After editing the sfx factory, the old object persists and you get `sfxRef.current.lose is not a function`. Hard-reload rather than trusting HMR.
- **A hidden tab freezes `requestAnimationFrame` entirely**, so the game loop never ticks and the canvas stays blank. To drive it programmatically, patch `requestAnimationFrame` to capture the callback and pump it by hand, passing each call a timestamp 1/60 s later than the last.

---

## 11. Next steps

1. **README screenshot** — still the first thing a visitor would look at.
2. **Background depth** — the flat starfield could use parallax layers or a nebula gradient, without distracting from bullets and beams. (Simply adding more stars was tried and reverted.)
3. **Check the balance against real play.** Waves, beam and scoring were tuned with scripted players, which show whether one screen or one wave is out of line, not whether the game feels right. Turn `fireCD` in `WAVES` and `BEAM_COOL` first.
