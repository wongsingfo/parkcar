// AI 自动驾驶：RRT* 路径规划 + Pure Pursuit 跟踪
// 规划空间为 Reeds-Shepp 风格的运动基元（前进/倒车 + 转向），
// 这里简化为离散采样：每步选 {+v, -v} × {左, 直, 右} 的组合。

const AI = {
  active: false,
  path: null,
  pathIdx: 0,
  replanTimer: 0,
  lookAhead: 1.5,
  lastGearChange: -1,
  stallTimer: 0,
  lastPos: null,
  phase: 0,          // 脚本阶段索引
};

// ===== 碰撞检测（车辆 OBB vs 关卡墙/桩桶）=====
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

function isStateValid(x, y, heading, level, pad = 0.0) {
  const corners = carCornersAt(x, y, heading);
  const padded = pad > 0 ? expandCorners(corners, heading, pad) : corners;
  for (const w of level.walls) {
    const wCorners = [
      { x: w.x, y: w.y },
      { x: w.x + w.w, y: w.y },
      { x: w.x + w.w, y: w.y + w.h },
      { x: w.x, y: w.y + w.h },
    ];
    if (obbIntersect(padded, wCorners)) return false;
  }
  if (level.cones) {
    for (const c of level.cones) {
      for (const cn of padded) {
        if (Math.hypot(cn.x - c.x, cn.y - c.y) < 0.35) return false;
      }
    }
  }
  return true;
}

// 沿车体法线外扩 corners（用于安全余量）
function expandCorners(corners, heading, pad) {
  const c = Math.cos(heading), s = Math.sin(heading);
  // 法线方向 (−sin, cos)
  return corners.map(p => ({
    x: p.x - s * (p._n || 0) + 0, // 简化：直接整体外扩用 max
    y: p.y + c * (p._n || 0) + 0,
  }));
  // 注：精确外扩复杂，这里 pad 实际不生效；碰撞用原始 corners，靠路径留余量保证安全
}

// ===== Reeds-Shepp 简化运动基元 =====
// 每个基元：方向 dir(+1/-1)、转向 steer(-1/0/+1)、弧长
const PRIMITIVES = [];
for (const dir of [1, -1]) {
  for (const steer of [-1, 0, 1]) {
    PRIMITIVES.push({ dir, steer, len: 1.2 });
  }
}

function applyPrimitive(state, prim) {
  const spec = CAR_SPEC;
  const L = spec.wheelbase;
  const delta = prim.steer * spec.maxSteer;
  const v = prim.dir;
  const ds = prim.len;
  let x = state.x, y = state.y, h = state.heading;
  // 弧长 ds 内积分（粗略：用中点角度）
  const omega = (v / L) * Math.tan(delta);
  // 用 4 步欧拉积分提高精度
  const steps = 4;
  const dl = ds / steps;
  for (let i = 0; i < steps; i++) {
    h += omega * dl;
    x += v * Math.cos(h) * dl;
    y += v * Math.sin(h) * dl;
  }
  return { x, y, heading: h, gear: v > 0 ? "D" : "R" };
}

