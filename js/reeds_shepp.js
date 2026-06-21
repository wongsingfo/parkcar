// Reeds-Shepp 曲线库
// 标准 6 种转向模式 (LSL/LSR/RSL/RSR/LRL/RLR)，每段长度 t,u,v 带符号：
//   正 = 前进，负 = 倒车（符号即编码方向，无需枚举 12/48 种对称变体）。
// 用 Nelder-Mead 在归一化 (R=1) 空间求解 (t,u,v)，再用**弧精确积分验证终点**：
// 只有积分终点与目标误差极小才采纳——这样不依赖我记不准的对称性公式，
// 数值求解器收敛到真解就接受，否则丢弃，保证返回的路径数学上正确。
//
// 调用方按 radius 缩放。steer 约定：+1 左转（heading 增），-1 右转，0 直行，
// 与 car.js 的 Ackermann (δ>0 左转) 一致。

const RS = {
  // 归一化用的最小转弯半径由调用方传入；这里所有内部积分按 R=1。
  TWO_PI: Math.PI * 2,

  wrap(a) {
    while (a > Math.PI) a -= this.TWO_PI;
    while (a < -Math.PI) a += this.TWO_PI;
    return a;
  },

  // 单段弧精确积分。dist 带符号；steer ∈ {-1,0,1}；radius 为转弯半径（归一化求解传 1）
  step(x, y, h, steer, dist, radius = 1) {
    if (Math.abs(dist) < 1e-12) return [x, y, h];
    if (steer === 0) {
      return [x + dist * Math.cos(h), y + dist * Math.sin(h), h];
    }
    const R = radius;
    // 左转(steer=+1)圆心在车体左侧：heading+90° 方向，即 (-sin h, +cos h)*steer
    const cx = x - Math.sin(h) * steer * R;
    const cy = y + Math.cos(h) * steer * R;
    const dtheta = (steer * dist) / R; // 弧长 dist，角度变化 = steer*dist/R
    const hn = h + dtheta;
    return [cx + Math.sin(hn) * steer * R, cy - Math.cos(hn) * steer * R, hn];
  },

  // 按 pattern 走 t,u,v，返回终点 {x,y,heading}
  integrate(pattern, t, u, v) {
    let [x, y, h] = [0, 0, 0];
    [x, y, h] = this.step(x, y, h, pattern[0], t);
    [x, y, h] = this.step(x, y, h, pattern[1], u);
    [x, y, h] = this.step(x, y, h, pattern[2], v);
    return { x, y, heading: h };
  },

  err2(pattern, t, u, v, g) {
    const e = this.integrate(pattern, t, u, v);
    const dx = e.x - g.x, dy = e.y - g.y;
    const dh = this.wrap(e.heading - g.h);
    return dx * dx + dy * dy + dh * dh;
  },

  // Nelder-Mead 3D 极小化 err2，从多个初始点出发
  nm(pattern, g, x0, maxIter = 120) {
    const n = 3;
    const f = (x) => this.err2(pattern, x[0], x[1], x[2], g);
    const alpha = 1, gamma = 2, rho = 0.5, sigma = 0.5;
    let pts = [{ x: x0.slice(), v: f(x0) }];
    for (let i = 0; i < n; i++) {
      const x = x0.slice();
      x[i] += (x[i] !== 0 ? Math.abs(x[i]) * 0.5 : 0.6);
      pts.push({ x, v: f(x) });
    }
    let bestV = Infinity, bestX = x0.slice();
    for (let it = 0; it < maxIter; it++) {
      pts.sort((a, b) => a.v - b.v);
      if (pts[0].v < bestV) { bestV = pts[0].v; bestX = pts[0].x.slice(); }
      if (bestV < 1e-10) break;
      let spread = 0;
      for (let i = 1; i < pts.length; i++) spread = Math.max(spread, pts[i].v - pts[0].v);
      if (spread < 1e-14) break;
      const c = [0, 0, 0];
      for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) c[j] += pts[i].x[j];
      for (let j = 0; j < n; j++) c[j] /= n;
      const worst = pts[n];
      const refl = [c[0] + alpha * (c[0] - worst.x[0]), c[1] + alpha * (c[1] - worst.x[1]), c[2] + alpha * (c[2] - worst.x[2])];
      const vr = f(refl);
      if (vr >= pts[0].v && vr < pts[n - 1].v) {
        pts[n] = { x: refl, v: vr };
      } else if (vr < pts[0].v) {
        const exp = [c[0] + gamma * (c[0] - worst.x[0]), c[1] + gamma * (c[1] - worst.x[1]), c[2] + gamma * (c[2] - worst.x[2])];
        const ve = f(exp);
        pts[n] = ve < vr ? { x: exp, v: ve } : { x: refl, v: vr };
      } else {
        const con = [c[0] + rho * (worst.x[0] - c[0]), c[1] + rho * (worst.x[1] - c[1]), c[2] + rho * (worst.x[2] - c[2])];
        const vc = f(con);
        if (vc < worst.v) {
          pts[n] = { x: con, v: vc };
        } else {
          for (let i = 1; i < pts.length; i++) {
            for (let j = 0; j < n; j++) pts[i].x[j] = pts[0].x[j] + sigma * (pts[i].x[j] - pts[0].x[j]);
            pts[i].v = f(pts[i].x);
          }
        }
      }
    }
    return { x: bestX, v: bestV };
  },

  // 对一个 pattern 多起点 NM 求解。解析展开会频繁调用，要快；次优可接受。
  solvePattern(pattern, g) {
    const dist = Math.hypot(g.x, g.y);
    const signs = [
      [1, 1, 1], [-1, -1, -1], [1, 1, -1], [-1, -1, 1],
      [1, -1, 1], [-1, 1, -1], [1, -1, -1], [-1, 1, 1],
    ];
    const mags = [0.5, 1.5, Math.max(2.5, dist + 0.8)];
    const inits = [];
    for (const m of mags) for (const sg of signs) inits.push([sg[0] * m, sg[1] * m, sg[2] * m]);
    const cf = this.closedForm(pattern, g);
    if (cf) inits.push(cf);

    let best = null;
    for (const init of inits) {
      const r = this.nm(pattern, g, init, 80);
      if (!best || r.v < best.v) best = { t: r.x[0], u: r.x[1], v: r.x[2], err2: r.v };
      if (best.err2 < 1e-9) break;
    }
    if (!best || best.err2 >= 1e-4) return null;
    const vals = [best.t, best.u, best.v];
    for (let i = 0; i < 3; i++) {
      if (pattern[i] !== 0 && Math.abs(vals[i]) > Math.PI + 0.2) return null;
    }
    return best;
  },

  // CSC 模式的闭式解（R=1），返回 [t,u,v] 作为初值（不保证完全精确，NM 会精修+验证）
  // LSL/LSR 直接公式；RSL/RSR 用 x 轴反射（y→-y, φ→-φ, L↔R）得到
  closedForm(pattern, g) {
    const mod2pi = (x) => { let v = x % this.TWO_PI; if (v < 0) v += this.TWO_PI; return v; };
    const polar = (x, y) => [Math.hypot(x, y), Math.atan2(y, x)];
    const x = g.x, y = g.y, phi = g.h;
    let t, u, v;
    if (pattern[0] === 1 && pattern[2] === 1) { // LSL 或 RSR
      const sx = pattern[0] === 1 ? x : x, sy = pattern[0] === 1 ? y : -y, sp = pattern[0] === 1 ? phi : -phi;
      [u, t] = polar(sx - Math.sin(sp), sy - 1 + Math.cos(sp));
      v = mod2pi(sp - t);
      if (pattern[0] === -1) { /* RSR: 反射回，steer 已是 R，参数同形 */ }
      return [t, u, v];
    }
    if (pattern[0] === 1 && pattern[2] === -1) { // LSR
      const [u1, t1] = polar(x + Math.sin(phi), y - 1 - Math.cos(phi));
      const u2 = 2 + u1 * u1;
      u = Math.sqrt(u2);
      t = mod2pi(t1 + Math.atan2(u1, 2));
      v = mod2pi(t - phi);
      return [t, u, v];
    }
    if (pattern[0] === -1 && pattern[2] === 1) { // RSL = 反射 LSR
      const [u1, t1] = polar(x - Math.sin(phi), y - 1 + Math.cos(phi)); // 用反射目标? 近似
      // 直接用 RSL 闭式：与 LSR 对称，y→-y,φ→-φ 后套 LSR 再反射
      const ny = -y, nphi = -phi;
      const [u1b, t1b] = polar(x + Math.sin(nphi), ny - 1 - Math.cos(nphi));
      const u2 = 2 + u1b * u1b;
      u = Math.sqrt(u2);
      t = mod2pi(t1b + Math.atan2(u1b, 2));
      v = mod2pi(t - nphi);
      return [t, u, v];
    }
    return null; // CCC 模式无闭式，交由 NM
  },

  // 6 种转向模式
  PATTERNS: [
    [1, 0, 1],   // LSL
    [1, 0, -1],  // LSR
    [-1, 0, 1],  // RSL
    [-1, 0, -1], // RSR
    [1, -1, 1],  // LRL
    [-1, 1, -1], // RLR
  ],

  // CSC 闭式解（R=1，全前进）。返回 (t,u,v) 或 null。
  _LSL(x, y, phi) {
    const u = Math.hypot(x - Math.sin(phi), y - 1 + Math.cos(phi));
    const t = Math.atan2(y - 1 + Math.cos(phi), x - Math.sin(phi));
    if (t < -1e-9) return null;
    let v = phi - t;
    v = this.mod2pi(v);
    if (v < -1e-9) return null;
    return [t, u, v];
  },
  _LSR(x, y, phi) {
    const u1 = Math.hypot(x + Math.sin(phi), y - 1 - Math.cos(phi));
    const t1 = Math.atan2(y - 1 - Math.cos(phi), x + Math.sin(phi));
    if (t1 < -1e-9) return null;
    const u2 = 2 + u1 * u1;
    const u = Math.sqrt(u2);
    let t = this.mod2pi(t1 + Math.atan2(u1, 2));
    let v = this.mod2pi(t - phi);
    return [t, u, v];
  },

  // 4 个对称变换 × {L↔R} 生成 CSC 候选，每个用积分验证终点
  _cscCandidates(x, y, phi) {
    const g = { x, y, h: phi };
    const transforms = [
      { gx: x,  gy: y,  gh: phi,  flipSteer: false, dir: 1 },
      { gx: x,  gy: -y, gh: -phi, flipSteer: true,  dir: 1 }, // reflect
      { gx: -x, gy: y,  gh: -phi, flipSteer: false, dir: -1 }, // timeflip
      { gx: -x, gy: -y, gh: phi,  flipSteer: true,  dir: -1 }, // both
    ];
    const fns = [
      { steers: [1, 0, 1], solve: (a, b, c) => this._LSL(a, b, c) },   // LSL
      { steers: [1, 0, -1], solve: (a, b, c) => this._LSR(a, b, c) },  // LSR
    ];
    const out = [];
    for (const tr of transforms) {
      for (const fn of fns) {
        const r = fn.solve(tr.gx, tr.gy, tr.gh);
        if (!r) continue;
        const steers = fn.steers.map((s) => (tr.flipSteer && s !== 0 ? -s : s));
        const segs = [];
        for (let i = 0; i < 3; i++) {
          if (Math.abs(r[i]) < 1e-4) continue;
          segs.push({ steer: steers[i], dir: tr.dir, dist: Math.abs(r[i]) });
        }
        // 验证终点
        const e = this.integrateRaw(segs);
        const dx = e.x - g.x, dy = e.y - g.y, dh = this.wrap(e.heading - g.h);
        if (dx * dx + dy * dy + dh * dh < 1e-5) {
          out.push({ segments: segs, length: r[0] + r[1] + r[2] });
        }
      }
    }
    return out;
  },

  // 按真实段（R=1）积分
  integrateRaw(segs) {
    let x = 0, y = 0, h = 0;
    for (const s of segs) [x, y, h] = this.step(x, y, h, s.steer, s.dir * s.dist, 1);
    return { x, y, heading: h };
  },

  mod2pi(x) {
    let v = x % this.TWO_PI;
    if (v < 0) v += this.TWO_PI;
    return v;
  },

  // 求 (0,0,0)→(x,y,phi) 的最短 RS 曲线（归一化 R=1）
  // 返回 { segments:[{steer,dir,dist}], length } 或 null。dir=sign(dist)。
  shortest(x, y, phi, radius) {
    const g = { x: x / radius, y: y / radius, h: phi };
    // 直线特判（目标几乎在前/后且朝向一致）
    const straight = this.solveStraight(g, radius);
    let best = straight ? { segments: straight.segments, length: straight.length } : null;

    // CSC 闭式候选（干净的最优弧线，优先）
    for (const cand of this._cscCandidates(g.x, g.y, g.h)) {
      if (!best || cand.length < best.length) best = cand;
    }

    // CCC 数值候选（带 cusp 的紧凑调头）
    for (const p of this.PATTERNS) {
      const sol = this.solvePattern(p, g);
      if (!sol) continue;
      const len = Math.abs(sol.t) + Math.abs(sol.u) + Math.abs(sol.v);
      if (!best || len < best.length) {
        best = { segments: this.toSegments(p, sol.t, sol.u, sol.v), length: len };
      }
    }
    if (!best) return null;
    return {
      segments: best.segments.map((s) => ({ steer: s.steer, dir: s.dir, dist: s.dist * radius })),
      length: best.length * radius,
    };
  },

  // 直行解：单段 S，dist 带符号
  solveStraight(g, radius) {
    // 仅当目标朝向 ≈ atan2(y,x) 或其反方向时有效
    const ang = Math.atan2(g.y, g.x);
    const dForward = this.wrap(ang - g.h);
    const dBack = this.wrap(ang + Math.PI - g.h);
    let dist = null;
    if (Math.abs(dForward) < 0.02 && Math.hypot(g.x, g.y) > 1e-9) dist = Math.hypot(g.x, g.y);
    else if (Math.abs(dBack) < 0.02 && Math.hypot(g.x, g.y) > 1e-9) dist = -Math.hypot(g.x, g.y);
    if (dist === null) return null;
    const e = this.integrate([0, 0, 0], dist, 0, 0);
    const dx = e.x - g.x, dy = e.y - g.y, dh = this.wrap(e.heading - g.h);
    if (dx * dx + dy * dy + dh * dh > 1e-6) return null;
    return { segments: [{ steer: 0, dir: Math.sign(dist) || 1, dist: Math.abs(dist) }], length: Math.abs(dist) };
  },

  toSegments(pattern, t, u, v) {
    const out = [];
    const vals = [t, u, v];
    for (let i = 0; i < 3; i++) {
      if (Math.abs(vals[i]) < 1e-4) continue;
      out.push({ steer: pattern[i], dir: Math.sign(vals[i]), dist: Math.abs(vals[i]) });
    }
    return out;
  },

  // 采样路径点，带 gear（前进 D / 倒车 R）
  sample(segments, radius, startState, stepLen = 0.3) {
    const pts = [{ x: startState.x, y: startState.y, heading: startState.heading, gear: startState.gear || "D" }];
    let x = startState.x, y = startState.y, h = startState.heading;
    for (const s of segments) {
      if (s.dist < 1e-6) continue;
      const n = Math.max(1, Math.ceil(s.dist / stepLen));
      const dl = s.dist / n;
      const dir = s.dir;
      const steer = s.steer;
      for (let i = 0; i < n; i++) {
        // dist 带符号：dir*dl；按真实半径积分
        [x, y, h] = this.step(x, y, h, steer, dir * dl, radius);
        pts.push({ x, y, heading: h, gear: dir > 0 ? "D" : "R" });
      }
    }
    return pts;
  },

  // 从任意起点到终点的 RS（世界坐标）
  fromTo(from, to, radius) {
    const c = Math.cos(-from.heading), s = Math.sin(-from.heading);
    const dx = to.x - from.x, dy = to.y - from.y;
    const lx = dx * c - dy * s;            // 目标在 from 局部系
    const ly = dx * s + dy * c;
    const lphi = this.wrap(to.heading - from.heading);
    const rs = this.shortest(lx, ly, lphi, radius);
    if (!rs) return null;
    const pts = this.sample(rs.segments, radius, { x: from.x, y: from.y, heading: from.heading, gear: from.gear || "D" });
    return { segments: rs.segments, length: rs.length, points: pts };
  },

  // 仅闭式 CSC + 直线（无 NM 迭代），快。用于 A* 解析展开的高频调用。
  shortestCSC(x, y, phi, radius) {
    const g = { x: x / radius, y: y / radius, h: phi };
    const straight = this.solveStraight(g, radius);
    let best = straight ? { segments: straight.segments, length: straight.length } : null;
    for (const cand of this._cscCandidates(g.x, g.y, g.h)) {
      if (!best || cand.length < best.length) best = cand;
    }
    if (!best) return null;
    return {
      segments: best.segments.map((s) => ({ steer: s.steer, dir: s.dir, dist: s.dist * radius })),
      length: best.length * radius,
    };
  },

  fromToCSC(from, to, radius) {
    const c = Math.cos(-from.heading), s = Math.sin(-from.heading);
    const dx = to.x - from.x, dy = to.y - from.y;
    const lx = dx * c - dy * s;
    const ly = dx * s + dy * c;
    const lphi = this.wrap(to.heading - from.heading);
    const rs = this.shortestCSC(lx, ly, lphi, radius);
    if (!rs) return null;
    const pts = this.sample(rs.segments, radius, { x: from.x, y: from.y, heading: from.heading, gear: from.gear || "D" });
    return { segments: rs.segments, length: rs.length, points: pts };
  },
};
