// AI 自动驾驶：Hybrid A* 规划 + 改进 Pure Pursuit 跟踪
// Hybrid A*：在连续位姿空间搜索，用运动基元扩展，启发式引导
// 任意起点 → 任意目标，6 关通用

const AI = {
  active: false,
  path: null,
  pathIdx: 0,
  replanTimer: 0,
  lastGearChange: 0,
  stallTimer: 0,
  lastPos: null,
  phase: 0,
};

// ===== 碰撞检测 =====
function carCornersAt(x, y, heading) {
  const spec = CAR_SPEC;
  const halfW = spec.width / 2;
  const rear = -spec.rearOverhang;
  const front = spec.wheelbase + spec.frontOverhang;
  const local = [
    { x: rear,  y: -halfW },
    { x: rear,  y:  halfW },
    { x: front, y:  halfW },
    { x: front, y: -halfW },
  ];
  const c = Math.cos(heading), s = Math.sin(heading);
  return local.map(p => ({
    x: x + p.x * c - p.y * s,
    y: y + p.x * s + p.y * c,
  }));
}

function isStateValid(x, y, heading, level) {
  const corners = carCornersAt(x, y, heading);
  for (const w of level.walls) {
    const wCorners = [
      { x: w.x, y: w.y },
      { x: w.x + w.w, y: w.y },
      { x: w.x + w.w, y: w.y + w.h },
      { x: w.x, y: w.y + w.h },
    ];
    if (obbIntersect(corners, wCorners)) return false;
  }
  if (level.cones) {
    for (const c of level.cones) {
      for (const cn of corners) {
        if (Math.hypot(cn.x - c.x, cn.y - c.y) < 0.35) return false;
      }
    }
  }
  return true;
}

// ===== 运动基元 =====
// 6 个基元：前进/倒车 × 左转/直行/右转
// 每个基元：{dir, steer, len}，从 state 扩展一步
const PRIMITIVES = [];
for (const dir of [1, -1]) {
  for (const steer of [-1, 0, 1]) {
    PRIMITIVES.push({ dir, steer, len: 0.8 });
  }
}

function applyPrimitive(state, prim, level) {
  const spec = CAR_SPEC;
  const L = spec.wheelbase;
  const delta = prim.steer * spec.maxSteer;
  const v = prim.dir;
  const ds = prim.len;
  let x = state.x, y = state.y, h = state.heading;
  const omega = (v / L) * Math.tan(delta);
  const steps = 8;
  const dl = ds / steps;
  for (let i = 0; i < steps; i++) {
    h += omega * dl;
    x += v * Math.cos(h) * dl;
    y += v * Math.sin(h) * dl;
    // 中间步碰撞检测
    if (level && !isStateValid(x, y, h, level)) return null;
  }
  return { x, y, heading: h, gear: v > 0 ? "D" : "R" };
}

// ===== Hybrid A* =====
// 位姿离散化：xy 步长 0.5m，角度步长 10°
function stateKey(state) {
  const gx = Math.round(state.x / 0.5);
  const gy = Math.round(state.y / 0.5);
  const gh = Math.round(state.heading / (Math.PI / 18)); // 10°
  return `${gx},${gy},${gh}`;
}

function heuristic(state, goal) {
  const dx = state.x - goal.x;
  const dy = state.y - goal.y;
  const dh = Math.abs(normalizeAngle(state.heading - goal.heading));
  return Math.hypot(dx, dy) + dh * 1.5;
}

function isGoal(state, goal) {
  const d = Math.hypot(state.x - goal.x, state.y - goal.y);
  const dh = Math.abs(normalizeAngle(state.heading - goal.heading));
  return d < 1.0 && dh < deg2rad(15);
}

function normalizeAngle(a) {
  while (a > Math.PI) a -= 2 * Math.PI;
  while (a < -Math.PI) a += 2 * Math.PI;
  return a;
}

