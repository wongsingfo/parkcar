// 验证 RS 曲线：从 (0,0,0) 到各种终点，检查采样点是否能准确到达
import { readFileSync } from "fs";
import vm from "vm";

const code = readFileSync(new URL("../js/reeds_shepp.js", import.meta.url), "utf8")
  + "\n;\nthis.RS=RS;";
const sandbox = { console, Math };
vm.createContext(sandbox);
vm.runInContext(code, sandbox);
const { RS } = sandbox;

const R = 5.0; // 最小转弯半径
const tests = [
  { name: "正前方直线", x: 10, y: 0, phi: 0 },
  { name: "正前方偏转", x: 10, y: 0, phi: Math.PI/2 },
  { name: "侧后方", x: -3, y: 5, phi: Math.PI },
  { name: "纯倒车", x: -8, y: 0, phi: 0 },
  { name: "L 形", x: 8, y: 8, phi: Math.PI/2 },
  { name: "近距离调头", x: 2, y: 2, phi: Math.PI },
  { name: "原地附近", x: 1, y: 1, phi: 1 },
];

let pass = 0;
for (const t of tests) {
  const path = RS.shortest(t.x, t.y, t.phi, R);
  if (!path) { console.log(`❌ ${t.name}: 无路径`); continue; }
  // 列出所有候选
  const xn = t.x / R, yn = t.y / R;
  const allCands = [];
  // 重新调用内部逻辑看候选——直接打印 path
  console.log(`  [debug] 选中最短长度=${path.length.toFixed(2)}, segments:`, path.segments.map(s=>`(${s.steer},${s.dir},${s.dist.toFixed(2)})`).join(" "));
  if (!path) { console.log(`❌ ${t.name}: 无路径`); continue; }
  // 采样验证终点
  const pts = RS.sample(path.segments, R, {x:0,y:0,heading:0,gear:"D"}, 0.1);
  const end = pts[pts.length - 1];
  const dx = end.x - t.x, dy = end.y - t.y;
  const dh = Math.abs(((end.heading - t.phi) + Math.PI*3) % (Math.PI*2) - Math.PI);
  const err = Math.hypot(dx, dy);
  const ok = err < 0.15 && dh < 0.1;
  const gears = [...new Set(pts.map(p=>p.gear))];
  const segStr = path.segments.map(s=>`(${s.steer>0?'L':s.steer<0?'R':'S'}${s.dir>0?'+':'-'})${(s.dist/R).toFixed(2)}`).join(" ");
  console.log(`${ok?"✅":"❌"} ${t.name}: 终点(${end.x.toFixed(2)},${end.y.toFixed(2)},θ${(end.heading*180/Math.PI).toFixed(0)}°) 目标(${t.x},${t.y},θ${(t.phi*180/Math.PI).toFixed(0)}°) 误差${err.toFixed(3)}m ${(dh*180/Math.PI).toFixed(1)}° | ${segStr}`);
  if (ok) pass++;
}
console.log(`\nRS 验证: ${pass}/${tests.length} 通过`);
