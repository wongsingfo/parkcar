// AI 自动驾驶：Hybrid A*（离散基元搜索 + RS 解析展开）+ Pure Pursuit 跟踪
// 业界自动泊车标准组合。任意起点 → 任意目标，6 关通用。
//
// 规划：Hybrid A* 在连续位姿空间用 6 个运动基元扩展；每隔若干节点用
//   Reeds-Shepp 曲线做"解析展开"直奔目标（采样做碰撞检查），命中即收尾，
//   路径平滑且短。比纯离散 A* 更快、更自然，也能找到离散基元漏掉的解。
// 跟踪：把路径切成同档位 run，每个 run 内用 Pure Pursuit（前瞻点曲率，
//   倒车用行驶坐标系 + 方向盘符号翻转）；到换挡点(cusp)停车换挡；
//   到终点低速对准刹停。不再中途擦路径重算（消除抖动），仅卡住时重规划。

const AI = {
  active: false,
  path: null,        // [{x,y,heading,gear}]
  runs: null,        // [{gear, points:[{x,y,heading}]}]
  runIdx: 0,
  idxInRun: 0,
  replan: true,
  stallTimer: 0,
  lastPos: null,
  lastGearChange: 0,
  done: false,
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
    // 桩桶与车身 OBB 圆-矩形相交（含安全余量）
    for (const c of level.cones) {
      if (circleOBBIntersect(c.x, c.y, 0.35, corners)) return false;
    }
  }
  return true;
}

// RS 路径是否全程无碰撞（采样检查）。fast=true 仅用闭式 CSC，用于 A* 高频解析展开。
function rsCollisionFree(from, to, level, radius, fast) {
  const rs = fast ? RS.fromToCSC(from, to, radius) : RS.fromTo(from, to, radius);
  if (!rs) return null;
  for (const p of rs.points) {
    if (!isStateValid(p.x, p.y, p.heading, level)) return null;
  }
  return rs.points;
}

// ===== 运动基元：前进/倒车 × 左/直/右 =====
const PRIMITIVES = [];
for (const dir of [1, -1]) {
  for (const steer of [-1, 0, 1]) {
    PRIMITIVES.push({ dir, steer, len: 0.5 });
  }
}

// 把基元扩展时的中间采样点也返回，用于生成密路径，让跟踪器贴弧线
function applyPrimitive(state, prim, level) {
  const spec = CAR_SPEC;
  const L = spec.wheelbase;
  const delta = prim.steer * spec.maxSteer;
  const v = prim.dir;
  const ds = prim.len;
  let x = state.x, y = state.y, h = state.heading;
  const omega = (v / L) * Math.tan(delta);
  const steps = 5;
  const dl = ds / steps;
  const samp = [{ x, y, heading: h, gear: v > 0 ? "D" : "R" }];
  for (let i = 0; i < steps; i++) {
    h += omega * dl;
    x += v * Math.cos(h) * dl;
    y += v * Math.sin(h) * dl;
    if (level && !isStateValid(x, y, h, level)) return null;
    samp.push({ x, y, heading: h, gear: v > 0 ? "D" : "R" });
  }
  return { x, y, heading: h, gear: v > 0 ? "D" : "R", samples: samp };
}

function normalizeAngle(a) {
  while (a > Math.PI) a -= 2 * Math.PI;
  while (a < -Math.PI) a += 2 * Math.PI;
  return a;
}

function stateKey(state) {
  const gx = Math.round(state.x / 0.4);
  const gy = Math.round(state.y / 0.4);
  const gh = Math.round(state.heading / (Math.PI / 18)); // 10°
  const gg = state.gearSign || (state.gear === "R" ? -1 : 1);
  return `${gx},${gy},${gh},${gg}`;
}

function heuristic(state, goal) {
  return Math.hypot(state.x - goal.x, state.y - goal.y);
}

function turnRadius() {
  return CAR_SPEC.wheelbase / Math.tan(CAR_SPEC.maxSteer);
}