function planPath(car, level) {
  const t = level.target;
  const targetHeading = t.allowReverse && Math.abs(normalizeAngle(car.heading - t.heading)) > Math.PI / 2
    ? t.heading + Math.PI
    : t.heading;
  const goal = { x: t.x, y: t.y, heading: targetHeading };

  const start = { x: car.x, y: car.y, heading: car.heading, gear: car.gear };
  const startNode = { state: start, parent: null, prim: null, g: 0, f: heuristic(start, goal) };
  const open = [startNode];
  const closed = new Set();
  const visited = new Set();
  visited.add(stateKey(start));

  const maxIter = 8000;
  let bestNode = null;
  let bestCost = Infinity;

  for (let iter = 0; iter < maxIter && open.length > 0; iter++) {
    // 取 f 最小
    let minI = 0;
    for (let i = 1; i < open.length; i++) {
      if (open[i].f < open[minI].f) minI = i;
    }
    const node = open.splice(minI, 1)[0];
    const key = stateKey(node.state);
    if (closed.has(key)) continue;
    closed.add(key);

    if (isGoal(node.state, goal)) {
      bestNode = node;
      break;
    }
    const cost = Math.hypot(node.state.x - goal.x, node.state.y - goal.y)
      + Math.abs(normalizeAngle(node.state.heading - goal.heading)) * 2;
    if (cost < bestCost) { bestCost = cost; bestNode = node; }

    for (const prim of PRIMITIVES) {
      const ns = applyPrimitive(node.state, prim, level);
      if (!ns) continue;
      const nk = stateKey(ns);
      if (closed.has(nk) || visited.has(nk)) continue;
      visited.add(nk);
      const g = node.g + prim.len + (prim.dir !== node.state.gear ? 0.5 : 0); // 换挡代价
      const f = g + heuristic(ns, goal);
      open.push({ state: { ...ns, gear: prim.dir > 0 ? "D" : "R" }, parent: node, prim, g, f });
    }
  }

  if (!bestNode) return null;
  // 检查是否真的到目标
  const gd = Math.hypot(bestNode.state.x - goal.x, bestNode.state.y - goal.y);
  const gh = Math.abs(normalizeAngle(bestNode.state.heading - goal.heading));
  if (gd > 1.5 || gh > deg2rad(25)) return null;

  // 回溯
  const path = [];
  let n = bestNode;
  while (n) {
    path.unshift({ x: n.state.x, y: n.state.y, heading: n.state.heading, gear: n.state.gear });
    n = n.parent;
  }
  path.push({ x: goal.x, y: goal.y, heading: goal.heading, gear: path[path.length-1].gear });
  return path;
}

// ===== 路径后处理：等距重采样 =====
function resamplePath(path, stepLen = 0.4) {
  if (path.length < 2) return path;
  const out = [path[0]];
  let acc = 0;
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1], b = path[i];
    const d = Math.hypot(b.x - a.x, b.y - a.y);
    if (d < 1e-6) continue;
    acc += d;
    if (acc >= stepLen) {
      out.push(b);
      acc = 0;
    }
  }
  if (out[out.length - 1] !== path[path.length - 1]) out.push(path[path.length - 1]);
  return out;
}

// ===== 改进 Pure Pursuit 跟踪 =====
function trackPath(car, path, pathIdxRef) {
  if (!path || path.length < 2) return { throttle: 0, brake: 1, steer: 0, gear: car.gear, done: true };

  let idx = pathIdxRef.value;
  while (idx < path.length - 1) {
    const d = Math.hypot(path[idx].x - car.x, path[idx].y - car.y);
    if (d < 0.6) idx++;
    else break;
  }
  pathIdxRef.value = idx;

  const target = path[idx];
  const last = path[path.length - 1];
  const distToGoal = Math.hypot(last.x - car.x, last.y - car.y);
  const headingDiff = Math.abs(normalizeAngle(last.heading - car.heading));

  if (distToGoal < 0.5 && idx >= path.length - 2 && headingDiff < deg2rad(15)) {
    return { throttle: 0, brake: 1, steer: 0, gear: car.gear, done: true };
  }

  const gear = target.gear || car.gear;
  if (car.gear !== gear && Math.abs(car.speed) > 0.1) {
    return { throttle: 0, brake: 1, steer: 0, gear: car.gear };
  }
  if (car.speed * (gear === "D" ? 1 : -1) < -0.1) {
    return { throttle: 0, brake: 1, steer: 0, gear: car.gear };
  }

  const dx = target.x - car.x;
  const dy = target.y - car.y;
  const targetAngle = Math.atan2(dy, dx);
  const desiredHeading = gear === "R" ? targetAngle + Math.PI : targetAngle;
  let headingErr = normalizeAngle(desiredHeading - car.heading);
  if (gear === "R") headingErr = -headingErr;
  const steer = clamp(headingErr / deg2rad(20), -1, 1);

  let targetMaxV = 1.8 * (1 - Math.abs(steer) * 0.4);
  if (distToGoal < 2.5) targetMaxV = Math.min(targetMaxV, Math.max(0.4, distToGoal * 0.5));

  let throttle = 0, brake = 0;
  const curSpeed = Math.abs(car.speed);
  if (curSpeed > targetMaxV + 0.2) {
    brake = Math.min(1, (curSpeed - targetMaxV) * 1.5);
  } else if (curSpeed < targetMaxV - 0.3) {
    throttle = 0.5;
  } else {
    throttle = 0.2;
  }

  return { throttle, brake, steer, gear, done: false };
}

