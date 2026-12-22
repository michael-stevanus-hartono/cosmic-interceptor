import { useEffect, useRef, useState, useCallback, type CSSProperties } from "react";

// ── Types ──
type Dims = { W: number; H: number; mobile: boolean; touch: boolean; dpr: number; bw: number; bh: number };
type Rect = { x: number; y: number; w: number; h: number };
type Sprite = { palette: Record<number, string>; grid: number[][] };
type Phase = "title" | "waves" | "boss" | "dead" | "won";
type Nozzle = { cells: number[]; top: number };
type Kind = "grunt" | "diver" | "gunship";

interface Player { x: number; y: number; w: number; vx: number; hitT: number; }
interface Bullet { x: number; y: number; }
interface EnemyBullet { x: number; y: number; vx: number; vy: number; color: string; }
interface Enemy {
  kind: Kind; x: number; y: number; alive: boolean; hp: number;
  col: number; row: number;    // place in the formation: columns from its centre, units below its top
  orbit: number | null;        // or a place on the ring, as a starting angle
  mode: "form" | "dive" | "return";
  vx: number; vy: number;      // only used while diving
  cd: number;                  // frames until its own next shot (gunships, and divers mid-dive)
  flashT: number;              // frames of white left after a hit that didn't kill it
}
interface Formation {
  x: number; y: number;        // centre column and top row, px
  top: number; depth: number;  // where the top row starts, and how far below it the lowest enemy hangs
  gap: number; unit: number;   // px between columns, and px per unit of height
  dir: number; t: number;
  regroupT: number;            // >0 = pulling back up after a breach
}
interface Mothership { x: number; y: number; dir: number; hp: number; maxHp: number; sideCD: number; coreCD: number; chargeT: number; beamT: number; immuneT: number; }
interface Particle { x: number; y: number; vx: number; vy: number; life: number; color: string; size: number; }
interface Popup { x: number; y: number; text: string; life: number; }
interface Star { x: number; y: number; size: number; b: number; }

interface GameState {
  t: number; sc: number; pace: number; mobile: boolean;
  W: number; H: number;      // the box this state was laid out for; rescale() uses it
  player: Player;
  bullets: Bullet[]; enemyBullets: EnemyBullet[];
  enemies: Enemy[]; form: Formation;
  mothership: Mothership;
  phase: Phase; wave: number; lives: number;
  score: number;
  streak: number;      // scoring hits since the last lost heart; drives the multiplier
  runT: number;        // frames of actual fighting (no intros), for the speed bonus
  livesBonus: number; speedBonus: number; newBest: boolean;   // filled in when the run ends
  fireCD: number; enemyFireCD: number; diveCD: number;
  introT: number;
  particles: Particle[]; popups: Popup[];
  stars: Star[];
  alert: string; alertT: number;   // HUD warning and the frames it has left
  overT: number;       // frames the end screen has been up
  endSel: number;      // end-screen selection: 0 = YES (default), 1 = NO
  startSeed: number;   // reshuffles the "GAME START" block-dissolve each run
  deathT: number;      // 0 = ship alive; >0 = frames into its explosion
  bossDeathT: number;  // 0 = boss alive/not yet destroyed; >0 = frames into the death sequence
}

// Set to false to resume normal play. true = freeze gameplay + show wave/boss preview switcher.
const VISUAL_PAUSE = false;   // set true to use the wave/boss preview switcher

// Past 3 device pixels per CSS pixel the extra detail can't be seen, only paid for.
const MAX_DPR = 3;

// Classify from the measured box, not from `window`: the game may be embedded
// in an iframe far smaller than the window it lives in.
function dimsFor(w: number, h: number): Dims {
  const W = Math.round(w), H = Math.round(h);
  const mobile = W < 600 || ('ontouchstart' in window && W < H);
  // A phone held sideways isn't `mobile` (that means the tall layout), but it
  // still has no Enter key and still needs finger-sized buttons.
  const touch = mobile || window.matchMedia("(pointer: coarse)").matches;
  const dpr = Math.min(MAX_DPR, window.devicePixelRatio || 1);
  // bw/bh: the canvas's real pixel size, from the UNROUNDED box. One pixel off
  // and the browser resamples the whole picture to fit, which blurs it.
  return { W, H, mobile, touch, dpr, bw: Math.round(w*dpr), bh: Math.round(h*dpr) };
}

// Only used for the very first paint, before the container has been measured.
function initialDims(): Dims {
  return dimsFor(window.innerWidth || 0, window.innerHeight || 0);
}

function rand(a: number, b: number): number { return Math.random()*(b-a)+a; }
function overlap(a: Rect, b: Rect): boolean { return a.x<b.x+b.w && a.x+a.w>b.x && a.y<b.y+b.h && a.y+a.h>b.y; }

const LABEL = "#8aa0c8";   // quiet text: HUD labels, the title prompt, the countdown
const MAX_LIVES = 5;
const SPEED = 1.5;      // global gameplay speed multiplier (1 = original pace)

// ── Waves ──
// Formations are written as text, one character per HALF column so rows can sit
// staggered: G = grunt, D = diver, S = gunship, anything else = empty. A wave
// has the same enemies on every screen size, so it's worth the same score too.
const COL_GAP = 62;                       // units between columns; squeezed if the window is narrower
interface WaveSpec {
  rows: string[]; rowGap: number;         // the block, and the units between its rows
  ring?: { kinds: string; rx: number; ry: number; spin: number };   // enemies circling the block (radii in units, spin in radians per frame)
  march: number;                          // sideways speed
  sinkSecs: number;                       // seconds until the lowest enemy reaches your line if you never fire
  fireCD: number;                         // frames between shots from the formation
  diveCD: number;                         // frames between dives, 0 = nobody dives
}
const WAVES: WaveSpec[] = [
  // 1 - the block.
  { rows: ["G.G.G.G.G",
           "G.G.G.G.G"], rowGap:52, march:1.05, sinkSecs:12.4, fireCD:55, diveCD:0 },
  // 2 - the wedge: an arrowhead with divers on its back row.
  { rows: ["D.D.G.D.D",
           ".G.G.G.G.",
           "..G.G.G..",
           "...G.G...",
           "....G...."], rowGap:36, march:1.0, sinkSecs:18, fireCD:42, diveCD:75 },
  // 3 - the escort: a ring of fighters circling two gunships.
  { rows: ["S.S"], rowGap:0, ring:{ kinds:"GGDGGDGGDGGD", rx:124, ry:62, spin:0.011 },
    march:0.8, sinkSecs:20, fireCD:48, diveCD:90 },
];
const WAVE_INTRO = 90, BOSS_INTRO = 120;  // "GET READY" length, frames
const REGROUP = 45;                       // frames the formation spends pulling back after a breach
const DIVE_VX = 2.2, DIVE_VY = 3.2;       // top diving speed, sideways / down
const DIVE_COMMIT = 110;                  // stops steering this far above your line, so a late sidestep works
const GUNSHIP_CD = 180, FAN = 70;         // frames between a gunship's three-way fans, and how far apart the shots land
// Its guns, in units from its centre: one under each lower pod, one under the core.
const GUNSHIP_GUNS = [{ dx:-14, dy:17, off:-FAN }, { dx:0, dy:10, off:0 }, { dx:14, dy:17, off:FAN }];

// ── Scoring ──
// What you shoot sets the points; the streak multiplies them.
const STREAK_STEP = 5, STREAK_MAX = 4;    // +1x per 5 hits without losing a heart, up to 4x
const DIVE_BONUS = 2;                     // shooting an enemy out of its dive pays double
const BOSS_HIT = 5;
const BOSS_KILL = 500;                    // flat: at 4x it would dwarf the rest of the run
const LIFE_BONUS = 100;                   // win only: per heart left
const PAR_SECS = 60, SPEED_BONUS = 10;    // win only: per second of fighting under a minute
const SCORE_DIGITS = 4;                   // a flawless run lands around 4000
const BEST_KEY = "cosmic-interceptor.best";
const multiplier = (streak: number): number => Math.min(STREAK_MAX, 1 + Math.floor(streak/STREAK_STEP));

// Storage can be blocked (private windows, sandboxed iframes); the best score
// then simply lasts until the page is closed.
function loadBest(): number { try { return Number(localStorage.getItem(BEST_KEY)) || 0; } catch { return 0; } }
function saveBest(n: number): void { try { localStorage.setItem(BEST_KEY, String(n)); } catch { /* blocked */ } }

// The very first wave's intro: the title dissolves out / HUD dissolves in
// over START_DISSOLVE_FRAMES, "GAME START" blinking 3x in the title screen
// prompt's old spot; then the ship eases down into its firing position over
// START_SLIDE_FRAMES. Both are frame counts at the fixed 60Hz sim rate.
const START_DISSOLVE_FRAMES = 120;   // 2s
const START_SLIDE_FRAMES = 24;       // 0.4s
const START_TOTAL_FRAMES = START_DISSOLVE_FRAMES + START_SLIDE_FRAMES;

// ── Sound — tiny Web Audio synth, no assets. The muted flag lives inside the
// closure so the game loop can fire-and-forget without touching React state. ──
const MUTE_BTN = 30;   // speaker button size (CSS px at sc=1); the score HUD shifts right past it

// The jet/HUD scale. Shared by initGame and the render pass so the DOM speaker
// button lines up with the canvas-drawn score at any viewport size.
function scaleFor(W: number, H: number, mobile: boolean): number {
  return mobile ? (W/360)*0.85 : Math.min(W/900, H/560);
}
// Whatever flies up or down the screen is paced by its height instead. A phone
// is far taller for its width than a desktop window, so pacing by `sc` gave it
// twice as long to see a shot coming and nearly three times as long before a
// wave arrived: two different games.
function paceFor(H: number): number {
  return H/560;
}
// Sideways, enemies slow down in the tall layout: on a narrow field they turn
// around so often that whatever follows them walks back into its own dodges.
const driftFor = (mobile: boolean): number => mobile ? 0.6 : 1;
// Speaker button box, vertically centered against the two-line score block.
function muteBox(sc: number): { size: number; left: number; top: number } {
  const size = Math.round(MUTE_BTN * Math.min(1.6, Math.max(0.85, sc)));
  return { size, left: Math.round(12*sc), top: Math.max(4, Math.round(23*sc - size/2)) };
}
// Top of the title screen's prompt text ("PRESS ENTER TO START"/"TAP TO
// START", and "GAME START" during the intro that replaces it in place).
// Shared so none of the three call sites below can independently drift
// apart the way the title and gameplay ship position already did twice.
// Desktop mirrors the title wordmark's H*0.09 top margin on the bottom edge
// for a symmetric top/bottom pad; mobile keeps its own hand-tuned margin.
function promptTopY(H: number, sc: number, mobile: boolean): number {
  const fpx = Math.round(13*sc);
  const bottomPad = mobile ? 32 : H*0.09;
  return H - bottomPad - fpx;
}
// Where the ship sits on the title screen (and starts from, at the top of
// the "GAME START" intro) - 48px above the prompt text.
function shipRestY(H: number, sc: number, mobile: boolean): number {
  const shipHalfH = JET_SPRITE.grid.length * Math.max(1, 1.5*sc) / 2;
  return promptTopY(H, sc, mobile) - 48 - shipHalfH;
}
// Where the ship actually flies once a run is underway - the same spot the
// title screen's prompt text occupied, since the intro eases the ship down
// into "the press enter to start space" as GAME START finishes.
function gameplayShipY(H: number, sc: number, mobile: boolean): number {
  return promptTopY(H, sc, mobile);
}
// Reveals `draw`'s output through a grid of randomly-timed square blocks
// instead of all at once - the HUD's half of the "GAME START" transition.
// Unlike the wordmark, the HUD isn't one grid of cells (text, pips, hearts and
// a boss bar), so this clips to a generic block mask around the real draw call
// - same random-reveal read, whatever content is underneath.
function drawBlockReveal(ctx: CanvasRenderingContext2D, W: number, regionH: number, sc: number, seed: number, progress: number, draw: () => void): void {
  if(progress <= 0) return;
  if(progress >= 1){ draw(); return; }
  const blockPx = Math.max(4, Math.round(8*sc));
  const cols = Math.ceil(W/blockPx), rows = Math.ceil(regionH/blockPx);
  ctx.save();
  ctx.beginPath();
  let idx = 0;
  for(let ry=0; ry<rows; ry++){
    for(let rx=0; rx<cols; rx++){
      if(cellRand(seed, idx) <= progress) ctx.rect(rx*blockPx, ry*blockPx, blockPx, blockPx);
      idx++;
    }
  }
  ctx.clip();
  draw();
  ctx.restore();
}
// ── Device pixels ─────────────────────────────────────────────────────────
// The canvas has one pixel per real screen pixel and is drawn through a
// transform, so all layout stays in CSS px. Pixel art still has to land on
// whole DEVICE pixels or its edges smear, which is what these two do.
let DPR = 1;   // set whenever the canvas is (re)sized
const snap = (v: number): number => Math.round(v*DPR)/DPR;
function fillPx(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number): void {
  const l = snap(x), t = snap(y);
  ctx.fillRect(l, t, snap(x+w)-l, snap(y+h)-t);
}

// ── Lettering ─────────────────────────────────────────────────────────────
// All text except the wordmarks, in letters drawn for this game on the 8x8 grid
// of early arcade machines: 7x7, uprights two pixels thick and bars one.
// They're painted here instead of loaded as a font, so they're ready on the
// first frame and every letter pixel can be a whole number of screen pixels.
const LETTERS: Record<string, string[]> = {};
for(const block of `
A       B       C       D       E       F       G       H       I       J
..###.. ######. ..####. #####.. ####### ####### ..##### ##...## .###### .....##
.##.##. ##...## .##..## ##..##. ##..... ##..... .##.... ##...## ...##.. .....##
##...## ##...## ##..... ##...## ##..... ##..... ##..... ##...## ...##.. .....##
##...## ######. ##..... ##...## ######. ######. ##..### ####### ...##.. .....##
####### ##...## ##..... ##...## ##..... ##..... ##...## ##...## ...##.. .....##
##...## ##...## .##..## ##..##. ##..... ##..... .##..## ##...## ...##.. ##...##
##...## ######. ..####. #####.. ####### ##..... ..##### ##...## .###### .#####.

K       L       M       N       O       P       Q       R       S       T
##...## ##..... ##...## ##...## .#####. ######. .#####. ######. .####.. .######
##..##. ##..... ###.### ###..## ##...## ##...## ##...## ##...## ##..##. ...##..
##.##.. ##..... ####### ####.## ##...## ##...## ##...## ##...## ##..... ...##..
####... ##..... ##.#.## ####### ##...## ##...## ##...## ##..### .#####. ...##..
#####.. ##..... ##.#.## ##.#### ##...## ######. ##.#### #####.. .....## ...##..
##.###. ##..... ##...## ##..### ##...## ##..... ##..##. ##.###. ##...## ...##..
##..### ####### ##...## ##...## .#####. ##..... .####.# ##..### .#####. ...##..

U       V       W       X       Y       Z       :       !       ?       +
##...## ##...## ##...## ##...## .##..## ####### ....... ...##.. .#####. .......
##...## ##...## ##...## ###.### .##..## ....### ..##... ...##.. ##...## ...##..
##...## ##...## ##.#.## .#####. .##..## ...###. ..##... ...##.. ....##. ...##..
##...## .##.##. ##.#.## ..###.. ..####. ..###.. ....... ...##.. ...##.. .######
##...## .##.##. ####### .#####. ...##.. .###... ....... ...##.. ...##.. ...##..
##...## ..###.. .##.##. ###.### ...##.. ###.... ..##... ....... ....... ...##..
.#####. ...#... .##.##. ##...## ...##.. ####### ..##... ...##.. ...##.. .......

0       1       2       3       4       5       6       7       8       9       -       x
..###.. ...##.. .#####. .###### ...###. ######. ..####. ####### .#####. .#####. ....... .......
.##.##. ..###.. ##...## ....##. ..####. ##..... .##.... ##...## ##...## ##...## ....... .......
##...## ...##.. ....### ...##.. .##.##. ######. ##..... ....##. ##...## ##...## ....... ##..##.
##...## ...##.. ..####. ..####. ##..##. .....## ######. ...##.. .#####. .###### .###### .####..
##...## ...##.. .####.. .....## ####### .....## ##...## ..##... ##...## .....## ....... ..##...
.##.##. ...##.. ###.... ##...## ....##. ##...## ##...## ..##... ##...## ....##. ....... .####..
..###.. .###### ####### .#####. ....##. .#####. .#####. ..##... .#####. .####.. ....... ##..##.
`.trim().split("\n\n")){
  const [names, ...rows] = block.split("\n").map(line => line.trim().split(/\s+/));
  names.forEach((ch, i)=>{ LETTERS[ch] = rows.map(row => row[i]); });
}
const LETTER = 7, PITCH = 8;   // a letter's size and the step to the next one, in letter pixels

// The size of one letter pixel for text asked for at `px`: the smallest whole
// number of screen pixels that gives at least 88% of it, so letters never blur
// and err on the big side. Text stops shrinking at 10px.
const letterPx = (px: number): number => Math.ceil(Math.max(10, px)/PITCH*0.88*DPR)/DPR;
const textW = (text: string, cell: number): number => (text.length*PITCH - 1)*cell;
// The height a line of text needs: what was asked for, or its letters if those
// came out taller (small windows, where they've stopped shrinking).
const lineH = (px: number): number => Math.max(Math.round(px), LETTER*letterPx(px));

// Each letter is painted once per size and colour and then stamped. The dark
// copy, one letter pixel down and right, keeps it readable with a ship behind it.
const stamps = new Map<string, HTMLCanvasElement>();
function letterStamp(ch: string, k: number, color: string): HTMLCanvasElement {
  const key = ch + k + color, hit = stamps.get(key);
  if(hit) return hit;
  const bmp = document.createElement("canvas");
  bmp.width = bmp.height = PITCH*k;
  const c2 = bmp.getContext("2d")!;
  const paint = (off: number, fill: string): void => {
    c2.fillStyle = fill;
    LETTERS[ch].forEach((row, r)=>[...row].forEach((v, c)=>{ if(v==="#") c2.fillRect((c+off)*k, (r+off)*k, k, k); }));
  };
  paint(1, "#02040c"); paint(0, color);
  stamps.set(key, bmp);
  return bmp;
}
type Align = "left" | "center" | "right";
// `top` is the top of the letters, `cell` the size of a letter pixel (letterPx).
function drawText(ctx: CanvasRenderingContext2D, text: string, x: number, top: number, cell: number, color: string, align: Align = "left"): void {
  const left = snap(x - (align==="left" ? 0 : textW(text, cell)/(align==="center" ? 2 : 1))), y = snap(top), size = PITCH*cell;
  [...text].forEach((ch, i)=>{
    if(LETTERS[ch]) ctx.drawImage(letterStamp(ch, Math.round(cell*DPR), color), left + i*size, y, size, size);
  });
}
// The same, centred in a line `px` tall that starts at y.
function drawLine(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, px: number, color: string, align: Align = "left"): void {
  const cell = letterPx(px);
  drawText(ctx, text, x, y + (px - LETTER*cell)/2, cell, color, align);
}

