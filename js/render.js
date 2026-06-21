// 渲染层
// 相机：车头永远朝上（屏幕 -y 方向），车身居中，世界绕车旋转
const SCALE = 32; // 1m = 32px

function clear(ctx, w, h) {
  ctx.fillStyle = "#2a2e36";
  ctx.fillRect(0, 0, w, h);
}

// 应用相机变换：屏幕中心 = 车的位置，车头朝上
// 世界方向 θ → 屏幕方向 -π/2（向上），所以旋转 α = -π/2 - θ
function applyCamera(ctx, car, canvasW, canvasH) {
  ctx.translate(canvasW / 2, canvasH / 2);
  ctx.rotate(-Math.PI / 2 - car.heading);
  ctx.scale(SCALE, SCALE);
  ctx.translate(-car.x, -car.y);
}

function drawGrid(ctx, world) {
  ctx.strokeStyle = "rgba(255,255,255,0.05)";
  ctx.lineWidth = 1 / SCALE;
  const step = 1;
  for (let x = 0; x <= world.w; x += step) {
    ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, world.h); ctx.stroke();
  }
  for (let y = 0; y <= world.h; y += step) {
    ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(world.w, y); ctx.stroke();
  }
}

function drawWalls(ctx, walls) {
  ctx.fillStyle = "#4a4f58";
  ctx.strokeStyle = "#6a6f78";
  ctx.lineWidth = 0.04;
  for (const w of walls) {
    ctx.fillRect(w.x, w.y, w.w, w.h);
    ctx.strokeRect(w.x, w.y, w.w, w.h);
  }
}

function drawCones(ctx, cones) {
  if (!cones) return;
  for (const c of cones) {
    ctx.beginPath();
    ctx.arc(c.x, c.y, 0.25, 0, Math.PI * 2);
    ctx.fillStyle = "#ff8c42";
    ctx.fill();
    ctx.strokeStyle = "#cc5a1a";
    ctx.lineWidth = 0.04;
    ctx.stroke();
  }
}

function drawTarget(ctx, target) {
  const spec = CAR_SPEC;
  // target.x/y 是后轴位置；非出口关，绿框画在车身中心（后轴前方 offset 处）
  const offset = target.isExit ? 0 : (spec.length / 2 - spec.rearOverhang);
  ctx.save();
  ctx.translate(target.x, target.y);
  ctx.rotate(target.heading);
  ctx.translate(offset, 0);
  const w = target.w, h = target.h;
  ctx.strokeStyle = target.isExit ? "#6aa8ff" : "#4ade80";
  ctx.lineWidth = 0.08;
  ctx.setLineDash([0.2, 0.15]);
  ctx.strokeRect(-w / 2, -h / 2, w, h);
  ctx.setLineDash([]);
  ctx.fillStyle = target.isExit ? "rgba(106,168,255,0.10)" : "rgba(74,222,128,0.10)";
  ctx.fillRect(-w / 2, -h / 2, w, h);
  ctx.restore();
}

function drawCar(ctx, car) {
  const spec = CAR_SPEC;
  ctx.save();
  ctx.translate(car.x, car.y);
  ctx.rotate(car.heading);

  const halfW = spec.width / 2;
  const rear = -spec.rearOverhang;
  const front = spec.wheelbase + spec.frontOverhang;

  // 车身
  ctx.fillStyle = car.crashed ? "#7a3030" : (car.parked ? "#3a6a4a" : "#d97757");
  ctx.strokeStyle = car.crashed ? "#f87171" : "#fff";
  ctx.lineWidth = 0.05;
  ctx.beginPath();
  ctx.roundRect(rear, -halfW, front - rear, halfW * 2, 0.12);
  ctx.fill();
  ctx.stroke();

  // 前后挡风
  ctx.fillStyle = "rgba(40,60,80,0.8)";
  ctx.fillRect(spec.wheelbase * 0.4, -halfW + 0.1, 0.8, halfW * 2 - 0.2);
  ctx.fillRect(rear + 0.2, -halfW + 0.1, 0.7, halfW * 2 - 0.2);

  // 车头方向指示
  ctx.fillStyle = "#fff";
  ctx.fillRect(front - 0.15, -0.08, 0.15, 0.16);

  ctx.restore();

  // 车轮（世界坐标）
  const axles = car.axlePoints();
  drawWheel(ctx, axles.rear, car.heading, spec.width * 0.45);
  drawWheel(ctx, axles.rear, car.heading, -spec.width * 0.45);
  const fw = car.frontWheelPoses();
  drawWheel(ctx, fw[0].pos, fw[0].angle, 0);
  drawWheel(ctx, fw[1].pos, fw[1].angle, 0);

  // 转向轨迹预测
  if (Math.abs(car.speed) > 0.05 && !car.crashed) {
    drawTrajectory(ctx, car);
  }
}

function drawWheel(ctx, pos, angle, lateralOffset) {
  const c = Math.cos(angle), s = Math.sin(angle);
  const ox = -s * lateralOffset;
  const oy =  c * lateralOffset;
  ctx.save();
  ctx.translate(pos.x + ox, pos.y + oy);
  ctx.rotate(angle);
  ctx.fillStyle = "#1a1a1a";
  ctx.fillRect(-0.32, -0.11, 0.64, 0.22);
  ctx.restore();
}

