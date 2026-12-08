'use strict';

/* =============================================================
 * Dev Runner – a tiny endless runner in vanilla JavaScript.
 *
 * File layout:
 *   1. Configuration      – every tunable number lives here
 *   2. Canvas setup       – sharp on Retina, scales to its container
 *   3. Game state         – player, obstacles, score, mode
 *   4. Input              – keyboard + touch/mouse (Pointer Events)
 *   5. Update logic       – physics, spawning, collisions, score
 *   6. Rendering          – everything is drawn on one <canvas>
 *   7. Main loop          – requestAnimationFrame + delta time
 *
 * Key idea: the game uses a fixed "world" of 900 x 320 units.
 * All logic works in those units; the canvas is simply scaled to
 * whatever size the screen gives us. Speeds are in units/second,
 * so the game runs at the same pace at 60 Hz and 120 Hz.
 * ============================================================= */

// -------------------------------------------------------------
// 1. Configuration
// -------------------------------------------------------------

const WORLD = {
  width: 900,
  height: 320,
  groundY: 264, // y of the ground line; the player stands on it
};

const CONFIG = {
  gravity: 2600, // downward acceleration (units/s²)
  jumpVelocity: 920, // initial upward speed of a jump (units/s)
  jumpCutFactor: 0.45, // releasing the key early multiplies upward speed by this → short hop
  jumpBufferTime: 0.12, // a press up to 0.12 s before landing still triggers a jump

  startSpeed: 380, // world scroll speed at the start (units/s)
  maxSpeed: 950, // speed cap
  acceleration: 9, // how much the speed grows every second → rising difficulty

  minGapSeconds: 0.85, // minimum gap between obstacles, as "seconds of travel" at current speed
  gapPadding: 120, // extra fixed gap on top of that
  gapVariance: 420, // random extra gap (0…420) so the rhythm is not predictable
  clusterSpeed: 520, // above this speed obstacles may come in pairs
  clusterChance: 0.25, // probability of a pair

  scorePerUnit: 0.02, // points per unit travelled
  milestone: 100, // the score blinks every 100 points
  restartDelayMs: 450, // ignore input right after a crash (prevents accidental restarts)
  maxFrameTime: 1 / 30, // clamp delta time so a lag spike can't teleport the player
};

// Obstacles: the label floats above the block; only the block collides.
const OBSTACLE_TYPES = [
  { label: 'Xcode Crash', icon: '✕', color: '#ff5f57', w: 30, h: 52 },
  { label: 'Memory Leak', icon: '◍', color: '#ffbd2e', w: 44, h: 38 },
  { label: 'Force Unwrap!', icon: '!', color: '#f472b6', w: 26, h: 60 },
  { label: 'Retain Cycle', icon: '↻', color: '#a78bfa', w: 40, h: 44 },
  { label: 'Merge Conflict', icon: '⇄', color: '#fb923c', w: 52, h: 34 },
  { label: 'Build Failed', icon: '✗', color: '#f87171', w: 34, h: 48 },
];

const CODE_SNIPPETS = [
  'func run() async',
  '@MainActor',
  'guard let self else { return }',
  'try await build()',
  'weak var delegate',
  '// TODO: fix later',
  'struct ContentView: View',
  'let bugs = 0 // :)',
  'Task { await ship() }',
];

const MONO = 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
const HIGH_SCORE_KEY = 'devRunner.highScore';

// -------------------------------------------------------------
// 2. Canvas setup
// -------------------------------------------------------------

const canvas = document.getElementById('game');
const ctx = canvas.getContext('2d');

// The canvas bitmap is sized to CSS size × devicePixelRatio (sharp on
// Retina). Then a transform maps world units onto it, so drawing code
// can always think in the 900 x 320 world.
function resizeCanvas() {
  const dpr = window.devicePixelRatio || 1;
  const rect = canvas.getBoundingClientRect();
  canvas.width = Math.max(1, Math.round(rect.width * dpr));
  canvas.height = Math.max(1, Math.round(rect.height * dpr));
  const scale = canvas.width / WORLD.width;
  ctx.setTransform(scale, 0, 0, scale, 0, 0);
}

window.addEventListener('resize', resizeCanvas);
resizeCanvas();

// -------------------------------------------------------------
// 3. Game state
// -------------------------------------------------------------

