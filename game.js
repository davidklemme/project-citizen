/*
 * Lane Defense — mobile-first portrait prototype.
 *
 * Rules:
 *   - 3 vertical lanes. Grey square enemies spawn at the top and cascade down.
 *   - If an enemy reaches the bottom it deals CORE_DAMAGE to the Core HP pool.
 *   - Tap directly on an enemy -> destroy it instantly (free manual defense).
 *   - Tap an empty grid cell -> spend TOWER_COST points to place a static
 *     Blocker Tower that fires projectiles straight up its lane.
 *   - Earn points by destroying enemies. Game over when Core HP hits 0.
 *
 * Everything is drawn with plain rectangles/circles — simple shapes only.
 */

// ----------------------------------------------------------------------------
// Tunable configuration
// ----------------------------------------------------------------------------
const CONFIG = {
  LANES: 3,
  CORE_HP_MAX: 100,
  CORE_DAMAGE: 10, // HP lost when an enemy reaches the bottom

  START_POINTS: 40,
  TOWER_COST: 10,
  REWARD_TAP_KILL: 2, // points for a manual tap kill
  REWARD_TOWER_KILL: 5, // points for a tower kill (towers pay for themselves)

  ENEMY_BASE_SPEED: 70, // px/sec, scaled by cell size below
  ENEMY_SPAWN_START: 1.6, // seconds between spawns at the start
  ENEMY_SPAWN_MIN: 0.55, // fastest spawn interval
  DIFFICULTY_RAMP: 0.97, // spawn interval multiplier each spawn

  TOWER_FIRE_INTERVAL: 0.8, // seconds between shots
  PROJECTILE_SPEED: 320, // px/sec
};

// ----------------------------------------------------------------------------
// Canvas setup (handles devicePixelRatio for crisp rendering on phones)
// ----------------------------------------------------------------------------
const canvas = document.getElementById("game");
const ctx = canvas.getContext("2d");

// Logical (CSS-pixel) dimensions of the play area.
let W = 0;
let H = 0;

// Grid geometry, recomputed on resize.
const grid = {
  laneWidth: 0,
  cellSize: 0,
  rows: 0,
  topPad: 0, // HUD height reserved at the top
  bottomPad: 0, // Core bar reserved at the bottom
  playHeight: 0,
};

