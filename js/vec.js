// 2D 向量与几何工具
const Vec = {
  add: (a, b) => ({ x: a.x + b.x, y: a.y + b.y }),
  sub: (a, b) => ({ x: a.x - b.x, y: a.y - b.y }),
  scale: (a, s) => ({ x: a.x * s, y: a.y * s }),
  dot: (a, b) => a.x * b.x + a.y * b.y,
  len: (a) => Math.hypot(a.x, a.y),
  norm: (a) => {
    const l = Vec.len(a);
    return l > 1e-9 ? { x: a.x / l, y: a.y / l } : { x: 0, y: 0 };
  },
  rot: (a, ang) => ({
    x: a.x * Math.cos(ang) - a.y * Math.sin(ang),
    y: a.x * Math.sin(ang) + a.y * Math.cos(ang),
  }),
  perp: (a) => ({ x: -a.y, y: a.x }),
};

// 将点 p 投影到方向 d 上的标量（用于 SAT 碰撞）
function projectCorners(corners, axis) {
  let min = Infinity, max = -Infinity;
  for (const c of corners) {
    const p = Vec.dot(c, axis);
    if (p < min) min = p;
    if (p > max) max = p;
  }
  return [min, max];
}

// 两 OBB 矩形（各给 4 个角点）是否相交
function obbIntersect(aCorners, bCorners) {
  for (const corners of [aCorners, bCorners]) {
    for (let i = 0; i < 4; i++) {
      const e1 = corners[i];
      const e2 = corners[(i + 1) % 4];
      const edge = Vec.sub(e2, e1);
      const axis = Vec.norm({ x: -edge.y, y: edge.x });
      const [aMin, aMax] = projectCorners(aCorners, axis);
      const [bMin, bMax] = projectCorners(bCorners, axis);
      if (aMax <= bMin || bMax <= aMin) return false;
    }
  }
  return true;
}

// 点是否在多边形内（射线法）
function pointInPolygon(p, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i].x, yi = poly[i].y;
    const xj = poly[j].x, yj = poly[j].y;
    const intersect = ((yi > p.y) !== (yj > p.y)) &&
      (p.x < (xj - xi) * (p.y - yi) / (yj - yi + 1e-12) + xi);
    if (intersect) inside = !inside;
  }
  return inside;
}

function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
function deg2rad(d) { return d * Math.PI / 180; }
