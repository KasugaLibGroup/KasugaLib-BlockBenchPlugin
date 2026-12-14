const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const core = require('../kasuga_model_components.js');
const rad = Math.PI / 180, copy = v => structuredClone(v);
const mask = keys => Object.fromEntries(['px','py','pz','rx','ry','rz'].map(k => [k, keys.includes(k)]));
function single(max = 180) {
  const chain = core.createIkAsset(['a','b','c','d','e','f','tip','goal']).chains[0];
  chain.links = [chain.links[0]]; chain.links[0].max = max;
  chain.solver.variable_scales = [1]; chain.solver.iterations = 64;
  chain.solver.position_tolerance = .00016; chain.solver.orientation_tolerance = .001;
  const runtime = core.createDlsRuntime(chain, [{position:[0,0,0],orientation:[0,0,0,1]}], undefined, {position:[1,0,0],orientation:[0,0,0,1]});
  return {chain, runtime, target:{mask:mask(['px','py']),weights:{position:1,orientation:1}}};
}
test('hinge projection preserves in-range angles and chooses a legal 2π branch before clamping', () => {
  const p=core.projectHingeAngle;
  assert.ok(Math.abs(p(.3 + Math.PI*2, .3, -1, 1) - .3) < 1e-12);
  assert.equal(p(.4, 8, -20, 20), .4); // Java early return for an already legal angle.
  assert.equal(p(-.2, 2*Math.PI, 2*Math.PI-1, 2*Math.PI+1), 2*Math.PI-.2);
  assert.equal(p(3, 0, -1, 1), 1);
  assert.equal(p(-3, 0, -1, 1), -1);
  assert.throws(()=>p(NaN,0,-1,1));
});
test('hinge extraction measures the declared reference in a rotated bind/frame and selects the seed branch', () => {
  const joint=core.createIkAsset(['a','b','c','d','e','f','tip','goal']).chains[0].links[0];
  joint.frame_orientation=core.quaternionFromDegrees([25,35,15]);
  const bind=core.quaternionFromDegrees([10,-30,20]), q=core.hingeLocalRotation(bind,joint,.8);
  assert.ok(Math.abs(core.extractHingeAngle(bind,joint,q,2*Math.PI+.8)-(2*Math.PI+.8))<1e-12);
});
test('single hinge cannot satisfy a target beyond its hard limit', () => {
  const {runtime,target}=single(20), result=runtime.solve({position:[0,1,0],orientation:[0,0,0,1]},target);
  assert.notEqual(result.status,'SATISFIED');
  assert.ok(result.candidate[0]<=20*rad); assert.equal(result.angles,null);
});
test('disabled task axes do not participate in alignment or the residual', () => {
  const {runtime,target}=single(); target.mask=mask(['px']);
  const result=runtime.solve({position:[1,100,-100],orientation:[1,0,0,0]},target);
  assert.equal(result.status,'SATISFIED'); assert.deepEqual(result.angles,[0]);
  assert.equal(result.positionResidual,0); assert.equal(result.orientationResidual,0);
});
test('KEEP_LAST_VALID retains only a satisfied pose when a later target is unreachable', () => {
  const {runtime,target}=single(), solved=runtime.solve({position:[Math.cos(.3),Math.sin(.3),0],orientation:[0,0,0,1]},target);
  assert.equal(solved.status,'SATISFIED');
  const failed=runtime.solve({position:[100,100,0],orientation:[0,0,0,1]},target,solved.angles);
  assert.notEqual(failed.status,'SATISFIED'); assert.deepEqual(failed.angles,solved.angles);
});
test('the pinned six-hinge fixture matches the Java DLS angles and TCP within 1e-3', () => {
  const model=JSON.parse(fs.readFileSync(require.resolve('../examples/ik-six-hinge.bbmodel'),'utf8')), ik=model.kasuga_lib.ik, chain=copy(ik.asset.chains[0]), bones=model.kasuga_lib.bones;
  const role=r=>bones.find(b=>b.id===ik.role_bindings[r]), locals=chain.links.map(j=>{const b=role(j.role),parent=bones.find(p=>p.id===b.parent);return {position:b.pivot.map((v,k)=>(v-(parent?.pivot[k]||0))/16),orientation:[0,0,0,1]};});
  const runtime=core.createDlsRuntime(chain,locals,{position:[0,0,0],orientation:core.quaternionFromDegrees([0,35,0])},{position:[0,.5,0],orientation:[0,0,0,1]});
  // Independent FK of [.35,-.45,.55,.25,-.30,.20], including mount and authored TCP.
  const goal={position:[.7824196174197007,2.8641946109428096,.05289743241592125],orientation:[.4007671707082915,.4947978858719622,.011223663952347087,.7709959509534356]}, result=runtime.solve(goal,ik.asset.targets[0]);
  const java=[.43821162,.25481504,-.49467784,.2642447,.0495409,.19428922];
  assert.equal(result.status,'SATISFIED'); assert.equal(result.iterations,21);
  result.angles.forEach((v,i)=>assert.ok(Math.abs(v-java[i])<1e-3));
  const expected=runtime.evaluate(java);
  assert.ok(Math.hypot(...result.position.map((v,i)=>v-expected.position[i]))<1e-3);
  assert.ok(Math.abs(result.positionResidual-.0065480442717671394)<1e-5);
  assert.ok(Math.abs(result.orientationResidual-.002621965079554644)<1e-5);
});
test('DLS honors zero rotation step and a work budget without committing a failed candidate',()=>{
  const {chain,runtime,target}=single(); chain.solver.max_rotation_step=0; runtime.configure(chain);
  assert.notEqual(runtime.solve({position:[0,1,0],orientation:[0,0,0,1]},target).status,'SATISFIED');
  chain.solver.max_rotation_step=10;chain.solver.total_step_budget=1;runtime.configure(chain);
  const result=runtime.solve({position:[0,1,0],orientation:[0,0,0,1]},target);
  assert.equal(result.status,'BUDGET_EXHAUSTED'); assert.equal(result.workUnits,1);assert.equal(result.angles,null);
});