const BAR_PAD = 10;   // the dark backing reaches this far past each side of the boss bar
// Where the lines at the top of the screen go. Letters are rarely exactly the
// height asked for, so each row starts below the real bottom of the one above.
// The hearts and the boss bar share the score's row.
interface Hud { scoreX: number; small: number; big: number; label: number; score: number; mult: number; bottom: number; barW: number; }
function hudRows(W: number, sc: number): Hud {
  const mbox = muteBox(sc), scoreX = mbox.left + mbox.size + Math.round(10*sc);   // cleared past the speaker button
  const barW = Math.min(200*sc, W*0.36);                                          // the boss bar
  // On a narrow phone the text shrinks until it clears the boss bar's backing.
  const room = (W - barW)/2 - BAR_PAD*sc - scoreX;
  const fit = (k: number, text: string): number => Math.max(1, Math.min(k, Math.floor(room*DPR/textW(text, 1))));
  const k = fit(Math.round(letterPx(12*sc)*DPR), "SCORE:"), small = k/DPR;
  const big = fit(Math.max(Math.round(letterPx(16*sc)*DPR), Math.ceil(k*4/3)), "0000")/DPR;   // a third taller than its label
  const gap = Math.max(sc, small*0.6);   // where the letters are big for the screen, the gaps grow with them
  const label = 7*sc, score = Math.max(22*sc, label + LETTER*small + 4*gap), mult = score + LETTER*big + 4.5*gap;
  return { scoreX, small, big, label, score, mult, bottom: mult + LETTER*small + 4*gap, barW };
}

// ── Title screen ──────────────────────────────────────────────────────────
// "Space Invaders" is a registered trademark of Taito (USPTO 88984221, live in
// the entertainment-services class), so the game ships under its own name.
// Swap this one string to retitle; "\n" splits lines and the block auto-fits.
// VOID INVADERS was rejected too: existing Steam shoot-em-up of the same name.
const TITLE = "COSMIC\nINTERCEPTOR";
const TITLE_FILL = "#db6d24";   // the player jet's orange
const TITLE_EDGE = "#db6d24";   // same orange — the offset copy is outline-only

// Blocky 5x7 uppercase font — drawn as separated cells so the letterforms read
// as a grid of blocks rather than solid strokes.
const GLYPH_W = 5, GLYPH_H = 7;
const FONT5X7: Record<string, string> = {
  " ": "0000000000000000000000000000000000000",
  A: "11111" + "10001" + "10001" + "11111" + "10001" + "10001" + "10001",
  B: "11110" + "10001" + "10001" + "11110" + "10001" + "10001" + "11110",
  C: "11111" + "10000" + "10000" + "10000" + "10000" + "10000" + "11111",
  D: "11110" + "10001" + "10001" + "10001" + "10001" + "10001" + "11110",
  E: "11111" + "10000" + "10000" + "11110" + "10000" + "10000" + "11111",
  F: "11111" + "10000" + "10000" + "11110" + "10000" + "10000" + "10000",
  G: "11111" + "10000" + "10000" + "10111" + "10001" + "10001" + "11111",
  H: "10001" + "10001" + "10001" + "11111" + "10001" + "10001" + "10001",
  I: "11111" + "00100" + "00100" + "00100" + "00100" + "00100" + "11111",
  J: "00111" + "00010" + "00010" + "00010" + "00010" + "10010" + "11110",
  K: "10001" + "10010" + "10100" + "11000" + "10100" + "10010" + "10001",
  L: "10000" + "10000" + "10000" + "10000" + "10000" + "10000" + "11111",
  M: "10001" + "11011" + "10101" + "10001" + "10001" + "10001" + "10001",
  N: "10001" + "11001" + "10101" + "10011" + "10001" + "10001" + "10001",
  O: "11111" + "10001" + "10001" + "10001" + "10001" + "10001" + "11111",
  P: "11111" + "10001" + "10001" + "11111" + "10000" + "10000" + "10000",
  Q: "11111" + "10001" + "10001" + "10001" + "10101" + "10010" + "11101",
  R: "11111" + "10001" + "10001" + "11111" + "10100" + "10010" + "10001",
  S: "11111" + "10000" + "10000" + "11111" + "00001" + "00001" + "11111",
  T: "11111" + "00100" + "00100" + "00100" + "00100" + "00100" + "00100",
  U: "10001" + "10001" + "10001" + "10001" + "10001" + "10001" + "11111",
  V: "10001" + "10001" + "10001" + "10001" + "10001" + "01010" + "00100",
  W: "10001" + "10001" + "10001" + "10001" + "10101" + "11011" + "10001",
  X: "10001" + "10001" + "01010" + "00100" + "01010" + "10001" + "10001",
  Y: "10001" + "10001" + "01010" + "00100" + "00100" + "00100" + "00100",
  Z: "11111" + "00001" + "00010" + "00100" + "01000" + "10000" + "11111",
};
// Width in cells, including one cell of letter-spacing between glyphs.
function titleCells(line: string): number {
  return line.length * GLYPH_W + Math.max(0, line.length - 1);
}
// Wordmark layout — shared by the title screen and the "GAME START" dissolve
// transition, so the dissolving text lines up exactly where the static title
// sat instead of being independently re-derived (and risking drift).
const TITLE_LINE_GAP = 2;   // cells between wordmark lines
function titleLayout(W: number, H: number, mobile: boolean): { lines: string[]; cell: number; top0: number } {
  const lines = TITLE.split("\n");
  const wide = Math.max(...lines.map(titleCells));
  const tallCells = lines.length*GLYPH_H + (lines.length-1)*TITLE_LINE_GAP;
  const cell = Math.max(2, Math.min((W*(mobile?0.74:0.52))/wide, (H*0.24)/tallCells));
  const top0 = H*(mobile?0.10:0.09);
  return { lines, cell, top0 };
}
// Cheap deterministic pseudo-random in [0,1), stable for a given (seed, i) -
// used to give every block in a dissolve a fixed reveal/hide threshold that
// doesn't reshuffle between frames (which would read as noise, not a wipe).
function cellRand(seed: number, i: number): number {
  const x = Math.sin(seed*12.9898 + i*78.233 + 1) * 43758.5453;
  return x - Math.floor(x);
}
// Two passes: an offset copy for the edge, then the fill on top. Where they
// two layers, as in the Claude Code wordmark: an offset copy drawn as a HOLLOW
// silhouette outline (unfilled, so the background reads through it), then the
// solid glyph on top. Only the down-right sliver of the outline stays visible.
function drawPixelText(ctx: CanvasRenderingContext2D, line: string, cx: number, top: number, cell: number, fill: string = TITLE_FILL, edgeCol: string = TITLE_EDGE): void {
  const gap = Math.max(1, Math.floor(cell*0.14));      // the grid line between cells
  const off = Math.max(2, Math.round(cell*0.34));      // offset of the outline copy
  const lw  = Math.max(1, Math.round(cell*0.11));      // outline stroke weight
  const x0 = Math.round(cx - (titleCells(line)*cell)/2);
  const chars = [...line.toUpperCase()];
  const lit = (g: string, r: number, c: number): boolean =>
    r>=0 && r<GLYPH_H && c>=0 && c<GLYPH_W && g[r*GLYPH_W+c]==="1";

  // Pass 1 — outline only. Each lit cell contributes just the edges that face a
  // dark neighbour, so adjacent cells fuse into one contour around the glyph.
  ctx.fillStyle = edgeCol;
  let cur = x0;
  for(const ch of chars){
    const g = FONT5X7[ch] ?? FONT5X7[" "];
    for(let r=0;r<GLYPH_H;r++) for(let c=0;c<GLYPH_W;c++){
      if(!lit(g,r,c)) continue;
      const x = cur + c*cell + off, y = top + r*cell + off;
      if(!lit(g,r-1,c)) fillPx(ctx, x, y, cell, lw);
      if(!lit(g,r+1,c)) fillPx(ctx, x, y+cell-lw, cell, lw);
      if(!lit(g,r,c-1)) fillPx(ctx, x, y, lw, cell);
      if(!lit(g,r,c+1)) fillPx(ctx, x+cell-lw, y, lw, cell);
    }
    cur += (GLYPH_W+1)*cell;
  }

  // Pass 2 — the solid glyph, cells inset by `gap` so the block grid reads.
  ctx.fillStyle = fill;
  cur = x0;
  for(const ch of chars){
    const g = FONT5X7[ch] ?? FONT5X7[" "];
    for(let r=0;r<GLYPH_H;r++) for(let c=0;c<GLYPH_W;c++){
      if(!lit(g,r,c)) continue;
      fillPx(ctx, cur + c*cell, top + r*cell, cell-gap, cell-gap);
    }
    cur += (GLYPH_W+1)*cell;
  }
}

// One line of the wordmark, drawn cell-by-cell with each lit cell randomly
// missing once `progress` passes its own threshold — the "GAME START" title
// dissolve. No outline pass (that pass reasons about neighbouring cells,
// which reads as glitchy once neighbours vanish independently); a plain
// solid block per cell is enough for a transient effect. Returns the next
// cell index so a multi-line caller can keep every cell's threshold unique.
function drawPixelTextDissolveLine(ctx: CanvasRenderingContext2D, line: string, cx: number, top: number, cell: number, seed: number, cellIndexStart: number, progress: number): number {
  const gap = Math.max(1, Math.floor(cell*0.14));
  const x0 = Math.round(cx - (titleCells(line)*cell)/2);
  const chars = [...line.toUpperCase()];
  let cur = x0, idx = cellIndexStart;
  for(const ch of chars){
    const g = FONT5X7[ch] ?? FONT5X7[" "];
    for(let r=0;r<GLYPH_H;r++) for(let c=0;c<GLYPH_W;c++){
      if(g[r*GLYPH_W+c]!=="1") continue;
      const visible = cellRand(seed, idx) > progress;   // hides as progress rises
      idx++;
      if(visible) fillPx(ctx, cur + c*cell, top + r*cell, cell-gap, cell-gap);
    }
    cur += (GLYPH_W+1)*cell;
  }
  return idx;
}
// The whole wordmark, fading out in place at the same position/size it had
// on the title screen (see titleLayout) so the transition reads as the title
// itself scattering, not a new element popping in somewhere else.
function drawTitleDissolve(ctx: CanvasRenderingContext2D, W: number, H: number, mobile: boolean, seed: number, progress: number): void {
  if(progress >= 1) return;
  const { lines, cell, top0 } = titleLayout(W, H, mobile);
  ctx.fillStyle = TITLE_FILL;
  let top = top0, idx = 0;
  for(const ln of lines){
    idx = drawPixelTextDissolveLine(ctx, ln, W/2, top, cell, seed, idx, progress);
    top += (GLYPH_H+TITLE_LINE_GAP)*cell;
  }
}

// Scrolling starfield, wrapped so it loops forever — gives the impression of
// forward motion even though nothing else on screen is actually moving down.
// Nearer-looking (bigger) stars drift faster for a cheap parallax read. Speed
// is driven by `t`, which only advances once per fixed 60Hz simulation tick
// (see step()) — never by wall-clock or raw rAF frames — so this can't
// silently double speed on a 120Hz display the way the pre-fix game loop
// once did. Shared by the title screen and gameplay so both drift together.
function drawStarfield(ctx: CanvasRenderingContext2D, H: number, sc: number, t: number, stars: Star[]): void {
  stars.forEach(st=>{
    const speed = sc * (0.35 + st.size*0.35);
    const y = ((st.y + t*speed) % H + H) % H;
    ctx.globalAlpha=st.b; ctx.fillStyle="#fff"; ctx.fillRect(st.x, y, st.size, st.size);
  });
  ctx.globalAlpha=1;
}

function drawTitleScreen(ctx: CanvasRenderingContext2D, W: number, H: number, sc: number, t: number, stars: Star[], mobile: boolean, touch: boolean): void {
  ctx.fillStyle="#050a1a"; ctx.fillRect(0,0,W,H);
  drawStarfield(ctx, H, sc, t, stars);

  // Wordmark — shrunk and pinned near the top, leaving the middle for the ship
  // and the bottom for the prompt instead of the old single centred stack.
  const { lines, cell, top0 } = titleLayout(W, H, mobile);
  let top = top0;
  for(const ln of lines){ drawPixelText(ctx, ln, W/2, top, cell); top += (GLYPH_H+TITLE_LINE_GAP)*cell; }

  // Ship + prompt are anchored to the BOTTOM edge as a pair, not centred, so
  // the layout reads title-top / empty-middle / controls-bottom. The bottom
  // padding mirrors the H*0.09 top margin on desktop (see shipRestY) so the
  // whole composition reads symmetric top-to-bottom, not just bottom-heavy.
  // Ship scale matches the in-flight ship (not a bumped-up "hero" size) - it
  // used to run 35-60% bigger here, which read fine alone but visibly
  // changed size the instant a run started.
  const msg = touch ? "TAP TO START" : "PRESS ENTER TO START";
  const fpx = Math.round(13*sc), letter = letterPx(fpx);
  const tw = textW(msg, letter), cw = Math.round(9*sc);
  const y = promptTopY(H, sc, mobile);
  const px = W/2 - (tw + 5*sc + cw)/2;

  // Idle ship 48px above the prompt (see shipRestY). moving=false, but the
  // thruster still animates so the screen isn't static before a run starts.
  const shipY = shipRestY(H, sc, mobile);
  drawJet(ctx, W/2, shipY, sc, t, false);

  drawLine(ctx, msg, px, y, fpx, LABEL);
  if(Math.floor(t/28)%2===0){
    ctx.fillStyle=TITLE_FILL;
    fillPx(ctx, px + tw + 5*sc, y + (fpx - LETTER*letter)/2, cw, LETTER*letter);
  }
}

// ── Result screens (defeat / victory) ─────────────────────────────────────
// Both share one renderer so the two endings stay visually identical apart
// from wordmark, palette, and stats.
const OVER_FILL = "#ff2e4d";      // danger red, distinct from the jet-orange title
const OVER_EDGE = "#7a1626";
const WIN_FILL  = "#e8b53a";      // victory gold, picked up from the boss's trim
const WIN_EDGE  = "#7a5410";
const GAMEOVER_SECS = 15;         // both endings go back to the title screen after this
const END_GUARD = 30;             // frames an ending ignores confirms, so a shot fired as you died can't skip it

interface ResultOpts {
  lines: string[];                 // wordmark, one entry per line
  fill: string; edge: string;
  stats: Array<[string, string]>;  // [label, value] rows
  newBest: boolean;
  sel: number;                     // 0 = YES, 1 = NO
  secsLeft: number;
}
// Where the YES/NO options landed, so touches can be hit-tested against them.
type EndButtons = { yes: Rect; no: Rect };

// Centered "LABEL  value" row, both halves the same size and color so
// neither reads as secondary. Returns the y below the row so callers can stack.
function drawStatRow(ctx: CanvasRenderingContext2D, label: string, value: string, cx: number, y: number, sc: number): number {
  const px = lineH(17*sc), cell = letterPx(px);
  const lw = textW(label, cell), gap = 12*cell;   // wider than a word space, so "WAVE 3" stays together
  const x0 = cx - (lw + gap + textW(value, cell))/2;
  drawLine(ctx, label, x0, y, px, "#ffffff");
  drawLine(ctx, value, x0 + lw + gap, y, px, "#ffffff");
  return y + px;
}

function drawResultScreen(ctx: CanvasRenderingContext2D, W: number, H: number, sc: number, stars: Star[], mobile: boolean, touch: boolean, o: ResultOpts): EndButtons {
  ctx.fillStyle="#050a1a"; ctx.fillRect(0,0,W,H);
  stars.forEach(st=>{ ctx.globalAlpha=st.b*0.5; ctx.fillStyle="#fff"; ctx.fillRect(st.x,st.y,st.size,st.size); });
  ctx.globalAlpha=1;

  // Everything under the wordmark is measured first: a sideways phone is barely
  // 390px tall, and the wordmark has to give way for the options to stay on it.
  const squeeze = Math.min(1, H/640);
  const statPx = lineH(17*sc), statGap = 8*sc, fpx = lineH(13*sc), optPx = lineH(17*sc), cpx = lineH(11*sc);
  const gapStats = (mobile ? 32 : 46)*squeeze, gapPrompt = (mobile ? 30 : 42)*squeeze;
  // Hit box hugs the caret+label rather than stretching into a wide bar.
  // Touch forces the 48px accessibility floor on height; desktop just pads
  // generously since it's mouse-driven and doesn't need that floor.
  const boxH = touch ? 48 : optPx + 28*sc;
  const rows = o.stats.length + (o.newBest ? 1 : 0);
  const below = gapStats + rows*statPx + (rows-1)*statGap + gapPrompt + fpx + 14*sc + optPx/2 + boxH/2 + 16*sc + cpx;

  const wide = Math.max(...o.lines.map(titleCells));
  const LINE_GAP = 2;
  const tallCells = o.lines.length*GLYPH_H + (o.lines.length-1)*LINE_GAP;
  const margin = H*0.05;
  const cell = Math.max(2, Math.min((W*0.62)/wide, (H*0.30)/tallCells, (H - margin*2 - below)/tallCells));
  const blockH = tallCells*cell;
  const blockTop = Math.max(margin, Math.min(H*(mobile ? 0.24 : 0.22), H - margin - below - blockH));
  let top = blockTop;
  for(const ln of o.lines){ drawPixelText(ctx, ln, W/2, top, cell, o.fill, o.edge); top += (GLYPH_H+LINE_GAP)*cell; }

  // Run result
  let y = blockTop + blockH + gapStats;
  o.stats.forEach(([label, value], i)=>{ y = drawStatRow(ctx, label, value, W/2, i===0 ? y : y + statGap, sc); });
  if(o.newBest){
    y += statGap;
    drawLine(ctx, "NEW BEST!", W/2, y, statPx, WIN_FILL, "center");
    y += statPx;
  }

  // "PLAY AGAIN?" prompt
  const py = y + gapPrompt;
  drawLine(ctx, "PLAY AGAIN?", W/2, py, fpx, "#ffffff", "center");

  // YES / NO with a caret marking the selection, rather than boxing both.
  const oy = py + fpx + 14*sc;
  const caretW = 9*sc, caretGap = 7*sc;
  const slot = caretW + caretGap;

  // Centre the YES/NO *words* themselves, not the caret's reserved slot — the
  // caret is a decoration that hangs off the left of whichever word is
  // selected, so it can't be part of the centering math or the pair reads as
  // off-centre (only one caret is ever inked, so a slot reserved on both
  // sides leaves asymmetric dead space). Same side-by-side layout on mobile
  // and desktop; only the tap target's height differs below.
  const optCell = letterPx(optPx), yesW = textW("YES", optCell), noW = textW("NO", optCell);
  const optGap = 48*sc;
  const totalW = yesW + optGap + noW;
  const x0 = W/2 - totalW/2;
  const yesX = x0;
  const noX = x0 + yesW + optGap;

  const caret = (labelX: number): void => {
    const cx = labelX - slot;
    ctx.beginPath();
    ctx.moveTo(cx, oy + optPx*0.14);
    ctx.lineTo(cx + caretW, oy + optPx*0.50);
    ctx.lineTo(cx, oy + optPx*0.86);
    ctx.closePath(); ctx.fill();
  };
  ctx.fillStyle = o.fill; caret(o.sel === 0 ? yesX : noX);
  drawLine(ctx, "YES", yesX, oy, optPx, o.sel === 0 ? "#ffffff" : "#5a6b88");
  drawLine(ctx, "NO",  noX,  oy, optPx, o.sel === 1 ? "#ffffff" : "#5a6b88");

  const padX = 10*sc;
  const boxY = oy + optPx/2 - boxH/2;
  const yesBox: Rect = { x: yesX - slot - padX, y: boxY, w: slot + yesW + padX*2, h: boxH };
  const noBox: Rect  = { x: noX  - slot - padX, y: boxY, w: slot + noW  + padX*2, h: boxH };

  drawLine(ctx, `TITLE SCREEN IN ${o.secsLeft}`, W/2, boxY + boxH + 16*sc, cpx, LABEL, "center");

  return { yes: yesBox, no: noBox };
}