// localStorage can throw (e.g. blocked storage), so the game must
// keep working without it – the record just won't be remembered.
function loadHighScore() {
  try {
    return parseInt(localStorage.getItem(HIGH_SCORE_KEY), 10) || 0;
  } catch {
    return 0;
  }
}

function saveHighScore(value) {
  try {
    localStorage.setItem(HIGH_SCORE_KEY, String(value));
  } catch {
    /* storage unavailable – ignore */
  }
}

const state = {
  mode: 'ready', // 'ready' → 'running' → 'over' → 'running' …
  speed: CONFIG.startSpeed,
  score: 0,
  highScore: loadHighScore(),
  newRecord: false,
  obstacles: [],
  distanceToNextSpawn: 0, // how far the world must scroll before the next obstacle appears
  jumpBuffer: 0, // > 0 means "a jump was requested recently"
  milestoneTimer: 0, // > 0 while the score is blinking
  groundOffset: 0, // scroll position of the ground pattern
  gameOverAt: 0,
  time: 0, // total time, used for animations
};

const player = {
  x: 80,
  y: 0, // top edge; set in resetPlayer()
  w: 34,
  h: 54,
  vy: 0, // vertical velocity (negative = going up)
  onGround: true,
  jumpHeld: false, // is the jump key / finger still down?
};

// Decorative background layers (parallax): they move slower than the
// ground, which creates an illusion of depth.
const stars = Array.from({ length: 45 }, () => ({
  x: Math.random() * WORLD.width,
  y: Math.random() * (WORLD.groundY - 60),
  r: Math.random() * 1.3 + 0.4,
}));

const codeLines = Array.from({ length: 6 }, (_, i) => makeCodeLine(i * 170 + Math.random() * 80));

function makeCodeLine(x) {
  return {
    text: pick(CODE_SNIPPETS),
    x,
    y: 40 + Math.random() * 130,
    parallax: 0.15 + Math.random() * 0.15, // fraction of the world speed
    alpha: 0.08 + Math.random() * 0.1,
  };
}

function resetPlayer() {
  player.y = WORLD.groundY - player.h;
  player.vy = 0;
  player.onGround = true;
}

function startGame() {
  state.mode = 'running';
  state.speed = CONFIG.startSpeed;
  state.score = 0;
  state.newRecord = false;
  state.obstacles = [];
  state.distanceToNextSpawn = 500; // a short calm moment at the start
  state.jumpBuffer = 0;
  state.milestoneTimer = 0;
  resetPlayer();
}

function gameOver() {
  state.mode = 'over';
  state.gameOverAt = performance.now();
  const finalScore = Math.floor(state.score);
  if (finalScore > state.highScore) {
    state.highScore = finalScore;
    state.newRecord = true;
    saveHighScore(finalScore);
  }
}

// -------------------------------------------------------------
// 4. Input
// -------------------------------------------------------------

// One "press" action shared by keyboard, mouse and touch.
function press() {
  player.jumpHeld = true;

  if (state.mode === 'running') {
    // Don't jump directly – remember the request. update() performs the
    // jump as soon as the player is on the ground (input buffering),
    // which makes the controls feel forgiving.
    state.jumpBuffer = CONFIG.jumpBufferTime;
    return;
  }

  if (state.mode === 'over' && performance.now() - state.gameOverAt < CONFIG.restartDelayMs) {
    return;
  }

  startGame();
}

function release() {
  player.jumpHeld = false;
  // Variable jump height: letting go while still rising cuts the
  // upward speed, so a quick tap = small hop, a long press = high jump.
  if (player.vy < 0) {
    player.vy *= CONFIG.jumpCutFactor;
  }
}

const JUMP_KEYS = ['Space', 'ArrowUp'];

window.addEventListener('keydown', (event) => {
  if (!JUMP_KEYS.includes(event.code)) return;
  event.preventDefault(); // stop Space from scrolling the page
  if (!event.repeat) press(); // ignore auto-repeat while the key is held
});

window.addEventListener('keyup', (event) => {
  if (JUMP_KEYS.includes(event.code)) release();
});

// Pointer Events cover mouse, touch and pen with one API.
// The whole page is the touch area, so on a phone you can tap anywhere.
document.addEventListener('pointerdown', (event) => {
  if (event.button !== 0) return; // primary button / single finger only
  if (event.target.closest('a, button')) return;
  event.preventDefault();
  press();
});
document.addEventListener('pointerup', release);
document.addEventListener('pointercancel', release);

