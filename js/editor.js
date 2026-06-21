// 地图编辑器控制器 + 应用模式切换（play/edit）
// Editor 只经 LevelStore 读写数据；试玩时 App.toPlay 调 game.js 的 loadLevelById。

const App = {
  mode: "play",
  toEdit(levelId) {
    this.mode = "edit";
    document.getElementById("app").style.display = "none";
    document.getElementById("editor").style.display = "flex";
    Editor.enter(levelId);
  },
  toPlay(levelId) {
    this.mode = "play";
    document.getElementById("editor").style.display = "none";
    document.getElementById("app").style.display = "";
    if (typeof refreshLevels === "function") refreshLevels();
    if (typeof loadLevelById === "function" && levelId) loadLevelById(levelId);
  },
};

const Editor = {
  active: false,
  level: null,        // 当前编辑中的关卡（工作副本）
  tool: "select",
  sel: null,          // {type, el}
  snap: true,
  dragWall: null,     // {x0,y0,x,y} 拖墙预览
  cursor: null,
  movingEl: null,
  raf: 0,
  _bound: false,

  el: {}, // DOM 缓存

  enter(levelId) {
    this.cacheDOM();
    this.bindOnce();
    this.active = true;
    // 选定要编辑的关卡
    let lv = LevelStore.get(levelId);
    if (!lv) {
      const all = LevelStore.all();
      lv = all[0] || LevelStore.newLevel();
    }
    this.level = JSON.parse(JSON.stringify(lv));
    this.sel = null;
    this.tool = "select";
    this.refreshLevelSelect();
    this.syncToolUI();
    this.renderProp();
    this.setHint(this.level.builtin ? "编辑内置关（保存即覆盖）" : "");
    if (!LevelStore.persistOK()) this.setHint("⚠ 本地存储不可用，改动不会保存");
    this.startLoop();
  },

  cacheDOM() {
    const $ = (id) => document.getElementById(id);
    this.el.canvas = $("editor-canvas");
    this.el.ctx = this.el.canvas.getContext("2d");
    this.el.select = $("ed-level-select");
    this.el.propMeta = $("ed-prop-meta");
    this.el.propEl = $("ed-prop-el");
    this.el.hint = $("editor-hint");
    this.el.coord = $("ed-coord");
    this.el.snap = $("ed-snap");
  },

  bindOnce() {
    if (this._bound) return;
    this._bound = true;
    const c = this.el.canvas;
    c.addEventListener("mousedown", (e) => this.onDown(e));
    c.addEventListener("mousemove", (e) => this.onMove(e));
    window.addEventListener("mouseup", (e) => this.onUp(e));
    c.addEventListener("wheel", (e) => this.onWheel(e), { passive: false });
    c.addEventListener("contextmenu", (e) => e.preventDefault());

    const $ = (id) => document.getElementById(id);
    $("ed-tool-select").onclick = () => this.setTool("select");
    $("ed-tool-wall").onclick = () => this.setTool("wall");
    $("ed-tool-cone").onclick = () => this.setTool("cone");
    $("ed-tool-target").onclick = () => this.setTool("target");
    $("ed-tool-car").onclick = () => this.setTool("car");
    $("ed-tool-size").onclick = () => this.setTool("size");
    $("ed-snap").onclick = () => { this.snap = !this.snap; $("ed-snap").classList.toggle("on", this.snap); };
    $("ed-new").onclick = () => this.newLevel();
    $("ed-duplicate").onclick = () => this.duplicate();
    $("ed-delete").onclick = () => this.deleteLevel();
    $("ed-reset-all").onclick = () => this.resetAll();
    $("ed-save").onclick = () => { this.commit(); this.setHint("已保存"); };
    $("ed-tryplay").onclick = () => this.tryPlay();
    $("ed-export").onclick = () => this.exportJSON();
    $("ed-import").onclick = () => $("ed-import-file").click();
    $("ed-import-file").onchange = (e) => this.importJSON(e);
    $("ed-back").onclick = () => App.toPlay(this.level && this.level.id);
    this.el.select.onchange = () => this.switchLevel(this.el.select.value);
    window.addEventListener("keydown", (e) => {
      if (App.mode !== "edit" || !this.active) return;
      if (e.key === "Delete" || e.key === "Backspace") {
        if (this.sel) { this.deleteSel(); e.preventDefault(); }
      }
      if (e.key === "Escape") { this.sel = null; this.renderProp(); }
    });
  },

  setTool(t) { this.tool = t; this.syncToolUI(); this.sel = null; this.renderProp(); },
  syncToolUI() {
    for (const t of ["select","wall","cone","target","car","size"]) {
      const b = document.getElementById("ed-tool-" + t);
      if (b) b.classList.toggle("on", t === this.tool);
    }
  },

  setHint(msg) { if (this.el.hint) this.el.hint.textContent = msg || ""; },

  // ===== 关卡选择列表 =====
  refreshLevelSelect() {
    const sel = this.el.select;
    const all = LevelStore.all();
    sel.innerHTML = "";
    all.forEach(lv => {
      const o = document.createElement("option");
      o.value = lv.id;
      o.textContent = lv.name + (lv.builtin ? "（内置）" : "");
      sel.appendChild(o);
    });
    sel.value = this.level.id;
  },

  switchLevel(id) {
    const lv = LevelStore.get(id);
    if (!lv) return;
    this.level = JSON.parse(JSON.stringify(lv));
    this.sel = null;
    this.renderProp();
  },

  newLevel() {
    this.commit(); // 存当前
    const lv = LevelStore.newLevel();
    this.level = JSON.parse(JSON.stringify(lv));
    this.refreshLevelSelect();
    this.sel = null;
    this.renderProp();
    this.setHint("新建地图");
  },

  duplicate() {
    this.commit();
    const copy = LevelStore.duplicate(this.level.id);
    if (!copy) return;
    this.level = JSON.parse(JSON.stringify(copy));
    this.refreshLevelSelect();
    this.setHint("已复制为副本");
  },

  deleteLevel() {
    if (!confirm(`删除「${this.level.name}」？`)) return;
    const all = LevelStore.all();
    LevelStore.remove(this.level.id);
    const rest = LevelStore.all();
    if (rest.length === 0) {
      this.setHint("已删除（无剩余关卡）");
      this.level = null;
      this.refreshLevelSelect();
      this.renderProp();
      return;
    }
    this.level = JSON.parse(JSON.stringify(rest[0]));
    this.refreshLevelSelect();
    this.sel = null;
    this.renderProp();
  },

  resetAll() {
    if (!confirm("重置全部地图为内置默认？所有自制和修改将丢失。")) return;
    LevelStore.reset();
    const all = LevelStore.all();
    this.level = JSON.parse(JSON.stringify(all[0]));
    this.refreshLevelSelect();
    this.sel = null;
    this.renderProp();
    this.setHint("已重置为默认");
  },

  // ===== 持久化 =====
  commit() {
    if (!this.level) return;
    LevelStore.save(this.level);
    this.refreshLevelSelect();
  },

  tryPlay() {
    this.commit();
    App.toPlay(this.level.id);
  },

  exportJSON() {
    this.commit();
    const data = LevelStore.exportJSON();
    const blob = new Blob([data], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url; a.download = "parkcar-levels.json";
    a.click();
    URL.revokeObjectURL(url);
    this.setHint("已导出 JSON");
  },

  importJSON(e) {
    const file = e.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        LevelStore.importJSON(reader.result);
        const all = LevelStore.all();
        this.level = JSON.parse(JSON.stringify(all[0]));
        this.refreshLevelSelect();
        this.sel = null;
        this.renderProp();
        this.setHint("导入成功");
      } catch (err) {
        this.setHint("导入失败：" + err.message);
      }
      e.target.value = "";
    };
    reader.readAsText(file);
  },

  // ===== 鼠标交互 =====
  snapV(v) { return this.snap ? Math.round(v * 2) / 2 : v; },
  snapPt(p) { return { x: this.snapV(p.x), y: this.snapV(p.y) }; },

  mouseWorld(e) {
    const r = this.el.canvas.getBoundingClientRect();
    const sx = e.clientX - r.left, sy = e.clientY - r.top;
    return editorScreenToWorld(sx, sy, this.level.world, this.el.canvas.width, this.el.canvas.height);
  },

  onDown(e) {
    if (!this.level) return;
    if (e.button !== 0) return;
    const p = this.snapPt(this.mouseWorld(e));
    if (this.tool === "select") {
      const hit = this.hitTest(p);
      this.sel = hit;
      if (hit) this.movingEl = hit;
      this.renderProp();
    } else if (this.tool === "wall") {
      this.dragWall = { x0: p.x, y0: p.y, x: p.x, y: p.y };
    } else if (this.tool === "cone") {
      if (!this.level.cones) this.level.cones = [];
      this.level.cones.push({ x: p.x, y: p.y });
      this.commit();
    } else if (this.tool === "target") {
      this.level.target.x = p.x; this.level.target.y = p.y;
      this.sel = { type: "target", el: this.level.target };
      this.commit(); this.renderProp();
    } else if (this.tool === "car") {
      this.level.car.x = p.x; this.level.car.y = p.y;
      this.sel = { type: "car", el: this.level.car };
      this.commit(); this.renderProp();
    }
  },

  onMove(e) {
    if (!this.level) return;
    const p = this.snapPt(this.mouseWorld(e));
    this.cursor = p;
    if (this.el.coord) this.el.coord.textContent = `x: ${p.x.toFixed(1)}  y: ${p.y.toFixed(1)}`;
    if (this.dragWall) {
      this.dragWall.x = p.x; this.dragWall.y = p.y;
    } else if (this.movingEl && this.tool === "select") {
      const el = this.movingEl.el;
      if (this.movingEl.type === "wall") { el.x = p.x - el.w / 2; el.y = p.y - el.h / 2; }
      else if (this.movingEl.type === "cone") { el.x = p.x; el.y = p.y; }
      else if (this.movingEl.type === "target") { el.x = p.x; el.y = p.y; }
      else if (this.movingEl.type === "car") { el.x = p.x; el.y = p.y; }
      this.renderProp();
    }
  },

  onUp(e) {
    if (!this.level) return;
    if (this.dragWall) {
      const d = this.dragWall;
      const x = Math.min(d.x0, d.x), y = Math.min(d.y0, d.y);
      const w = Math.abs(d.x - d.x0), h = Math.abs(d.y - d.y0);
      if (w > 0.3 && h > 0.3) {
        this.level.walls.push({ x, y, w, h });
        this.commit();
      }
      this.dragWall = null;
    }
    if (this.movingEl) { this.commit(); this.movingEl = null; }
  },

  onWheel(e) {
    if (!this.sel) return;
    e.preventDefault();
    const step = deg2rad(e.shiftKey ? 1 : 5);
    const el = this.sel.el;
    if (this.sel.type === "target" || this.sel.type === "car") {
      el.heading = normalizeAngle(el.heading + (e.deltaY < 0 ? step : -step));
      this.commit(); this.renderProp();
    }
  },

  hitTest(p) {
    // 优先级：车 > 车位 > 桩桶 > 墙
    const spec = CAR_SPEC;
    const carOff = spec.length / 2 - spec.rearOverhang;
    // 车
    if (Math.abs(p.x - this.level.car.x) < 2.5 && Math.abs(p.y - this.level.car.y) < 1.5)
      return { type: "car", el: this.level.car };
    // 车位
    if (this.level.target && Math.abs(p.x - this.level.target.x) < 2.5 && Math.abs(p.y - this.level.target.y) < 1.5)
      return { type: "target", el: this.level.target };
    // 桩桶
    if (this.level.cones) {
      for (const c of this.level.cones) if (Math.hypot(c.x - p.x, c.y - p.y) < 0.4) return { type: "cone", el: c };
    }
    // 墙
    for (const w of this.level.walls) {
      if (p.x >= w.x && p.x <= w.x + w.w && p.y >= w.y && p.y <= w.y + w.h) return { type: "wall", el: w };
    }
    return null;
  },

  deleteSel() {
    if (!this.sel) return;
    const { type, el } = this.sel;
    if (type === "wall") this.level.walls = this.level.walls.filter(w => w !== el);
    else if (type === "cone") this.level.cones = this.level.cones.filter(c => c !== el);
    else { this.setHint("车位和车起点不能删除，只能移动/旋转"); return; }
    this.sel = null;
    this.commit(); this.renderProp();
  },

  // ===== 属性面板 =====
  renderProp() {
    if (!this.level) { this.el.propMeta.innerHTML = ""; this.el.propEl.innerHTML = ""; return; }
    // 元数据区
    const lv = this.level;
    this.el.propMeta.innerHTML = "";
    this.el.propMeta.appendChild(this.field("名称", "text", lv.name, v => { lv.name = v; this.commit(); this.refreshLevelSelect(); }));
    this.el.propMeta.appendChild(this.field("地图宽", "number", lv.world.w, v => { lv.world.w = Math.max(4, +v); this.commit(); }, 1));
    this.el.propMeta.appendChild(this.field("地图高", "number", lv.world.h, v => { lv.world.h = Math.max(4, +v); this.commit(); }, 1));
    this.el.propMeta.appendChild(this.field("容差(m)", "number", lv.tolerance, v => { lv.tolerance = Math.max(0.1, +v); this.commit(); }, 0.1));
    this.el.propMeta.appendChild(this.field("提示", "text", lv.hint || "", v => { lv.hint = v; this.commit(); }));

    // 选中元素区
    this.el.propEl.innerHTML = "";
    if (!this.sel) {
      this.el.propEl.innerHTML = '<div class="ed-empty">选中元素后在此编辑（或用工具放置）</div>';
      return;
    }
    const { type, el } = this.sel;
    const title = document.createElement("div"); title.className = "ed-prop-title";
    title.textContent = { wall: "墙", cone: "桩桶", target: "车位", car: "车起点" }[type];
    this.el.propEl.appendChild(title);
    if (type === "wall") {
      this.el.propEl.appendChild(this.field("x", "number", el.x, v => { el.x = +v; this.commit(); }, 0.1));
      this.el.propEl.appendChild(this.field("y", "number", el.y, v => { el.y = +v; this.commit(); }, 0.1));
      this.el.propEl.appendChild(this.field("w", "number", el.w, v => { el.w = Math.max(0.1, +v); this.commit(); }, 0.1));
      this.el.propEl.appendChild(this.field("h", "number", el.h, v => { el.h = Math.max(0.1, +v); this.commit(); }, 0.1));
    } else if (type === "cone") {
      this.el.propEl.appendChild(this.field("x", "number", el.x, v => { el.x = +v; this.commit(); }, 0.1));
      this.el.propEl.appendChild(this.field("y", "number", el.y, v => { el.y = +v; this.commit(); }, 0.1));
    } else if (type === "target") {
      this.el.propEl.appendChild(this.field("x", "number", el.x, v => { el.x = +v; this.commit(); }, 0.1));
      this.el.propEl.appendChild(this.field("y", "number", el.y, v => { el.y = +v; this.commit(); }, 0.1));
      this.el.propEl.appendChild(this.field("朝向°", "number", el.heading * 180 / Math.PI, v => { el.heading = deg2rad(+v); this.commit(); }, 5));
      this.el.propEl.appendChild(this.boolField("允许反向", !!el.allowReverse, v => { el.allowReverse = v; this.commit(); }));
    } else if (type === "car") {
      this.el.propEl.appendChild(this.field("x", "number", el.x, v => { el.x = +v; this.commit(); }, 0.1));
      this.el.propEl.appendChild(this.field("y", "number", el.y, v => { el.y = +v; this.commit(); }, 0.1));
      this.el.propEl.appendChild(this.field("朝向°", "number", el.heading * 180 / Math.PI, v => { el.heading = deg2rad(+v); this.commit(); }, 5));
    }
    if (type === "wall" || type === "cone") {
      const del = document.createElement("button");
      del.textContent = "删除该元素"; del.className = "ed-del";
      del.onclick = () => this.deleteSel();
      this.el.propEl.appendChild(del);
    }
  },

  // 构造一个 label+input 字段，返回容器
  field(label, type, value, onChange, step) {
    const wrap = document.createElement("label");
    wrap.className = "ed-field";
    const s = document.createElement("span"); s.textContent = label;
    const i = document.createElement("input");
    i.type = type; i.value = value;
    if (step !== undefined) i.step = step;
    i.oninput = () => {
      const v = type === "number" ? +i.value : i.value;
      if (type === "number" && isNaN(v)) return;
      onChange(v);
    };
    wrap.appendChild(s); wrap.appendChild(i);
    return wrap;
  },

  boolField(label, value, onChange) {
    const wrap = document.createElement("label");
    wrap.className = "ed-field ed-check";
    const i = document.createElement("input");
    i.type = "checkbox"; i.checked = value;
    i.onchange = () => onChange(i.checked);
    const s = document.createElement("span"); s.textContent = label;
    wrap.appendChild(i); wrap.appendChild(s);
    return wrap;
  },

  // ===== 渲染循环 =====
  startLoop() {
    if (this.raf) cancelAnimationFrame(this.raf);
    const frame = () => {
      if (!this.active) return;
      if (App.mode !== "edit") { this.raf = requestAnimationFrame(frame); return; }
      this.render();
      this.raf = requestAnimationFrame(frame);
    };
    this.raf = requestAnimationFrame(frame);
  },

  render() {
    if (!this.level) return;
    const ctx = this.el.ctx;
    const dragWall = this.dragWall ? (() => {
      const d = this.dragWall;
      return { x: Math.min(d.x0, d.x), y: Math.min(d.y0, d.y), w: Math.abs(d.x - d.x0), h: Math.abs(d.y - d.y0) };
    })() : null;
    drawEditorScene(ctx, this.level, this.el.canvas.width, this.el.canvas.height, {
      sel: this.sel, dragWall, cursor: this.cursor,
    });
  },
};