type BeamSound = "off" | "charge" | "fire";
interface Sfx {
  unlock(): void; setMuted(m: boolean): void; setHidden(h: boolean): void;
  setBgmWanted(w: boolean): void; setBeam(b: BeamSound): void;
  shoot(): void; enemyShoot(): void; dive(): void;
  hit(): void; deflect(): void; hurt(): void; explode(size: 0 | 1 | 2): void;
  win(): void; lose(): void; dispose(): void;
}
function makeSfx(): Sfx {
  let ctx: AudioContext | null = null;
  let muted = false;

  // Every voice goes through one gain node, so muting also silences whatever
  // is already sounding (the beam runs for two seconds), not just the next cue.
  let bus: GainNode | null = null;
  const out = (ac: AudioContext): GainNode => {
    if(!bus){ bus = ac.createGain(); bus.gain.value = muted ? 0 : 1; bus.connect(ac.destination); }
    return bus;
  };

  // ── Title-screen BGM ──────────────────────────────────────────────────
  // A short arpeggiated loop over Am-F-C-G, synthesized the same way as the
  // SFX cues — no audio file, so the game stays a single portable component.
  // Scheduled with the standard Web-Audio lookahead pattern (queue ~200ms of
  // notes, re-check every 100ms) rather than one setTimeout per note, so
  // playback stays sample-accurate regardless of setTimeout jitter.
  const BGM_BPM = 112;
  const BGM_STEP = 60/BGM_BPM/2;                    // eighth notes
  const BGM_CHORDS: number[][] = [
    [220.00, 261.63, 329.63],   // Am
    [174.61, 220.00, 261.63],   // F
    [261.63, 329.63, 392.00],   // C
    [196.00, 246.94, 293.66],   // G
  ];
  const BGM_ARP = [0,1,2,3,2,1,0,1];                // step -> chord-tone index; 3 = root one octave up
  let bgmWanted = false;   // what the game currently wants (tracks the title phase)
  let bgmOn = false;       // whether the scheduler is actually running
  let bgmTimer: ReturnType<typeof setTimeout> | null = null;
  let bgmStep = 0;
  let bgmNextTime = 0;
  // unlock() and the tap-to-start phase flip happen inside the same gesture,
  // so by the time this fires bgmWanted may already be back to false - but
  // AudioContext.resume() is async and its real-world latency isn't
  // something this code controls, so the FIRST unlock attempted while BGM
  // was wanted gets a short, wall-clock (not frame-based) grace window to
  // actually start, however long resume() ends up taking. Real time, not
  // frames, because this has nothing to do with the sim - a suspended tab
  // or a slow device shouldn't get a shorter window.
  let bgmGraceUntil = 0;

  const bgmNote = (freq: number, t0: number, dur: number, vol: number, type: OscillatorType): void => {
    if(!ctx) return;
    const osc = ctx.createOscillator(), g = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t0);
    g.gain.setValueAtTime(0, t0);
    g.gain.linearRampToValueAtTime(vol, t0 + 0.02);         // soft attack — no click
    g.gain.exponentialRampToValueAtTime(0.0008, t0 + dur);
    osc.connect(g); g.connect(out(ctx));
    osc.start(t0); osc.stop(t0 + dur + 0.05);
  };
  const bgmScheduleAhead = (): void => {
    if(!ctx || !bgmOn) return;
    const lookahead = 0.2;
    // The clock always advances, muted or not — otherwise a long mute would
    // leave bgmNextTime far behind ctx.currentTime, and unmuting would dump
    // every skipped note out at once instead of just resuming in place.
    while(bgmNextTime < ctx.currentTime + lookahead){
      if(!muted){
        const chord = BGM_CHORDS[Math.floor(bgmStep/8) % BGM_CHORDS.length];
        const idx = BGM_ARP[bgmStep % 8];
        bgmNote(idx===3 ? chord[0]*2 : chord[idx], bgmNextTime, BGM_STEP*0.9, 0.045, "triangle");
        if(bgmStep % 8 === 0){
          // one sustained bass note per bar, an octave below the chord root
          bgmNote(chord[0]/2, bgmNextTime, BGM_STEP*8*0.95, 0.03, "sine");
        }
      }
      bgmNextTime += BGM_STEP;
      bgmStep++;
    }
  };
  const bgmTick = (): void => {
    bgmScheduleAhead();
    if(bgmOn) bgmTimer = setTimeout(bgmTick, 100);
  };
  // Reconciles "what the game wants" against "what the audio subsystem can
  // currently do" — called on every unlock() and every setBgmWanted(), since
  // the context typically isn't running yet the first time either fires.
  function syncBgm(): void {
    const wanted = bgmWanted || performance.now() < bgmGraceUntil;
    if(wanted && ctx && ctx.state === "running"){
      if(!bgmOn){ bgmOn = true; bgmStep = 0; bgmNextTime = ctx.currentTime + 0.05; bgmTick(); }
    } else if(bgmOn){
      bgmOn = false;
      if(bgmTimer !== null){ clearTimeout(bgmTimer); bgmTimer = null; }
    }
  }

  const ensure = (): AudioContext | null => {
    if(typeof window === "undefined") return null;
    const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if(!AC) return null;
    if(!ctx) ctx = new AC();
    if(ctx.state === "suspended") void ctx.resume().then(syncBgm);   // resume() is async
    return ctx;
  };
  // The context, but only when a cue would actually be heard. Before the first
  // user gesture it isn't running yet: stay silent.
  const ready = (): AudioContext | null => {
    if(muted) return null;
    const ac = ensure();
    return ac && ac.state === "running" ? ac : null;
  };
  // `at` offsets the note from now, so multi-note cues schedule in one call.
  const blip = (f0: number, f1: number, dur: number, type: OscillatorType, vol: number, at: number = 0): void => {
    const ac = ready();
    if(!ac) return;
    const t0 = ac.currentTime + at;
    const osc = ac.createOscillator(), g = ac.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(f0, t0);
    osc.frequency.exponentialRampToValueAtTime(f1, t0 + dur);
    g.gain.setValueAtTime(vol, t0);
    g.gain.exponentialRampToValueAtTime(0.001, t0 + dur);
    osc.connect(g); g.connect(out(ac));
    osc.start(t0); osc.stop(t0 + dur);
  };

  // Oscillators can't make a bang; that takes noise. Each random level is held
  // for a few samples, which gives the coarse crunch of an old arcade noise
  // channel and sits better beside the square waves than smooth white noise.
  let noiseBuf: AudioBuffer | null = null;
  const noise = (ac: AudioContext): AudioBufferSourceNode => {
    if(!noiseBuf){
      noiseBuf = ac.createBuffer(1, ac.sampleRate, ac.sampleRate);
      const d = noiseBuf.getChannelData(0);
      for(let i=0, v=0; i<d.length; i++){ if(i%5===0) v = Math.random()*2-1; d[i] = v; }
    }
    const src = ac.createBufferSource();
    src.buffer = noiseBuf; src.loop = true;
    return src;
  };
  // A noise burst through a closing low-pass: bright crack first, rumble after.
  const crash = (f0: number, f1: number, dur: number, vol: number): void => {
    const ac = ready();
    if(!ac) return;
    const t0 = ac.currentTime;
    const src = noise(ac), lp = ac.createBiquadFilter(), g = ac.createGain();
    lp.type = "lowpass";
    lp.frequency.setValueAtTime(f0, t0);
    lp.frequency.exponentialRampToValueAtTime(f1, t0 + dur);
    g.gain.setValueAtTime(vol, t0);
    g.gain.exponentialRampToValueAtTime(0.001, t0 + dur);
    src.connect(lp); lp.connect(g); g.connect(out(ac));
    src.start(t0, Math.random()); src.stop(t0 + dur);   // random start, so no two bangs are identical
  };

  // ── Boss beam ─────────────────────────────────────────────────────────
  // Held rather than fired off, because the beam can end early (either side
  // destroyed). The game states what it wants every tick, like the BGM above.
  // Returns the function that lets go of the sound.
  const beamVoice = (ac: AudioContext, kind: "charge" | "fire"): (() => void) => {
    const t0 = ac.currentTime;
    const tone = ac.createBiquadFilter(), level = ac.createGain(), gate = ac.createGain();
    const lo = ac.createOscillator(), hi = ac.createOscillator(), hiss = noise(ac), hissLevel = ac.createGain();
    lo.type = "sawtooth"; hi.type = kind === "charge" ? "square" : "sawtooth";
    tone.type = "lowpass";
    if(kind === "charge"){
      // A whine that climbs for exactly as long as the warning lasts.
      const end = t0 + CORE_CHARGE/60;
      lo.frequency.setValueAtTime(70, t0);  lo.frequency.exponentialRampToValueAtTime(420, end);
      hi.frequency.setValueAtTime(141, t0); hi.frequency.exponentialRampToValueAtTime(846, end);
      tone.frequency.setValueAtTime(500, t0); tone.frequency.exponentialRampToValueAtTime(3200, end);
      hissLevel.gain.value = 0.15;
      level.gain.setValueAtTime(0.008, t0); level.gain.exponentialRampToValueAtTime(0.055, end);
    } else {
      // Two low saws a few Hz apart so they throb, under a wash of noise.
      lo.frequency.value = 55; hi.frequency.value = 61;
      tone.frequency.setValueAtTime(4200, t0); tone.frequency.exponentialRampToValueAtTime(900, t0 + 0.35);
      hissLevel.gain.value = 0.9;
      level.gain.setValueAtTime(0.02, t0); level.gain.exponentialRampToValueAtTime(0.1, t0 + 0.05);
    }
    hiss.connect(hissLevel); hissLevel.connect(tone);
    lo.connect(tone); hi.connect(tone);
    tone.connect(level); level.connect(gate); gate.connect(out(ac));
    lo.start(t0); hi.start(t0); hiss.start(t0);
    return () => {
      const t = ac.currentTime;
      gate.gain.setTargetAtTime(0, t, 0.03);                // a short fade - cutting it dead would click
      lo.stop(t + 0.2); hi.stop(t + 0.2); hiss.stop(t + 0.2);
    };
  };
  let beam: BeamSound = "off";
  let endBeam: (() => void) | null = null;

  return {
    unlock(){                                              // call from inside a user gesture
      if(bgmWanted) bgmGraceUntil = performance.now() + 700;
      void ensure();
      syncBgm();
    },
    setMuted(m){
      muted = m;
      if(ctx && bus) bus.gain.setTargetAtTime(m ? 0 : 1, ctx.currentTime, 0.01);
    },
    // A hidden tab stops the game loop but not the audio clock, so without this
    // the music would play on (in lumps - background timers are throttled).
    setHidden(h){
      if(!ctx) return;
      if(h) void ctx.suspend(); else void ctx.resume().then(syncBgm);
    },
    setBgmWanted(w){ bgmWanted = w; syncBgm(); },
    setBeam(b){
      if(b === beam) return;
      beam = b;
      endBeam?.(); endBeam = null;
      if(b !== "off" && ctx && ctx.state === "running") endBeam = beamVoice(ctx, b);
    },
    shoot(){ blip(880, 320, 0.07, "square", 0.05); },        // player: bright descending pew
    enemyShoot(){ blip(240, 90, 0.12, "sawtooth", 0.06); },  // enemy/boss: low buzzy zap
    dive(){ blip(1150, 260, 0.42, "triangle", 0.06); },      // a diver peeling off: falling whistle
    hit(){ blip(1300, 620, 0.07, "square", 0.05); crash(5200, 2400, 0.07, 0.08); },  // your shot on armour: clank
    deflect(){ blip(2350, 2100, 0.07, "triangle", 0.05); },  // your shot on the boss's shield: a dull "tink", no crunch
    hurt(){ blip(440, 70, 0.3, "sawtooth", 0.1); crash(3000, 350, 0.24, 0.15); },     // your ship is hit
    // 0 = fighter, 1 = gunship, 2 = your ship, or one of the boss's three parts.
    explode(size){
      const [f0, f1, dur, vol] = ([[2600, 260, 0.24, 0.13], [2200, 150, 0.45, 0.2], [1900, 80, 0.85, 0.26]] as const)[size];
      crash(f0, f1, dur, vol);
      blip([190, 130, 95][size], [48, 34, 28][size], dur*0.8, "square", vol*0.35);    // the thump under the crackle
    },
    // Victory: rising C-E-G-C arpeggio, last note held.
    win(){ [523,659,784,1047].forEach((f,i,a)=> blip(f, f, i===a.length-1 ? 0.36 : 0.13, "square", 0.055, i*0.11)); },
    // Defeat: two detuned voices sliding to the floor — a power-down.
    lose(){ blip(320, 55, 0.85, "sawtooth", 0.07); blip(240, 45, 0.95, "square", 0.035, 0.04); },
    dispose(){
      bgmOn = false;
      if(bgmTimer !== null){ clearTimeout(bgmTimer); bgmTimer = null; }
      void ctx?.close(); ctx = null; bus = null; noiseBuf = null; beam = "off"; endBeam = null;
    },
  };
}
const HEART: number[][] = [
  [0,1,1,0,1,1,0],
  [1,1,1,1,1,1,1],
  [1,1,1,1,1,1,1],
  [0,1,1,1,1,1,0],
  [0,0,1,1,1,0,0],
  [0,0,0,1,0,0,0],
];
function drawHeart(ctx: CanvasRenderingContext2D, x: number, y: number, ps: number, color: string, filled: boolean): void {
  ctx.fillStyle = color;
  const rows = HEART.length, cols = HEART[0].length;
  const on = (r: number, c: number): boolean => r>=0 && r<rows && c>=0 && c<cols && HEART[r][c]===1;
  for(let r=0;r<rows;r++) for(let c=0;c<cols;c++){
    if(HEART[r][c]!==1) continue;
    // when empty, draw only the perimeter so the heart reads as a hollow outline
    if(!filled && on(r-1,c) && on(r+1,c) && on(r,c-1) && on(r,c+1)) continue;
    fillPx(ctx, x+c*ps, y+r*ps, ps, ps);
  }
}

// ── Pixel-art sprite system ──
// 0 = transparent. Each number maps to a color in the sprite's palette.
// Each sprite is painted once at its exact on-screen size and then stamped,
// instead of filling thousands of little squares every frame. One size per
// sprite is enough, since the scale only changes when the window does.
const bitmaps = new Map<Sprite, { px: number; bmp: HTMLCanvasElement }>();
function spriteBitmap(sprite: Sprite, px: number): HTMLCanvasElement {
  const hit = bitmaps.get(sprite);
  if(hit && hit.px === px) return hit.bmp;
  const { grid, palette } = sprite;
  // Cells share rounded edges, so none overlaps or drops out: rounding every
  // cell up to a whole pixel used to cover half of the small enemies' detail.
  const edge = (i: number): number => Math.round(i*px);
  const bmp = document.createElement("canvas");
  bmp.width = Math.max(1, edge(grid[0].length)); bmp.height = Math.max(1, edge(grid.length));
  const c2 = bmp.getContext("2d")!;
  grid.forEach((row, r)=>row.forEach((v, c)=>{
    if(!v) return;
    c2.fillStyle = palette[v];
    c2.fillRect(edge(c), edge(r), edge(c+1)-edge(c), edge(r+1)-edge(r));
  }));
  bitmaps.set(sprite, { px, bmp });
  return bmp;
}
function drawSprite(ctx: CanvasRenderingContext2D, sprite: Sprite, cx: number, cy: number, pixel: number): void {
  const bmp = spriteBitmap(sprite, pixel*DPR);
  const w = bmp.width/DPR, h = bmp.height/DPR;
  ctx.drawImage(bmp, snap(cx - w/2), snap(cy - h/2), w, h);
}
// The same shape in solid white, for the blink when armour takes a hit.
function whiteout(s: Sprite): Sprite {
  return { grid: s.grid, palette: Object.fromEntries(Object.keys(s.palette).map(k=>[k, "#ffffff"])) };
}
// Symmetric sprites can be written as their left half in text; the right half
// is the mirror image.
function mirrored(rows: string[], key: string, palette: Record<number, string>): Sprite {
  return { palette, grid: rows.map(row => {
    const half = [...row].map(ch => key.indexOf(ch));   // "." is index 0 = transparent
    return [...half, ...[...half].reverse()];
  }) };
}

// Player jet — converted from reference. Flame rows removed (drawn dynamically). 30w x 19h
const JET_SPRITE: Sprite = {
  palette: {
    1: "#2e2e2e", 2: "#494949", 3: "#db6d24", 4: "#b6dbdb", 5: "#929292",
    6: "#dbdbdb", 7: "#db6d24", 8: "#db6d24", 9: "#db6d24", 10: "#db6d24",
    11: "#00dbdb", 12: "#00b6b6",
  },
  grid: [
    [0,0,0,0,0,0,0,0,0,0,0,0,0,0,1,1,0,0,0,0,0,0,0,0,0,0,0,0,0,0],
    [0,0,0,0,0,0,0,0,0,0,0,0,0,1,2,2,1,0,0,0,0,0,0,0,0,0,0,0,0,0],
    [0,0,0,0,0,0,0,0,0,0,0,0,0,1,2,2,1,0,0,0,0,0,0,0,0,0,0,0,0,0],
    [0,0,0,0,0,0,0,0,0,0,0,0,0,1,2,2,1,0,0,0,0,0,0,0,0,0,0,0,0,0],
    [0,0,0,0,0,0,0,0,0,0,0,0,1,1,3,3,1,1,0,0,0,0,0,0,0,0,0,0,0,0],
    [0,0,0,0,0,0,0,0,0,0,0,0,1,3,4,4,3,1,0,0,0,0,0,0,0,0,0,0,0,0],
    [0,0,0,0,0,0,0,0,0,0,0,0,1,3,4,4,3,1,0,0,0,0,0,0,0,0,0,0,0,0],
    [0,0,0,0,0,0,0,0,0,0,0,0,1,3,4,4,3,1,0,0,0,0,0,0,0,0,0,0,0,0],
    [0,0,0,0,0,0,0,0,0,0,0,1,1,3,5,5,3,1,1,0,0,0,0,0,0,0,0,0,0,0],
    [0,0,0,0,0,0,0,0,0,0,1,1,1,5,4,4,5,1,1,1,0,0,0,0,0,0,0,0,0,0],
    [0,0,0,0,0,0,0,0,0,0,1,5,1,5,4,4,5,1,5,1,0,0,0,0,0,0,0,0,0,0],
    [0,0,0,0,0,0,0,0,0,1,3,5,1,5,4,4,5,1,5,3,1,0,0,0,0,0,0,0,0,0],
    [0,0,0,0,0,0,0,0,0,1,3,5,1,2,4,4,2,1,5,3,1,0,0,0,0,0,0,0,0,0],
    [0,0,0,0,1,0,0,0,0,1,5,5,1,3,2,2,3,1,5,5,1,0,0,0,0,1,0,0,0,0],
    [0,0,0,0,1,0,0,0,1,5,5,1,1,3,5,5,3,1,1,5,5,1,0,0,0,1,0,0,0,0],
    [0,0,0,0,1,0,0,1,5,5,1,3,3,2,5,5,2,3,3,1,5,5,1,0,0,1,0,0,0,0],
    [0,0,0,0,1,5,5,3,3,1,7,8,9,1,5,5,1,3,8,3,1,3,3,5,5,1,0,0,0,0],
    [0,0,0,0,1,5,5,3,3,1,8,10,8,1,5,5,1,8,10,8,1,3,3,5,5,1,0,0,0,0],
    [0,0,0,0,1,1,1,1,1,1,1,1,1,1,5,5,1,1,1,1,1,1,1,1,1,1,0,0,0,0],
  ],
};