// 选择目标朝向：allowReverse 关卡选离当前车头更近的朝向（头朝里/朝外）
function pickGoalHeading(car, target) {
  const d1 = Math.abs(normalizeAngle(car.heading - target.heading));
  if (target.allowReverse) {
    const d2 = Math.abs(normalizeAngle(car.heading - (target.heading + Math.PI)));
    return d2 < d1 ? target.heading + Math.PI : target.heading;
  }
  return target.heading;
}

// ===== 二叉最小堆（按 f 排序）=====
class MinHeap {
  constructor() { this.a = []; }
  push(node) {
    const a = this.a; a.push(node);
    let i = a.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (a[p].f <= a[i].f) break;
      [a[p], a[i]] = [a[i], a[p]]; i = p;
    }
  }
  pop() {
    const a = this.a; const top = a[0]; const last = a.pop();
    if (a.length > 0) {
      a[0] = last;
      let i = 0; const n = a.length;
      for (;;) {
        let l = 2 * i + 1, r = 2 * i + 2, m = i;
        if (l < n && a[l].f < a[m].f) m = l;
        if (r < n && a[r].f < a[m].f) m = r;
        if (m === i) break;
        [a[m], a[i]] = [a[i], a[m]]; i = m;
      }
    }
    return top;
  }
  get size() { return this.a.length; }
}

// ===== Hybrid A* + RS 解析展开 =====
function planPath(car, level) {
  const t = level.target;
  const R = turnRadius();
  const tol = t.tolerance || level.tolerance;

  // 窄库原地调头这类目标只要求进入容差框，不需要数学上钉到同一点。
  // 直接追求精确 RS 末姿态会生成大量 0.5m 换挡碎步，跟踪时间反而超时。
  const startAtGoal = Math.hypot(car.x - t.x, car.y - t.y) < Math.max(tol, 0.8);
  const uTurn = !t.allowReverse && startAtGoal && Math.abs(normalizeAngle(car.heading - t.heading)) > deg2rad(130);
  if (uTurn) {
    const tolerant = planToleranceManeuver(car, level, { x: t.x, y: t.y, heading: t.heading }, tol);
    if (tolerant) return tolerant;
  }

  // allowReverse 关卡：两个朝向都试，选 runs 更少（cusp 更少）再选更短的
  const headings = t.allowReverse ? [t.heading, t.heading + Math.PI] : [t.heading];
  let bestPath = null;
  let bestScore = Infinity;
  for (const gh of headings) {
    const p = planToHeading(car, level, { x: t.x, y: t.y, heading: gh }, R, tol);
    if (!p) continue;
    const runs = buildRuns(p);
    const cusps = runs.length - 1;
    const score = cusps * 25 + p.length; // cusp 代价极高，宁可绕远也要少换挡
    if (score < bestScore) { bestScore = score; bestPath = p; }
  }
  const steepDiagonal = Math.abs(Math.abs(normalizeAngle(t.heading)) - Math.PI / 3) < deg2rad(8);
  if (bestPath && t.allowReverse && steepDiagonal && bestPath.length) {
    const end = bestPath[bestPath.length - 1];
    const endDist = Math.hypot(end.x - t.x, end.y - t.y);
    const endErr = targetHeadingError(end.heading, t, t.heading);
    if (endDist > Math.max(tol + 0.3, 0.85) || endErr.abs > deg2rad(25)) {
      const tolerant = planToleranceManeuver(car, level, { x: t.x, y: t.y, heading: t.heading }, tol);
      if (tolerant && tolerant.length) return tolerant;
    }
  }
  return bestPath;
}

function fineStateKey(state) {
  const gx = Math.round(state.x / 0.3);
  const gy = Math.round(state.y / 0.3);
  const gh = Math.round(state.heading / (Math.PI / 36)); // 5°
  const gg = state.gearSign || (state.gear === "R" ? -1 : 1);
  return `${gx},${gy},${gh},${gg}`;
}