// -------------------------------------------------------------
// 5. Update logic (runs once per frame, dt = seconds since last frame)
// -------------------------------------------------------------

function update(dt) {
  state.time += dt;
  updateBackground(dt);

  if (state.mode !== 'running') return;

  // --- Difficulty: the world speeds up a little every second.
  state.speed = Math.min(CONFIG.maxSpeed, state.speed + CONFIG.acceleration * dt);
  const dx = state.speed * dt; // how far the world scrolls this frame

  updatePlayer(dt);
  updateObstacles(dx);

  // --- Collision check (after everything has moved).
  if (state.obstacles.some((o) => intersects(playerHitbox(), obstacleHitbox(o)))) {
    gameOver();
    return;
  }

  // --- Score grows with distance travelled, so it speeds up with the game.
  const previousMilestone = Math.floor(state.score / CONFIG.milestone);
  state.score += dx * CONFIG.scorePerUnit;
  if (Math.floor(state.score / CONFIG.milestone) > previousMilestone) {
    state.milestoneTimer = 0.8;
  }
  state.milestoneTimer = Math.max(0, state.milestoneTimer - dt);

  state.groundOffset = (state.groundOffset + dx) % 40;
}

function updatePlayer(dt) {
  // Perform a buffered jump if we're on the ground.
  if (state.jumpBuffer > 0) {
    state.jumpBuffer -= dt;
    if (player.onGround) {
      state.jumpBuffer = 0;
      player.onGround = false;
      player.vy = -CONFIG.jumpVelocity;
      // The key may have been released already (very quick tap before landing).
      if (!player.jumpHeld) player.vy *= CONFIG.jumpCutFactor;
    }
  }

  // Simple physics: gravity changes velocity, velocity changes position.
  player.vy += CONFIG.gravity * dt;
  player.y += player.vy * dt;

  // Landing: never fall through the ground.
  const floorY = WORLD.groundY - player.h;
  if (player.y >= floorY) {
    player.y = floorY;
    player.vy = 0;
    player.onGround = true;
  }
}

function updateObstacles(dx) {
  // Move everything left; the player stays at a fixed x – the world moves, not the hero.
  for (const o of state.obstacles) o.x -= dx;

  // Drop obstacles that left the screen.
  state.obstacles = state.obstacles.filter((o) => o.x + o.w > -150);

  // Spawn by distance, not by time: at higher speed they come more often,
  // but the gap in units always stays big enough to land and jump again.
  state.distanceToNextSpawn -= dx;
  if (state.distanceToNextSpawn <= 0) spawnObstacles();
}

function spawnObstacles() {
  const first = pick(OBSTACLE_TYPES);
  let x = WORLD.width + 20; // just off the right edge
  state.obstacles.push(makeObstacle(first, x, true));
  let groupWidth = first.w;

  // At higher speeds, sometimes add a second, narrow obstacle right behind.
  if (state.speed > CONFIG.clusterSpeed && Math.random() < CONFIG.clusterChance) {
    const second = pick(OBSTACLE_TYPES.filter((t) => t.w <= 34));
    x += first.w + 6;
    state.obstacles.push(makeObstacle(second, x, false)); // no label – it would overlap
    groupWidth += 6 + second.w;
  }

  const minGap = state.speed * CONFIG.minGapSeconds + CONFIG.gapPadding;
  state.distanceToNextSpawn = groupWidth + minGap + Math.random() * CONFIG.gapVariance;
}

function makeObstacle(type, x, showLabel) {
  return { ...type, x, y: WORLD.groundY - type.h, showLabel };
}

function updateBackground(dt) {
  // The background drifts slowly even on the start / game-over screens.
  const speed = state.mode === 'running' ? state.speed : 40;
  for (const line of codeLines) {
    line.x -= speed * line.parallax * dt;
    if (line.x < -260) Object.assign(line, makeCodeLine(WORLD.width + Math.random() * 200));
  }
  for (const star of stars) {
    star.x -= speed * 0.04 * dt;
    if (star.x < 0) star.x += WORLD.width;
  }
}

// Hitboxes are a bit smaller than the drawings. Pixel-perfect boxes
// feel unfair ("I didn't touch it!"), so we forgive a few units.
function playerHitbox() {
  return { x: player.x + 7, y: player.y + 4, w: player.w - 14, h: player.h - 6 };
}