function drawTrajectory(ctx, car) {
  const spec = CAR_SPEC;
  const L = spec.wheelbase;
  ctx.strokeStyle = "rgba(255,255,255,0.3)";
  ctx.lineWidth = 0.05;
  ctx.setLineDash([0.15, 0.2]);

  if (Math.abs(car.steer) < 0.01) {
    ctx.beginPath();
    const dir = Math.sign(car.speed);
    ctx.moveTo(car.x, car.y);
    ctx.lineTo(car.x + Math.cos(car.heading) * dir * 5,
              car.y + Math.sin(car.heading) * dir * 5);
    ctx.stroke();
    ctx.setLineDash([]);
    return;
  }
  const R = L / Math.tan(car.steer);
  const nx = -Math.sin(car.heading), ny = Math.cos(car.heading);
  const cx = car.x + nx * R;
  const cy = car.y + ny * R;
  const startAng = Math.atan2(car.y - cy, car.x - cx);
  const dir = Math.sign(car.speed) * Math.sign(car.steer);
  const arcAng = dir * 0.7;
  ctx.beginPath();
  ctx.arc(cx, cy, Math.abs(R), startAng, startAng + arcAng, dir < 0);
  ctx.stroke();
  ctx.setLineDash([]);
}

// AI 规划路径：分段画，前进段青色、倒车段黄色
function drawAIPath(ctx, path, fromIdx) {
  if (!path || path.length < 2) return;
  ctx.lineWidth = 0.08;
  ctx.setLineDash([0.25, 0.15]);
  let prevGear = null;
  ctx.beginPath();
  for (let i = Math.max(0, fromIdx); i < path.length; i++) {
    const p = path[i];
    if (i === Math.max(0, fromIdx)) {
      ctx.moveTo(p.x, p.y);
    } else {
      ctx.lineTo(p.x, p.y);
    }
    // 档位变化时换色分段
    if (p.gear !== prevGear && i > Math.max(0, fromIdx)) {
      ctx.strokeStyle = prevGear === "R" ? "#fbbf24" : "#22d3ee";
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(path[i - 1].x, path[i - 1].y);
      ctx.lineTo(p.x, p.y);
    }
    prevGear = p.gear;
  }
  ctx.strokeStyle = prevGear === "R" ? "#fbbf24" : "#22d3ee";
  ctx.stroke();
  ctx.setLineDash([]);

  // 路径点小圆
  for (let i = Math.max(0, fromIdx); i < path.length; i++) {
    const p = path[i];
    ctx.beginPath();
    ctx.arc(p.x, p.y, 0.08, 0, Math.PI * 2);
    ctx.fillStyle = p.gear === "R" ? "#fbbf24" : "#22d3ee";
    ctx.fill();
  }
}


function drawTargetArrow(ctx, car, target, canvasW, canvasH) {
  // 目标在屏幕坐标系下的方向：先转到车体局部，再屏幕化
  const dx = target.x - car.x;
  const dy = target.y - car.y;
  // 车体局部坐标：车头为 +x（因为 heading 旋转后车头朝屏幕上）
  const c = Math.cos(-car.heading), s = Math.sin(-car.heading);
  const localX = dx * c - dy * s; // 沿车头方向
  const localY = dx * s + dy * c; // 沿车身右侧方向
  // 屏幕方向：车头朝上 → localX(前) 对应屏幕 -y（上），localY(车右侧) 对应屏幕 +x（右）
  const screenX = localY;
  const screenY = -localX;
  const dist = Math.hypot(screenX, screenY);
  if (dist < 1e-6) return;

  // 屏幕中心到边缘的方向
  const margin = 40;
  const halfW = canvasW / 2 - margin;
  const halfH = canvasH / 2 - margin;
  // 把方向缩放到屏幕边缘内
  const sx = screenX / dist;
  const sy = screenY / dist;
  // 找到与屏幕矩形边的交点
  const tx = sx !== 0 ? halfW / Math.abs(sx) : Infinity;
  const ty = sy !== 0 ? halfH / Math.abs(sy) : Infinity;
  const t = Math.min(tx, ty);
  const px = canvasW / 2 + sx * t;
  const py = canvasH / 2 + sy * t;

  ctx.save();
  ctx.translate(px, py);
  ctx.rotate(Math.atan2(sy, sx));
  ctx.fillStyle = target.isExit ? "#6aa8ff" : "#4ade80";
  ctx.beginPath();
  ctx.moveTo(12, 0);
  ctx.lineTo(-8, -8);
  ctx.lineTo(-8, 8);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

// 目标距离指示（屏幕角落小字）
function drawTargetDist(ctx, car, target, canvasW) {
  const dx = target.x - car.x;
  const dy = target.y - car.y;
  const dist = Math.hypot(dx, dy);
  ctx.fillStyle = "#9aa0a6";
  ctx.font = "12px monospace";
  ctx.textAlign = "right";
  ctx.fillText(`距目标 ${dist.toFixed(1)} m`, canvasW - 12, 18);
}
