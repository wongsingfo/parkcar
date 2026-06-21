// Headless 测试：验证 Hybrid A* AI 能否完成所有 6 关
import { readFileSync } from "fs";
import vm from "vm";

const files = ["js/vec.js", "js/car.js", "js/levels.js", "js/reeds_shepp.js", "js/ai.js"];
const code = files.map(f => readFileSync(new URL(`../${f}`, import.meta.url), "utf8")).join("\n;\n")
  + "\n;\nfunction normalizeAngle(a){while(a>Math.PI)a-=Math.PI*2;while(a<-Math.PI)a+=Math.PI*2;return a;}"
  + "\n;\nthis.DEFAULT_LEVELS=DEFAULT_LEVELS;this.Car=Car;this.AI=AI;this.CAR_SPEC=CAR_SPEC;"
  + "this.aiStep=aiStep;this.resetAI=resetAI;this.planPath=planPath;this.obbIntersect=obbIntersect;"
  + "this.deg2rad=deg2rad;this.clamp=clamp;this.normalizeAngle=normalizeAngle;"
  + "this.isStateValid=isStateValid;";

const canvasCtx = new Proxy({}, { get: () => () => {} });
const sandbox = {
  document: { getElementById: () => ({getContext:()=>canvasCtx,classList:{toggle(){},add(){},remove(){}},onclick:null,textContent:"",className:""}), createElement: () => ({classList:{add(){}},appendChild(){},onclick:null}) },
  window: { addEventListener: () => {}, performance: { now: () => Date.now() } },
  requestAnimationFrame: () => 0,
  console, Math, Date, Infinity, NaN,
};
sandbox.window = sandbox;
sandbox.performance = sandbox.window.performance;
vm.createContext(sandbox);
vm.runInContext(code, sandbox);

const { Car, DEFAULT_LEVELS, AI, aiStep, planPath, obbIntersect, deg2rad } = sandbox;

function testLevel(levelIdx) {
  const level = DEFAULT_LEVELS[levelIdx];
  const car = new Car(level.car.x, level.car.y, level.car.heading);
  AI.active = true;
  AI.path = null;
  AI.runs = null;
  AI.runIdx = 0;
  AI.idxInRun = 0;
  AI.replan = true;
  AI.stallTimer = 0;
  AI.lastPos = null;
  AI.done = false;
  AI._stallAccum = 0;
  AI._stallClock = 0;

  let dt = 1/60, frames = 0, maxFrames = 60*60;
  let crashed = false, arrived = false, replans = 0;

  while (frames < maxFrames && !crashed && !arrived) {
    const prevPath = AI.path;
    const cmd = aiStep(car, level, dt, levelIdx);
    if (!cmd) break;
    if (AI.path && AI.path !== prevPath) replans++;
    const input = { throttle: cmd.throttle||0, brake: cmd.brake||0, steer: cmd.steer||0, handbrake: false };
    car.update(dt, input);

    const corners = car.corners();
    for (const w of level.walls) {
      const wc = [{x:w.x,y:w.y},{x:w.x+w.w,y:w.y},{x:w.x+w.w,y:w.y+w.h},{x:w.x,y:w.y+w.h}];
      if (obbIntersect(corners, wc)) { crashed = true; console.log(`  撞墙 @f${frames} (${car.x.toFixed(2)},${car.y.toFixed(2)},θ${(car.heading*180/Math.PI).toFixed(0)}°) 墙=(${w.x},${w.y},${w.w}x${w.h})`); break; }
    }
    if (crashed) break;

    const dx = car.x - level.target.x, dy = car.y - level.target.y;
    const dist = Math.hypot(dx, dy);
    const tol = level.target.tolerance || level.tolerance;
    let angDiff = Math.abs(((car.heading - level.target.heading) + Math.PI*3) % (Math.PI*2) - Math.PI);
    const angOk = angDiff < deg2rad(5) || (level.target.allowReverse && Math.abs(angDiff-Math.PI) < deg2rad(5));
    if (dist < tol && angOk && Math.abs(car.speed) < 0.2) arrived = true;

    if (levelIdx === 0 && frames % 120 === 0) {
      const tgt = AI.path && AI.path[Math.min(AI.pathIdx, AI.path.length-1)];
      console.log(`  f${frames}: 车(${car.x.toFixed(2)},${car.y.toFixed(2)},θ${(car.heading*180/Math.PI).toFixed(0)}°,v${car.speed.toFixed(2)},${car.gear}) idx${AI.pathIdx}/${AI.path?.length} tgt(${tgt?tgt.x.toFixed(2):'?'},${tgt?tgt.y.toFixed(2):'?'}) dist${dist.toFixed(2)}`);
    }
    frames++;
  }
  const dist = Math.hypot(car.x - level.target.x, car.y - level.target.y);
  const status = arrived ? "✅成功" : crashed ? "❌撞墙" : "❌超时";
  console.log(`关${levelIdx+1} ${level.name}: ${status} | ${frames}帧 ${(frames/60).toFixed(1)}s | 终点距目标${dist.toFixed(2)}m | 重规划${replans}次`);
  return arrived;
}

let pass = 0;
for (let i = 0; i < DEFAULT_LEVELS.length; i++) {
  if (testLevel(i)) pass++;
}
console.log(`\n总计: ${pass}/${DEFAULT_LEVELS.length} 关通过`);
