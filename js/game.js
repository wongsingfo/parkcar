// 主游戏循环
LevelStore.init();
const canvas = document.getElementById("game");
const ctx = canvas.getContext("2d");
const levelNameEl = document.getElementById("level-name");
const levelTitleEl = document.getElementById("level-title");
const levelDescEl = document.getElementById("level-desc");
const levelListEl = document.getElementById("level-list");
const statusEl = document.getElementById("status");
const speedEl = document.getElementById("speed");
const steerEl = document.getElementById("steer");
const gearEl = document.getElementById("gear");
const hintEl = document.getElementById("hint");
const editBtn = document.getElementById("edit-btn");

let LEVELS = LevelStore.all();
let currentLevel = 0;
let car = null;
let level = null;
let input = { throttle: 0, brake: 0, steer: 0, handbrake: false };
let doneLevels = new Set();
let statusTimer = 0;
let parkLockTimer = 0; // 解除停车后短时锁定，防止刚给油又被判停好
const aiBtn = document.getElementById("ai");

function refreshLevels() { LEVELS = LevelStore.all(); }

const keys = {};
window.addEventListener("keydown", (e) => {
  if (App.mode !== "play") return; // 编辑模式下不接管游戏按键
  const k = e.key.toLowerCase();
  keys[k] = true;
  if (e.key === " ") e.preventDefault();
  if (k === "arrowdown" || k === "s") e.preventDefault(); // 下箭头无效，但阻止页面滚动
  if (k === "r") loadLevel(currentLevel);
  if (k === "n" && LEVELS.length) loadLevel((currentLevel + 1) % LEVELS.length);
  if (k === "g") car && car.toggleGear();
  if (k === "a" && car) {
    const turnOn = !AI.active;
    resetAI();
    AI.active = turnOn;
    aiBtn.classList.toggle("on", AI.active);
    if (AI.active) setStatus("AI 接管", "");
  }
});
window.addEventListener("keyup", (e) => { keys[e.key.toLowerCase()] = false; });

function loadLevel(idx) {
  refreshLevels();
  if (idx < 0 || idx >= LEVELS.length) {
    levelListEl.innerHTML = '<div style="color:#9aa0a6;padding:8px">无关卡，去编辑器创建</div>';
    return;
  }
  currentLevel = idx;
  level = LEVELS[idx];
  car = new Car(level.car.x, level.car.y, level.car.heading);
  statusEl.textContent = "进行中";
  statusEl.className = "";
  hintEl.textContent = level.hint || "";
  levelNameEl.textContent = `${idx + 1}/${LEVELS.length} · ${level.name}`;
  levelTitleEl.textContent = `${idx + 1}. ${level.name}`;
  levelDescEl.textContent = level.desc;
  resetAI();
  aiBtn.classList.remove("on");
  renderLevelList();
}

// 编辑器试玩入口：按 id 加载
function loadLevelById(id) {
  refreshLevels();
  const idx = LEVELS.findIndex(l => l.id === id);
  if (idx >= 0) loadLevel(idx);
}

function renderLevelList() {
  levelListEl.innerHTML = "";
  LEVELS.forEach((lv, i) => {
    const div = document.createElement("div");
    div.className = "level-item" + (i === currentLevel ? " active" : "") + (doneLevels.has(i) ? " done" : "");
    div.innerHTML = `<span>${i + 1}. ${lv.name}${lv.builtin ? "" : " ✎"}</span>`;
    div.onclick = () => loadLevel(i);
    levelListEl.appendChild(div);
  });
}

function readInput() {
  input.throttle = (keys["arrowup"] || keys["w"]) ? 1 : 0;
  input.brake = (keys[" "]) ? 1 : 0;
  input.steer = 0;
  if (keys["arrowleft"] || keys["a"]) input.steer -= 1;
  if (keys["arrowright"] || keys["d"]) input.steer += 1;
  input.handbrake = false; // 手刹合并到刹车
}

function checkCollisions() {
  const corners = car.corners();
  for (const w of level.walls) {
    const wCorners = [
      { x: w.x, y: w.y },
      { x: w.x + w.w, y: w.y },
      { x: w.x + w.w, y: w.y + w.h },
      { x: w.x, y: w.y + w.h },
    ];
    if (obbIntersect(corners, wCorners)) return true;
  }
  if (level.cones) {
    for (const c of level.cones) {
      // 桩桶视为半径 0.25m 的圆，用车身角点距离粗判
      for (const cn of corners) {
        if (Math.hypot(cn.x - c.x, cn.y - c.y) < 0.25 + 0.1) return true;
      }
    }
  }
  return false;
}

