// 编辑器专用渲染：固定自上而下相机，世界完整可见。
// 复用 render.js 的 drawGrid/drawWalls/drawCones/drawTarget（世界坐标，相机由调用方给）。

const EDIT_PAD = 24;

// 计算编辑器相机缩放（1m = ?px），让 world 居中适配画布
function editorScale(world, canvasW, canvasH) {
  return Math.min((canvasW - EDIT_PAD * 2) / world.w, (canvasH - EDIT_PAD * 2) / world.h);
}

// 应用固定相机变换：原点在 world 左上，y 向下，居中
function applyEditorCamera(ctx, world, canvasW, canvasH) {
  const s = editorScale(world, canvasW, canvasH);
  const ox = (canvasW - world.w * s) / 2;
  const oy = (canvasH - world.h * s) / 2;
  ctx.translate(ox, oy);
  ctx.scale(s, s);
  return { s, ox, oy };
}

// 屏幕坐标 → 世界坐标
function editorScreenToWorld(sx, sy, world, canvasW, canvasH) {
  const s = editorScale(world, canvasW, canvasH);
  const ox = (canvasW - world.w * s) / 2;
  const oy = (canvasH - world.h * s) / 2;
  return { x: (sx - ox) / s, y: (sy - oy) / s };
}

// 车体轮廓（编辑器用，不依赖 Car 实例）
function drawCarOutline(ctx, x, y, heading, color, dashed) {
  const spec = CAR_SPEC;
  const halfW = spec.width / 2;
  const rear = -spec.rearOverhang;
  const front = spec.wheelbase + spec.frontOverhang;
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(heading);
  ctx.fillStyle = color;
  ctx.strokeStyle = dashed ? color : "#fff";
  ctx.lineWidth = 0.05;
  if (dashed) ctx.setLineDash([0.2, 0.15]);
  ctx.beginPath();
  ctx.roundRect(rear, -halfW, front - rear, halfW * 2, 0.12);
  ctx.fill();
  if (!dashed) ctx.stroke();
  ctx.setLineDash([]);
  // 车头指示
  ctx.fillStyle = "#fff";
  ctx.fillRect(front - 0.15, -0.08, 0.15, 0.16);
  ctx.restore();
}

// 高亮选中元素
function drawHighlight(ctx, type, el) {
  ctx.save();
  ctx.strokeStyle = "#fbbf24";
  ctx.lineWidth = 0.1;
  ctx.setLineDash([0.15, 0.1]);
  if (type === "wall") {
    ctx.strokeRect(el.x - 0.05, el.y - 0.05, el.w + 0.1, el.h + 0.1);
  } else if (type === "cone") {
    ctx.beginPath();
    ctx.arc(el.x, el.y, 0.35, 0, Math.PI * 2);
    ctx.stroke();
  } else if (type === "target") {
    const spec = CAR_SPEC;
    const off = el.isExit ? 0 : (spec.length / 2 - spec.rearOverhang);
    ctx.translate(el.x, el.y);
    ctx.rotate(el.heading);
    ctx.translate(off, 0);
    ctx.strokeRect(-el.w / 2 - 0.1, -el.h / 2 - 0.1, el.w + 0.2, el.h + 0.2);
  } else if (type === "car") {
    const spec = CAR_SPEC;
    const off = spec.length / 2 - spec.rearOverhang;
    ctx.translate(el.x, el.y);
    ctx.rotate(el.heading);
    ctx.translate(off, 0);
    ctx.strokeRect(-spec.length / 2 - 0.1, -spec.width / 2 - 0.1, spec.length + 0.2, spec.width + 0.2);
  }
  ctx.setLineDash([]);
  ctx.restore();
}

// 绘制整个编辑视图
function drawEditorScene(ctx, level, canvasW, canvasH, state) {
  clear(ctx, canvasW, canvasH);
  ctx.save();
  applyEditorCamera(ctx, level.world, canvasW, canvasH);
  drawGrid(ctx, level.world);
  // 地图外框
  ctx.strokeStyle = "rgba(255,255,255,0.15)";
  ctx.lineWidth = 0.06;
  ctx.strokeRect(0, 0, level.world.w, level.world.h);
  drawWalls(ctx, level.walls);
  drawCones(ctx, level.cones);
  if (level.target) drawTarget(ctx, level.target);
  // 车起点（半透明）
  drawCarOutline(ctx, level.car.x, level.car.y, level.car.heading, "rgba(217,119,87,0.5)", true);

  // 放置预览（拖墙）
  if (state.dragWall && state.dragWall.w !== undefined) {
    const d = state.dragWall;
    ctx.fillStyle = "rgba(106,168,255,0.3)";
    ctx.strokeStyle = "#6aa8ff";
    ctx.lineWidth = 0.05;
    ctx.fillRect(d.x, d.y, d.w, d.h);
    ctx.strokeRect(d.x, d.y, d.w, d.h);
  }
  // 鼠标十字
  if (state.cursor) {
    ctx.strokeStyle = "rgba(255,255,255,0.2)";
    ctx.lineWidth = 0.03;
    ctx.beginPath();
    ctx.moveTo(state.cursor.x, 0); ctx.lineTo(state.cursor.x, level.world.h);
    ctx.moveTo(0, state.cursor.y); ctx.lineTo(level.world.w, state.cursor.y);
    ctx.stroke();
  }
  // 选中高亮
  if (state.sel) drawHighlight(ctx, state.sel.type, state.sel.el);
  ctx.restore();
}
