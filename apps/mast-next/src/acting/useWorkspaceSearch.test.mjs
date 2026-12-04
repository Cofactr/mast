import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import ts from "typescript";

test("search debounces each kind and cancels active streams on cleanup", () => {
  const source=readFileSync(new URL("./useWorkspaceSearch.ts",import.meta.url),"utf8");
  const code=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS}}).outputText;
  let effect; const timers=[]; const calls=[]; let cancelled=0;
  const state={idle:()=>({status:"idle",items:[]}),searching:()=>({status:"searching",items:[]}),applyFiles:()=>null,applySymbols:()=>null,applyHistory:()=>null,applyContent:(s)=>s};
  const module={exports:{}};
  const context={module,exports:module.exports,require:(name)=>name==="react"?{useEffect:(f)=>{effect=f},useState:(v)=>[v,()=>{}]}:name==="../api/engine"?{nextApi:{watchWorkspaceSearch:(request)=>{calls.push(request.kind);return ()=>cancelled++;}}}:state,setTimeout:(fn,delay)=>{const timer={fn,delay,cleared:false};timers.push(timer);return timer;},clearTimeout:(timer)=>{timer.cleared=true;}};
  vm.runInNewContext(code,context);
  module.exports.useWorkspaceSearch("chat","example");
  const cleanup=effect();
  assert.deepEqual(timers.map((timer)=>timer.delay),[150,120,70,150]);
  timers.slice(0,2).forEach((timer)=>timer.fn());
  cleanup();
  assert.deepEqual(calls,["files","symbols"]);
  assert.equal(cancelled,2);
  assert.ok(timers.every((timer)=>timer.cleared));
});
