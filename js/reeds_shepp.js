// Reeds-Shepp 曲线：数值求解版本
// 对每种路径类型，用前向积分 + 牛顿迭代求解 (t,u,v)
// 避免闭式公式推导错误
// 归一化 R=1，调用方按 radius 缩放

const RS = {
  mod2pi(x) {
    let v = x % (2 * Math.PI);
    if (v < 0) v += 2 * Math.PI;
    return v;
  },

  // 前向积分：从 (0,0,0) 按 segments 走，返回终点
  // segments: [{steer, dir, dist}]，归一化
  integrate(segments) {
    let x = 0, y = 0, h = 0;
    for (const s of segments) {
      const dl = s.dist;
      if (dl < 1e-9) continue;
      const omega = s.dir * s.steer; // 角速度系数（R=1）
      if (s.steer === 0) {
        // 直行
        x += s.dir * Math.cos(h) * dl;
        y += s.dir * Math.sin(h) * dl;
      } else {
        // 圆弧：精确积分
        const dtheta = omega * dl;
        const R = 1; // 归一化
        // 沿圆弧，圆心在车体法向距离 R
        // 转弯后位置变化：
        const cx = x - Math.sin(h) * s.steer * R; // 圆心（左转 steer=1 圆心在左 +90°）
        const cy = y + Math.cos(h) * s.steer * R;
        h += dtheta;
        x = cx + Math.sin(h) * s.steer * R;
        y = cy - Math.cos(h) * s.steer * R;
      }
    }
    return { x, y, heading: h };
  },

  // 用牛顿法/网格搜索求解某类型的 (t,u,v)
  // type: 如 [1,0,1] 表示 LSL 的 steer 模式，dir 全 1（前进）
  // 返回 {segments, length} 或 null
  solve(type, dirs, x, y, phi, maxIter = 50) {
    // 初始猜测：用简单估计
    const r = Math.hypot(x, y);
    let t = type[0] !== 0 ? this.mod2pi(Math.atan2(y, x)) : 0;
    let u = r;
    let v = type[2] !== 0 ? this.mod2pi(phi - t) : 0;

    // 数值优化：最小化 |integrate(segments) - target|²
    // 用梯度下降 + 数值梯度
    const target = { x, y, h: phi };
    const segs = () => [
      { steer: type[0], dir: dirs[0], dist: Math.abs(t) },
      { steer: type[1], dir: dirs[1], dist: Math.abs(u) },
      { steer: type[2], dir: dirs[2], dist: Math.abs(v) },
    ];

    const err = (tt, uu, vv) => {
      const s = [
        { steer: type[0], dir: dirs[0], dist: Math.abs(tt) },
        { steer: type[1], dir: dirs[1], dist: Math.abs(uu) },
        { steer: type[2], dir: dirs[2], dist: Math.abs(vv) },
      ];
      const e = this.integrate(s);
      const dx = e.x - target.x, dy = e.y - target.y;
      let dh = e.heading - target.h;
      while (dh > Math.PI) dh -= 2*Math.PI;
      while (dh < -Math.PI) dh += 2*Math.PI;
      return dx*dx + dy*dy + dh*dh;
    };

    let best = [t, u, v];
    let bestErr = err(t, u, v);
    const eps = 0.05;
    let lr = 0.5;

    for (let iter = 0; iter < maxIter; iter++) {
      const [ct, cu, cv] = best;
      const e0 = err(ct, cu, cv);
      const gt = (err(ct+eps, cu, cv) - e0) / eps;
      const gu = (err(ct, cu+eps, cv) - e0) / eps;
      const gv = (err(ct, cu, cv+eps) - e0) / eps;
      const nt = ct - lr * gt;
      const nu = cu - lr * gu;
      const nv = cv - lr * gv;
      const ne = err(nt, nu, nv);
      if (ne < bestErr) {
        best = [nt, nu, nv];
        bestErr = ne;
      } else {
        lr *= 0.7;
        if (lr < 1e-4) break;
      }
    }

    if (bestErr > 0.01) return null; // 未收敛
    // 段长度归一化
    const [ft, fu, fv] = best;
    const segments = [];
    const vals = [ft, fu, fv];
    for (let i = 0; i < 3; i++) {
      const val = vals[i];
      if (Math.abs(val) > 1e-4) {
        segments.push({ steer: type[i], dir: dirs[i], dist: Math.abs(val) });
      }
    }
    if (segments.length === 0) return null;
    return { segments, length: Math.abs(ft)+Math.abs(fu)+Math.abs(fv) };
  },

  shortest(x, y, phi, radius) {
    const xn = x / radius, yn = y / radius;
    const cands = [];

    const types = [
      [[1,0,1], [1,1,1]],   // LSL
      [[-1,0,-1], [1,1,1]], // RSR
      [[1,0,-1], [1,1,1]],  // LSR
      [[-1,0,1], [1,1,1]],  // RSL
      [[1,-1,1], [1,1,1]],  // LRL
      [[-1,1,-1], [1,1,1]], // RLR
    ];
    // timeflip: dirs 全反，目标 (-x, y, -phi)
    const typesTf = types.map(([t,d]) => [t, d.map(x=>-x)]);

    for (const [type, dirs] of [...types, ...typesTf]) {
      const tx = dirs[0] > 0 ? xn : -xn;
      const ty = dirs[0] > 0 ? yn : yn;
      const tph = dirs[0] > 0 ? phi : -phi;
      const p = this.solve(type, dirs, tx, ty, tph);
      if (p) cands.push(p);
    }

    const valid = cands.filter(c => c.length > 1e-6);
    if (valid.length === 0) return null;
    valid.sort((a, b) => a.length - b.length);
    const best = valid[0];
    return {
      segments: best.segments.map(s => ({ steer: s.steer, dir: s.dir, dist: s.dist * radius })),
      length: best.length * radius,
    };
  },

  sample(segments, radius, startState, stepLen = 0.3) {
    const pts = [{ x: startState.x, y: startState.y, heading: startState.heading, gear: startState.gear || "D" }];
    let x = startState.x, y = startState.y, h = startState.heading;
    for (const s of segments) {
      if (s.dist < 1e-6) continue;
      const n = Math.max(1, Math.ceil(s.dist / stepLen));
      const dl = s.dist / n;
      const R = radius;
      const steer = s.steer;
      const dir = s.dir;
      for (let i = 0; i < n; i++) {
        if (steer === 0) {
          x += dir * Math.cos(h) * dl;
          y += dir * Math.sin(h) * dl;
        } else {
          const dtheta = (dir * steer / R) * dl;
          const cx = x - Math.sin(h) * steer * R;
          const cy = y + Math.cos(h) * steer * R;
          h += dtheta;
          x = cx + Math.sin(h) * steer * R;
          y = cy - Math.cos(h) * steer * R;
        }
        pts.push({ x, y, heading: h, gear: dir > 0 ? "D" : "R" });
      }
    }
    return pts;
  },
};