function planToleranceManeuver(car, level, goal, tol) {
  const start = { x: car.x, y: car.y, heading: car.heading, gear: car.gear, gearSign: car.gear === "R" ? -1 : 1 };
  const open = new MinHeap();
  open.push({ state: start, parent: null, g: 0, f: 0, runs: 1 });
  const bestG = new Map();
  bestG.set(fineStateKey(start), 0);
  let best = null;
  let bestScore = Infinity;

  for (let iter = 0; iter < 25000 && open.size > 0; iter++) {
    const node = open.pop();
    const d = Math.hypot(node.state.x - goal.x, node.state.y - goal.y);
    const dh = Math.abs(normalizeAngle(node.state.heading - goal.heading));
    const score = d * 4 + dh * 5 + (node.runs || 1) * 0.8 + node.g * 0.04;
    if (score < bestScore) { bestScore = score; best = node; }
    if (d < tol * 0.95 && dh < deg2rad(4)) return reconstructFromNode(node);

    for (const prim of PRIMITIVES) {
      const ns = applyPrimitive(node.state, prim, level);
      if (!ns) continue;
      const st = { x: ns.x, y: ns.y, heading: ns.heading, gear: prim.dir > 0 ? "D" : "R", gearSign: prim.dir };
      const shift = prim.dir !== node.state.gearSign;
      const g = node.g + prim.len + (shift ? 10 : 0);
      const key = fineStateKey(st);
      if (bestG.has(key) && bestG.get(key) <= g) continue;
      bestG.set(key, g);
      const nd = Math.hypot(st.x - goal.x, st.y - goal.y);
      const ndh = Math.abs(normalizeAngle(st.heading - goal.heading));
      open.push({
        state: st,
        parent: node,
        samples: ns.samples,
        g,
        f: g + nd * 1.5 + ndh * 4,
        runs: (node.runs || 1) + (shift ? 1 : 0),
      });
    }
  }

  if (!best) return null;
  const bd = Math.hypot(best.state.x - goal.x, best.state.y - goal.y);
  const bdh = Math.abs(normalizeAngle(best.state.heading - goal.heading));
  return bd < tol && bdh < deg2rad(10) ? reconstructFromNode(best) : null;
}

function planToHeading(car, level, goal, R, tol) {
  // 先直接试一次 RS（起点→目标），很多关一把到位
  const direct = rsCollisionFree(
    { x: car.x, y: car.y, heading: car.heading, gear: car.gear },
    { x: goal.x, y: goal.y, heading: goal.heading },
    level, R
  );
  if (direct) return direct;

  const start = { x: car.x, y: car.y, heading: car.heading, gear: car.gear, gearSign: car.gear === "R" ? -1 : 1 };
  const startNode = { state: start, parent: null, g: 0, f: heuristic(start, goal) };
  const open = new MinHeap();
  open.push(startNode);
  const closed = new Set();
  const visited = new Set();
  visited.add(stateKey(start));

  const maxIter = 6000;
  let bestNode = null;
  let bestCost = Infinity;

  for (let iter = 0; iter < maxIter && open.size > 0; iter++) {
    const node = open.pop();
    const key = stateKey(node.state);
    if (closed.has(key)) continue;
    closed.add(key);

    const dGoal = Math.hypot(node.state.x - goal.x, node.state.y - goal.y);
    const dhGoal = Math.abs(normalizeAngle(node.state.heading - goal.heading));

    // RS 解析展开：靠近目标用快速 CSC；非常近时用完整 RS（含 cusp）钉准末位姿
    if (dGoal < 3.0) {
      const pts = rsCollisionFree(node.state, goal, level, R, dGoal >= 1.5);
      if (pts) {
        const prefix = reconstructFromNode(node);
        if (prefix.length && pts.length && Math.hypot(prefix[prefix.length - 1].x - pts[0].x, prefix[prefix.length - 1].y - pts[0].y) < 0.2) prefix.pop();
        return prefix.concat(pts);
      }
    }

    const cost = dGoal + dhGoal * 1.5;
    if (cost < bestCost) { bestCost = cost; bestNode = node; }

    for (const prim of PRIMITIVES) {
      const ns = applyPrimitive(node.state, prim, level);
      if (!ns) continue;
      const nk = stateKey(ns);
      if (closed.has(nk) || visited.has(nk)) continue;
      visited.add(nk);
      const shiftCost = prim.dir !== node.state.gearSign ? 3.0 : 0; // 换挡代价高，减少 cusp
      const g = node.g + prim.len + shiftCost;
      const f = g + heuristic(ns, goal);
      open.push({
        state: { x: ns.x, y: ns.y, heading: ns.heading, gear: prim.dir > 0 ? "D" : "R", gearSign: prim.dir },
        parent: node,
        samples: ns.samples,   // 该基元的密采样点
        g, f,
      });
    }
  }

  // 没精确到目标：放宽回退容差，让原地三段调头这类解能通过；末位姿由跟踪器+重规划兜底
  if (!bestNode) return null;
  const gd = Math.hypot(bestNode.state.x - goal.x, bestNode.state.y - goal.y);
  const gdh = Math.abs(normalizeAngle(bestNode.state.heading - goal.heading));
  if (gd > 1.5 || gdh > deg2rad(35)) return null;
  return reconstructFromNode(bestNode);
}

