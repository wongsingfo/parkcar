// 车辆参数（参考丰田卡罗拉 E210 真实尺寸，维基百科验证）
// 长 4630mm / 宽 1780mm / 轴距 2700mm / 前悬 905mm / 后悬 1025mm / 最小转弯半径 5.4m
const CAR_SPEC = {
  wheelbase: 2.70,       // 轴距 m
  length: 4.63,          // 车长 m
  width: 1.78,           // 车宽 m（不含后视镜）
  frontOverhang: 0.905,  // 前悬：前轴到车头
  rearOverhang: 1.025,   // 后悬：后轴到车尾
  // 等效最大转向角：由 R_min = L / tan(δmax) 反推，R_min=5.4m → δmax ≈ 26.6°
  maxSteer: deg2rad(27),
  steerSpeed: deg2rad(80), // 方向盘到满打的速率（每秒）
  maxSpeed: 5.0,         // m/s ≈ 18 km/h（练习场景限速）
  reverseMaxSpeed: -2.5,
  accel: 2.5,            // m/s²
  brake: 7.0,            // m/s²（紧急制动级别，旧值4.0刹停偏慢）
  drag: 0.4,             // 滚动阻力系数
};

// 自行车模型 + Ackermann
// 后轴中心为参考点，朝向 θ，前轮转向角 δ
class Car {
  constructor(x, y, heading = 0) {
    this.x = x; this.y = y;
    this.heading = heading;
    this.steer = 0;       // 当前前轮转角
    this.speed = 0;       // m/s，正为前进
    this.handbrake = false;
    this.crashed = false;
    this.parked = false;
    this.gear = "D";      // "D" 前进挡 / "R" 倒挡
    this.gearError = 0;   // 换挡失败提示计时
  }

  // 切换档位，仅在车停稳时允许
  toggleGear() {
    if (Math.abs(this.speed) < 0.15) {
      this.gear = this.gear === "D" ? "R" : "D";
      this.gearError = 0;
    } else {
      this.gearError = 1.5;
    }
  }

  update(dt, input) {
    if (this.crashed || this.parked) {
      this.speed *= 0.9;
      return;
    }
    const spec = CAR_SPEC;
    this.handbrake = !!input.handbrake;
    if (this.gearError > 0) this.gearError -= dt;

    const throttle = clamp(input.throttle, 0, 1);
    const brake = clamp(input.brake, 0, 1);
    const dir = this.gear === "D" ? 1 : -1;

    if (this.handbrake) {
      this.speed *= Math.max(0, 1 - 6 * dt);
    } else if (brake > 0) {
      // 刹车：与速度方向相反
      if (this.speed * dir > 0.05) {
        this.speed -= brake * spec.brake * dt * Math.sign(this.speed);
        if (this.speed * dir < 0) this.speed = 0;
      } else if (this.speed * dir < -0.05) {
        // 反向滑行时刹车也减速
        this.speed -= brake * spec.brake * dt * Math.sign(this.speed);
        if (this.speed * dir > 0) this.speed = 0;
      } else {
        this.speed = 0;
      }
    } else if (throttle > 0) {
      // 油门沿当前档位方向加速
      const targetMax = dir > 0 ? spec.maxSpeed : spec.reverseMaxSpeed;
      this.speed += throttle * spec.accel * dt * dir;
      if (dir > 0) this.speed = Math.min(this.speed, targetMax);
      else this.speed = Math.max(this.speed, targetMax);
    } else {
      // 滑行阻力
      this.speed -= this.speed * spec.drag * dt;
      if (Math.abs(this.speed) < 0.02) this.speed = 0;
    }
    this.speed = clamp(this.speed, spec.reverseMaxSpeed, spec.maxSpeed);

    // 转向（朝目标角速率逼近）
    const targetSteer = clamp(input.steer, -1, 1) * spec.maxSteer;
    const diff = targetSteer - this.steer;
    const maxStep = spec.steerSpeed * dt;
    this.steer += clamp(diff, -maxStep, maxStep);

    // Ackermann 运动学：以后轴为参考
    // v 沿车身方向，转弯角速度 ω = v/L · tan(δ)
    const v = this.speed;
    const L = spec.wheelbase;
    const omega = (v / L) * Math.tan(this.steer);
    this.heading += omega * dt;
    this.x += v * Math.cos(this.heading) * dt;
    this.y += v * Math.sin(this.heading) * dt;
  }

  // 最小转弯半径（仅前进时）
  minTurnRadius() {
    return CAR_SPEC.wheelbase / Math.tan(CAR_SPEC.maxSteer);
  }

  // 车身四个角（世界坐标），以后轴中心为本地原点
  corners() {
    const spec = CAR_SPEC;
    // 本地坐标：后轴中心为 (0,0)，车头朝 +x
    // 车长 = 前悬 + 轴距 + 后悬，但轴距内是车身主体
    const halfW = spec.width / 2;
    const rear = -spec.rearOverhang;            // 车尾 x
    const front = spec.wheelbase + spec.frontOverhang; // 车头 x
    const local = [
      { x: rear,  y: -halfW },
      { x: rear,  y:  halfW },
      { x: front, y:  halfW },
      { x: front, y: -halfW },
    ];
    const c = Math.cos(this.heading), s = Math.sin(this.heading);
    return local.map(p => ({
      x: this.x + p.x * c - p.y * s,
      y: this.y + p.x * s + p.y * c,
    }));
  }

  // 前后轴中心
  axlePoints() {
    const c = Math.cos(this.heading), s = Math.sin(this.heading);
    return {
      rear:  { x: this.x, y: this.y },
      front: { x: this.x + CAR_SPEC.wheelbase * c, y: this.y + CAR_SPEC.wheelbase * s },
    };
  }

  // 前轮转向后的两个前轮位置（用于绘制）
  frontWheelPoses() {
    const L = CAR_SPEC.wheelbase;
    const halfTrack = CAR_SPEC.width * 0.45;
    const c = Math.cos(this.heading), s = Math.sin(this.heading);
    const flCenter = { x: this.x + L * c - 0 * s, y: this.y + L * s + 0 * c };
    // 左右前轮中心（车体局部）
    const local = [
      { x: L, y: -halfTrack }, // 左
      { x: L, y:  halfTrack }, // 右
    ];
    return local.map(p => {
      const world = { x: this.x + p.x * c - p.y * s, y: this.y + p.x * s + p.y * c };
      return { pos: world, angle: this.heading + this.steer };
    });
  }
}