function checkParked() {
  const t = level.target;
  const dx = car.x - t.x;
  const dy = car.y - t.y;
  const dist = Math.hypot(dx, dy);
  const angDiff = Math.abs(normalizeAngle(car.heading - t.heading));
  // 默认严格匹配朝向；allowReverse 关卡允许车头朝相反方向（如倒车入库车头朝里/朝外都算）
  const angOk = angDiff < deg2rad(5) ||
    (t.allowReverse && Math.abs(angDiff - Math.PI) < deg2rad(5));
  return dist < (t.tolerance || level.tolerance) && angOk;
}

function normalizeAngle(a) {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

function setStatus(text, cls) {
  statusEl.textContent = text;
  statusEl.className = cls;
  statusTimer = 2.0;
}

document.getElementById("reset").onclick = () => loadLevel(currentLevel);
document.getElementById("next").onclick = () => { if (LEVELS.length) loadLevel((currentLevel + 1) % LEVELS.length); };
document.getElementById("shift").onclick = () => car && car.toggleGear();
aiBtn.onclick = () => {
  if (!car) return;
  const turnOn = !AI.active;
  resetAI();
  AI.active = turnOn;
  aiBtn.classList.toggle("on", AI.active);
  if (AI.active) setStatus("AI 接管", "");
};
if (editBtn) editBtn.onclick = () => App.toEdit(currentLevelId());

function currentLevelId() {
  return level ? level.id : (LEVELS[0] && LEVELS[0].id);
}

let lastT = performance.now();
function loop(now) {
  // 编辑模式下暂停游戏循环渲染
  if (App.mode !== "play") { lastT = now; requestAnimationFrame(loop); return; }
  const dt = Math.min(0.033, (now - lastT) / 1000);
  lastT = now;

  readInput();
  // AI 接管时覆盖 input
  if (AI.active && !car.crashed && !car.parked) {
    const aiCmd = aiStep(car, level, dt, currentLevel);
    if (aiCmd) {
      input.throttle = aiCmd.throttle;
      input.brake = aiCmd.brake;
      input.steer = aiCmd.steer;
    }
  }

  // 过关后允许继续操作：停好后玩家给油即解除停车状态，可继续驶离
  if (car.parked && input.throttle > 0) {
    car.parked = false;
    parkLockTimer = 1.2;
    setStatus("继续练习", "");
  }
  if (parkLockTimer > 0) parkLockTimer -= dt;

  const wasMoving = !car.crashed && !car.parked;
  car.update(dt, input);

  if (wasMoving && checkCollisions()) {
    car.crashed = true;
    setStatus("撞了！按 R 重试", "fail");
  } else if (wasMoving && parkLockTimer <= 0 && Math.abs(car.speed) < 0.1 && checkParked()) {
    car.parked = true;
    doneLevels.add(currentLevel);
    renderLevelList();
    setStatus("停好了！按 N 下一关，或给油继续练习", "success");
    if (AI.active) {
      AI.active = false;
      aiBtn.classList.remove("on");
    }
  }

  // 渲染：相机跟随，车头朝上，世界绕车旋转
  clear(ctx, canvas.width, canvas.height);
  ctx.save();
  applyCamera(ctx, car, canvas.width, canvas.height);
  drawGrid(ctx, level.world);
  drawWalls(ctx, level.walls);
  drawCones(ctx, level.cones);
  drawTarget(ctx, level.target);
  if (AI.active && AI.path) drawAIPath(ctx, AI.path, AI.pathIdx);
  drawCar(ctx, car);
  ctx.restore();

  // 屏幕固定层：目标方向箭头 + 距离
  drawTargetArrow(ctx, car, level.target, canvas.width, canvas.height);
  drawTargetDist(ctx, car, level.target, canvas.width);

  // HUD
  const kmh = Math.abs(car.speed * 3.6).toFixed(1);
  speedEl.textContent = `${kmh} km/h`;
  const steerDeg = (car.steer * 180 / Math.PI).toFixed(0);
  steerEl.textContent = `方向 ${steerDeg}°`;
  gearEl.textContent = `档位 ${car.gear}`;
  gearEl.className = car.gear === "R" ? "reverse" : "";
  if (car.gearError > 0) {
    gearEl.textContent = "请先停车再换挡";
    gearEl.className = "fail";
  }

  requestAnimationFrame(loop);
}

loadLevel(0);
requestAnimationFrame(loop);