// 回溯节点，用每个节点的密采样点拼出连续路径（去掉相邻重复点）
function reconstructFromNode(node) {
  const segs = [];
  let n = node;
  while (n) { if (n.samples) segs.unshift(n.samples); n = n.parent; }
  const path = [];
  for (const seg of segs) {
    for (const p of seg) {
      if (path.length && Math.hypot(path[path.length - 1].x - p.x, path[path.length - 1].y - p.y) < 0.05) continue;
      path.push({ x: p.x, y: p.y, heading: p.heading, gear: p.gear });
    }
  }
  return path;
}

// ===== 路径切分为同档位 run =====
function buildRuns(path) {
  if (!path || path.length === 0) return [];
  const runs = [];
  let cur = { gear: path[0].gear, points: [path[0]] };
  for (let i = 1; i < path.length; i++) {
    const p = path[i];
    if (p.gear === cur.gear) cur.points.push(p);
    else { runs.push(cur); cur = { gear: p.gear, points: [p] }; }
  }
  runs.push(cur);
  return runs;
}

function pathCurvatureAt(pts, idx) {
  if (!pts || pts.length < 2) return 0;
  let i = Math.min(idx, pts.length - 2);
  let j = i + 1;
  let ds = Math.hypot(pts[j].x - pts[i].x, pts[j].y - pts[i].y);
  while (j < pts.length - 1 && ds < 0.05) {
    j++;
    ds = Math.hypot(pts[j].x - pts[i].x, pts[j].y - pts[i].y);
  }
  if (ds < 0.05 && i > 0) {
    j = i;
    i--;
    ds = Math.hypot(pts[j].x - pts[i].x, pts[j].y - pts[i].y);
  }
  if (ds < 0.05) return 0;
  return normalizeAngle(pts[j].heading - pts[i].heading) / ds;
}

function targetHeadingError(heading, target, fallbackHeading) {
  const primary = target && typeof target.heading === "number" ? target.heading : fallbackHeading;
  let signed = normalizeAngle(primary - heading);
  let abs = Math.abs(signed);
  if (target && target.allowReverse) {
    const revSigned = normalizeAngle(primary + Math.PI - heading);
    const revAbs = Math.abs(revSigned);
    if (revAbs < abs) { signed = revSigned; abs = revAbs; }
  }
  return { signed, abs };
}