// 脚本化 AI（保留，第一关用）
const SCRIPTS = {
  0: [
    (car) => {
      if (car.x < 13.0) return { throttle: 0.4, brake: 0, steer: 0, gear: "D" };
      if (car.speed > 0.05) return { throttle: 0, brake: 1, steer: 0, gear: "D" };
      return { throttle: 0, brake: 0, steer: 0, gear: "D", next: true };
    },
    (car) => {
      if (car.gear !== "R") return { throttle: 0, brake: 1, steer: 0, gear: "R" };
      if (car.heading > -deg2rad(25)) return { throttle: 0.25, brake: 0, steer: 1, gear: "R" };
      return { throttle: 0, brake: 0, steer: 0, gear: "R", next: true };
    },
    (car) => {
      if (car.y < 11.7) return { throttle: 0.2, brake: 0, steer: 0, gear: "R" };
      return { throttle: 0, brake: 0, steer: 0, gear: "R", next: true };
    },
    (car) => {
      if (car.heading < -deg2rad(5)) return { throttle: 0.25, brake: 0, steer: -1, gear: "R" };
      return { throttle: 0, brake: 0, steer: 0, gear: "R", next: true };
    },
    (car) => {
      if (car.speed < -0.05) return { throttle: 0, brake: 1, steer: 0, gear: "R" };
      return { throttle: 0, brake: 0, steer: 0, gear: "R", next: true };
    },
  ],
};

function resetAI() {
  AI.active = false;
  AI.path = null;
  AI.pathIdx = 0;
  AI.replanTimer = 0;
  AI.phase = 0;
  AI.stallTimer = 0;
  AI.lastPos = null;
}

function aiStep(car, level, dt, levelIdx) {
  if (!AI.active) return null;

  // 用 Hybrid A* 规划
  AI.replanTimer -= dt;
  if (!AI.path || AI.replanTimer <= 0) {
    const raw = planPath(car, level);
    if (raw) {
      AI.path = resamplePath(raw, 0.4);
      AI.pathIdx = 0;
      AI.replanTimer = 4.0;
    } else {
      AI.replanTimer = 0.5;
      return { throttle: 0, brake: 1, steer: 0, gear: car.gear };
    }
  }

  const idxRef = { value: AI.pathIdx };
  const cmd = trackPath(car, AI.path, idxRef);
  AI.pathIdx = idxRef.value;

  if (cmd.gear !== car.gear && Math.abs(car.speed) < 0.15) {
    const now = Date.now();
    if (now - AI.lastGearChange > 500) {
      car.toggleGear();
      AI.lastGearChange = now;
    }
  }

  // 卡住检测
  if (AI.lastPos) {
    const moved = Math.hypot(car.x - AI.lastPos.x, car.y - AI.lastPos.y);
    if (moved < 0.1) {
      AI.stallTimer += dt;
      if (AI.stallTimer > 2.5) {
        AI.path = null;
        AI.stallTimer = 0;
      }
    } else {
      AI.stallTimer = 0;
    }
  }
  AI.lastPos = { x: car.x, y: car.y };

  return cmd;
}