// ── Turbulent tapering flame ──
const FLAME_COLS = [11, 18];
const FL = { core:"#aef6ff", coreHot:"#ffffff", mid:"#00dbdb", deep:"#0066a8", edge:"#003d6b" };

function drawFlames(ctx: CanvasRenderingContext2D, x: number, y: number, sc: number, t: number, moving: boolean): void {
  const pixel = Math.max(1, 1.5 * sc);
  const cols = 30, rows = 19;
  const ox = snap(x - (cols * pixel) / 2);
  const oy = snap(y - (rows * pixel) / 2);
  const baseY = oy + rows * pixel;
  const dot = (cx: number, yy: number): void => fillPx(ctx, cx, yy, pixel, pixel);

  FLAME_COLS.forEach((col, idx) => {
    const stagger = idx * Math.PI;
    const fast = t * 0.55 + stagger;
    const turb = Math.sin(fast) * 0.6 + Math.sin(fast * 2.7 + 1.1) * 0.3 + Math.sin(fast * 0.4) * 0.2;
    const base = moving ? 7 : 4;
    let len = Math.round(base + turb * (moving ? 3.5 : 2));
    if (len < 2) len = 2;
    const cx = ox + col * pixel;

    for (let i = 0; i < len; i++) {
      const frac = i / len;
      const edgeFlick = Math.sin(fast * 3.1 + i * 1.4) > 0;
      const isTipZone = frac > 0.7;
      if (isTipZone) {
        const breakUp = Math.sin(fast * 4.3 + i * 2.1);
        if (breakUp < -0.1) continue;
      }
      const yy = baseY + i * pixel;
      let coreColor;
      if (frac < 0.18) coreColor = FL.coreHot;
      else if (frac < 0.4) coreColor = FL.core;
      else if (frac < 0.7) coreColor = FL.mid;
      else coreColor = FL.deep;

      if (frac < 0.45) {
        ctx.fillStyle = FL.deep;
        if (edgeFlick) dot(cx - pixel, yy);
        ctx.fillStyle = FL.edge;
        dot(cx + 2*pixel, yy);
        ctx.fillStyle = coreColor;
        dot(cx, yy);
        dot(cx + pixel, yy);
      } else if (frac < 0.72) {
        ctx.fillStyle = FL.deep;
        const side = edgeFlick ? -1 : 1;
        dot(cx + pixel*0.5 + side*pixel, yy);
        ctx.fillStyle = coreColor;
        dot(cx + pixel*0.5, yy);
      } else {
        const jitter = Math.sin(fast*5 + i) > 0.4 ? pixel : 0;
        ctx.fillStyle = coreColor;
        dot(cx + pixel*0.5 + jitter*0.3, yy);
      }
    }
  });
}

// Enemy fighter — body only (flames cropped, drawn dynamically). 40w x 18h
const ENEMY_SPRITE: Sprite = {
  palette: {
    5:"#000000", 6:"#555555", 7:"#e8443a", 8:"#e8443a", 9:"#2b2b2b",
    10:"#e8443a", 11:"#e8443a", 12:"#e8443a", 13:"#e8443a", 15:"#e8443a",
    16:"#e8443a", 17:"#e8443a", 18:"#e8443a", 19:"#e8443a", 20:"#808080",
    21:"#80d5ff", 22:"#e8443a",
  },
  grid: [
    [0,0,0,0,0,0,0,0,0,0,0,0,0,5,5,5,5,6,5,6,6,5,6,5,5,5,5,0,0,0,0,0,0,0,0,0,0,0,0,0],
    [0,0,0,0,0,0,0,0,0,0,0,0,0,11,10,10,5,5,5,5,5,5,5,5,10,10,11,0,0,0,0,0,0,0,0,0,0,0,0,0],
    [0,0,0,0,0,0,0,6,5,10,10,10,10,11,10,10,5,10,9,6,6,9,10,5,10,10,11,10,10,10,10,5,6,0,0,0,0,0,0,0],
    [0,0,0,0,0,0,5,17,10,12,12,16,16,11,10,10,5,10,9,6,6,9,10,5,10,10,11,16,16,12,12,10,17,5,0,0,0,0,0,0],
    [0,0,0,0,0,5,7,12,12,6,6,9,6,5,6,6,5,10,9,6,6,9,10,5,6,6,5,6,9,6,6,12,12,7,5,0,0,0,0,0],
    [0,0,0,0,0,5,13,18,6,6,6,6,6,5,6,6,5,16,17,6,6,17,16,5,6,6,5,6,6,6,6,6,18,13,5,0,0,0,0,0],
    [0,0,0,0,0,5,6,6,6,6,6,6,6,6,6,9,9,6,9,16,16,9,6,9,9,6,6,6,6,6,6,6,6,6,5,0,0,0,0,0],
    [0,0,0,0,0,5,6,6,6,6,6,9,6,6,6,12,17,6,6,9,9,6,6,17,12,6,6,6,9,6,6,6,6,6,5,0,0,0,0,0],
    [0,0,0,0,0,5,6,6,6,20,5,5,20,20,6,6,9,6,6,6,6,6,6,9,6,6,20,20,5,5,20,6,6,6,5,0,0,0,0,0],
    [0,0,0,0,0,5,10,18,6,5,5,0,5,5,20,6,9,6,20,6,6,20,6,9,6,20,5,5,0,5,5,6,18,10,5,0,0,0,0,0],
    [0,0,0,0,0,5,19,18,6,5,0,0,0,5,5,6,9,6,6,21,21,6,6,9,6,5,5,0,0,0,5,6,18,19,5,0,0,0,0,0],
    [0,0,0,0,0,5,5,22,6,5,0,0,0,0,5,6,9,6,21,21,21,21,6,9,6,5,0,0,0,0,5,6,22,5,5,0,0,0,0,0],
    [0,0,0,0,0,0,5,16,12,5,0,0,0,0,0,5,9,6,21,21,21,21,6,9,5,0,0,0,0,0,5,12,16,5,0,0,0,0,0,0],
    [0,0,0,0,0,0,5,5,12,5,0,0,0,0,0,5,5,6,21,21,21,21,6,5,5,0,0,0,0,0,5,12,5,5,0,0,0,0,0,0],
    [0,0,0,0,0,0,0,6,12,5,0,0,0,0,0,0,5,20,6,21,21,6,20,5,0,0,0,0,0,0,5,12,6,0,0,0,0,0,0,0],
    [0,0,0,0,0,0,0,0,5,5,0,0,0,0,0,0,5,20,20,6,6,20,20,5,0,0,0,0,0,0,5,5,0,0,0,0,0,0,0,0],
    [0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,5,20,20,20,20,5,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],
    [0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,5,20,20,5,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],
  ],
};


// The two other enemies share the fighter's materials: black outline, grey
// hull, faction red, gold vents and guns.
const HULL_KEY = ".KDGLRYCPV";
const HULL: Record<number, string> = {
  1:"#000000", 2:"#2b2b2b", 3:"#555555", 4:"#808080", 5:"#e8443a", 6:"#e8b53a",
  7:"#80d5ff", 8:"#3c1659", 9:"#8a3fd1",
};
// Diver — narrow, wings swept back. 24w x 21h
const DIVER_SPRITE = mirrored([
  "........KKKK",
  "........KYYK",
  ".......KKRRK",
  "......KRKGGL",
  ".....KRRKGLL",
  "....KRRRKGLL",
  "...KRRRGKGGL",
  "..KRRRGGKDGG",
  ".KRRRGGKKGGG",
  ".KRRGGKDKGGC",
  "KRRGGK.KKGCC",
  "KRRGK...KGCC",
  "KRRGK...KGCC",
  "KRGK....KLCC",
  "KRGK....KLGC",
  "KYK......KLG",
  "KYK......KLL",
  ".K.......KGL",
  "..........KG",
  "..........KG",
  "...........K",
], HULL_KEY, HULL);
// Gunship — a heavy drone: four engine pods round a small version of the boss's
// core. Its fans turn by swapping colours, not shapes: + and # are the blades
// standing upright, x and % the same blades turned 45 degrees. 52w x 48h
const GUNSHIP_ROWS = [
  ".....KGDDDGK..............",
  ".....KGDDDGK..............",
  "....KKGGGGGKK.............",
  "...KMMGGGGGMMK............",
  "..KMRRRRRRRRRMK...........",
  ".KMRRRKKKKKRRRMK..........",
  "KMMRKKDD+DDKKRMMK.........",
  "KMRRKDxD+DxDKRRMK.........",
  "KMRKDDxD#DxDDKRMK.........",
  "KMRKDDD%D%DDDKRMK.........",
  "KMRKD++LLL++DKRMK.........",
  "KMRKDDxD#DxDDKRMK.........",
  "KMRRKDxD+DxDKRRMK......KKK",
  "KMMRKKDD+DDKKRMMKK...KKWWW",
  ".KMRRRKKKKKRRRMLLGK.KWWWLL",
  "..KMRRRRRRRRRMGLLLGKWWLLLL",
  "...KMMRRRRRMMGGGLLLWLLDDDD",
  "....KKMMMMMKKGGGGLWWLDDPPP",
  "......KKKKK..KKGGWWLDDPPPP",
  "...............KGWLLDPPVVV",
  "................KWLDDPPVVX",
  "................KWLDPPVVXX",
  "................KWLDPPVVVX",
  "................KWLDPPVVVV",
  "................KGLDDPPVVV",
  "...............KGGLLDPPVVV",
  "......KKKKK..KKGGGGLDDPPPP",
  "....KKMMMMMKKGGGLLGGLDDPPP",
  "...KMMRRRRRMMGLLLGGGLLDDDD",
  "..KMRRRRRRRRRMLLGGGKGGLLLL",
  ".KMRRRKKKKKRRRMGGGK.KGGGLL",
  "KMMRKKDD+DDKKRMMKK...KKYYY",
  "KMRRKDxD+DxDKRRMK.....KYYY",
  "KMRKDDxD#DxDDKRMK.....KYYY",
  "KMRKDDD%D%DDDKRMK.....KYYY",
  "KMRKD++LLL++DKRMK.....KYYY",
  "KMRKDDxD#DxDDKRMK.....KOOK",
  "KMRRKDxD+DxDKRRMK.....KOOK",
  "KMMRKKDD+DDKKRMMK......KKK",
  ".KMRRRKKKKKRRRMK..........",
  "..KMRRRRRRRRRMK...........",
  "...KMMRRRRRMMK............",
  "....KKYYYYYKK.............",
  ".....KYYYYYK..............",
  ".....KYYYYYK..............",
  ".....KOKKKOK..............",
  ".....KOKKKOK..............",
  "......KKKKK...............",
];
const gunshipFrame = (blades: Record<number, string>): Sprite => mirrored(GUNSHIP_ROWS, HULL_KEY + "WMOX+#x%", {
  ...HULL, 10:"#b3a9b0", 11:"#a8313f", 12:"#9a7d3e", 13:"#d9a6ff", ...blades,
});
const GUNSHIP_FRAMES = [
  gunshipFrame({ 14:HULL[3], 15:HULL[4], 16:HULL[2], 17:HULL[2] }),
  gunshipFrame({ 14:HULL[2], 15:HULL[2], 16:HULL[3], 17:HULL[4] }),
];
const FAN_TURN = 4;   // game frames each blade position stays up

// What each enemy is worth and how it's put together. frames = its picture, or
// several to flip through; hw/hh = half its hit box in units; nozzles = thruster
// positions in sprite cells.
const KINDS: Record<Kind, { frames: Sprite[]; hp: number; pts: number; hw: number; hh: number; nozzles: number[]; boom: 0 | 1; debris: number }> = {
  grunt:   { frames: [ENEMY_SPRITE], hp:1, pts:10, hw:11, hh:8,  nozzles:[14.5, 19.5, 24.5], boom:0, debris:10 },
  diver:   { frames: [DIVER_SPRITE], hp:1, pts:20, hw:9,  hh:8,  nozzles:[10, 14],           boom:0, debris:10 },
  gunship: { frames: GUNSHIP_FRAMES, hp:4, pts:50, hw:18, hh:17, nozzles:[8.5, 43.5],        boom:1, debris:26 },
};
const GUNSHIP_WHITE = whiteout(GUNSHIP_FRAMES[0]);   // the only enemy that survives a hit
const KIND_OF: Record<string, Kind> = { G:"grunt", D:"diver", S:"gunship" };

// Dynamic enemy thrusters — orange, simple flicker, pointing UP (trailing the descending enemy).
const EFLAME = { core:"#ffd27a", mid:"#ff9a2b", deep:"#ff6a1f" };

function drawEnemyThrusters(ctx: CanvasRenderingContext2D, x: number, y: number, sc: number, t: number, kind: Kind, thrust: number): void {
  const { frames: [sprite], nozzles } = KINDS[kind];
  const epx = Math.max(0.5, 0.8 * sc);            // enemy grid pixel (for alignment)
  const ox = snap(x - (sprite.grid[0].length * epx) / 2);
  const oy = snap(y - (sprite.grid.length * epx) / 2);
  const fps = Math.max(2, 1.8 * sc);              // bigger flame cells so the jets read clearly
  const topY = oy + 1 * epx;
  nozzles.forEach((col, idx) => {
    const phase = t * 0.4 + idx * 1.3 + x * 0.04;
    const flick = Math.sin(phase);
    const len = Math.round((1 + (flick * 0.5 + 0.5) * 1.5) * thrust); // short flame
    const cx = ox + col * epx - fps / 2;
    for (let i = 0; i < len; i++) {
      if (i >= len - 1 && Math.sin(phase * 2.1 + i) < 0) continue;
      const yy = topY - (i + 1) * fps;
      const f = i / len;
      ctx.fillStyle = f < 0.18 ? EFLAME.core : f < 0.6 ? EFLAME.mid : EFLAME.deep;
      fillPx(ctx, cx, yy, fps, fps);
    }
  });
}