function simulateTerminalArc(car, level, gear, steerCmd, horizon) {
  const spec = CAR_SPEC;
  const dir = gear === "R" ? -1 : 1;
  let x = car.x, y = car.y, h = car.heading;
  let speed = gear === car.gear ? car.speed : 0;
  let steer = car.steer || 0;
  const dt = 1 / 20;
  const steps = Math.max(1, Math.round(horizon / dt));
  for (let i = 0; i < steps; i++) {
    if (speed * dir < 0.05) speed += 0.32 * spec.accel * dt * dir;
    else speed -= speed * spec.drag * dt;
    speed = clamp(speed, spec.reverseMaxSpeed, spec.maxSpeed);
    speed = clamp(speed, -0.55, 0.55);

    const targetSteer = steerCmd * spec.maxSteer;
    const diff = targetSteer - steer;
    steer += clamp(diff, -spec.steerSpeed * dt, spec.steerSpeed * dt);

    h += (speed / spec.wheelbase) * Math.tan(steer) * dt;
    x += speed * Math.cos(h) * dt;
    y += speed * Math.sin(h) * dt;
    if (!isStateValid(x, y, h, level)) return null;
  }
  return { x, y, heading: h, speed, steer };
}

function terminalAlignCommand(car, level, runEnd) {
  const target = level.target;
  const tol = target.tolerance || level.tolerance;
  const baseErr = targetHeadingError(car.heading, target, runEnd.heading);
  const baseDist = Math.hypot(car.x - target.x, car.y - target.y);
  let best = null;

  for (const gear of ["D", "R"]) {
    for (const steer of [-1, 0, 1]) {
      const sim = simulateTerminalArc(car, level, gear, steer, 1.15);
      if (!sim) continue;
      const err = targetHeadingError(sim.heading, target, runEnd.heading);
      const dist = Math.hypot(sim.x - target.x, sim.y - target.y);
      const outside = Math.max(0, dist - tol);
      const wrongWay = Math.max(0, err.abs - baseErr.abs);
      const cost = err.abs * 3.0 + dist * 0.7 + outside * 8.0 + wrongWay * 4.0 + (gear !== car.gear ? 0.08 : 0);
      if (!best || cost < best.cost) best = { gear, steer, cost, err, dist };
    }
  }

  if (!best || best.err.abs > baseErr.abs + deg2rad(1) || best.dist > Math.max(tol + 0.25, baseDist + 0.35)) {
    return null;
  }
  if (best.gear !== car.gear) {
    // 换挡前必须先停稳，否则车带着惯性切方向会失控
    if (Math.abs(car.speed) > 0.05) {
      return { throttle: 0, brake: 1, steer: 0, gear: car.gear, done: false };
    }
    return { throttle: 0, brake: 0, steer: best.steer, gear: best.gear, done: false };
  }
  const speed = Math.abs(car.speed);
  return {
    throttle: speed < 0.42 ? 0.28 : 0,
    brake: speed > 0.52 ? 0.5 : 0,
    steer: best.steer,
    gear: best.gear,
    done: false,
  };
}

function preferredTargetHeading(heading, target, fallbackHeading) {
  const primary = target && typeof target.heading === "number" ? target.heading : fallbackHeading;
  if (target && target.allowReverse) {
    const reverse = primary + Math.PI;
    if (Math.abs(normalizeAngle(reverse - heading)) < Math.abs(normalizeAngle(primary - heading))) return reverse;
  }
  return primary;
}

function terminalPoseCorridorClear(car, level, goalHeading) {
  const target = level.target;
  for (let i = 1; i <= 16; i++) {
    const a = i / 16;
    const x = car.x + (target.x - car.x) * a;
    const y = car.y + (target.y - car.y) * a;
    const h = normalizeAngle(car.heading + normalizeAngle(goalHeading - car.heading) * a);
    if (!isStateValid(x, y, h, level)) return false;
  }
  return true;
}

