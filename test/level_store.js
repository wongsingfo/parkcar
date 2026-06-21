// 测试 LevelStore：init/save/remove/reset/export/import/校验
import { readFileSync } from "fs";
import vm from "vm";

const files = ["js/levels.js", "js/level_store.js"];
const code = files.map(f => readFileSync(new URL(`../${f}`, import.meta.url), "utf8")).join("\n;\n")
  + "\n;\nthis.DEFAULT_LEVELS=DEFAULT_LEVELS;this.LevelStore=LevelStore;";

// 模拟 localStorage
const store = {};
const sandbox = {
  console, Math, Date, Infinity, NaN,
  localStorage: {
    getItem: (k) => (k in store ? store[k] : null),
    setItem: (k, v) => { store[k] = String(v); },
    removeItem: (k) => { delete store[k]; },
  },
};
sandbox.window = sandbox;
vm.createContext(sandbox);
vm.runInContext(code, sandbox);
const { LevelStore, DEFAULT_LEVELS } = sandbox;

let pass = 0, fail = 0;
function check(name, cond) {
  if (cond) { pass++; console.log(`✅ ${name}`); }
  else { fail++; console.log(`❌ ${name}`); }
}

// 1. init 后等于默认关卡数
LevelStore.init();
check("init 后关卡数 = 默认 " + DEFAULT_LEVELS.length, LevelStore.all().length === DEFAULT_LEVELS.length);
check("init 后内置关有 id", !!LevelStore.get("builtin-0"));
check("init 写入 localStorage", !!store["parkcar.levels.v1"]);

// 2. save 新增
const before = LevelStore.all().length;
const lv = {
  id: "custom-test", builtin: false, name: "测试关",
  world: { w: 20, h: 14 }, car: { x: 5, y: 7, heading: 0 },
  target: { x: 15, y: 7, heading: 0, w: 4.63, h: 1.78 },
  walls: [{ x: 0, y: 0, w: 20, h: 0.4 }], cones: [], hint: "", tolerance: 0.5,
};
LevelStore.save(lv);
check("save 新增后数量+1", LevelStore.all().length === before + 1);
check("save 后 get 能读到", LevelStore.get("custom-test").name === "测试关");
check("save 持久化到 localStorage", store["parkcar.levels.v1"].includes("custom-test"));

// 3. save 更新
lv.name = "改名的测试关";
LevelStore.save(lv);
check("save 更新不增加数量", LevelStore.all().length === before + 1);
check("save 更新生效", LevelStore.get("custom-test").name === "改名的测试关");

// 4. remove
LevelStore.remove("custom-test");
check("remove 后数量恢复", LevelStore.all().length === before);
check("remove 后 get 返回 null", LevelStore.get("custom-test") === null);

// 5. remove 内置关 + reset 恢复
const builtinCount = LevelStore.all().filter(l => l.builtin).length;
LevelStore.remove("builtin-0");
check("remove 内置关后数量-1", LevelStore.all().length === before - 1);
LevelStore.reset();
check("reset 恢复内置关数量", LevelStore.all().length === DEFAULT_LEVELS.length);
check("reset 后 builtin-0 回来", !!LevelStore.get("builtin-0"));

// 6. exportJSON
const json = LevelStore.exportJSON();
check("exportJSON 是有效 JSON 数组", Array.isArray(JSON.parse(json)));

// 7. importJSON 合法
LevelStore.importJSON(json);
check("importJSON 合法数据后数量一致", LevelStore.all().length === DEFAULT_LEVELS.length);

// 8. importJSON 坏数据抛错且不改现有
const snapshot = LevelStore.all().length;
let threw = false;
try { LevelStore.importJSON("{not json"); } catch (e) { threw = true; }
check("importJSON 坏 JSON 抛错", threw);
check("importJSON 坏 JSON 不改现有数据", LevelStore.all().length === snapshot);

threw = false;
const badLevel = [{ name: 123, world: { w: 10, h: 10 }, car: { x: 1, y: 1, heading: 0 }, target: { x: 2, y: 2, heading: 0, w: 4, h: 2 }, walls: [] }];
try { LevelStore.importJSON(JSON.stringify(badLevel)); } catch (e) { threw = true; }
check("importJSON 结构非法抛错（name 非字符串）", threw);
check("importJSON 结构非法不改现有数据", LevelStore.all().length === snapshot);

// 9. newLevel / duplicate
const nl = LevelStore.newLevel();
check("newLevel 返回有效关卡", !!LevelStore.get(nl.id) && !nl.builtin);
const dup = LevelStore.duplicate("builtin-0");
check("duplicate 生成新 id 副本", !!dup && dup.id !== "builtin-0" && !dup.builtin);
check("duplicate 后数量增加", LevelStore.all().length === DEFAULT_LEVELS.length + 2);

console.log(`\nLevelStore 测试: ${pass}/${pass + fail} 通过`);
process.exit(fail === 0 ? 0 : 1);