// Boss — finalized 56w x 64h mech (grey body, red cannons, dark-gold trim, purple core + ring).
const BOSS_SPRITE: Sprite = {
  palette: { 1:"#000000", 2:"#9a7d3e", 3:"#5e525a", 4:"#b3a9b0", 5:"#7a1626", 6:"#a8313f", 7:"#d6cdd4", 8:"#2d1820", 9:"#5a2186", 10:"#3c1659" },
  grid: [
    [0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,1,2,2,2,2,2,1,0,0,0,0,0,0,0,0,0,0,1,2,2,2,2,2,1,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],
    [0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,1,2,2,2,2,2,1,0,0,0,0,0,0,0,0,0,0,1,2,2,2,2,2,1,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],
    [0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,3,4,4,4,4,3,3,1,0,0,0,0,0,0,0,0,1,3,3,4,4,4,4,3,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],
    [0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,5,3,3,3,3,3,5,3,1,1,5,5,5,5,1,1,3,5,3,3,3,3,3,5,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],
    [0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,4,4,3,3,4,3,5,1,1,1,5,6,6,5,1,1,1,5,3,4,3,3,4,4,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],
    [0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,2,4,4,2,4,3,0,1,5,3,3,3,3,3,3,5,1,0,3,4,2,4,4,2,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],
    [0,0,0,0,0,0,0,0,0,0,2,2,2,2,0,0,2,4,4,2,4,4,0,4,4,4,4,4,4,4,4,4,4,0,4,4,2,4,4,2,0,0,2,2,2,2,0,0,0,0,0,0,0,0,0,0],
    [0,0,0,0,0,0,0,0,1,1,2,2,2,2,1,0,5,5,5,5,5,1,0,3,3,4,4,4,4,4,4,3,3,0,1,5,5,5,5,5,0,1,2,2,2,2,1,1,0,0,0,0,0,0,0,0],
    [0,0,0,0,0,0,0,0,1,1,1,1,1,1,0,0,1,1,1,3,1,1,0,4,4,4,4,4,4,4,4,4,4,0,1,1,3,1,1,1,0,0,1,1,1,1,1,1,0,0,0,0,0,0,0,0],
    [0,0,0,0,0,1,1,3,1,1,4,4,4,4,1,1,4,4,4,4,3,1,0,4,4,4,4,4,4,4,4,4,4,0,1,3,4,4,4,4,1,1,4,4,4,4,1,1,3,1,1,0,0,0,0,0],
    [0,0,0,0,0,1,3,3,1,1,3,3,3,3,1,3,3,3,4,3,3,1,0,4,4,4,4,4,4,4,4,4,4,0,1,3,3,4,3,3,3,1,3,3,3,3,1,1,3,3,1,0,0,0,0,0],
    [0,0,5,1,1,1,3,3,1,1,3,3,3,3,1,3,3,3,4,3,3,1,0,4,4,3,4,4,4,4,3,4,4,0,1,3,3,4,3,3,3,1,3,3,3,3,1,1,3,3,1,1,1,5,0,0],
    [0,1,6,5,5,1,3,3,1,3,3,3,3,3,1,3,3,3,4,3,3,1,0,4,4,3,4,4,4,4,3,4,4,0,1,3,3,4,3,3,3,1,3,3,3,3,3,1,3,3,1,5,5,6,1,0],
    [0,5,6,5,5,5,3,3,4,3,3,3,3,3,1,3,3,3,4,3,3,1,0,4,4,4,4,4,4,4,4,4,4,0,1,3,3,4,3,3,3,1,3,3,3,3,3,4,3,3,5,5,5,6,5,0],
    [1,5,0,5,0,5,3,3,4,4,4,4,4,3,1,4,4,4,3,3,3,1,0,4,4,4,1,1,1,1,4,4,4,0,1,3,3,3,4,4,4,1,3,4,4,4,4,4,3,3,5,0,5,0,5,1],
    [1,6,6,5,5,6,5,3,4,4,4,4,4,3,1,5,3,5,3,3,3,5,0,10,1,1,10,10,10,10,1,1,10,0,5,3,3,3,5,3,5,1,3,4,4,4,4,4,3,5,6,5,5,6,6,1],
    [6,2,6,6,5,5,6,1,3,3,3,3,4,3,3,1,4,4,4,3,1,0,0,10,4,4,1,1,1,1,4,4,10,0,0,1,3,4,4,4,1,3,3,4,3,3,3,3,1,6,5,5,6,6,2,6],
    [6,2,6,6,5,5,6,1,4,4,4,4,3,3,3,1,1,1,1,1,5,5,1,10,1,10,10,10,10,10,10,1,10,1,5,5,1,1,1,1,1,3,3,3,4,4,4,4,1,6,5,5,6,6,2,6],
    [6,2,6,5,5,5,6,1,4,4,4,4,4,4,3,1,5,6,5,1,0,1,1,10,10,10,9,9,9,9,10,10,10,1,1,0,1,5,6,5,1,3,4,4,4,4,4,4,1,6,5,5,5,6,2,6],
    [6,5,6,5,5,5,6,1,4,4,4,4,4,4,3,1,2,5,5,1,0,1,4,3,10,10,9,9,9,9,10,10,3,4,1,0,1,5,5,2,1,3,4,4,4,4,4,4,1,6,5,5,5,6,5,6],
    [1,6,5,5,5,5,6,1,4,4,4,4,4,4,3,1,2,2,5,1,5,1,4,4,10,9,9,9,9,9,9,10,4,4,1,5,1,5,2,2,1,3,4,4,4,4,4,4,1,6,5,5,5,5,6,1],
    [1,5,5,5,5,5,5,3,3,4,4,4,4,4,3,1,2,2,5,1,0,1,4,4,10,9,9,9,9,9,9,10,4,4,1,0,1,5,2,2,1,3,4,4,4,4,4,3,3,5,5,5,5,5,5,1],
    [0,0,5,6,1,1,3,4,4,3,3,4,4,4,4,3,2,5,5,1,5,1,4,4,10,9,9,9,9,9,9,10,4,4,1,5,1,5,5,2,3,4,4,4,4,3,3,4,4,3,1,1,6,5,0,0],
    [0,0,5,6,5,1,1,4,4,4,3,3,3,4,4,4,5,5,1,1,5,1,4,4,10,9,9,9,9,9,9,10,4,4,1,5,1,1,5,5,4,4,4,3,3,3,4,4,4,1,1,5,6,5,0,0],
    [0,0,5,6,5,1,0,4,4,4,4,4,4,3,4,4,1,6,5,6,1,1,3,10,10,9,9,9,9,9,9,10,10,3,1,1,6,5,6,1,4,4,3,4,4,4,4,4,4,0,1,5,6,5,0,0],
    [0,0,5,6,5,0,0,0,3,4,4,4,4,4,3,3,1,2,2,6,1,4,3,10,10,10,9,9,9,9,10,10,10,3,4,1,6,2,2,1,3,3,4,4,4,4,4,3,0,0,0,5,6,5,0,0],
    [0,0,5,5,5,0,0,0,0,0,1,4,4,4,4,3,1,2,2,6,0,4,4,3,10,10,9,9,9,9,10,10,3,4,4,0,6,2,2,1,3,4,4,4,4,1,0,0,0,0,0,5,5,5,0,0],
    [0,0,2,2,2,0,0,0,0,0,0,0,4,4,4,4,1,2,2,6,1,4,4,3,1,10,10,10,10,10,10,1,3,4,4,1,6,2,2,1,4,4,4,4,0,0,0,0,0,0,0,2,2,2,0,0],
    [0,0,5,5,5,0,0,0,0,0,0,0,0,1,4,4,1,6,5,6,1,4,4,4,4,4,1,1,1,1,4,4,4,4,4,1,6,5,6,1,4,4,1,0,0,0,0,0,0,0,0,5,5,5,0,0],
    [0,0,1,0,0,0,0,0,0,0,0,0,0,0,0,0,1,3,1,1,1,3,4,4,4,4,4,4,4,4,4,4,4,4,3,1,1,1,3,1,0,0,0,0,0,0,0,0,0,0,0,0,0,1,0,0],
    [0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,1,3,3,3,1,4,3,3,4,4,4,4,4,4,4,4,3,3,4,1,3,3,3,1,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],
    [0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,1,3,3,3,1,4,4,3,3,4,4,4,4,4,4,3,3,4,4,1,3,3,3,1,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],
    [0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,1,3,3,3,1,4,4,4,3,3,3,3,3,3,3,3,4,4,4,1,3,3,3,1,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],
    [0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,1,3,3,3,1,4,4,4,4,4,4,4,4,4,4,4,4,4,4,1,3,3,3,1,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],
    [0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,4,4,4,4,3,3,4,4,4,4,4,4,4,4,4,4,4,4,3,3,4,4,4,4,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],
    [0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,1,4,4,4,4,3,1,4,4,4,3,3,3,3,3,3,4,4,4,1,3,4,4,4,4,1,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],
    [0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,1,4,4,4,4,3,3,1,4,4,3,4,4,4,4,3,4,4,1,3,3,4,4,4,4,1,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],
    [0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,1,3,4,4,4,3,3,1,4,4,3,4,4,4,4,3,4,4,1,3,3,4,4,4,3,1,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],
    [0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,1,3,4,4,4,3,3,1,4,4,4,4,4,4,4,4,4,4,1,3,3,4,4,4,3,1,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],
    [0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,1,5,3,4,4,4,3,1,4,3,3,4,4,4,4,3,3,4,1,3,4,4,4,3,5,1,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],
    [0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,1,5,3,4,4,4,3,1,4,3,4,4,4,4,4,4,3,4,1,3,4,4,4,3,5,1,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],
    [0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,1,3,3,4,4,4,3,1,4,3,1,1,1,1,1,1,3,4,1,3,4,4,4,3,3,1,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],
    [0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,1,5,3,4,4,4,3,1,1,5,5,2,2,2,2,5,5,1,1,3,4,4,4,3,5,1,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],
    [0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,1,5,3,4,4,4,3,1,1,5,5,5,5,5,5,5,5,1,1,3,4,4,4,3,5,1,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],
    [0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,1,3,3,4,4,4,3,1,6,5,2,0,0,0,0,2,5,6,1,3,4,4,4,3,3,1,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],
    [0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,1,3,3,4,4,4,3,1,6,2,2,0,0,0,0,2,2,6,1,3,4,4,4,3,3,1,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],
    [0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,1,3,3,4,4,4,3,1,6,2,2,0,0,0,0,2,2,6,1,3,4,4,4,3,3,1,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],
    [0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,1,3,3,4,4,4,3,1,6,2,2,0,0,0,0,2,2,6,1,3,4,4,4,3,3,1,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],
    [0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,5,4,4,4,3,1,6,2,2,0,0,0,0,2,2,6,1,3,4,4,4,5,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],
    [0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,3,3,4,4,4,3,1,6,2,2,0,0,0,0,2,2,6,1,3,4,4,4,3,3,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],
    [0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,4,4,3,4,4,3,1,6,2,2,0,0,0,0,2,2,6,1,3,4,4,3,4,4,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],
    [0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,4,4,4,3,4,3,1,6,2,2,0,0,0,0,2,2,6,1,3,4,3,4,4,4,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],
    [0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,4,4,4,3,4,3,3,6,2,2,0,0,0,0,2,2,6,3,3,4,3,4,4,4,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],
    [0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,1,4,4,3,4,3,3,6,2,2,0,0,0,0,2,2,6,3,3,4,3,4,4,1,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],
    [0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,1,4,4,3,4,3,1,6,2,2,0,0,0,0,2,2,6,1,3,4,3,4,4,1,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],
    [0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,1,4,4,3,4,3,3,6,2,2,0,0,0,0,2,2,6,3,3,4,3,4,4,1,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],
    [0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,1,4,4,4,3,3,1,6,2,2,0,0,0,0,2,2,6,1,3,3,4,4,4,1,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],
    [0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,1,4,4,4,4,3,1,6,2,2,0,0,0,0,2,2,6,1,3,4,4,4,4,1,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],
    [0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,1,4,4,4,4,3,1,6,2,2,0,0,0,0,2,2,6,1,3,4,4,4,4,1,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],
    [0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,1,4,4,4,3,1,6,2,2,0,0,0,0,2,2,6,1,3,4,4,4,1,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],
    [0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,1,4,4,4,3,1,1,1,1,0,0,0,0,1,1,1,1,3,4,4,4,1,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],
    [0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,1,4,4,4,4,3,0,0,0,0,0,0,0,0,0,0,3,4,4,4,4,1,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],
    [0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,2,2,2,1,0,0,0,0,0,0,0,0,0,0,1,2,2,2,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],
    [0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,2,2,2,1,0,0,0,0,0,0,0,0,0,0,1,2,2,2,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],
  ],
};
function drawJet(ctx: CanvasRenderingContext2D, x: number, y: number, sc: number, t: number, moving: boolean): void {
  drawFlames(ctx, x, y, sc, t, moving);
  drawSprite(ctx, JET_SPRITE, x, y, Math.max(1, 1.5 * sc));
}
function drawEnemy(ctx: CanvasRenderingContext2D, e: Enemy, dy: number, t: number, sc: number): void {
  // Holding formation they bob; in a dive the thrusters open up instead.
  const diving = e.mode !== "form";
  const bob = diving ? 0 : Math.sin(t*0.05 + (e.orbit ?? e.x*0.1)) * 1.5 * sc;
  const y = e.y + dy + bob;
  drawEnemyThrusters(ctx, e.x, y, sc, t, e.kind, diving ? 2.4 : 1);
  const { frames } = KINDS[e.kind];
  drawSprite(ctx, e.flashT>0 ? GUNSHIP_WHITE : frames[Math.floor(t/FAN_TURN)%frames.length], e.x, y, Math.max(0.5, 0.8 * sc));
}

// Boss render metrics — shared by draw + hit/fire logic so they stay in sync.
const BOSS_PX = (sc: number): number => Math.max(2, 3.6 * sc);
const BOSS_COLS = 56, BOSS_ROWS = 64;
const CORE_CHARGE = 55;    // beam charge-up (telegraph) frames
const BEAM_TIME = 120;     // ~2s beam
const INVULN = 60;         // player i-frames after any hit (beam can't drain all lives)
const SHIP_DEATH_TOTAL = 55;   // frames the scene holds while your ship breaks apart
const PART2_IMMUNE = 300;  // 5s @ 60fps: shielded the instant bar 1 empties, while the forced beam plays

// The three beams, in boss pixels from its centre: where each starts, and half
// its width. The warning, the beam and the damage all read this, so what you
// see is exactly what hits.
const BEAM_LANES = [
  { dx:-25, dy:-4, hw:2 },   // left cannon
  { dx: 25, dy:-4, hw:2 },   // right cannon
  { dx:  0, dy:14, hw:3 },   // centre barrel
];
const BEAM_SWEEP = 0.32;     // share of the screen's width the boss crosses while firing
const BEAM_RAMP = 24;        // frames the sweep takes to reach full speed, so you can fall in step with it
const BEAM_COOL: [number, number] = [3, 4.5];   // seconds between beams, picked at random
const BEAM_SIDE_CD = 40;     // frames between cannon salvos while the beam fires
const CANNON_FRAMES = 63;    // how long a side-cannon bolt takes to come down to your line, on any screen

// Boss death: three parts (centre, left, right) go off in a stagger rather
// than all at once - each is a growing spark, then a held fireball, then it
// dissipates into a red particle burst (the enemy-grunt death colour/style).
// The "won" phase transition waits for the whole thing to finish playing.
const BOSS_DEATH_PARTS = 3;
const BOSS_DEATH_PART_GAP = 12;    // frames between each part's sequence starting
const BOSS_DEATH_SPARK = 12;       // frames of the growing spark
const BOSS_DEATH_FIREBALL = 18;    // frames held as a fireball before dissipating
const BOSS_DEATH_TOTAL = (BOSS_DEATH_PARTS-1)*BOSS_DEATH_PART_GAP + BOSS_DEATH_SPARK + BOSS_DEATH_FIREBALL + 14;

// Boss thrusters — 4 jets off the back vents (2 inner shoulder, 2 outer), flames trail UP.
// Orange palette matched to the enemy grunts (EFLAME) so the faction reads consistently.
const BFLAME = { core:"#ffd27a", mid:"#ff9a2b", deep:"#ff6a1f" };
const BOSS_NOZZLES: Nozzle[] = [
  { cells:[10,11,12], top:6 },  // outer-left vent
  { cells:[17,18,19], top:0 },  // inner-left vent
  { cells:[36,37,38], top:0 },  // inner-right vent
  { cells:[43,44,45], top:6 },  // outer-right vent
];

function drawBossThrusters(ctx: CanvasRenderingContext2D, x: number, y: number, t: number, sc: number): void {
  const bp = BOSS_PX(sc);
  const ox = snap(x - BOSS_COLS*bp/2);
  const oy = snap(y - BOSS_ROWS*bp/2);
  BOSS_NOZZLES.forEach((nz, idx)=>{
    const phase = t*0.45 + idx*1.7;                 // staggered flicker per nozzle
    const flick = Math.sin(phase);
    const len = Math.round(3 + (flick*0.5+0.5)*4);  // ~3..7 cells of flame
    const topY = oy + nz.top*bp;                    // emerge from the vent's top edge
    for(let i=0;i<len;i++){
      if(i>=len-1 && Math.sin(phase*2.1+i)<0) continue;  // flickering tip
      const yy = topY - (i+1)*bp;
      const f = i/len;
      ctx.fillStyle = f<0.18 ? BFLAME.core : f<0.6 ? BFLAME.mid : BFLAME.deep;
      const w = f<0.5 ? 3 : f<0.8 ? 2 : 1;          // taper toward the tip
      const start = (3 - w) >> 1;
      for(let k=0;k<w;k++){
        fillPx(ctx, ox + nz.cells[start+k]*bp, yy, bp, bp);
      }
    }
  });
}

function drawMothership(ctx: CanvasRenderingContext2D, x: number, y: number, hp: number, maxHp: number, t: number, sc: number, charge: number): void {
  const bp = BOSS_PX(sc);
  const shk = hp<maxHp*0.3 ? Math.sin(t*0.3)*3 : 0;

  // Purple core glow behind the sprite (centered on the cockpit core)
  const coreY = y - 4*bp;
  ctx.save();
  const ga = 0.32 + Math.sin(t*0.12)*0.16;
  const g = ctx.createRadialGradient(x, coreY, 1, x, coreY, 9*bp);
  g.addColorStop(0, `rgba(150,60,220,${ga})`);
  g.addColorStop(1, "rgba(150,60,220,0)");
  ctx.fillStyle=g; ctx.beginPath(); ctx.arc(x, coreY, 9*bp, 0, Math.PI*2); ctx.fill();
  ctx.restore();

  drawBossThrusters(ctx, x+shk, y, t, sc);
  drawSprite(ctx, BOSS_SPRITE, x+shk, y, bp);

  // Purple-core charge-up telegraph: ring converges + flash builds as charge -> 1
  if(charge>0){
    ctx.save();
    const rr=(1-charge)*13*bp + 3*bp;
    ctx.strokeStyle=`rgba(178,76,255,${0.35+charge*0.5})`; ctx.lineWidth=2+charge*3;
    ctx.beginPath(); ctx.arc(x+shk, coreY, rr, 0, Math.PI*2); ctx.stroke();
    const fr=Math.max(1, charge*7*bp);
    const cg=ctx.createRadialGradient(x+shk, coreY, 1, x+shk, coreY, fr);
    cg.addColorStop(0, `rgba(225,150,255,${charge})`);
    cg.addColorStop(1, "rgba(178,76,255,0)");
    ctx.fillStyle=cg; ctx.beginPath(); ctx.arc(x+shk, coreY, fr, 0, Math.PI*2); ctx.fill();
    ctx.restore();
  }

}

// Boss HP — pinned to the top-centre HUD strip rather than floating above the
// sprite. Anchored to the sprite it sat at `-bh/2 - 16*sc`, which with the boss
// at y=150*sc pushed it hard against the screen edge and straight through the
// HUD's wave label. Screen-pinned it can neither clip nor collide, and it stops
// jittering as the boss drifts.
// One outer frame holding two stacked rows, not two separately-bordered bars
// with a gap - the top row is the first half of HP (side-cannons only,
// damageable) and drains first; the bottom row holds full/untouched until the
// top empties, then drains for the rest of the fight (overdrive - beam, fires
// alongside the cannons). A thin divider (not a second border) keeps the two
// rows readable as distinct "lives" without it reading as two separate bars.
function drawBossBar(ctx: CanvasRenderingContext2D, W: number, hud: Hud, hp: number, maxHp: number, sc: number, immune: boolean): void {
  const barW = hud.barW, rowH = 7*sc, barH = rowH*2;
  const x0 = W/2 - barW/2, barTop = hud.score, row2Top = barTop + rowH;
  const half = maxHp/2;
  const f1 = Math.max(0, Math.min(1, (hp-half)/half));   // 100% -> 50%
  const f2 = Math.max(0, Math.min(1, hp/half));           // 50% -> 0% (pinned full above 50%)
  ctx.save();
  // The boss sits high enough that its upward thrusters reach this strip, so
  // the group gets a dark backing to stay legible over whatever is behind it.
  const padX = BAR_PAD*sc, padY = 5*sc;
  const panelW = Math.max(barW, textW("FINAL BOSS", hud.small)) + padX*2;
  const panelBottom = barTop + barH;
  ctx.fillStyle = "rgba(5,10,26,0.72)";
  ctx.fillRect(W/2 - panelW/2, hud.label - padY, panelW, panelBottom - hud.label + padY*2);
  drawText(ctx, "FINAL BOSS", W/2, hud.label, hud.small, "#caa24a", "center");

  ctx.fillStyle="#23232c"; ctx.fillRect(x0, barTop, barW, barH);
  ctx.fillStyle="#a23cdb"; ctx.fillRect(x0, barTop, barW*f1, rowH);
  ctx.fillStyle = immune ? "#c9d3e6" : (f2>0.4 ? "#ff7a2b" : "#ff2e4d");
  ctx.fillRect(x0, row2Top, barW*f2, rowH);
  ctx.strokeStyle="rgba(255,255,255,0.35)"; ctx.lineWidth=1;
  ctx.beginPath(); ctx.moveTo(x0, row2Top); ctx.lineTo(x0+barW, row2Top); ctx.stroke();
  ctx.strokeStyle="rgba(255,255,255,0.7)";
  ctx.strokeRect(x0, barTop, barW, barH);
  ctx.restore();
}

interface BossPart { idx: number; name: string; sideCD: number; beam: boolean; color: string; }
function bossPart(f: number): BossPart {
  // Two parts, split at 50% HP.
  return f > 0.5
    ? { idx:1, name:"SIDE CANNONS", sideCD:32, beam:false, color:"#a23cdb" }
    : { idx:2, name:"OVERDRIVE",    sideCD:22, beam:true,  color:"#ff7a2b" };
}
// The beam columns for where the boss is right now, down to the bottom edge.
function beamLanes(m: Mothership, sc: number, H: number): Rect[] {
  const bp = BOSS_PX(sc);
  return BEAM_LANES.map(l=>({ x: m.x + (l.dx-l.hw)*bp, y: m.y + l.dy*bp, w: l.hw*2*bp, h: H - (m.y + l.dy*bp) }));
}