function obstacleHitbox(o) {
  return { x: o.x + 3, y: o.y + 3, w: o.w - 6, h: o.h - 3 };
}

// Axis-aligned bounding box (AABB) test: two rectangles overlap
// if they overlap on both the x axis and the y axis.
function intersects(a, b) {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}

function pick(array) {
  return array[Math.floor(Math.random() * array.length)];
}

// -------------------------------------------------------------
// 6. Rendering
// -------------------------------------------------------------

function render() {
  drawBackground();
  drawGround();
  for (const o of state.obstacles) drawObstacle(o);
  drawPlayer();
  drawHud();
  if (state.mode !== 'running') drawOverlay();
}

function drawBackground() {
  const sky = ctx.createLinearGradient(0, 0, 0, WORLD.groundY);
  sky.addColorStop(0, '#0b1020');
  sky.addColorStop(1, '#1b1d4a');
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, WORLD.width, WORLD.height);

  ctx.fillStyle = 'rgba(226, 232, 240, 0.55)';
  for (const s of stars) {
    ctx.beginPath();
    ctx.arc(s.x, s.y, s.r, 0, Math.PI * 2);
    ctx.fill();
  }

  ctx.font = `14px ${MONO}`;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  for (const line of codeLines) {
    ctx.fillStyle = `rgba(147, 197, 253, ${line.alpha})`;
    ctx.fillText(line.text, line.x, line.y);
  }
}

function drawGround() {
  ctx.fillStyle = '#0d1430';
  ctx.fillRect(0, WORLD.groundY, WORLD.width, WORLD.height - WORLD.groundY);

  // Glowing ground line.
  ctx.fillStyle = 'rgba(96, 165, 250, 0.7)';
  ctx.fillRect(0, WORLD.groundY, WORLD.width, 2);

  // Moving dashes sell the feeling of speed.
  ctx.fillStyle = 'rgba(148, 163, 184, 0.35)';
  for (let x = -state.groundOffset; x < WORLD.width; x += 40) {
    ctx.fillRect(x, WORLD.groundY + 14, 16, 2);
  }
  ctx.fillStyle = 'rgba(148, 163, 184, 0.18)';
  for (let x = -state.groundOffset * 1.5 + 20; x < WORLD.width; x += 60) {
    ctx.fillRect(x, WORLD.groundY + 32, 8, 2);
  }
}