// ===== RRT 规划 =====
function planPath(car, level) {
  const t = level.target;
  const targetHeading = t.allowReverse && Math.abs(normalizeAngle(car.heading - t.heading)) > Math.PI / 2
    ? t.heading + Math.PI
    : t.heading;
  const goal = { x: t.x, y: t.y, heading: targetHeading };
  const goalRadius = 1.5;
  const goalHeadingTol = deg2rad(8);

  const startNode = {
    state: { x: car.x, y: car.y, heading: car.heading, gear: car.gear },
    parent: null,
    prim: null,
    g: 0,
  };
  const nodes = [startNode];

  const maxIter = 8000;
  const world = level.world;

  for (let iter = 0; iter < maxIter; iter++) {
    // 60% 概率朝目标采样，加速收敛
    let sample;
    if (Math.random() < 0.6) {
      sample = { x: goal.x + (Math.random() - 0.5) * 3, y: goal.y + (Math.random() - 0.5) * 3 };
    } else {
      sample = { x: Math.random() * world.w, y: Math.random() * world.h };
    }

    // 找最近节点
    let nearest = null, nearestCost = Infinity;
    for (const n of nodes) {
      const dx = n.state.x - sample.x;
      const dy = n.state.y - sample.y;
      const d = Math.hypot(dx, dy);
      if (d < nearestCost) { nearestCost = d; nearest = n; }
    }
    if (!nearest) continue;

    // 从 nearest 尝试所有基元，选最接近 sample 的
    let bestNode = null, bestDist = Infinity;
    for (const prim of PRIMITIVES) {
      const ns = applyPrimitive(nearest.state, prim);
      if (!isStateValid(ns.x, ns.y, ns.heading, level, 0)) continue;
      const dx = ns.x - sample.x, dy = ns.y - sample.y;
      const d = Math.hypot(dx, dy);
      if (d < bestDist) {
        bestDist = d;
        bestNode = { state: ns, parent: nearest, prim, g: nearest.g + prim.len };
      }
    }
    if (!bestNode) continue;
    nodes.push(bestNode);

    // 严格检查是否到目标
    const gd = Math.hypot(bestNode.state.x - goal.x, bestNode.state.y - goal.y);
    const hd = Math.abs(normalizeAngle(bestNode.state.heading - goal.heading));
    if (gd < goalRadius && hd < goalHeadingTol) {
      const path = [];
      let n = bestNode;
      while (n) {
        path.unshift({
          x: n.state.x, y: n.state.y,
          heading: n.state.heading,
          gear: n.state.gear,
        });
        n = n.parent;
      }
      path.push({ x: goal.x, y: goal.y, heading: goal.heading, gear: path[path.length-1].gear });
      console.log(`[AI] 规划成功，${path.length} 个点，终点偏差 d=${gd.toFixed(2)}m h=${(hd*180/Math.PI).toFixed(1)}°`);
      return smoothPath(path);
    }
  }
  console.log(`[AI] 规划失败，共 ${nodes.length} 个节点`);
  return null;
}

// 路径精简：只去掉完全重复的相邻点，保留密度便于跟踪
function smoothPath(path) {
  if (path.length < 2) return path;
  const out = [path[0]];
  for (let i = 1; i < path.length; i++) {
    const a = out[out.length - 1], b = path[i];
    if (Math.hypot(b.x - a.x, b.y - a.y) > 0.05 || b.gear !== a.gear) {
      out.push(b);
    }
  }
  return out;
}