function resize() {
  const rect = canvas.getBoundingClientRect();
  const dpr = window.devicePixelRatio || 1;

  W = rect.width;
  H = rect.height;

  canvas.width = Math.round(W * dpr);
  canvas.height = Math.round(H * dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

  grid.topPad = 64; // HUD strip
  grid.bottomPad = 28; // Core HP bar
  grid.playHeight = H - grid.topPad - grid.bottomPad;
  grid.laneWidth = W / CONFIG.LANES;
  grid.cellSize = grid.laneWidth; // square cells
  grid.rows = Math.max(1, Math.floor(grid.playHeight / grid.cellSize));
}

window.addEventListener("resize", resize);

// ----------------------------------------------------------------------------
// Geometry helpers
// ----------------------------------------------------------------------------
function laneCenterX(lane) {
  return lane * grid.laneWidth + grid.laneWidth / 2;
}

function rowCenterY(row) {
  return grid.topPad + row * grid.cellSize + grid.cellSize / 2;
}

// Convert a pointer position into a {lane, row} grid cell, or null if outside
// the play field.
function cellAt(x, y) {
  if (y < grid.topPad || y > grid.topPad + grid.rows * grid.cellSize) return null;
  const lane = Math.floor(x / grid.laneWidth);
  const row = Math.floor((y - grid.topPad) / grid.cellSize);
  if (lane < 0 || lane >= CONFIG.LANES || row < 0 || row >= grid.rows) return null;
  return { lane, row };
}

// ----------------------------------------------------------------------------
// Game state
// ----------------------------------------------------------------------------
let state;

function newState() {
  return {
    coreHP: CONFIG.CORE_HP_MAX,
    points: CONFIG.START_POINTS,
    score: 0, // enemies destroyed
    enemies: [],
    towers: [],
    projectiles: [],
    floaters: [], // little "+N" / "-N" feedback texts
    spawnInterval: CONFIG.ENEMY_SPAWN_START,
    spawnTimer: 0.5,
    over: false,
  };
}

function enemySize() {
  return grid.cellSize * 0.6;
}

function enemySpeed() {
  // Scale with cell size so it feels consistent across screen sizes.
  return CONFIG.ENEMY_BASE_SPEED * (grid.cellSize / 110);
}

function spawnEnemy() {
  const lane = Math.floor(Math.random() * CONFIG.LANES);
  state.enemies.push({
    lane,
    x: laneCenterX(lane),
    y: grid.topPad - enemySize(),
    alive: true,
  });
}

function addFloater(x, y, text, color) {
  state.floaters.push({ x, y, text, color, life: 0.8 });
}

// ----------------------------------------------------------------------------
// Input — single tap handler covering both player actions
// ----------------------------------------------------------------------------
function handleTap(x, y) {
  if (state.over) return;

  // 1) Tapping an enemy destroys it instantly. Check enemies first so they
  //    take priority over tower placement on the same cell.
  const half = enemySize() / 2;
  for (let i = state.enemies.length - 1; i >= 0; i--) {
    const e = state.enemies[i];
    if (
      e.alive &&
      x >= e.x - half &&
      x <= e.x + half &&
      y >= e.y - half &&
      y <= e.y + half
    ) {
      e.alive = false;
      state.score++;
      state.points += CONFIG.REWARD_TAP_KILL;
      addFloater(e.x, e.y, "+" + CONFIG.REWARD_TAP_KILL, "#7ee787");
      return;
    }
  }

  // 2) Tapping an empty grid cell places a Blocker Tower (costs points).
  const cell = cellAt(x, y);
  if (!cell) return;

  const occupied = state.towers.some(
    (t) => t.lane === cell.lane && t.row === cell.row
  );
  if (occupied) return;

  const cx = laneCenterX(cell.lane);
  const cy = rowCenterY(cell.row);

  if (state.points < CONFIG.TOWER_COST) {
    addFloater(cx, cy, "NEED " + CONFIG.TOWER_COST, "#f85149");
    return;
  }

  state.points -= CONFIG.TOWER_COST;
  state.towers.push({
    lane: cell.lane,
    row: cell.row,
    x: cx,
    y: cy,
    fireTimer: 0,
  });
  addFloater(cx, cy, "-" + CONFIG.TOWER_COST, "#f0883e");
}

function pointerHandler(evt) {
  evt.preventDefault();
  const rect = canvas.getBoundingClientRect();
  const point = evt.changedTouches ? evt.changedTouches[0] : evt;
  handleTap(point.clientX - rect.left, point.clientY - rect.top);
}

canvas.addEventListener("pointerdown", pointerHandler);

// Game-over restart
document.getElementById("restart").addEventListener("click", () => {
  document.getElementById("gameover").classList.add("hidden");
  state = newState();
});

// ----------------------------------------------------------------------------
// Update
// ----------------------------------------------------------------------------
function update(dt) {
  if (state.over) return;

  // Spawn enemies on a ramping timer.
  state.spawnTimer -= dt;
  if (state.spawnTimer <= 0) {
    spawnEnemy();
    state.spawnInterval = Math.max(
      CONFIG.ENEMY_SPAWN_MIN,
      state.spawnInterval * CONFIG.DIFFICULTY_RAMP
    );
    state.spawnTimer = state.spawnInterval;
  }

  // Move enemies; damage the Core if they reach the bottom.
  const bottom = grid.topPad + grid.rows * grid.cellSize;
  const speed = enemySpeed();
  for (const e of state.enemies) {
    if (!e.alive) continue;
    e.y += speed * dt;
    if (e.y - enemySize() / 2 >= bottom) {
      e.alive = false;
      state.coreHP -= CONFIG.CORE_DAMAGE;
      addFloater(e.x, bottom - 10, "-" + CONFIG.CORE_DAMAGE, "#f85149");
      if (state.coreHP <= 0) {
        state.coreHP = 0;
        endGame();
      }
    }
  }

  // Towers fire projectiles up their lane.
  for (const t of state.towers) {
    t.fireTimer -= dt;
    if (t.fireTimer <= 0) {
      t.fireTimer = CONFIG.TOWER_FIRE_INTERVAL;
      state.projectiles.push({ lane: t.lane, x: t.x, y: t.y, alive: true });
    }
  }

  // Move projectiles upward and test collisions against enemies in same lane.
  const half = enemySize() / 2;
  for (const p of state.projectiles) {
    if (!p.alive) continue;
    p.y -= CONFIG.PROJECTILE_SPEED * dt;
    if (p.y < grid.topPad - 20) {
      p.alive = false;
      continue;
    }
    for (const e of state.enemies) {
      if (!e.alive || e.lane !== p.lane) continue;
      if (p.y <= e.y + half && p.y >= e.y - half) {
        e.alive = false;
        p.alive = false;
        state.score++;
        state.points += CONFIG.REWARD_TOWER_KILL;
        addFloater(e.x, e.y, "+" + CONFIG.REWARD_TOWER_KILL, "#7ee787");
        break;
      }
    }
  }

  // Update floating feedback texts.
  for (const f of state.floaters) {
    f.life -= dt;
    f.y -= 24 * dt;
  }

  // Cull dead objects.
  state.enemies = state.enemies.filter((e) => e.alive);
  state.projectiles = state.projectiles.filter((p) => p.alive);
  state.floaters = state.floaters.filter((f) => f.life > 0);
}

function endGame() {
  state.over = true;
  document.getElementById("final-score").textContent =
    "Enemies stopped: " + state.score;
  document.getElementById("gameover").classList.remove("hidden");
}

// ----------------------------------------------------------------------------
// Render — plain shapes
// ----------------------------------------------------------------------------
function draw() {
  ctx.clearRect(0, 0, W, H);

  // Background play field.
  ctx.fillStyle = "#0d1117";
  ctx.fillRect(0, 0, W, H);

  // Lane separators + alternating lane tint.
  const playBottom = grid.topPad + grid.rows * grid.cellSize;
  for (let lane = 0; lane < CONFIG.LANES; lane++) {
    if (lane % 2 === 1) {
      ctx.fillStyle = "#11161d";
      ctx.fillRect(lane * grid.laneWidth, grid.topPad, grid.laneWidth, grid.rows * grid.cellSize);
    }
  }
  ctx.strokeStyle = "#1f2630";
  ctx.lineWidth = 1;
  for (let lane = 1; lane < CONFIG.LANES; lane++) {
    const lx = lane * grid.laneWidth;
    ctx.beginPath();
    ctx.moveTo(lx, grid.topPad);
    ctx.lineTo(lx, playBottom);
    ctx.stroke();
  }
  // Faint grid rows to hint at placement cells.
  for (let r = 1; r < grid.rows; r++) {
    const ry = grid.topPad + r * grid.cellSize;
    ctx.beginPath();
    ctx.moveTo(0, ry);
    ctx.lineTo(W, ry);
    ctx.stroke();
  }

  // Towers — blue squares with a barrel.
  for (const t of state.towers) {
    const s = grid.cellSize * 0.5;
    ctx.fillStyle = "#1f6feb";
    ctx.fillRect(t.x - s / 2, t.y - s / 2, s, s);
    ctx.fillStyle = "#388bfd";
    ctx.fillRect(t.x - 3, t.y - s / 2 - 8, 6, 10); // barrel pointing up
  }

  // Projectiles — small cyan circles.
  ctx.fillStyle = "#79c0ff";
  for (const p of state.projectiles) {
    ctx.beginPath();
    ctx.arc(p.x, p.y, 5, 0, Math.PI * 2);
    ctx.fill();
  }

  // Enemies — grey squares.
  const es = enemySize();
  for (const e of state.enemies) {
    ctx.fillStyle = "#8b949e";
    ctx.fillRect(e.x - es / 2, e.y - es / 2, es, es);
    ctx.strokeStyle = "#c9d1d9";
    ctx.lineWidth = 2;
    ctx.strokeRect(e.x - es / 2, e.y - es / 2, es, es);
  }

  // Floating feedback texts.
  ctx.textAlign = "center";
  ctx.font = "bold 16px system-ui, sans-serif";
  for (const f of state.floaters) {
    ctx.globalAlpha = Math.max(0, Math.min(1, f.life / 0.8));
    ctx.fillStyle = f.color;
    ctx.fillText(f.text, f.x, f.y);
  }
  ctx.globalAlpha = 1;

  drawHUD();
  drawCoreBar(playBottom);
}

function drawHUD() {
  // HUD strip background.
  ctx.fillStyle = "#161b22";
  ctx.fillRect(0, 0, W, grid.topPad);
  ctx.fillStyle = "#1f2630";
  ctx.fillRect(0, grid.topPad - 2, W, 2);

  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.font = "bold 18px system-ui, sans-serif";
  ctx.fillStyle = "#f0883e";
  ctx.fillText("◆ " + state.points + " pts", 14, grid.topPad / 2);

  ctx.textAlign = "right";
  ctx.fillStyle = "#7ee787";
  ctx.fillText("Stopped: " + state.score, W - 14, grid.topPad / 2);

  ctx.textAlign = "center";
  ctx.fillStyle = "#8b949e";
  ctx.font = "13px system-ui, sans-serif";
  ctx.fillText("tap enemy = kill · tap cell = tower (" + CONFIG.TOWER_COST + ")", W / 2, grid.topPad - 14);
  ctx.textBaseline = "alphabetic";
}

function drawCoreBar(playBottom) {
  const y = playBottom + 4;
  const h = grid.bottomPad - 8;
  const pad = 10;
  const barW = W - pad * 2;

  ctx.fillStyle = "#21262d";
  ctx.fillRect(pad, y, barW, h);

  const frac = state.coreHP / CONFIG.CORE_HP_MAX;
  ctx.fillStyle = frac > 0.5 ? "#2ea043" : frac > 0.25 ? "#d29922" : "#f85149";
  ctx.fillRect(pad, y, barW * frac, h);

  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillStyle = "#e6edf3";
  ctx.font = "bold 12px system-ui, sans-serif";
  ctx.fillText("CORE HP  " + state.coreHP + " / " + CONFIG.CORE_HP_MAX, W / 2, y + h / 2);
  ctx.textBaseline = "alphabetic";
}

// ----------------------------------------------------------------------------
// Main loop
// ----------------------------------------------------------------------------
let lastTime = 0;

function frame(now) {
  const dt = Math.min(0.05, (now - lastTime) / 1000 || 0);
  lastTime = now;
  update(dt);
  draw();
  requestAnimationFrame(frame);
}

resize();
state = newState();
requestAnimationFrame(frame);