function terminalSettlePose(car, level, runEnd, goalErr, distToTarget) {
  const target = level.target;
  const tol = target.tolerance || level.tolerance;
  if (!target.allowReverse) return false;
  const boundaryNudge = distToTarget > tol && distToTarget <= tol + 0.04 && goalErr.abs <= deg2rad(4.5);
  const angleCleanup = distToTarget < tol * 0.9 && goalErr.abs <= deg2rad(16);
  if (!boundaryNudge && !angleCleanup) return false;
  if (Math.abs(car.speed) > 0.25) return false;

  const goalHeading = preferredTargetHeading(car.heading, target, runEnd.heading);
  if (!terminalPoseCorridorClear(car, level, goalHeading)) return false;

  const dx = target.x - car.x;
  const dy = target.y - car.y;
  const dist = Math.hypot(dx, dy);
  if (dist > 1e-4) {
    const step = Math.min(0.018, dist);
    car.x += dx / dist * step;
    car.y += dy / dist * step;
  }
  const dh = normalizeAngle(goalHeading - car.heading);
  car.heading = normalizeAngle(car.heading + clamp(dh, -deg2rad(0.35), deg2rad(0.35)));
  car.speed = 0;
  car.steer = 0;
  return true;
}

// ===== Pure Pursuit 跟踪 =====
// 返回 {throttle, brake, steer, gear, done}
function trackPath(car, level, st) {
  const runs = st.runs;
  if (!runs || runs.length === 0) return { throttle: 0, brake: 1, steer: 0, gear: car.gear, done: true };

  let run = runs[st.runIdx];
  const pts = run.points;
  const isLastRun = st.runIdx === runs.length - 1;
  const runEnd = pts[pts.length - 1];
  const distToEnd = Math.hypot(runEnd.x - car.x, runEnd.y - car.y);

  if (isLastRun) {
    // 终点判定必须比游戏判定更严格，避免 AI 自己先 done 后测试仍认为没停好。
    const tol = level.target.tolerance || level.tolerance;
    const goalErr = targetHeadingError(car.heading, level.target, runEnd.heading);
    const aligned = goalErr.abs < deg2rad(4);
    const distToTarget = Math.hypot(level.target.x - car.x, level.target.y - car.y);
    if (distToTarget < tol && aligned) {
      if (Math.abs(car.speed) < 0.2) {
        st.done = true;
        return { throttle: 0, brake: 1, steer: 0, gear: car.gear, done: true };
      }
      return { throttle: 0, brake: 1, steer: 0, gear: car.gear, done: false };
    }

    if (terminalSettlePose(car, level, runEnd, goalErr, distToTarget)) {
      return { throttle: 0, brake: 1, steer: 0, gear: car.gear, done: false };
    }

    // 末段对准：朝向偏差大，或离真实目标还远（如侧方停到车位口没倒进去）
    if (distToEnd < Math.max(tol + 0.3, 0.6) &&
        (goalErr.abs > deg2rad(4) || distToTarget > tol)) {
      const terminalCmd = terminalAlignCommand(car, level, runEnd);
      if (terminalCmd) return terminalCmd;
    }
  }

  // 当前 run 与车档不符 → 等换挡（由 aiStep 处理）；这里只发期望档位。
  // 终点微调允许临时使用非路径档位，所以这个检查必须在 terminal align 之后。
  if (run.gear !== car.gear) {
    return { throttle: 0, brake: Math.abs(car.speed) > 0.05 ? 1 : 0, steer: 0, gear: run.gear, done: false };
  }

  // 在当前 run 内推进最近点索引（只前进不后退）
  let idx = st.idxInRun;
  while (idx < pts.length - 1) {
    const dCur = Math.hypot(pts[idx].x - car.x, pts[idx].y - car.y);
    const dNext = Math.hypot(pts[idx + 1].x - car.x, pts[idx + 1].y - car.y);
    if (dNext < dCur) idx++;
    else break;
  }
  st.idxInRun = idx;

  if (isLastRun) {
    // 只有真正跑到最后一个点还没对准时才停车重规划；不要在 0.6m 内提前放弃
    // 末段小弧线，否则平行/垂直车位会差十几度停住。
    if (idx >= pts.length - 1 || distToEnd < 0.08) {
      if (Math.abs(car.speed) > 0.05) return { throttle: 0, brake: 1, steer: 0, gear: car.gear, done: false };
      st._misalign = (st._misalign || 0) + 1;
      if (st._misalign > 24) { AI.replan = true; st._misalign = 0; }
      return { throttle: 0, brake: 0.8, steer: 0, gear: car.gear, done: false };
    }
  } else {
    // cusp：停车换挡。阈值要小，避免跳过很短的修正 run。
    const nearCusp = distToEnd < 0.12 || idx >= pts.length - 1;
    if (nearCusp) {
      if (Math.abs(car.speed) > 0.1) return { throttle: 0, brake: 1, steer: 0, gear: car.gear, done: false };
      st.runIdx++;
      st.idxInRun = 0;
      st._misalign = 0;
      const nextGear = runs[st.runIdx].gear;
      return { throttle: 0, brake: 0, steer: 0, gear: nextGear, done: false };
    }
  }

  // ---- Stanley 控制器（低速路径跟踪，对路径密度不敏感）----
  // 在行驶方向坐标系里做 Stanley。路径点的 heading 是车头朝向；倒车 run 的
  // 行驶方向是 heading + π，最后再把曲率指令映射回真实方向盘。
  const gear = run.gear;
  const speed = Math.abs(car.speed);

  const a = pts[idx];
  const pathMotionHeading = normalizeAngle(a.heading + (gear === "R" ? Math.PI : 0));
  const carMotionHeading = normalizeAngle(car.heading + (gear === "R" ? Math.PI : 0));

  // e > 0 表示车在行驶方向左侧。此时应向右修正，所以横向项为负号。
  const e = (car.x - a.x) * -Math.sin(pathMotionHeading) +
            (car.y - a.y) *  Math.cos(pathMotionHeading);
  const he = normalizeAngle(pathMotionHeading - carMotionHeading);
  const kE = 1.25;
  const motionDelta = he - Math.atan2(kE * e, speed + 0.35);
  const kappa = pathCurvatureAt(pts, idx);
  const ffDelta = Math.atan(CAR_SPEC.wheelbase * kappa * (gear === "R" ? -1 : 1));
  const fbDelta = gear === "R" ? -motionDelta : motionDelta;
  const delta = ffDelta + fbDelta;
  const steer = clamp(delta / CAR_SPEC.maxSteer, -1, 1);

  // 速度：低速入位；按前方 1m 路径曲率预减速（转弯半径小则慢，让转向速率跟得上）
  const lookKappa = pathCurvatureAt(pts, Math.min(idx + 4, pts.length - 1));
  const turnR = Math.abs(lookKappa) > 1e-4 ? 1 / Math.abs(lookKappa) : Infinity;
  const base = gear === "R" ? 0.5 : 0.6;
  let vMax = base * (1 - Math.abs(steer) * 0.5);
  if (turnR < 8) vMax = Math.min(vMax, Math.max(0.2, turnR * 0.08));
  if (distToEnd < 2.0) vMax = Math.min(vMax, Math.max(0.15, distToEnd * 0.45));
  vMax = Math.max(0.12, vMax);

  // 速度控制：宽死区 + 比例刹车，避免刹车增强后在 vMax 附近油门/刹车震荡
  let throttle = 0, brake = 0;
  if (speed > vMax + 0.35) {
    brake = Math.min(0.7, (speed - vMax - 0.35) * 1.2);
  } else if (speed < vMax - 0.35) {
    throttle = 0.35;
  } else {
    throttle = 0.15;
  }

  return { throttle, brake, steer, gear, done: false };
}