// Thin orange warning column that widens to the beam's true width + a building core flash as charge -> 1
function drawBeamTelegraph(ctx: CanvasRenderingContext2D, lane: Rect, sc: number, charge: number): void {
  const cx = lane.x + lane.w/2, w = lane.w*(0.2 + charge*0.8);
  ctx.save();
  ctx.fillStyle = `rgba(255,110,40,${0.12 + charge*0.45})`;
  ctx.fillRect(cx - w/2, lane.y, w, lane.h);
  const fr = Math.max(1, charge*9*sc);
  const g = ctx.createRadialGradient(cx, lane.y, 1, cx, lane.y, fr);
  g.addColorStop(0, `rgba(255,240,200,${charge})`); g.addColorStop(1, "rgba(255,120,40,0)");
  ctx.fillStyle = g; ctx.beginPath(); ctx.arc(cx, lane.y, fr, 0, Math.PI*2); ctx.fill();
  ctx.restore();
}

// Chevrons running through the two gaps while the core charges: the way they
// point is the way the beams (and the gaps with them) are about to sweep.
function drawSweepArrows(ctx: CanvasRenderingContext2D, m: Mothership, H: number, sc: number, t: number, charge: number): void {
  const bp = BOSS_PX(sc), cell = 3*sc, top = m.y + BOSS_ROWS*bp/2;
  ctx.save();
  ctx.fillStyle = "#ffd27a";
  for(const side of [-1, 1]) for(let row=0; row<3; row++){
    const cy = top + (H-top)*(0.18 + row*0.3);
    for(let i=0; i<3; i++){
      const lit = (Math.floor(t/6) - i) % 3 === 0;             // a pulse running along the row
      ctx.globalAlpha = Math.min(1, charge*2.5) * (lit ? 0.95 : 0.3);
      const cx = m.x + side*12.5*bp + m.dir*(i-1)*12*sc;
      for(let k=-2; k<=2; k++) fillPx(ctx, cx + m.dir*(1-Math.abs(k))*cell - cell/2, cy + k*cell, cell, cell);
    }
  }
  ctx.restore();
}

// Sustained beam: layered orange column, white-hot center, origin flare
function drawBeam(ctx: CanvasRenderingContext2D, lane: Rect, t: number): void {
  const cx = lane.x + lane.w/2, halfW = lane.w/2, originY = lane.y, h = lane.h;
  const fl = 1 + Math.sin(t*0.9)*0.08 + Math.sin(t*2.3)*0.04;
  ctx.save();
  ctx.fillStyle = "rgba(255,106,31,0.5)";   ctx.fillRect(cx - halfW*fl, originY, halfW*2*fl, h);
  ctx.fillStyle = "rgba(255,154,43,0.85)";  ctx.fillRect(cx - halfW*0.62, originY, halfW*1.24, h);
  ctx.fillStyle = "rgba(255,210,122,0.9)";  ctx.fillRect(cx - halfW*0.4, originY, halfW*0.8, h);
  ctx.fillStyle = "rgba(255,250,240,0.95)"; ctx.fillRect(cx - halfW*0.2, originY, halfW*0.4, h);
  const fr = halfW*1.7;
  const g = ctx.createRadialGradient(cx, originY, 1, cx, originY, fr);
  g.addColorStop(0, "rgba(255,255,255,0.95)"); g.addColorStop(0.45, "rgba(255,154,43,0.6)"); g.addColorStop(1, "rgba(255,106,31,0)");
  ctx.fillStyle = g; ctx.beginPath(); ctx.arc(cx, originY, fr, 0, Math.PI*2); ctx.fill();
  ctx.restore();
}

// A handful of stray ember pixels scattered around the fireball's main body,
// at fixed angles/distances (in un-scaled cells) so they read as debris
// rather than a perfect ring - matches the scattered-dot look of a hand-drawn
// pixel explosion sprite.
const FIREBALL_EMBERS: [number, number][] = [
  [0,-15], [-13,-9], [13,-9], [-16,3], [16,3], [-6,14], [7,15],
];
// Bright core, orange ring, ragged embers - the boss death's "fireball" beat.
// `flicker` (0..1) is a cheap per-frame shimmer, not a growth animation.
function drawFireball(ctx: CanvasRenderingContext2D, cx: number, cy: number, sc: number, flicker: number): void {
  const r = 13*sc*(0.94 + flicker*0.06);
  const g2 = ctx.createRadialGradient(cx, cy, 0, cx, cy, r);
  g2.addColorStop(0, "#fff3c4");
  g2.addColorStop(0.45, "#ffd23f");
  g2.addColorStop(0.8, "#ff8c1a");
  g2.addColorStop(1, "rgba(255,90,26,0)");
  ctx.fillStyle = g2;
  ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI*2); ctx.fill();
  ctx.fillStyle = "#ff9a2b";
  const es = 3*sc;
  FIREBALL_EMBERS.forEach(([ox,oy])=>{ ctx.fillRect(cx+ox*sc-es/2, cy+oy*sc-es/2, es, es); });
}
// One of the boss's three death parts, at its own local clock (can be
// negative - "hasn't started yet" - or past the end - "already dissipated,
// nothing left to draw here", since the particle system carries it from there).
function drawBossDeathPart(ctx: CanvasRenderingContext2D, cx: number, cy: number, sc: number, t: number, localT: number): void {
  if(localT<=0 || localT>BOSS_DEATH_SPARK+BOSS_DEATH_FIREBALL) return;
  if(localT<=BOSS_DEATH_SPARK){
    const grow = localT/BOSS_DEATH_SPARK;
    const r = (2+grow*7)*sc;
    const g3 = ctx.createRadialGradient(cx, cy, 0, cx, cy, r);
    g3.addColorStop(0, "rgba(255,247,214,0.95)");
    g3.addColorStop(1, "rgba(255,150,40,0)");
    ctx.fillStyle = g3; ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI*2); ctx.fill();
  } else {
    drawFireball(ctx, cx, cy, sc, Math.sin(t*0.5+cx)*0.5+0.5);
  }
}

// ── Waves ─────────────────────────────────────────────────────────────────
// Sizes a wave's formation for the window it's in. Also re-run on a resize.
function fitFormation(s: GameState): void {
  const { rows, rowGap, ring } = WAVES[s.wave-1], f = s.form;
  const cols = ring ? ring.rx*2/COL_GAP + 1 : (rows[0].length+1)/2;
  f.gap = Math.min(COL_GAP*s.sc, (s.W-80)/cols);
  // Wave 1 keeps its original proportions. The later formations stretch with
  // the screen, so on a phone they hang as far down it as they do on a desktop.
  f.unit = s.wave===1 ? s.sc : s.pace;
  f.top = s.H*(s.wave>1 ? 0.15 : s.mobile ? 0.12 : 0.22);
  f.depth = (ring ? ring.ry*2 : (rows.length-1)*rowGap)*f.unit;
}
// Where an enemy's place in the formation is right now.
function slotOf(s: GameState, e: Enemy): { x: number; y: number } {
  const f = s.form, ring = WAVES[s.wave-1].ring;
  if(e.orbit === null || !ring) return { x: f.x + e.col*f.gap, y: f.y + e.row*f.unit };
  const a = e.orbit + f.t*ring.spin;
  return { x: f.x + Math.cos(a)*ring.rx*f.gap/COL_GAP, y: f.y + (1 + Math.sin(a))*ring.ry*f.unit };
}
function holdFormation(s: GameState): void {
  s.enemies.forEach(e=>{ if(e.alive && e.mode==="form") Object.assign(e, slotOf(s, e)); });
}
function startWave(s: GameState, wave: number): void {
  const { rows, rowGap, ring, diveCD } = WAVES[wave-1];
  const enlist = (ch: string, col: number, row: number, orbit: number | null): Enemy[] => {
    const kind = KIND_OF[ch];
    // Gunships start their clocks apart so two of them don't fire as one.
    return kind ? [{ kind, x:0, y:0, alive:true, hp:KINDS[kind].hp, col, row, orbit, mode:"form", vx:0, vy:0, cd:col<0 ? GUNSHIP_CD/2 : GUNSHIP_CD, flashT:0 }] : [];
  };
  const inset = ring ? ring.ry - (rows.length-1)*rowGap/2 : 0;   // the block sits in the middle of its ring
  s.wave = wave;
  s.form = { x:s.W/2, y:0, top:0, depth:0, gap:0, unit:0, dir:1, t:0, regroupT:0 };
  fitFormation(s);
  s.form.y = s.form.top;
  s.enemies = [
    ...rows.flatMap((line, r)=>[...line].flatMap((ch, c)=>enlist(ch, (c - (line.length-1)/2)/2, inset + r*rowGap, null))),
    ...(ring ? [...ring.kinds].flatMap((ch, i)=>enlist(ch, 0, 0, i/ring.kinds.length*Math.PI*2)) : []),
  ];
  holdFormation(s);
  s.enemyFireCD = 60; s.diveCD = diveCD;
}

function initGame(W: number, H: number, mobile: boolean): GameState {
  const sc = scaleFor(W, H, mobile);
  const s: GameState = {
    t:0, sc, pace:paceFor(H), mobile, W, H,
    player:{ x:W/2, y:gameplayShipY(H, sc, mobile), w:28*sc, vx:0, hitT:0 },
    bullets:[], enemyBullets:[],
    enemies:[], form:{ x:0, y:0, top:0, depth:0, gap:0, unit:0, dir:1, t:0, regroupT:0 },
    mothership:{ x:W/2, y:170*sc, dir:1, hp:30, maxHp:30, sideCD:0, coreCD:0, chargeT:0, beamT:0, immuneT:0 },
    phase:"title", wave:1, lives:MAX_LIVES,
    score:0, streak:0, runT:0, livesBonus:0, speedBonus:0, newBest:false,
    fireCD:0, enemyFireCD:0, diveCD:0,
    introT: START_TOTAL_FRAMES,
    particles:[], popups:[],
    stars:Array.from({length:80},()=>({x:rand(0,W),y:rand(0,H),size:rand(1,2.5),b:rand(0.3,1)})),
    alert:"", alertT:0,
    overT:0, endSel:0,
    startSeed: Math.random(),
    deathT:0, bossDeathT:0,
  };
  startWave(s, 1);
  return s;
}

// How close to a side wall the boss's centre may get.
const bossMargin = (sc: number): number => BOSS_COLS*BOSS_PX(sc)*0.5 + 6;

// Re-fit a live run to a new box. Positions move proportionally and sizes
// follow the new scale, so a phone's URL bar collapsing (or a window resize,
// or a rotation) no longer throws the player back to the title screen.
function rescale(s: GameState, W: number, H: number, mobile: boolean): void {
  if(s.W === W && s.H === H && s.mobile === mobile) return;   // nothing moved
  const rx = s.W > 0 ? W/s.W : 1, ry = s.H > 0 ? H/s.H : 1;
  const sc = scaleFor(W, H, mobile);
  const f = s.form;
  // How much of its way down the formation has covered: that carries over, not
  // its y, or a rotation could drop a tall formation straight onto your line.
  const sunk = (f.y - f.top) / (gameplayShipY(s.H, s.sc, s.mobile) - f.top - f.depth || 1);
  s.sc = sc; s.pace = paceFor(H); s.mobile = mobile; s.W = W; s.H = H;

  const p = s.player;
  p.w = 28*sc;
  p.x = Math.max(p.w/2, Math.min(W-p.w/2, p.x*rx));

  if(s.wave <= WAVES.length){
    fitFormation(s);
    f.x *= rx;
    f.y = f.top + sunk*(gameplayShipY(H, sc, mobile) - f.top - f.depth);
    s.enemies.forEach(e=>{ e.x*=rx; e.y*=ry; e.vx*=rx; e.vy*=ry; });
    holdFormation(s);
  }
  s.bullets.forEach(b=>{ b.x*=rx; b.y*=ry; });
  s.enemyBullets.forEach(b=>{ b.x*=rx; b.y*=ry; b.vx*=rx; b.vy*=ry; });
  s.particles.forEach(pt=>{ pt.x*=rx; pt.y*=ry; });
  s.popups.forEach(pp=>{ pp.x*=rx; pp.y*=ry; });

  const m = s.mothership, margin = bossMargin(sc);
  m.x = Math.max(margin, Math.min(W-margin, m.x*rx));
  m.y = 170*sc;

  // Stars are decorative and uniformly random, so respreading beats stretching.
  s.stars = Array.from({length:80},()=>({x:rand(0,W),y:rand(0,H),size:rand(1,2.5),b:rand(0.3,1)}));
}

// The first wave's intro runs its own two-beat sequence (the title dissolves,
// then the ship slides into firing position) instead of the plain "GET READY"
// every later one uses. The sim and the draw pass both read it from here.
function startIntro(s: GameState): { on: boolean; elapsed: number; dissolving: boolean; dissolve: number } {
  const on = s.wave===1 && s.introT>0 && !VISUAL_PAUSE;
  const elapsed = on ? START_TOTAL_FRAMES - s.introT : 0;
  return { on, elapsed, dissolving: on && elapsed<START_DISSOLVE_FRAMES, dissolve: on ? Math.min(1, elapsed/START_DISSOLVE_FRAMES) : 1 };
}

// ── Hit areas ─────────────────────────────────────────────────────────────
// The ship as two boxes around its centre, fuselage and wings, in units. It
// used to be one 28x28 box, which was half empty space - 71% of the front of
// it - so shots that visibly missed still cost a heart.
const SHIP_BOXES: Rect[] = [
  { x:-4.5, y:-13, w:9,  h:27 },
  { x:-14,  y:7,   w:28, h:7 },
];
function hitsShip(s: GameState, r: Rect): boolean {
  const { player:p, sc } = s;
  return SHIP_BOXES.some(b=>overlap(r, { x:p.x+b.x*sc, y:p.y+b.y*sc, w:b.w*sc, h:b.h*sc }));
}
function enemyBox(e: Enemy, sc: number): Rect {
  const { hw, hh } = KINDS[e.kind];
  return { x:e.x-hw*sc, y:e.y-hh*sc, w:hw*2*sc, h:hh*2*sc };
}
// Shots reach back over the ground they covered this frame, so on a very tall
// screen, where they're fastest, they can't step over something thin.
function shotBox(b: Bullet, sc: number, speed: number): Rect {
  return { x:b.x-2*sc, y:b.y-7*sc, w:4*sc, h:Math.max(14*sc, speed) };
}
function boltBox(b: EnemyBullet, sc: number): Rect {
  const h = Math.max(6*sc, b.vy);
  return { x:b.x-3*sc, y:b.y+3*sc-h, w:6*sc, h };
}

