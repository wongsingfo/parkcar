// 测试 Hybrid A* 规划：路径是否无碰撞、是否到目标
import { readFileSync } from "fs";
import vm from "vm";

const files = ["js/vec.js", "js/car.js", "js/levels.js", "js/reeds_shepp.js", "js/ai.js"];
const code = files.map(f => readFileSync(new URL(`../${f}`, import.meta.url), "utf8")).join("\n;\n")
  + "\n;\nfunction normalizeAngle(a){while(a>Math.PI)a-=Math.PI*2;while(a<-Math.PI)a+=Math.PI*2;return a;}"
  + "\n;\nthis.DEFAULT_LEVELS=DEFAULT_LEVELS;this.Car=Car;this.AI=AI;this.CAR_SPEC=CAR_SPEC;"
  + "this.planPath=planPath;this.isStateValid=isStateValid;this.obbIntersect=obbIntersect;"
  + "this.deg2rad=deg2rad;this.clamp=clamp;this.normalizeAngle=normalizeAngle;";

const sandbox = { console, Math, Date, Infinity, NaN };
sandbox.window = sandbox;
sandbox.performance = { now: () => Date.now() };
vm.createContext(sandbox);
vm.runInContext(code, sandbox);
const { Car, DEFAULT_LEVELS, planPath, isStateValid } = sandbox;

for (let i = 0; i < DEFAULT_LEVELS.length; i++) {
  const level = DEFAULT_LEVELS[i];
  const car = new Car(level.car.x, level.car.y, level.car.heading);
  const t0 = Date.now();
  const path = planPath(car, level);
  const t1 = Date.now();
  if (!path) { console.log(`关${i+1}: 规划失败 (${t1-t0}ms)`); continue; }
  let valid = true, badPt = null;
  for (const p of path) {
    if (!isStateValid(p.x, p.y, p.heading, level)) { valid = false; badPt = p; break; }
  }
  const end = path[path.length-1];
  const dist = Math.hypot(end.x - level.target.x, end.y - level.target.y);
  const gears = [...new Set(path.map(p=>p.gear))];
  const extra = badPt ? ` 碰撞点(${badPt.x.toFixed(2)},${badPt.y.toFixed(2)},θ${(badPt.heading*180/Math.PI).toFixed(0)}°)` : "";
  console.log(`关${i+1} ${level.name}: ${path.length}点 ${t1-t0}ms 无碰撞=${valid} 终点距目标${dist.toFixed(2)}m 档位${gears.join("")}${extra}`);
  if (i === 0) {
    console.log("  路径点:", path.map(p=>`(${p.x.toFixed(1)},${p.y.toFixed(1)},${(p.heading*180/Math.PI).toFixed(0)}°,${p.gear})`).join(" "));
  }
}