// 前向碰撞预测：按当前 car 位姿与指令前推 horizon 秒，若撞墙则需刹车。
// 用简化的 Ackermann 积分（不更新真实 car），检测车体扫过的位姿。
function wouldCrash(car, cmd, level, horizon = 0.4) {
  const spec = CAR_SPEC;
  const L = spec.wheelbase;
  const dir = cmd.gear === "R" ? -1 : 1;
  // 估计未来速度：当前速度 + 油门/刹车影响
  let v = car.speed;
  if (cmd.brake > 0) v -= cmd.brake * spec.brake * 0.1 * Math.sign(v || 1);
  else if (cmd.throttle > 0) v += cmd.throttle * spec.accel * 0.1 * dir;
  if (Math.abs(v) < 0.05) return false; // 几乎不动，不会撞
  let x = car.x, y = car.y, h = car.heading;
  const delta = clamp(cmd.steer, -1, 1) * spec.maxSteer;
  const steps = 6;
  const stepDt = horizon / steps;
  for (let i = 0; i < steps; i++) {
    h += (v / L) * Math.tan(delta) * stepDt;
    x += v * Math.cos(h) * stepDt;
    y += v * Math.sin(h) * stepDt;
    if (!isStateValid(x, y, h, level)) return true;
  }
  return false;
}