export default function InvadersGame(){
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const stateRef = useRef<GameState | null>(null);
  const animRef = useRef<number>(0);
  const keysRef = useRef<Record<string, boolean>>({});
  const touchState = useRef<{ active: boolean; x: number }>({ active: false, x: 0 });
  const endBtnsRef = useRef<EndButtons | null>(null);   // YES/NO hit areas, set while drawing
  const bestRef = useRef<number | null>(null);          // best score; read from storage on first use
  const [dims, setDims] = useState<Dims>(initialDims);
  const [previewWave, setPreviewWave] = useState<number>(1); // 1,2,3 = waves, 4 = boss
  const sfxRef = useRef<Sfx>(makeSfx());
  const [muted, setMuted] = useState<boolean>(false);

  const toggleMute = useCallback((): void => {
    setMuted(m => {
      const next = !m;
      sfxRef.current.setMuted(next);
      if(!next) sfxRef.current.unlock();   // unmuting is a gesture — a good moment to unlock audio
      return next;
    });
    containerRef.current?.focus();         // hand keyboard focus back to the game
  },[]);
  useEffect(()=>{ const sfx = sfxRef.current; return ()=>sfx.dispose(); },[]);

  const restart = useCallback((): void => {
    const {W,H,mobile}=dims;
    const s = initGame(W,H,mobile);
    s.phase = "waves";                     // PLAY AGAIN drops straight into a run
    stateRef.current = s;
  },[dims]);

  // Abandon the run and go back to the title screen (the end screen's NO, or
  // its countdown running out).
  const toTitle = useCallback((): void => {
    const {W,H,mobile}=dims;
    stateRef.current = initGame(W,H,mobile);   // initGame already opens on "title"
  },[dims]);

  // Commit the end-screen choice: YES replays, NO returns to the title.
  const confirmEnd = useCallback((): void => {
    const s = stateRef.current;
    if(!s || s.overT < END_GUARD) return;
    if(s.endSel === 0) restart(); else toTitle();
  },[restart, toTitle]);


  // Primary "advance" input — Enter/Space, or a tap. Starts the run from the
  // title screen; on an end screen it confirms whichever option is selected.
  const startRun = useCallback((): void => {
    const s = stateRef.current;
    if(!s) return;
    sfxRef.current.unlock();               // this is a user gesture — good moment to arm audio
    if(s.phase === "title"){ s.phase = "waves"; s.introT = START_TOTAL_FRAMES; s.startSeed = Math.random(); }
    else if(s.phase === "dead" || s.phase === "won") confirmEnd();
  },[confirmEnd]);

  // A click or tap on an end screen only counts when it lands on YES or NO, so
  // a stray one can't restart the run out from under you.
  const pickEnd = useCallback((x: number, y: number): void => {
    const s = stateRef.current, b = endBtnsRef.current;
    if(!s || !b) return;
    const inside = (r: Rect): boolean => x>=r.x && x<=r.x+r.w && y>=r.y && y<=r.y+r.h;
    if(inside(b.yes)){ s.endSel = 0; startRun(); }
    else if(inside(b.no)){ s.endSel = 1; startRun(); }
  },[startRun]);

  // Mouse clicks on the container. Touch is deliberately ignored here because
  // the canvas's touchstart handler owns it — pointerdown fires first, and
  // letting both act would run the choice twice.
  const handlePointerDown = useCallback((e: { clientX: number; clientY: number; pointerType?: string }): void => {
    containerRef.current?.focus();
    if(e.pointerType === "touch") return;
    const s = stateRef.current, canvas = canvasRef.current;
    if(s && canvas && (s.phase === "dead" || s.phase === "won")){
      const rect = canvas.getBoundingClientRect();
      pickEnd((e.clientX - rect.left) * (s.W/rect.width), (e.clientY - rect.top) * (s.H/rect.height));
      return;
    }
    startRun();
  },[startRun, pickEnd]);

  useEffect(()=>{
    // Measure the container, not the window. A window `resize` listener never
    // fires when an iframe is laid out after mount, which left the canvas stuck
    // at 0x0 with no way to recover. ResizeObserver catches that first layout.
    const el = containerRef.current;
    if(!el) return;
    const apply = (): void => {
      const r = el.getBoundingClientRect();
      const next = dimsFor(r.width, r.height);
      if(next.W === 0 || next.H === 0) return;        // not laid out yet; wait
      // Return the SAME object when nothing changed so React bails out — an
      // always-new object re-ran the whole game effect on every spurious resize.
      // The density counts too: dragging the window to another monitor, or
      // zooming, can change it without changing the box.
      setDims(prev => (Object.keys(next) as (keyof Dims)[]).every(k => prev[k] === next[k]) ? prev : next);
    };
    apply();
    // Belt and braces: ResizeObserver covers container/iframe layout, the window
    // listener covers plain viewport changes. Both funnel through the same
    // deduped apply(), so whichever fires first wins and the other is a no-op.
    let ro: ResizeObserver | null = null;
    if(typeof ResizeObserver !== "undefined"){ ro = new ResizeObserver(apply); ro.observe(el); }
    window.addEventListener("resize", apply);
    window.addEventListener("orientationchange", apply);
    return ()=>{
      ro?.disconnect();
      window.removeEventListener("resize", apply);
      window.removeEventListener("orientationchange", apply);
    };
  },[]);

  // Visual-pause preview: rebuild the formation when switching waves/boss
  useEffect(()=>{
    if(!VISUAL_PAUSE) return;  // dev tool only — must not touch live game state on resize
    const s = stateRef.current;
    if(!s) return;
    if(previewWave <= WAVES.length){
      s.phase = "waves";
      startWave(s, previewWave);
    } else {
      s.phase = "boss";
      s.enemies = [];
      s.mothership.hp = s.mothership.maxHp;
    }
    s.introT = 0;
  },[previewWave, dims]);

  useEffect(()=>{
    const {W,H,mobile,touch,dpr}=dims;
    // Build the run once; later size changes re-fit it rather than restarting.
    const existing = stateRef.current;
    if(existing) rescale(existing, W, H, mobile);
    else stateRef.current = initGame(W,H,mobile);
    const canvas = canvasRef.current;
    if (!canvas) return;
    const onKey = (e: KeyboardEvent): void => {
      if(e.code==="ArrowLeft"||e.code==="ArrowRight"||e.code==="ArrowUp"||e.code==="ArrowDown"||e.code==="Space") e.preventDefault();
      keysRef.current[e.code] = e.type === "keydown";
      if(e.type === "keydown"){
        sfxRef.current.unlock();          // audio needs a user gesture once
        // A key still held from the fight auto-repeats into the end screen,
        // where it used to restart the run before the score could be read.
        if(e.repeat) return;
        if(e.code === "KeyM") toggleMute();
        // On an end screen the arrows move the YES/NO selection instead of the
        // ship. All four work: they just mean "previous / next option".
        const st = stateRef.current;
        if(st && (st.phase === "dead" || st.phase === "won")){
          if(e.code === "ArrowLeft"  || e.code === "KeyA" || e.code === "ArrowUp")   st.endSel = 0;
          if(e.code === "ArrowRight" || e.code === "KeyD" || e.code === "ArrowDown") st.endSel = 1;
        }
        if(e.code === "Enter" || e.code === "Space") startRun();
      }
    };
    // If focus leaves mid-hold (alt-tab, click outside the iframe) the matching
    // keyup never fires and the key stays stuck "down" forever — release all keys.
    const onBlur = (): void => { keysRef.current = {}; touchState.current.active = false; };
    const onVisibility = (): void => { onBlur(); sfxRef.current.setHidden(document.hidden); };
    window.addEventListener("keydown",onKey);
    window.addEventListener("keyup",onKey);
    window.addEventListener("blur",onBlur);
    document.addEventListener("visibilitychange",onVisibility);
    // The artifact iframe needs focus before it receives key events.
    containerRef.current?.focus();

    const ctx = canvas.getContext("2d")!;
    // Resizing a canvas resets its state, so this has to follow every size change.
    DPR = dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.imageSmoothingEnabled = false;

    const at = (t: Touch): { x: number; y: number } => {
      const rect=canvas.getBoundingClientRect();
      return { x:(t.clientX - rect.left)*(W/rect.width), y:(t.clientY - rect.top)*(H/rect.height) };
    };
    // Follow the finger that has been down longest. A second one landing or
    // lifting changes nothing; only the last one leaving lets go of the ship.
    // targetTouches, so a thumb on the speaker button doesn't steer.
    const steer = (e: TouchEvent): void => {
      const t = e.targetTouches[0];
      if(t) touchState.current = { active:true, x:at(t).x };
      else touchState.current.active = false;
    };
    const onTouchStart = (e: TouchEvent): void => {
      e.preventDefault();
      const st = stateRef.current;
      if(st && (st.phase === "dead" || st.phase === "won")){
        // The finger that just landed: another may still be down from the fight.
        const tap = at(e.changedTouches[0]);
        pickEnd(tap.x, tap.y);
        return;
      }
      startRun();
      steer(e);
    };
    const onTouchMove = (e: TouchEvent): void => { e.preventDefault(); if(touchState.current.active) steer(e); };
    const onTouchEnd = onTouchMove;

    canvas.addEventListener("touchstart",onTouchStart,{passive:false});
    canvas.addEventListener("touchmove",onTouchMove,{passive:false});
    canvas.addEventListener("touchend",onTouchEnd,{passive:false});
    canvas.addEventListener("touchcancel", onTouchEnd, { passive: false });


    function addParticles(s: GameState, x: number, y: number, color: string, n = 10): void {
      for(let i=0;i<n;i++) s.particles.push({x,y,vx:rand(-4,4),vy:rand(-5,1),life:1,color,size:rand(3,7)});
    }
    // A shot at the ship, or at a point `off` px to the side of it.
    function aim(s: GameState, x: number, y: number, speed: number, off: number, color: string): void {
      const a = Math.atan2(s.player.y-y, s.player.x+off-x);
      s.enemyBullets.push({ x, y, vx:Math.cos(a)*speed, vy:Math.max(1.2*s.pace, Math.sin(a)*speed), color });
    }
    // Shots still in the air when a fight is won burn out: they used to fly on
    // and could end the run after the boss was already destroyed.
    function clearShots(s: GameState): void {
      s.enemyBullets.forEach(b=>addParticles(s, b.x, b.y, b.color, 2));
      s.enemyBullets = [];
    }
    function award(s: GameState, pts: number): number {
      const won = pts*multiplier(s.streak);
      s.score += won; s.streak++;
      return won;
    }
    // Every way of losing a heart goes through here, so they all grant the same
    // i-frames, break the streak, sound the same and end the run the same way.
    // Returns whether a heart was actually lost.
    function hurt(s: GameState): boolean {
      const p = s.player;
      if(p.hitT>0 || s.deathT>0 || s.bossDeathT>0) return false;
      s.lives--; s.streak=0; p.hitT=INVULN;
      addParticles(s, p.x, p.y, "#00cfff", 12);
      if(s.lives<=0){
        // Ship breaks apart into blue pixels on the killing blow - same burst
        // technique as an enemy grunt's death, just the ship's blue.
        addParticles(s, p.x, p.y, "#00cfff", 20);
        s.deathT=1; s.mothership.chargeT=0; s.mothership.beamT=0;
        sfxRef.current.explode(2);
      } else sfxRef.current.hurt();
      return true;
    }
    function endRun(s: GameState, won: boolean): void {
      s.phase = won ? "won" : "dead";
      s.overT = 0; s.endSel = 0;
      if(won){
        s.livesBonus = s.lives*LIFE_BONUS;
        s.speedBonus = Math.max(0, PAR_SECS - Math.floor(s.runT/60))*SPEED_BONUS;
        s.score += s.livesBonus + s.speedBonus;
      }
      const best = bestRef.current ?? loadBest();
      s.newBest = s.score > best;
      bestRef.current = Math.max(best, s.score);
      if(s.newBest) saveBest(s.score);
      if(won) sfxRef.current.win(); else sfxRef.current.lose();
    }
    function moveDebris(s: GameState): void {
      s.particles=s.particles.filter(pt=>pt.life>0);
      s.particles.forEach(pt=>{pt.x+=pt.vx;pt.y+=pt.vy;pt.vy+=0.2;pt.life-=0.03;});
      s.popups=s.popups.filter(pp=>pp.life>0);
      s.popups.forEach(pp=>{pp.y-=0.5*s.sc;pp.life-=0.025;});
      if(s.alertT>0) s.alertT--;
    }

    function updateWave(s: GameState): void {
      const { sc, pace } = s, p=s.player, f=s.form, spec=WAVES[s.wave-1], sfx=sfxRef.current;
      const alive=s.enemies.filter(e=>e.alive);
      const espd=4*pace*SPEED;
      f.t++;

      // ── Descent drive ── the whole formation moves as ONE rigid block:
      // uniform side-to-side march that bounces at the walls + a steady sink toward you.
      const step=spec.march*sc*driftFor(mobile)*SPEED;
      f.x+=f.dir*step;
      if(f.regroupT>0){ f.regroupT--; f.y+=(f.top-f.y)*0.12; }
      else f.y+=(p.y-f.top-f.depth)/(spec.sinkSecs*60);
      // Divers count too: their places have to stay on screen to come back to.
      // Turning toward the open side, rather than just flipping, is what stops a
      // resize from pinning the formation against a wall.
      const xs=alive.map(e=>slotOf(s,e).x);
      const atLeft=Math.min(...xs)<40, atRight=Math.max(...xs)>W-40;
      if(atLeft||atRight){ f.dir=atLeft?1:-1; f.x+=f.dir*step*2; }
      holdFormation(s);
      const formed=alive.filter(e=>e.mode==="form");

      s.enemyFireCD--;
      if(s.enemyFireCD<=0){
        if(formed.length){
          const e=formed[Math.floor(Math.random()*formed.length)];
          s.enemyBullets.push({ x:e.x, y:e.y+10*sc, vx:rand(-0.5,0.5)*sc, vy:espd, color:"#ff4455" }); sfx.enemyShoot();
        }
        s.enemyFireCD=spec.fireCD;
      }

      // ── Divers ── take turns leaving the formation: a hop up and outward, then
      // a swoop at the ship, off the bottom edge and back in from the top.
      if(spec.diveCD>0 && --s.diveCD<=0){
        const ready=formed.filter(e=>e.kind==="diver");
        if(ready.length && f.regroupT<=0){
          const e=ready[Math.floor(Math.random()*ready.length)];
          e.mode="dive"; e.cd=36;
          e.vx=(e.x<p.x?-1:1)*DIVE_VX*sc*SPEED; e.vy=-1.6*pace*SPEED;
          sfx.dive();
        }
        // Quicker as the wave thins out, so the last few don't just hang there.
        s.diveCD=Math.round(spec.diveCD*(0.5+0.5*alive.length/s.enemies.length));
      }
      alive.forEach(e=>{
        if(e.flashT>0) e.flashT--;
        if(e.mode==="dive"){
          if(e.y<p.y-DIVE_COMMIT*pace){
            const top=DIVE_VX*sc*SPEED, want=Math.max(-top, Math.min(top, (p.x-e.x)*0.06));
            e.vx+=(want-e.vx)*0.07;
          }
          e.vy=Math.min(DIVE_VY*pace*SPEED, e.vy+0.15*pace*SPEED);
          e.x=Math.max(16*sc, Math.min(W-16*sc, e.x+e.vx)); e.y+=e.vy;
          if(--e.cd===0){ aim(s, e.x, e.y+10*sc, espd*1.1, 0, "#ffb35a"); sfx.enemyShoot(); }
          if(e.y>H+20*sc){ e.mode="return"; e.x=slotOf(s,e).x; e.y=-20*sc; }
        } else if(e.mode==="return"){
          const to=slotOf(s,e), dx=to.x-e.x, dy=to.y-e.y, d=Math.hypot(dx,dy), v=3.6*pace*SPEED;
          if(d<=v) e.mode="form";
          else { e.x+=dx/d*v; e.y+=dy/d*v; }
        } else if(e.kind==="gunship" && --e.cd<=0){
          GUNSHIP_GUNS.forEach(g=>aim(s, e.x+g.dx*sc, e.y+g.dy*sc, espd*0.8, g.off*sc, "#c98bff"));
          sfx.enemyShoot(); e.cd=GUNSHIP_CD;
        }
      });

      const bspd=9*pace*SPEED;
      s.bullets=s.bullets.filter(b=>{
        const shot=shotBox(b,sc,bspd);
        const e=s.enemies.find(en=>en.alive && overlap(shot,enemyBox(en,sc)));
        if(!e) return true;
        const kind=KINDS[e.kind];
        if(--e.hp>0){ e.flashT=4; addParticles(s,b.x,b.y,"#ffd27a",3); sfx.hit(); return false; }
        e.alive=false;
        addParticles(s,e.x,e.y,"#ff3366",kind.debris); sfx.explode(kind.boom);
        s.popups.push({ x:e.x, y:e.y, text:String(award(s, kind.pts*(e.mode==="dive"?DIVE_BONUS:1))), life:1 });
        return false;
      });

      // Ramming costs a heart and destroys the enemy, for no points.
      const rammer=p.hitT<=0 ? s.enemies.find(e=>e.alive && hitsShip(s,enemyBox(e,sc))) : undefined;
      if(rammer){ rammer.alive=false; addParticles(s,rammer.x,rammer.y,"#ff3366"); sfx.explode(0); hurt(s); }
      // Breach — an enemy getting past your line costs a heart, and the formation
      // pulls back up to try again. (It used to end the run on the spot, however
      // many hearts were left and without saying why.)
      if(f.regroupT<=0 && s.enemies.some(e=>e.alive && e.mode==="form" && e.y>p.y)){
        f.regroupT=REGROUP;
        s.alert=hurt(s) ? "BREACH! -1 LIFE" : "BREACH!"; s.alertT=100;
      }

      if(s.deathT===0 && s.enemies.every(e=>!e.alive)){
        clearShots(s);
        if(s.wave<WAVES.length){ startWave(s, s.wave+1); s.introT=WAVE_INTRO; }
        else {
          const m=s.mothership;
          s.wave++; s.phase="boss"; s.introT=BOSS_INTRO;
          m.sideCD=30; m.coreCD=Math.floor(rand(...BEAM_COOL)*60);
        }
      }
    }

    // Start charging. The sweep goes toward the ship, unless it would run into
    // that wall partway and the other side has more room: turning around
    // mid-sweep would make liars of the arrows.
    function chargeBeam(s: GameState): void {
      const m=s.mothership, margin=bossMargin(s.sc);
      const room=(d: number): number => d>0 ? W-margin-m.x : m.x-margin;
      const dir=s.player.x>=m.x ? 1 : -1;
      m.dir=room(dir)>=BEAM_SWEEP*W || room(dir)>=room(-dir) ? dir : -dir;
      m.chargeT=CORE_CHARGE; m.beamT=0;
    }

    function updateBoss(s: GameState): void {
      const { sc, pace } = s, p=s.player, m=s.mothership, sfx=sfxRef.current;
      const bp=BOSS_PX(sc);

      if(s.bossDeathT>0){
        // Boss is destroyed - no more movement/cannons/beam, just the
        // staggered spark -> fireball -> dissipate sequence per part, then
        // hand off to the win screen once the last part has finished.
        s.bossDeathT++;
        for(let i=0;i<BOSS_DEATH_PARTS;i++){
          const localT = s.bossDeathT - i*BOSS_DEATH_PART_GAP;
          if(localT === BOSS_DEATH_SPARK) sfx.explode(2);        // lands as the spark turns into a fireball
          if(localT === BOSS_DEATH_SPARK+BOSS_DEATH_FIREBALL+1){
            const px = m.x + (i===0 ? 0 : i===1 ? -40*sc : 40*sc);
            addParticles(s, px, m.y, "#ff3366", 14);   // dissipates red, like an enemy grunt
          }
        }
        if(s.bossDeathT > BOSS_DEATH_TOTAL) endRun(s, true);
        return;
      }

      if(m.immuneT>0) m.immuneT--;
      const part=bossPart(m.hp/m.maxHp);

      // ── Movement ── drifts wall to wall; holds still while it charges, so the
      // lanes you're shown are the lanes that fire; then sweeps them sideways.
      const margin=bossMargin(sc);
      if(m.beamT>0) m.x+=m.dir*(BEAM_SWEEP*W/BEAM_TIME)*Math.min(1,(BEAM_TIME-m.beamT)/BEAM_RAMP);
      else if(m.chargeT<=0) m.x+=m.dir*1.5*sc*driftFor(mobile)*SPEED;
      if(m.x>W-margin){ m.x=W-margin; m.dir=-1; }
      else if(m.x<margin){ m.x=margin; m.dir=1; }

      // Hitbox locked to the central body so the arms don't take unfair hits.
      const body: Rect={ x:m.x-13*bp, y:m.y-27*bp, w:26*bp, h:54*bp };
      const bspd=9*pace*SPEED;
      s.bullets=s.bullets.filter(b=>{
        if(m.hp<=0 || !overlap(shotBox(b,sc,bspd),body)) return true;
        if(m.immuneT>0){
          addParticles(s,b.x,b.y,"#8fa0c0",3); sfx.deflect();   // harmless deflect - shielded, no damage/score
          return false;
        }
        const wasBar1 = m.hp > m.maxHp*0.5;
        m.hp--; addParticles(s,b.x,b.y,part.color,5); sfx.hit(); award(s,BOSS_HIT);
        // Bar 1 (the first health bar) just emptied - force the overdrive
        // beam immediately instead of waiting on the usual coreCD roll,
        // and shield the boss for PART2_IMMUNE frames while it plays out.
        if(wasBar1 && m.hp>0 && m.hp<=m.maxHp*0.5){ m.immuneT = PART2_IMMUNE; chargeBeam(s); }
        // Kick off the staged death sequence instead of an instant cut to
        // the win screen - drawBossDeathPart/the s.bossDeathT>0 branch
        // above take it from here.
        if(m.hp<=0){
          s.bossDeathT=1; m.chargeT=0; m.beamT=0; clearShots(s);
          s.score+=BOSS_KILL; s.popups.push({ x:m.x, y:m.y, text:String(BOSS_KILL), life:1.6 });
        }
        return false;
      });
      if(s.bossDeathT>0) return;

      // ── Side cannons (both parts) ── aimed red bolts, less often while the beam draws their power
      m.sideCD--;
      if(m.sideCD<=0){
        [-25,25].forEach(dx=>aim(s, m.x+dx*bp, m.y-4*bp, (p.y-m.y)/CANNON_FRAMES, 0, "#ff5a4a"));
        sfx.enemyShoot();   // one cue for the salvo, not one per barrel
        m.sideCD=m.beamT>0 ? BEAM_SIDE_CD : part.sideCD;
      }

      // ── Overdrive beam (Part 2, <50% HP) ── charge telegraph, then a ~2s triple beam
      if(!part.beam) return;
      if(m.beamT>0){
        m.beamT--;
        if(beamLanes(m,sc,H).some(lane=>hitsShip(s,lane))) hurt(s);   // INVULN(60) within BEAM_TIME(120) => up to 2 lives per beam
        if(m.beamT<=0) m.coreCD=Math.floor(rand(...BEAM_COOL)*60);
      } else if(m.chargeT>0){
        m.chargeT--;
        if(m.chargeT<=0){ m.beamT=BEAM_TIME; addParticles(s,m.x,m.y+14*bp,"#ff9a2b",26); }
      } else {
        m.coreCD--;
        if(m.coreCD<=0) chargeBeam(s);
      }
    }

    // One simulation tick. Every speed and cooldown in here is expressed in
    // frames at 60Hz, so `frame()` below is responsible for calling this at a
    // fixed 60Hz regardless of the display's actual refresh rate.
    function update(s: GameState): void {
      const { sc, pace } = s, p=s.player, m=s.mothership, sfx=sfxRef.current;
      const keys = keysRef.current, finger = touchState.current;
      s.t++;
      // BGM plays only on the entry screen - cuts out the instant a run
      // starts, including through "GAME START" and every later wave's "GET
      // READY". (This used to also ride through the wave-1 intro so a fast
      // AudioContext.resume() had more than one frame to land before the
      // phase flip's bgmWanted=false raced it - moot now that BGM isn't
      // meant to survive the tap anyway: unlock() still arms audio for SFX
      // either way, and a title revisited later has ctx already running.)
      sfx.setBgmWanted(s.phase==="title");
      sfx.setBeam(s.phase!=="boss" ? "off" : m.beamT>0 ? "fire" : m.chargeT>0 ? "charge" : "off");

      if(s.phase==="title") return;
      if(s.phase==="dead" || s.phase==="won"){
        // Counted in ticks, which stop while the tab is hidden: the clock can't
        // run out on a score you haven't seen. It ends on the title screen, not
        // in another run, or an unattended game plays (and loses) itself forever.
        if(++s.overT >= GAMEOVER_SECS*60) toTitle();
        return;
      }
      if(s.deathT>0){
        // Everything holds still while the ship breaks apart, then GAME OVER.
        moveDebris(s);
        if(++s.deathT > SHIP_DEATH_TOTAL) endRun(s, false);
        return;
      }

      const inIntro = s.introT>0 || VISUAL_PAUSE;
      if(s.introT>0) s.introT--;
      const intro = startIntro(s);

      if(intro.dissolving){
        p.y = shipRestY(H, sc, mobile);         // static at the title screen's spot
      } else if(intro.on){
        // Eases down into the firing position over the last START_SLIDE_FRAMES
        // once the dissolve/blink is done - "the press enter to start space".
        const slideT = Math.min(1, (intro.elapsed-START_DISSOLVE_FRAMES)/START_SLIDE_FRAMES);
        const from = shipRestY(H, sc, mobile), to = gameplayShipY(H, sc, mobile);
        p.y = from + (to-from)*slideT;
      } else {
        p.y = gameplayShipY(H, sc, mobile);
      }

      // Touch eases the ship toward the finger; keys move it at a fixed speed.
      const prevX = p.x, spd=5*sc*SPEED;
      if(finger.active) p.x += (Math.max(p.w/2, Math.min(W-p.w/2, finger.x)) - p.x) * 0.30;
      if(keys["ArrowLeft"]||keys["KeyA"]) p.x=Math.max(p.w/2,p.x-spd);
      if(keys["ArrowRight"]||keys["KeyD"]) p.x=Math.min(W-p.w/2,p.x+spd);
      p.vx = p.x-prevX;

      // Fire while a control is held, whichever kind it is: a tablet or a phone
      // on its side uses the desktop layout, but is still played by touch.
      // (Releasing everything stops the shooting.)
      const moveHeld = keys["ArrowLeft"]||keys["ArrowRight"]||keys["KeyA"]||keys["KeyD"];
      const firing = finger.active||moveHeld||keys["Space"]||keys["ArrowUp"];
      s.fireCD--;
      if(firing && s.fireCD<=0 && !inIntro){
        s.bullets.push({x:p.x,y:p.y-20*sc}); s.fireCD = Math.round(14/SPEED);
        sfx.shoot();
      }

      const bspd=9*pace*SPEED;
      s.bullets=s.bullets.filter(b=>{ b.y-=bspd; return b.y>-20; });
      s.enemyBullets=s.enemyBullets.filter(b=>{ b.x+=b.vx; b.y+=b.vy; return b.y<H+40 && b.y>-40 && b.x>-40 && b.x<W+40; });
      if(p.hitT>0) p.hitT--;

      // Your shots land before theirs do, so taking the last enemy down with
      // your last heart counts as a win.
      if(!inIntro){
        if(s.bossDeathT===0) s.runT++;
        if(s.phase==="waves") updateWave(s); else updateBoss(s);
      }
      s.enemyBullets=s.enemyBullets.filter(b=>{
        if(!hitsShip(s,boltBox(b,sc))) return true;
        hurt(s); return false;
      });
      moveDebris(s);
    }

    function render(s: GameState): void {
      const { sc } = s, p=s.player, m=s.mothership;

      // Title screen: no ship, no waves, no HUD — just the wordmark over the starfield.
      if(s.phase==="title"){
        drawTitleScreen(ctx, W, H, sc, s.t, s.stars, mobile, touch);
        return;
      }
      // Both endings share one screen and one countdown; only the wordmark,
      // palette and stat rows differ.
      if(s.phase==="dead" || s.phase==="won"){
        const pad4 = (n: number): string => String(n).padStart(SCORE_DIGITS,"0");
        const secsLeft = Math.ceil(GAMEOVER_SECS - s.overT/60);
        const best: Array<[string, string]> = s.newBest ? [] : [["BEST", pad4(bestRef.current ?? 0)]];
        endBtnsRef.current = drawResultScreen(ctx, W, H, sc, s.stars, mobile, touch, s.phase==="won"
          ? { lines:["MISSION","COMPLETE"], fill:WIN_FILL, edge:WIN_EDGE, sel:s.endSel, secsLeft, newBest:s.newBest,
              stats:[["LIVES LEFT", `${s.lives} +${s.livesBonus}`], ["SPEED BONUS", `+${s.speedBonus}`], ["SCORE", pad4(s.score)], ...best] }
          : { lines:["GAME","OVER"], fill:OVER_FILL, edge:OVER_EDGE, sel:s.endSel, secsLeft, newBest:s.newBest,
              stats:[["SCORE", pad4(s.score)], ["REACHED", s.wave > WAVES.length ? "FINAL BOSS" : `WAVE ${s.wave}`], ...best] });
        return;
      }

      const intro = startIntro(s);
      ctx.fillStyle="#050a1a"; ctx.fillRect(0,0,W,H);
      drawStarfield(ctx, H, sc, s.t, s.stars);

      // Later waves and the boss fly in from above while "GET READY" is up.
      const entry = s.wave>1 && !VISUAL_PAUSE ? s.introT/(s.phase==="boss" ? BOSS_INTRO : WAVE_INTRO) : 0;
      const dy = -entry*entry*H*0.7;
      // Held back until the title's fully dissolved - the formation "enters"
      // once the wordmark is out of the way, instead of sitting there behind it.
      if(s.phase==="waves" && !intro.dissolving){
        const draw = (e: Enemy): void => drawEnemy(ctx,e,dy,s.t,sc), alive = s.enemies.filter(e=>e.alive);
        alive.filter(e=>e.mode==="form").forEach(draw);
        alive.filter(e=>e.mode!=="form").forEach(draw);      // on top, so a dive is never hidden behind the formation
      }
      if(s.phase==="boss" && m.hp>0){
        const charge = m.chargeT>0 ? 1-m.chargeT/CORE_CHARGE : 0;
        drawMothership(ctx,m.x,m.y+dy,m.hp,m.maxHp,s.t,sc,charge);
        if(charge>0){
          beamLanes(m,sc,H).forEach(lane=>drawBeamTelegraph(ctx,lane,sc,charge));
          drawSweepArrows(ctx,m,H,sc,s.t,charge);
        }
      }
      if(s.bossDeathT>0){
        for(let i=0;i<BOSS_DEATH_PARTS;i++){
          const px = m.x + (i===0 ? 0 : i===1 ? -40*sc : 40*sc);
          drawBossDeathPart(ctx, px, m.y, sc, s.t, s.bossDeathT - i*BOSS_DEATH_PART_GAP);
        }
      }
      const blink = p.hitT>0 && Math.floor(s.t/3)%2===0;
      if(s.lives>0 && !blink) drawJet(ctx,p.x,p.y,sc,s.t,Math.abs(p.vx)>0.5);
      // triple beam drawn over the player so a caught ship reads as "in the beam"
      if(s.phase==="boss" && m.beamT>0) beamLanes(m,sc,H).forEach(lane=>drawBeam(ctx,lane,s.t));

      // shadowBlur ignores the canvas transform, so it's scaled by hand
      ctx.fillStyle="#00ffcc"; ctx.shadowColor="#00ffcc"; ctx.shadowBlur=8*DPR;
      s.bullets.forEach(b=>fillPx(ctx, b.x-2*sc, b.y-7*sc, 4*sc, 14*sc));
      ctx.shadowBlur=6*DPR;
      s.enemyBullets.forEach(b=>{ ctx.fillStyle=b.color; ctx.shadowColor=b.color; fillPx(ctx, b.x-3*sc, b.y-6*sc, 6*sc, 12*sc); });
      ctx.shadowBlur=0;

      // particles
      s.particles.forEach(pt=>{ ctx.globalAlpha=Math.max(0,pt.life); ctx.fillStyle=pt.color; fillPx(ctx,pt.x,pt.y,pt.size,pt.size); });
      const hud=hudRows(W, sc), points=Math.min(letterPx(8*sc), hud.small);   // points never outgrow the labels
      s.popups.forEach(pp=>{ ctx.globalAlpha=Math.max(0,Math.min(1,pp.life*2)); drawText(ctx, pp.text, pp.x, pp.y, points, "#ffe2a8", "center"); });
      ctx.globalAlpha=1;

      // The wordmark dissolves out block by block while the HUD dissolves in
      // the same way, both driven by the intro's dissolve progress.
      if(intro.on) drawTitleDissolve(ctx, W, H, mobile, s.startSeed, intro.dissolve);

      // ── HUD ──
      const pad=12*sc, scoreText=String(s.score).padStart(SCORE_DIGITS,"0");
      const drawHudContent = (): void => {
        // Score — stacked label over zero-padded value (top-left)
        drawText(ctx, "SCORE:", hud.scoreX, hud.label, hud.small, LABEL);
        drawText(ctx, scoreText, hud.scoreX, hud.score, hud.big, "#ffffff");
        // Multiplier, with a pip for each hit toward the next step
        const mult = multiplier(s.streak), pips = mult===STREAK_MAX ? STREAK_STEP : s.streak%STREAK_STEP;
        drawText(ctx, `x${mult}`, hud.scoreX, hud.mult, hud.small, mult>1 ? TITLE_FILL : LABEL);
        const pipX = hud.scoreX + textW(`x${mult}`, hud.small) + 6*sc, pipY = hud.mult + LETTER*hud.small/2 - 2*sc;
        for(let i=0;i<STREAK_STEP;i++){ ctx.fillStyle=i<pips ? TITLE_FILL : "#2a3a5a"; fillPx(ctx, pipX+i*6*sc, pipY, 4*sc, 4*sc); }
        // Wave — top-center. Replaces the old full-screen banner that covered the field.
        if(s.phase==="boss"){
          // The bar's own "FINAL BOSS" caption names the phase, so a wave label
          // here would just be a second thing in the same 20px of screen.
          // Held back during the intro so it doesn't overlap the GET READY blink.
          if(s.introT<=0) drawBossBar(ctx, W, hud, m.hp, m.maxHp, sc, m.immuneT>0);
        } else {
          drawText(ctx, `WAVE ${s.wave}`, W/2, hud.label, hud.small, LABEL, "center");
        }
        // Lives — label + red pixel hearts (top-right)
        drawText(ctx, "LIVES", W-pad, hud.label, hud.small, LABEL, "right");
        const hps=Math.max(1, snap(2*sc));
        const hw=HEART[0].length*hps, hgap=Math.max(2,snap(4*sc));
        const totalW=MAX_LIVES*hw+(MAX_LIVES-1)*hgap;
        let hx=W-pad-totalW;
        for(let i=0;i<MAX_LIVES;i++){
          const filled = i >= MAX_LIVES - Math.max(0,s.lives);  // empty left-to-right
          drawHeart(ctx, hx, hud.score, hps, filled ? "#ff3b56" : "#8a3a48", filled);
          hx+=hw+hgap;
        }
      };
      if(intro.on){
        // A different seed offset than the title dissolve so the two random
        // patterns don't visibly correlate (same seed, disjoint cell ranges,
        // but no reason to leave it coincidental).
        drawBlockReveal(ctx, W, Math.ceil(hud.bottom), sc, s.startSeed*1.618034+91, intro.dissolve, drawHudContent);
      } else {
        drawHudContent();
      }
      if(intro.dissolving){
        // "GAME START" takes over the title screen's own prompt spot (same
        // position/size as "PRESS ENTER TO START"/"TAP TO START"), blinking
        // 3x over the dissolve - it's outside the HUD's reveal clip since
        // it's new content announcing itself, not something dissolving in.
        if(Math.floor(intro.elapsed/(START_DISSOLVE_FRAMES/6))%2===0){
          drawLine(ctx, "GAME START", W/2, promptTopY(H, sc, mobile), Math.round(13*sc), "#ffffff", "center");
        }
      } else if(!intro.on && s.introT>0 && !VISUAL_PAUSE){
        if(Math.floor(s.t/20)%2===0){
          drawText(ctx, "GET READY", W/2, hud.score, hud.small, TITLE_FILL, "center");
        }
      } else if(s.alertT>0 && Math.floor(s.alertT/12)%2===0){
        // Level with the score where it fits beside it, else on a line of its own.
        const fits = W/2 - textW(s.alert, hud.small)/2 > hud.scoreX + textW(scoreText, hud.big) + 12*hud.small;
        drawText(ctx, s.alert, W/2, fits ? hud.score : hud.bottom, hud.small, OVER_FILL, "center");
      }
    }

    // ── Fixed-timestep driver ────────────────────────────────────────────────
    // The simulation is frame-counted, so running it once per rAF tied its speed
    // to the refresh rate: 2x on a 120Hz panel. Phones make that worse by ramping
    // the panel from ~60Hz to 120Hz the moment you touch the screen, so the game
    // visibly doubled speed mid-drag. Accumulate real elapsed time instead and
    // spend it in whole 60Hz ticks, which keeps every tuned constant valid.
    // Drawing happens once per frame however many ticks that took.
    const STEP_MS = 1000/60;
    const MAX_CATCHUP = 3;     // cap so a long stall can't trigger a burst of ticks
    let acc = 0, last = 0, stale = true;   // stale: a resize just wiped the canvas
    function frame(now: number): void {
      if(last === 0) last = now;
      acc += Math.min(now - last, 250);   // clamp: returning from a background tab
      last = now;
      let ran = 0;
      while(acc >= STEP_MS && ran < MAX_CATCHUP){ if(stateRef.current) update(stateRef.current); acc -= STEP_MS; ran++; }
      if(ran === MAX_CATCHUP) acc = 0;    // gave up catching up; drop the backlog
      if((ran > 0 || stale) && stateRef.current){ render(stateRef.current); stale = false; }
      animRef.current = requestAnimationFrame(frame);
    }
    animRef.current = requestAnimationFrame(frame);

    return ()=>{
      cancelAnimationFrame(animRef.current);
      window.removeEventListener("keydown",onKey);
      window.removeEventListener("keyup",onKey);
      window.removeEventListener("blur",onBlur);
      document.removeEventListener("visibilitychange",onVisibility);
      canvas.removeEventListener("touchstart",onTouchStart);
      canvas.removeEventListener("touchmove",onTouchMove);
      canvas.removeEventListener("touchend",onTouchEnd);
      canvas.removeEventListener("touchcancel", onTouchEnd);
    };
  },[dims, toggleMute, startRun, pickEnd, toTitle]);

  const navBtn: CSSProperties = { pointerEvents:"auto", width:46, height:46, borderRadius:10, border:"1px solid #3a4a6a", background:"rgba(16,26,46,0.9)", color:"#cdd9f0", fontSize:18, cursor:"pointer" };

  const mbox = muteBox(scaleFor(dims.W, dims.H, dims.mobile));
  const muteBtn: CSSProperties = {
    position:"absolute", left:mbox.left, top:mbox.top, width:mbox.size, height:mbox.size,
    display:"grid", placeItems:"center", padding:0, lineHeight:0,
    borderRadius:Math.round(mbox.size*0.27), border:"1px solid #2a3a5a",
    background:"rgba(16,26,46,0.72)", color: muted ? "#5a6b88" : "#9fb4d6", cursor:"pointer",
  };

  return (
    <>
      {/* 100vh is the LARGEST possible viewport — as if the browser's address/
         nav bars were hidden — so on a phone with the bars showing (the common
         case on first load) it measures taller than what's actually visible,
         and bottom-anchored content like the entry prompt ends up drawn
         underneath the chrome. 100dvh tracks the real visible height instead;
         listed second so it's the one browsers that support it use, while the
         100vh above it still serves as the fallback for the few that don't.
         (Two same-property declarations can't both live in one React style
         object, hence the dedicated rule here.) */}
      <style>{`.ci-viewport{width:100vw;width:100dvw;height:100vh;height:100dvh}`}</style>
      <div ref={containerRef} tabIndex={0} onPointerDown={handlePointerDown} className="ci-viewport"
        style={{position:"relative", background:"#050a1a", touchAction:"none", overflow:"hidden", fontFamily:"monospace", outline:"none"}}>
        <canvas ref={canvasRef} width={dims.bw} height={dims.bh} style={{display:"block", width:"100%", height:"100%"}} />

      {/* stopPropagation: pre-muting on the title screen must not also start the run */}
      <button onClick={toggleMute} style={muteBtn} aria-pressed={muted}
        onPointerDown={e=>e.stopPropagation()}
        aria-label={muted ? "Unmute sound effects" : "Mute sound effects"}
        title={muted ? "Sound off — press M" : "Sound on — press M"}>
        <svg width={Math.round(mbox.size*0.6)} height={Math.round(mbox.size*0.6)} viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <path d="M4 9h3.2L12 5v14l-4.8-4H4z" fill="currentColor" />
          {muted
            ? <path d="M16 9.5l5.5 5.5M21.5 9.5L16 15" stroke="currentColor" strokeWidth={2} strokeLinecap="round" />
            : <><path d="M15.6 9.2a4 4 0 010 5.6" stroke="currentColor" strokeWidth={2} strokeLinecap="round" />
                <path d="M18.6 6.6a8 8 0 010 10.8" stroke="currentColor" strokeWidth={2} strokeLinecap="round" /></>}
        </svg>
      </button>

      {VISUAL_PAUSE && (
        <div style={{position:"absolute", left:0, right:0, bottom:18, display:"flex", justifyContent:"center", alignItems:"center", gap:18, pointerEvents:"none"}}>
          <button onClick={()=>setPreviewWave(w=>w>1?w-1:WAVES.length+1)} style={navBtn} aria-label="Previous">◀</button>
          <div style={{color:"#caa24a", fontWeight:"bold", letterSpacing:2, fontSize:14, textShadow:"0 1px 3px #000"}}>
            PREVIEW — {previewWave<=WAVES.length ? `WAVE ${previewWave}` : "BOSS"}
          </div>
          <button onClick={()=>setPreviewWave(w=>w<=WAVES.length?w+1:1)} style={navBtn} aria-label="Next">▶</button>
        </div>
      )}

      {/* Both endings are drawn on the canvas now — no DOM overlay. */}
      </div>
    </>
  );
}