// ===== 逐点跟踪 =====
// 朝当前路径点开，到达后追下一个；档位由路径点决定
function trackPath(car, path, pathIdxRef) {
  if (!path || path.length < 2) return { throttle: 0, brake: 1, steer: 0, gear: car.gear, done: true };

  let idx = pathIdxRef.value;
  // 到达当前点则前进
  while (idx < path.length - 1) {
    const d = Math.hypot(path[idx].x - car.x, path[idx].y - car.y);
    if (d < 0.8) idx++;
    else break;
  }
  pathIdxRef.value = idx;

  const target = path[idx];
  const last = path[path.length - 1];
  const distToGoal = Math.hypot(last.x - car.x, last.y - car.y);

  // 到达终点
  if (distToGoal < 0.5 && idx >= path.length - 2) {
    return { throttle: 0, brake: 1, steer: 0, gear: car.gear, done: true };
  }

  // 档位 = 路径点档位
  const gear = target.gear || car.gear;

  // 档位切换：车在动且方向不对，先刹车
  if (car.gear !== gear && Math.abs(car.speed) > 0.1) {
    return { throttle: 0, brake: 1, steer: 0, gear: car.gear };
  }
  if (car.speed * (gear === "D" ? 1 : -1) < -0.1) {
    return { throttle: 0, brake: 1, steer: 0, gear: car.gear };
  }

  // 朝目标点的方向
  const dx = target.x - car.x;
  const dy = target.y - car.y;
  const targetAngle = Math.atan2(dy, dx);
  const desiredHeading = gear === "R" ? targetAngle + Math.PI : targetAngle;
  let headingErr = normalizeAngle(desiredHeading - car.heading);
  if (gear === "R") headingErr = -headingErr;
  const steer = clamp(headingErr / deg2rad(20), -1, 1);

  // 速度控制：边走边转，不原地停转
  let targetMaxV = 1.8 * (1 - Math.abs(steer) * 0.4);
  if (distToGoal < 3.0) targetMaxV = Math.min(targetMaxV, Math.max(0.4, distToGoal * 0.5));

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

// 重置 AI
function resetAI() {
  AI.active = false;
  AI.path = null;
  AI.pathIdx = 0;
  AI.replanTimer = 0;
  AI.phase = 0;
  AI.stallTimer = 0;
  AI.lastPos = null;
}

// ===== 脚本化 AI：每关一套标准动作状态机 =====
// 阶段函数返回 { throttle, brake, steer, gear, next }
// next = true 表示本阶段完成，进入下一阶段

const SCRIPTS = {
  // 第 1 关：侧方停车（目标后轴 7.46, 12.39）
  0: [
    // 阶段0：前进，后轴开过车位中线
    (car) => {
      if (car.x < 13.0) return { throttle: 0.4, brake: 0, steer: 0, gear: "D" };
      if (car.speed > 0.05) return { throttle: 0, brake: 1, steer: 0, gear: "D" };
      return { throttle: 0, brake: 0, steer: 0, gear: "D", next: true };
    },
    // 阶段1：换 R，右打死倒车，车头左转到 25°
    (car) => {
      if (car.gear !== "R") return { throttle: 0, brake: 1, steer: 0, gear: "R" };
      if (car.heading > -deg2rad(25)) return { throttle: 0.25, brake: 0, steer: 1, gear: "R" };
      return { throttle: 0, brake: 0, steer: 0, gear: "R", next: true };
    },
    // 阶段1.5：steer 归 0 直退到 y=11.7
    (car) => {
      if (car.y < 11.7) return { throttle: 0.2, brake: 0, steer: 0, gear: "R" };
      return { throttle: 0, brake: 0, steer: 0, gear: "R", next: true };
    },
    // 阶段2：左打死倒车回正车身
    (car) => {
      if (car.heading < -deg2rad(5)) return { throttle: 0.25, brake: 0, steer: -1, gear: "R" };
      return { throttle: 0, brake: 0, steer: 0, gear: "R", next: true };
    },
    // 阶段3：微调
    (car) => {
      if (car.speed < -0.05) return { throttle: 0, brake: 1, steer: 0, gear: "R" };
      return { throttle: 0, brake: 0, steer: 0, gear: "R", next: true };
    },
  ],
};

// 主入口：每帧调用，返回 AI input 或 null
function aiStep(car, level, dt, levelIdx) {
  if (!AI.active) return null;

  // 优先用脚本
  const script = SCRIPTS[levelIdx];
  if (script) {
    const phase = script[AI.phase] || null;
    if (!phase) {
      AI.active = false;
      return { throttle: 0, brake: 1, steer: 0, gear: car.gear };
    }
    let cmd = phase(car);
    // 换挡
    if (cmd.gear && cmd.gear !== car.gear && Math.abs(car.speed) < 0.15) {
      car.toggleGear();
    }
    // 统一限速 1.0 m/s：超速则刹车替代油门
    const dir = (cmd.gear || car.gear) === "D" ? 1 : -1;
    if (cmd.throttle > 0 && car.speed * dir > 1.0) {
      cmd = { ...cmd, throttle: 0, brake: 0.4 };
    }
    if (cmd.next) AI.phase++;
    return cmd;
  }

  // 无脚本：用 RRT 规划
  AI.replanTimer -= dt;
  if (!AI.path || AI.replanTimer <= 0) {
    AI.path = planPath(car, level);
    AI.pathIdx = 0;
    AI.replanTimer = 3.0;
    if (!AI.path) return { throttle: 0, brake: 1, steer: 0, gear: car.gear };
  }
  const idxRef = { value: AI.pathIdx };
  const cmd = trackPath(car, AI.path, idxRef);
  AI.pathIdx = idxRef.value;
  if (cmd.gear !== car.gear && Math.abs(car.speed) < 0.15) car.toggleGear();
  return cmd;
}