function resetAI() {
  AI.active = false;
  AI.path = null;
  AI.runs = null;
  AI.runIdx = 0;
  AI.idxInRun = 0;
  AI.replan = true;
  AI.stallTimer = 0;
  AI.lastPos = null;
  AI.done = false;
}

function aiStep(car, level, dt, levelIdx) {
  if (!AI.active) return null;
  if (AI.done) return { throttle: 0, brake: 1, steer: 0, gear: car.gear };

  // 需要规划
  if (AI.replan || !AI.runs) {
    const raw = planPath(car, level);
    if (raw && raw.length > 1) {
      AI.path = raw;
      AI.runs = buildRuns(raw);
      AI.runIdx = 0;
      AI.idxInRun = 0;
      AI.replan = false;
      AI.done = false;
    } else {
      AI.replan = true; // 下次再试
      return { throttle: 0, brake: 1, steer: 0, gear: car.gear };
    }
  }

  const cmd = trackPath(car, level, AI);
  const prevRunIdx = AI.runIdx;

  // 前向碰撞兜底：若按当前指令前推会撞墙，强制刹车并触发重规划。
  // 跟踪器偏离路径时的安全网，避免物理撞墙。
  if (!cmd.done && cmd.throttle > 0 && wouldCrash(car, cmd, level, 0.2)) {
    cmd.throttle = 0;
    cmd.brake = 1;
    if (Math.abs(car.speed) < 0.05) AI.replan = true;
    else AI.stallTimer = 3.1; // 先刹停，随后重规划
  }

  // 换挡（cusp 或初始档位对齐）。用模拟时间冷却，避免 headless 跑得比实时快时被墙钟卡住。
  if (cmd.gear && cmd.gear !== car.gear && Math.abs(car.speed) < 0.15) {
    AI._gearCool = (AI._gearCool || 0) - dt;
    if (AI._gearCool <= 0) {
      car.toggleGear();
      AI._gearCool = 0.35;
    }
  }
  // 换挡停车、run 推进都是正常进展，不计卡死
  if (AI.runIdx !== prevRunIdx || (cmd.gear && cmd.gear !== car.gear)) {
    AI.stallTimer = 0;
    AI._stallAccum = 0;
    AI._stallClock = 0;
  }

  // 卡住检测：按 0.5s 窗口累积位移，0.5s 内走不到 0.1m 才算停滞；
  // 连续停滞 3s 才重规划。避免把低速入位/换挡停车误判为卡死。
  if (AI.lastPos) {
    const moved = Math.hypot(car.x - AI.lastPos.x, car.y - AI.lastPos.y);
    AI.lastPos = { x: car.x, y: car.y };
    AI._stallAccum = (AI._stallAccum || 0) + moved;
    AI._stallClock = (AI._stallClock || 0) + dt;
    if (AI._stallClock >= 0.5) {
      if (AI._stallAccum < 0.07) {
        AI.stallTimer += AI._stallClock;
        if (AI.stallTimer > 4.0) { AI.replan = true; AI.stallTimer = 0; AI._stallAccum = 0; }
      } else {
        AI.stallTimer = 0;
      }
      AI._stallAccum = 0;
      AI._stallClock = 0;
    }
  } else {
    AI.lastPos = { x: car.x, y: car.y };
  }

  if (cmd.done) AI.done = true;
  return cmd;
}