function drawObstacle(o) {
  // Block with a soft neon glow.
  ctx.save();
  ctx.shadowColor = o.color;
  ctx.shadowBlur = 14;
  ctx.fillStyle = o.color;
  roundRect(o.x, o.y, o.w, o.h, 6);
  ctx.fill();
  ctx.restore();

  // Icon in the middle of the block.
  ctx.fillStyle = 'rgba(11, 16, 32, 0.6)';
  ctx.font = `bold 18px ${MONO}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(o.icon, o.x + o.w / 2, o.y + o.h / 2 + 1);

  // Label floating above (decoration only – it does not collide).
  if (o.showLabel) {
    ctx.fillStyle = o.color;
    ctx.font = `600 12px ${MONO}`;
    ctx.fillText(o.label, o.x + o.w / 2, o.y - 12);
  }
}

// The hero: a developer in a hoodie, running with a laptop.
// Drawn from simple shapes relative to the player's top-left corner.
function drawPlayer() {
  const { x, y } = player;
  const crashed = state.mode === 'over';

  // Legs: swing back and forth while running, tucked in the air.
  const running = state.mode === 'running' && player.onGround;
  const swing = running ? Math.sin(state.time * 22) * 5 : 0;
  ctx.fillStyle = '#1e293b';
  roundRect(x + 9 + swing, y + 40, 7, player.onGround ? 14 : 10, 3);
  ctx.fill();
  roundRect(x + 18 - swing, y + 40, 7, player.onGround ? 14 : 10, 3);
  ctx.fill();

  // Hoodie.
  ctx.fillStyle = crashed ? '#64748b' : '#3b82f6';
  roundRect(x + 4, y + 18, 26, 25, 8);
  ctx.fill();

  // Head.
  ctx.fillStyle = '#f5c9a5';
  ctx.beginPath();
  ctx.arc(x + 17, y + 11, 10, 0, Math.PI * 2);
  ctx.fill();

  // Hair.
  ctx.fillStyle = '#1f2937';
  ctx.beginPath();
  ctx.arc(x + 17, y + 9, 10, Math.PI, Math.PI * 2);
  ctx.fill();

  // Glasses (or "x x" eyes after a crash).
  ctx.strokeStyle = '#0f172a';
  ctx.lineWidth = 1.6;
  if (crashed) {
    ctx.font = `bold 8px ${MONO}`;
    ctx.fillStyle = '#0f172a';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('x', x + 15, y + 12);
    ctx.fillText('x', x + 22, y + 12);
  } else {
    ctx.strokeRect(x + 12, y + 9, 5, 4);
    ctx.strokeRect(x + 19, y + 9, 5, 4);
    ctx.beginPath();
    ctx.moveTo(x + 17, y + 11);
    ctx.lineTo(x + 19, y + 11);
    ctx.stroke();
  }

  // Laptop held in front, with a glowing screen.
  ctx.fillStyle = '#cbd5e1';
  roundRect(x + 22, y + 26, 15, 10, 2);
  ctx.fill();
  ctx.fillStyle = crashed ? '#ff5f57' : '#60a5fa';
  ctx.fillRect(x + 24, y + 28, 11, 6);
}

function drawHud() {
  const pad = (n) => String(Math.floor(n)).padStart(5, '0');
  ctx.font = `600 16px ${MONO}`;
  ctx.textBaseline = 'top';
  ctx.textAlign = 'right';

  // The current score blinks for a moment after every milestone.
  const blinkHidden = state.milestoneTimer > 0 && Math.floor(state.milestoneTimer * 8) % 2 === 0;
  if (!blinkHidden) {
    ctx.fillStyle = '#e2e8f0';
    ctx.fillText(pad(state.score), WORLD.width - 20, 18);
  }
  ctx.fillStyle = '#94a3b8';
  ctx.fillText(`HI ${pad(state.highScore)}`, WORLD.width - 100, 18);
}

function drawOverlay() {
  ctx.fillStyle = 'rgba(11, 16, 32, 0.55)';
  ctx.fillRect(0, 0, WORLD.width, WORLD.height);

  const cx = WORLD.width / 2;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  if (state.mode === 'ready') {
    ctx.fillStyle = '#e2e8f0';
    ctx.font = `800 34px system-ui, -apple-system, sans-serif`;
    ctx.fillText('Dev Runner', cx, 110);
    ctx.fillStyle = '#94a3b8';
    ctx.font = `16px ${MONO}`;
    ctx.fillText('Spacja / ↑ / dotknij, aby zacząć', cx, 155);
    return;
  }

  // Game over screen.
  ctx.fillStyle = '#ff5f57';
  ctx.font = `800 34px ${MONO}`;
  ctx.fillText('BUILD FAILED', cx, 95);

  ctx.fillStyle = '#e2e8f0';
  ctx.font = `600 18px ${MONO}`;
  ctx.fillText(`Wynik: ${Math.floor(state.score)}`, cx, 140);

  ctx.font = `15px ${MONO}`;
  if (state.newRecord) {
    ctx.fillStyle = '#facc15';
    ctx.fillText('Nowy rekord!', cx, 168);
  } else {
    ctx.fillStyle = '#94a3b8';
    ctx.fillText(`Rekord: ${state.highScore}`, cx, 168);
  }

  ctx.fillStyle = '#94a3b8';
  ctx.fillText('Spacja / dotknij – zagraj ponownie', cx, 205);
}

// Rounded rectangle path (own helper for compatibility with older browsers).
function roundRect(x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

// -------------------------------------------------------------
// 7. Main loop
// -------------------------------------------------------------

let lastTime = 0;

// requestAnimationFrame calls loop() before every screen refresh.
// dt (delta time) makes movement independent of the frame rate.
function loop(now) {
  const dt = Math.min((now - lastTime) / 1000, CONFIG.maxFrameTime);
  lastTime = now;
  update(dt);
  render();
  requestAnimationFrame(loop);
}

// After switching tabs, don't treat the whole pause as one huge frame.
document.addEventListener('visibilitychange', () => {
  lastTime = performance.now();
});

resetPlayer();
requestAnimationFrame((now) => {
  lastTime = now;
  loop(now);
});
