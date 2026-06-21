// 关卡数据层：所有关卡（内置 + 自制）的唯一来源。
// localStorage 即时持久化 + JSON 导入导出。localStorage 不可用时降级纯内存。

const LevelStore = {
  KEY: "parkcar.levels.v1",
  _levels: [],
  _persistOK: true,

  init() {
    let loaded = null;
    try {
      const raw = localStorage.getItem(this.KEY);
      if (raw) loaded = JSON.parse(raw);
    } catch (e) {
      this._persistOK = false;
    }
    if (Array.isArray(loaded) && loaded.length >= 0 && loaded.every(this._valid)) {
      this._levels = loaded;
    } else {
      this._levels = DEFAULT_LEVELS.map(l => ({ ...l }));
      this._write();
    }
    return this;
  },

  all() { return this._levels; },

  get(id) { return this._levels.find(l => l.id === id) || null; },

  save(level) {
    if (!this._valid(level)) throw new Error("关卡数据不合法");
    const i = this._levels.findIndex(l => l.id === level.id);
    if (i >= 0) this._levels[i] = { ...level };
    else this._levels.push({ ...level });
    this._write();
    return level;
  },

  remove(id) {
    this._levels = this._levels.filter(l => l.id !== id);
    this._write();
  },

  reset() {
    this._levels = DEFAULT_LEVELS.map(l => ({ ...l }));
    this._write();
  },

  _seq: 0,
  genId() {
    // 时间戳 + 序列 + 随机，避免同毫秒新增/复制时 id 冲突
    this._seq = (this._seq + 1) % 100000;
    return "custom-" + Date.now() + "-" + this._seq + "-" + Math.floor(Math.random() * 1000);
  },

  newLevel() {
    const lv = {
      id: this.genId(),
      builtin: false,
      name: "新地图",
      desc: "自定义地图",
      world: { w: 22, h: 16 },
      car: { x: 5, y: 8, heading: 0 },
      target: { x: 17, y: 8, heading: 0, w: 4.63, h: 1.78, allowReverse: true },
      walls: [
        { x: 0, y: 0, w: 22, h: 0.4 },
        { x: 0, y: 15.6, w: 22, h: 0.4 },
        { x: 0, y: 0, w: 0.4, h: 16 },
        { x: 21.6, y: 0, w: 0.4, h: 16 },
      ],
      cones: [],
      hint: "",
      tolerance: 0.5,
    };
    this.save(lv);
    return lv;
  },

  duplicate(id) {
    const src = this.get(id);
    if (!src) return null;
    const copy = JSON.parse(JSON.stringify(src));
    copy.id = this.genId();
    copy.builtin = false;
    copy.name = src.name + " 副本";
    this.save(copy);
    return copy;
  },

  exportJSON() {
    return JSON.stringify(this._levels, null, 2);
  },

  importJSON(str) {
    let data;
    try { data = JSON.parse(str); } catch (e) { throw new Error("JSON 解析失败"); }
    if (!Array.isArray(data)) throw new Error("顶层应为数组");
    for (const lv of data) {
      if (!this._valid(lv)) throw new Error(`关卡 "${lv.name || "?"}" 数据不合法`);
    }
    this._levels = data;
    this._write();
    return data;
  },

  persistOK() { return this._persistOK; },

  _write() {
    try {
      localStorage.setItem(this.KEY, JSON.stringify(this._levels));
    } catch (e) {
      this._persistOK = false;
    }
  },

  // 结构校验
  _valid(lv) {
    if (!lv || typeof lv !== "object") return false;
    if (typeof lv.name !== "string") return false;
    if (!lv.world || typeof lv.world.w !== "number" || typeof lv.world.h !== "number" || lv.world.w <= 0 || lv.world.h <= 0) return false;
    if (!lv.car || typeof lv.car.x !== "number" || typeof lv.car.y !== "number" || typeof lv.car.heading !== "number") return false;
    if (!lv.target || typeof lv.target.x !== "number" || typeof lv.target.y !== "number" || typeof lv.target.heading !== "number" || typeof lv.target.w !== "number" || typeof lv.target.h !== "number") return false;
    if (!Array.isArray(lv.walls)) return false;
    for (const w of lv.walls) {
      if (typeof w.x !== "number" || typeof w.y !== "number" || typeof w.w !== "number" || typeof w.h !== "number") return false;
    }
    if (lv.cones && !Array.isArray(lv.cones)) return false;
    if (lv.cones) for (const c of lv.cones) {
      if (typeof c.x !== "number" || typeof c.y !== "number") return false;
    }
    return true;
  },
};
