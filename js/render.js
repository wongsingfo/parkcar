// 渲染层
const SCALE = 32; // 1m = 32px

function px(m) { return m * SCALE; }

function clear(ctx, w, h) {
  ctx.fillStyle = "#2a2e36";
  ctx.fillRect(0, 0, w, h);
  // 网格
  ctx.strokeStyle = "rgba(255,255,255,0.04)";
  ctx.lineWidth = 1;
  for (let x = 0; x <= w; x += SCALE) {
    ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, h); ctx.stroke();
  }
  for (let y = 0; y <= h; y += SCALE) {
    ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(w, y); ctx.stroke();
  }
}

function drawWalls(ctx, walls) {
  ctx.fillStyle = "#4a4f58";
  ctx.strokeStyle = "#6a6f78";
  ctx.lineWidth = 1;
  for (const w of walls) {
    ctx.fillRect(px(w.x), px(w.y), px(w.w), px(w.h));
    ctx.strokeRect(px(w.x), px(w.y), px(w.w), px(w.h));
  }
}

function drawCones(ctx, cones) {
  if (!cones) return;
  for (const c of cones) {
    ctx.beginPath();
    ctx.arc(px(c.x), px(c.y), px(0.25), 0, Math.PI * 2);
    ctx.fillStyle = "#ff8c42";
    ctx.fill();
    ctx.strokeStyle = "#cc5a1a";
    ctx.stroke();
  }
}

function drawTarget(ctx, target) {
  ctx.save();
  ctx.translate(px(target.x), px(target.y));
  ctx.rotate(target.heading);
  const w = px(target.w), h = px(target.h);
  // 半透明绿色框
  ctx.strokeStyle = target.isExit ? "#6aa8ff" : "#4ade80";
  ctx.lineWidth = 2;
  ctx.setLineDash([6, 4]);
  ctx.strokeRect(-w / 2, -h / 2, w, h);
  ctx.setLineDash([]);
  ctx.fillStyle = target.isExit ? "rgba(106,168,255,0.10)" : "rgba(74,222,128,0.10)";
  ctx.fillRect(-w / 2, -h / 2, w, h);
  ctx.restore();
}

function drawCar(ctx, car) {
  const spec = CAR_SPEC;
  ctx.save();
  ctx.translate(px(car.x), px(car.y));
  ctx.rotate(car.heading);

  const halfW = px(spec.width) / 2;
  const rear = -px(spec.rearOverhang);
  const front = px(spec.wheelbase + spec.frontOverhang);

  // 车身
  ctx.fillStyle = car.crashed ? "#7a3030" : (car.parked ? "#3a6a4a" : "#d97757");
  ctx.strokeStyle = car.crashed ? "#f87171" : "#fff";
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.roundRect(rear, -halfW, front - rear, halfW * 2, 4);
  ctx.fill();
  ctx.stroke();

  // 前后挡风
  ctx.fillStyle = "rgba(40,60,80,0.8)";
  ctx.fillRect(px(spec.wheelbase * 0.4), -halfW + 3, px(0.8), halfW * 2 - 6);
  ctx.fillRect(rear + px(0.2), -halfW + 3, px(0.7), halfW * 2 - 6);

  // 车头方向指示（小白条）
  ctx.fillStyle = "#fff";
  ctx.fillRect(front - 4, -2, 4, 4);

  ctx.restore();

  // 车轮（在车体局部系下绘制，但要在世界变换外做，因为前轮要旋转 steer）
  const axles = car.axlePoints();
  // 后轮
  drawWheel(ctx, axles.rear, car.heading, spec.width * 0.45);
  drawWheel(ctx, axles.rear, car.heading, -spec.width * 0.45);
  // 前轮
  const fw = car.frontWheelPoses();
  drawWheel(ctx, fw[0].pos, fw[0].angle, 0);
  drawWheel(ctx, fw[1].pos, fw[1].angle, 0);

  // 转向轨迹预测线（前进时）
  if (Math.abs(car.speed) > 0.05 && !car.crashed) {
    drawTrajectory(ctx, car);
  }
}

function drawWheel(ctx, pos, angle, lateralOffset) {
  // lateralOffset 沿车身横向偏移
  const c = Math.cos(angle), s = Math.sin(angle);
  const ox = -s * px(lateralOffset);
  const oy =  c * px(lateralOffset);
  ctx.save();
  ctx.translate(px(pos.x) + ox, px(pos.y) + oy);
  ctx.rotate(angle);
  ctx.fillStyle = "#1a1a1a";
  ctx.fillRect(-px(0.32), -px(0.11), px(0.64), px(0.22));
  ctx.restore();
}

function drawTrajectory(ctx, car) {
  const spec = CAR_SPEC;
  const L = spec.wheelbase;
  // 后轴轨迹半径
  let R;
  if (Math.abs(car.steer) < 0.01) {
    // 直行：画一段直线
    ctx.strokeStyle = "rgba(255,255,255,0.25)";
    ctx.lineWidth = 1.5;
    ctx.setLineDash([4, 6]);
    ctx.beginPath();
    const dir = Math.sign(car.speed);
    ctx.moveTo(px(car.x), px(car.y));
    ctx.lineTo(px(car.x + Math.cos(car.heading) * dir * 4),
              px(car.y + Math.sin(car.heading) * dir * 4));
    ctx.stroke();
    ctx.setLineDash([]);
    return;
  }
  R = L / Math.tan(car.steer);
  // 圆心在后轴的法线方向上
  const nx = -Math.sin(car.heading), ny = Math.cos(car.heading);
  const cx = car.x + nx * R;
  const cy = car.y + ny * R;
  const startAng = Math.atan2(car.y - cy, car.x - cx);
  const dir = Math.sign(car.speed) * Math.sign(car.steer);
  const arcAng = dir * 0.6;

  ctx.strokeStyle = "rgba(255,255,255,0.3)";
  ctx.lineWidth = 1.5;
  ctx.setLineDash([4, 6]);
  ctx.beginPath();
  ctx.arc(px(cx), px(cy), px(Math.abs(R)), startAng, startAng + arcAng, dir < 0);
  ctx.stroke();
  ctx.setLineDash([]);
}
