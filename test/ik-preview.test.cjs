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
  const model=JSON.parse(fs.readFileSync(require.resolve('../examples/ik-six-hinge.bbmodel'),'utf8')), ik=model.lattice.ik, chain=copy(ik.asset.chains[0]), bones=model.lattice.bones;
  const role=r=>bones.find(b=>b.id===ik.role_bindings[r]), locals=chain.links.map(j=>{const b=role(j.role),parent=bones.find(p=>p.id===b.parent);return {position:b.pivot.map((v,k)=>(v-(parent?.pivot[k]||0))/16),orientation:[0,0,0,1]};});
  const runtime=core.createDlsRuntime(chain,locals,{position:[0,0,0],orientation:core.quaternionFromDegrees([0,35,0])},{position:[0,.5,0],orientation:[0,0,0,1]});
  // Independent FK of [.35,-.45,.55,.25,-.30,.20], including mount and authored TCP.
  const goal={position:[.7824196174197007,2.8641946109428096,.05289743241592125],orientation:[.4007671707082915,.4947978858719622,.011223663952347087,.7709959509534356]}, result=runtime.solve(goal,ik.asset.targets[0]);
  const java=[.43821162,.25481504,-.49467784,.2642447,.0495409,.19428922];
  assert.equal(result.status,'SATISFIED'); assert.equal(result.iterations,21);
  // Same pre-multi-axis plugin output recorded at the pinned head, compared with a small tolerance
  // because cross-platform Math.atan2/trig can differ by ~1 ulp (~1e-15).
  const recorded=[.43820492077795603,.25481565321123484,-.4946814033314887,.2642385293755875,.04954353608415547,.19429347320475648];
  assert.equal(result.angles.length,6);
  recorded.forEach((v,i)=>assert.ok(Math.abs(result.angles[i]-v)<1e-9,`angles[${i}]: ${result.angles[i]} != ${v}`));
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
function spherical(states = ['FREE', 'FREE', 'FREE']) {
  const {chain, target} = single();
  const joint = chain.links[0];
  joint.type = 'FREE_ROTATION';
  for (const key of ['axis','reference_direction','min','max']) delete joint[key];
  joint.dof = {rotation:Object.fromEntries(['x','y','z'].map((key,i) => [key, states[i] === 'LIMITED'
    ? {state:'LIMITED',min:-30,max:45} : {state:states[i]}]))};
  chain.solver.variable_scales = states.filter(s=>s!=='LOCKED').map(()=>1);
  const bind = core.quaternionFromDegrees([10,-30,20]);
  joint.frame_orientation = core.quaternionFromDegrees([25,35,15]);
  const runtime = core.createDlsRuntime(chain,[{position:[0,0,0],orientation:bind}],undefined,{position:[1,.2,.3],orientation:[0,0,0,1]});
  return {chain,joint,bind,runtime,target};
}
const close = (a,b,e=1e-9) => assert.ok(Math.abs(a-b)<e, `${a} != ${b}`);
test('spherical seed extraction selects the legal Euler branch in a rotated bind/frame, including gimbal lock',()=>{
  const {joint,bind,runtime} = spherical();
  for (const xyz of [[.4,-.3,.6],[.4,2,.6],[.8,Math.PI/2,.3],[.8,-Math.PI/2,.3],[2*Math.PI+.4,-.3,-2*Math.PI+.6]]) {
    const q = core.sphericalLocalRotation(bind,joint,xyz);
    const extracted = core.extractSphericalAngles(bind,joint,q,xyz);
    extracted.forEach((v,i)=>close(v,xyz[i],1e-8));
    runtime.extractSeed([q],xyz).forEach((v,i)=>close(v,xyz[i],1e-8));
  }
  assert.throws(()=>core.extractSphericalAngles(bind,joint,[0,0,0,0]),/normalizable/);
  joint.dof.rotation.y={state:'LIMITED',min:100,max:150};
  const legal=[.4,2,.6],q=core.sphericalLocalRotation(bind,joint,legal),extracted=core.extractSphericalAngles(bind,joint,q);
  extracted.forEach((v,i)=>close(v,legal[i],1e-8));
});
test('spherical Euler box projection clamps each LIMITED axis, unwraps FREE and zeroes LOCKED',()=>{
  const {joint} = spherical(['LIMITED','FREE','LOCKED']);
  const xyz = core.projectSphericalAngles(joint,[2*Math.PI+.3,-2*Math.PI+.4,8],[.3,.4,8]);
  xyz.forEach((v,i)=>close(v,[.3,.4,0][i]));
  close(core.projectSphericalAngles(joint,[2,0,0])[0],45*rad);
  close(core.projectSphericalAngles(joint,[-2,0,0])[0],-30*rad);
});
test('mixed joint Jacobian columns follow joint/X/Y/Z variable order and match finite differences',()=>{
  const {chain,joint,bind} = spherical(['LIMITED','LOCKED','FREE']);
  chain.links.push(core.createIkAsset(['a','tip','goal']).chains[0].links[0]);
  chain.solver.variable_scales = [1,2,3];
  const runtime = core.createDlsRuntime(chain,[{position:[0,0,0],orientation:bind},{position:[.2,.5,0],orientation:[0,0,0,1]}],undefined,{position:[1,.2,.3],orientation:[0,0,0,1]}),
    values = [.3,.5,-.2], snapshot = runtime.evaluate(values), position = Array.from(snapshot.position),
    orientation = Array.from(snapshot.orientation), axes = snapshot.axes.map(v=>Array.from(v)), pivots = snapshot.pivots.map(v=>Array.from(v));
  assert.equal(runtime.dofCount,3);
  const eps = 1e-6;
  for (let i=0;i<3;i++) {
    const next = values.slice();next[i]+=eps;const sample=runtime.evaluate(next),axis=axes[i],p=pivots[i],lever=position.map((v,k)=>v-p[k]),
      column=[axis[1]*lever[2]-axis[2]*lever[1],axis[2]*lever[0]-axis[0]*lever[2],axis[0]*lever[1]-axis[1]*lever[0]],q=orientation;
    column.forEach((v,k)=>close((sample.position[k]-position[k])/eps,v,1e-6));
    // q' = 1/2 [spatial axis,0] q.
    const dq=[axis[0]*q[3]+axis[1]*q[2]-axis[2]*q[1],-axis[0]*q[2]+axis[1]*q[3]+axis[2]*q[0],axis[0]*q[1]-axis[1]*q[0]+axis[2]*q[3],-axis[0]*q[0]-axis[1]*q[1]-axis[2]*q[2]];
    dq.forEach((v,k)=>close((sample.orientation[k]-q[k])/eps,v/2,1e-6));
  }
  const first=runtime.localRotation(0,values);runtime.extractSeed([first,runtime.localRotation(1,values)]).forEach((v,i)=>close(v,values[i]));
});
test('spherical DLS caps each joint L2 step and accepts one scale per active variable',()=>{
  const {chain,runtime,target} = spherical();
  close(runtime.maxRotationIncrement([3,4,0]),5);
  target.mask=mask(['px','py','pz','rx','ry','rz']);
  const pose=runtime.evaluate([.4,-.3,.6]),goal={position:Array.from(pose.position),orientation:Array.from(pose.orientation)};
  chain.solver.max_translation_step=1000;chain.solver.max_rotation_step=1;chain.solver.iterations=1;runtime.configure(chain);
  const step=runtime.solve(goal,target);
  assert.equal(step.iterations,1);assert.ok(Math.hypot(...step.candidate)<=rad+1e-12);
  chain.solver.iterations=128;chain.solver.max_rotation_step=10;runtime.configure(chain);
  assert.equal(runtime.solve(goal,target).status,'SATISFIED');
  chain.solver.variable_scales=[1];runtime.configure(chain);
  assert.throws(()=>runtime.solve(goal,target),/variable_scales.*3/);
  chain.solver.variable_scales=[1,2,3];runtime.configure(chain);
  assert.throws(()=>runtime.solve(goal,target,[0]),/seed.*3/);
  chain.links[0].dof.rotation.y={state:'LOCKED'};
  assert.throws(()=>runtime.configure(chain),/layout changed/);
});
test('FREE_ROTATION preset without explicit DOF preserves three independent rotation variables',()=>{
  const {chain,joint,bind,runtime} = spherical();
  const explicit = runtime.evaluate([.2,-.3,.4]),position=Array.from(explicit.position),orientation=Array.from(explicit.orientation);
  delete joint.dof;
  const preset=core.createDlsRuntime(chain,[{position:[0,0,0],orientation:bind}],undefined,{position:[1,.2,.3],orientation:[0,0,0,1]}),actual=preset.evaluate([.2,-.3,.4]);
  assert.equal(preset.dofCount,3);assert.deepEqual(Array.from(actual.position),position);assert.deepEqual(Array.from(actual.orientation),orientation);
  preset.extractSeed([preset.localRotation(0,[.2,-.3,.4])]).forEach((v,i)=>close(v,[.2,-.3,.4][i]));
});
function translationChain(dof = { translation: {
  x: { state: "LIMITED", min: -32, max: 32 }, y: { state: "LIMITED", min: -16, max: 16 }, z: { state: "LOCKED" } } }) {
  const { chain } = single();
  const joint = chain.links[0];
  joint.type = "FREE_ROTATION";
  for (const key of ["axis", "reference_direction", "min", "max"]) delete joint[key];
  joint.dof = dof;
  chain.solver.variable_scales = (dof.rotation ? Object.values(dof.rotation).filter(a => a.state !== "LOCKED") : [])
    .concat(Object.values(dof.translation).filter(a => a.state !== "LOCKED")).map(() => 1);
  chain.solver.position_tolerance = .00016; chain.solver.orientation_tolerance = .001;
  const runtime = core.createDlsRuntime(chain, [{ position: [0, 0, 0], orientation: [0, 0, 0, 1] }], undefined,
    { position: [1, 0, 0], orientation: [0, 0, 0, 1] });
  const target = { mask: mask(["px", "py", "pz"]), weights: { position: 1, orientation: 1 } };
  return { chain, joint, runtime, target };
}
test('a translation joint slides along joint-frame axes in pixel units with a pure line-velocity column', () => {
  const { runtime } = translationChain();
  assert.equal(runtime.dofCount, 2);
  assert.deepEqual(Array.from(runtime.evaluate([0.5, -0.25]).position), [1.5, -0.25, 0]);
  assert.deepEqual(runtime.extractSeed(), [0, 0]);
  assert.equal(runtime.maxTranslationIncrement([3, 4, 0]), 5);
  // The limited interval is pixel/16, so the far target clamps to the authored block bounds.
  const target = { mask: mask(["px", "py", "pz"]), weights: { position: 1, orientation: 1 } };
  const far = runtime.solve({ position: [-10, 0, 0], orientation: [0, 0, 0, 1] }, target);
  assert.notEqual(far.status, "SATISFIED");
  far.candidate.forEach((v, i) => assert.ok(v >= [-2, -1][i] - 1e-12 && v <= [2, 1][i] + 1e-12));
  const snapshot = runtime.evaluate([0, 0]), axis = Array.from(snapshot.axes[1]);
  axis.forEach((v, i) => close(v, [0, 1, 0][i], 1e-12));
});
test('mixed rotation and translation DOFs solve together with rotation first in the variable vector', () => {
  const { chain, joint, target } = translationChain({
    rotation: { x: { state: "LOCKED" }, y: { state: "LOCKED" }, z: { state: "LIMITED", min: -90, max: 90 } },
    translation: { x: { state: "LIMITED", min: -32, max: 32 }, y: { state: "LOCKED" }, z: { state: "LOCKED" } },
  });
  joint.frame_orientation = core.quaternionFromDegrees([25, 35, 15]);
  const rt = core.createDlsRuntime(chain, [{ position: [0, 0, 0], orientation: core.quaternionFromDegrees([10, -30, 20]) }],
    undefined, { position: [1, 0, 0], orientation: [0, 0, 0, 1] });
  const pose = rt.evaluate([Math.PI / 6, 0.2]), goal = { position: Array.from(pose.position), orientation: [0, 0, 0, 1] };
  const result = rt.solve(goal, target);
  assert.equal(result.status, "SATISFIED");
  assert.ok(Math.abs(result.angles[0] - Math.PI / 6) < 1e-3);
  assert.ok(Math.abs(result.angles[1] - 0.2) < 1e-3);
  assert.ok(result.positionResidual < 1e-3);
});
test('DLS caps each joint translation L2 delta by max_translation_step in block units', () => {
  const { chain, runtime, target } = translationChain();
  chain.solver.max_translation_step = 8; // 8 px = 0.5 block
  chain.solver.iterations = 1; runtime.configure(chain);
  const result = runtime.solve({ position: [5, 3, 0], orientation: [0, 0, 0, 1] }, target);
  assert.equal(result.iterations, 1);
  assert.ok(Math.hypot(result.candidate[0], result.candidate[1]) <= 0.5 + 1e-12);
  chain.solver.variable_scales = [1]; runtime.configure(chain);
  assert.throws(() => runtime.solve({ position: [.1, 0, 0], orientation: [0, 0, 0, 1] }, target), /variable_scales.*2/);
});
test('one translation step budget covers the whole chain and zero rotation step keeps slides alive', () => {
  const { chain } = translationChain();
  const slider = { role: "b", type: "FREE_ROTATION", reference: "BIND", frame_orientation: [0, 0, 0, 1],
    dof: { translation: { x: { state: "LIMITED", min: -32, max: 32 }, y: { state: "LOCKED" }, z: { state: "LOCKED" } } } };
  chain.links.push(slider);
  chain.solver.variable_scales = [1, 1, 1];
  chain.solver.max_translation_step = 8; chain.solver.iterations = 1;
  const runtime = core.createDlsRuntime(chain, [{ position: [0, 0, 0], orientation: [0, 0, 0, 1] },
    { position: [1, 0, 0], orientation: [0, 0, 0, 1] }], undefined, { position: [1, 0, 0], orientation: [0, 0, 0, 1] });
  const target = { mask: mask(["px", "py", "pz"]), weights: { position: 1, orientation: 1 } };
  const step = runtime.solve({ position: [9, 6, 0], orientation: [0, 0, 0, 1] }, target);
  const squared = step.candidate.reduce((sum, v) => sum + v * v, 0);
  assert.ok(Math.sqrt(squared) <= 0.5 + 1e-12);
  // max_rotation_step=0 stops rotation without freezing the slides.
  chain.solver.max_rotation_step = 0; chain.solver.iterations = 64; runtime.configure(chain);
  const mixed = translationChain({
    rotation: { x: { state: "LOCKED" }, y: { state: "LOCKED" }, z: { state: "LIMITED", min: -90, max: 90 } },
    translation: { x: { state: "LIMITED", min: -32, max: 32 }, y: { state: "LOCKED" }, z: { state: "LOCKED" } },
  });
  mixed.chain.solver.max_rotation_step = 0; mixed.runtime.configure(mixed.chain);
  const slid = mixed.runtime.solve({ position: [2, 0, 0], orientation: [0, 0, 0, 1] }, mixed.target);
  assert.ok(Math.abs(slid.candidate[1]) > 1e-6);
  assert.equal(slid.candidate[0], 0);
});
test('translation projection clamps each LIMITED axis inside the line search', () => {
  const { chain, runtime, target } = translationChain();
  chain.solver.iterations = 64; runtime.configure(chain);
  const far = runtime.solve({ position: [-8, -7, 0], orientation: [0, 0, 0, 1] }, target);
  assert.notEqual(far.status, "SATISFIED");
  assert.equal(far.candidate[0], -2); assert.equal(far.candidate[1], -1);
});
test('constant channels resolve in the goal parent frame with translation and rotation', () => {
  const parentFrame = { position: [10, 0, 0], orientation: core.quaternionFromDegrees([0, 0, 90]), scale: 1 };
  const rigRoot = { position: [100, 0, 0], orientation: core.quaternionFromDegrees([0, 90, 0]), scale: 1 };
  const goal = { position: [7, 7, 7], orientation: [0, 0, 0, 1], scale: 1 };
  const target = {
    id: "goal_target",
    constant_channels: { px: true, py: false, pz: true, rx: false, ry: false, rz: false },
    constant_pose: { position: [16, 32, 48], orientation: core.quaternionFromDegrees([0, 0, 45]) },
  };
  // parentFrame * constant: rotZ90([1,2,3]) = [-2,1,3]; + [10,0,0] = [8,1,3]; py keeps goal 7.
  const composed = core.ikComposeTargetPose(goal, target, parentFrame);
  assert.deepEqual(composed.position, [8, 7, 3]);
  assert.deepEqual(composed.orientation, [0, 0, 0, 1]);
  assert.equal(composed.scale, 1);
  assert.notDeepEqual(composed.position, [1, 7, 3], "not absolute world constants");
  assert.notDeepEqual(core.ikComposeTargetPose(goal, target, rigRoot).position, composed.position,
    "not IK rig-root frame constants");
  target.constant_channels.rx = target.constant_channels.ry = target.constant_channels.rz = true;
  const oriented = core.ikComposeTargetPose(goal, target, parentFrame);
  const expected = core.quaternionFromDegrees([0, 0, 135]);
  oriented.orientation.forEach((v, i) => close(v, expected[i], 1e-9));
  assert.deepEqual(goal.position, [7, 7, 7]);
  assert.deepEqual(goal.orientation, [0, 0, 0, 1]);
  // Unchecked position axes and orientation follow the moved/rotated goal world pose.
  target.constant_channels = { px: true, py: false, pz: false, rx: false, ry: false, rz: false };
  const moved = { position: [50, 60, 70], orientation: core.quaternionFromDegrees([0, 0, 90]), scale: 1 };
  const followed = core.ikComposeTargetPose(moved, target, parentFrame);
  assert.deepEqual(followed.position, [8, 60, 70]);
  const movedQ = core.quaternionFromDegrees([0, 0, 90]);
  followed.orientation.forEach((v, i) => close(v, movedQ[i], 1e-9));
  // Absent or all-false channels return the input goal object unchanged.
  assert.equal(core.ikComposeTargetPose(goal, { id: "plain" }, parentFrame), goal);
  assert.equal(core.ikComposeTargetPose(goal, { id: "off",
    constant_channels: { px: false, py: false, pz: false, rx: false, ry: false, rz: false } }, parentFrame), goal);
});
test('constant target point follows its goal parent frame when the parent translates or rotates', () => {
  const goal = { position: [0, 0, 0], orientation: [0, 0, 0, 1], scale: 1 };
  const target = {
    id: "goal_target",
    constant_channels: { px: true, py: true, pz: true, rx: true, ry: true, rz: true },
    constant_pose: { position: [16, 32, 48], orientation: core.quaternionFromDegrees([0, 0, 45]) },
  };
  const parentA = { position: [0, 0, 0], orientation: [0, 0, 0, 1], scale: 1 };
  const parentB = { position: [20, 0, 0], orientation: core.quaternionFromDegrees([0, 0, 90]), scale: 1 };
  const a = core.ikComposeTargetPose(goal, target, parentA),
    b = core.ikComposeTargetPose(goal, target, parentB);
  assert.deepEqual(a.position, [1, 2, 3]);
  b.position.forEach((v, i) => close(v, [18, 1, 3][i], 1e-9));
  const expectedB = core.quaternionFromDegrees([0, 0, 135]);
  b.orientation.forEach((v, i) => close(v, expectedB[i], 1e-9));
  // Shared computed pose moves identically with a new parent world pose.
  const viaComputed = core.ikComputedTargetPoseWorld(goal, target, parentB);
  viaComputed.position.forEach((v, i) => close(v, b.position[i], 1e-9));
  viaComputed.orientation.forEach((v, i) => close(v, b.orientation[i], 1e-9));
});
test('constant pose capture uses the goal parent frame and switching channels never jumps', () => {
  const parentFrame = { position: [10, 20, 30], orientation: core.quaternionFromDegrees([0, 0, 90]), scale: 1 };
  const goal = { position: [14, 25, 36], orientation: core.quaternionFromDegrees([0, 0, 120]), scale: 1 };
  const offset = { position: [16, 0, 0], orientation: core.quaternionFromDegrees([0, 0, 30]) };
  const follow = core.ikComputedTargetPoseWorld(goal, { id: "goal_target", source_offset: offset });
  const captured = core.ikConstantPoseFromGoal(parentFrame, goal, offset);
  const target = {
    id: "goal_target",
    source_offset: offset,
    constant_channels: { px: true, py: true, pz: true, rx: true, ry: true, rz: true },
    constant_pose: captured,
  };
  const composed = core.ikComputedTargetPoseWorld(goal, target, parentFrame);
  composed.position.forEach((v, i) => close(v, follow.position[i], 1e-9));
  composed.orientation.forEach((v, i) => close(v, follow.orientation[i], 1e-9));
  // Enabling a single constant channel at capture time also matches the followed pose (no jump).
  target.constant_channels = { px: true, py: false, pz: false, rx: false, ry: false, rz: false };
  const single = core.ikComputedTargetPoseWorld(goal, target, parentFrame);
  single.position.forEach((v, i) => close(v, follow.position[i], 1e-9));
  single.orientation.forEach((v, i) => close(v, follow.orientation[i], 1e-9));
  // With an identity source_offset capture is the goal Group's local pose in its parent frame.
  const local = core.ikConstantPoseFromGoal(parentFrame, goal, { position: [0, 0, 0], orientation: [0, 0, 0, 1] });
  const asConstant = core.ikComputedTargetPoseWorld(goal, {
    id: "goal_target",
    constant_channels: { px: true, py: true, pz: true, rx: true, ry: true, rz: true },
    constant_pose: local,
  }, parentFrame);
  asConstant.position.forEach((v, i) => close(v, goal.position[i], 1e-9));
  asConstant.orientation.forEach((v, i) => close(v, goal.orientation[i], 1e-9));
});
test('computed target pose applies plain BONE source_offset without parent-frame constants', () => {
  const goal = { position: [1, 2, 3], orientation: core.quaternionFromDegrees([0, 0, 90]), scale: 2 };
  const target = {
    id: "goal_target",
    source_kind: "BONE",
    mode: "POSE",
    source_offset: { position: [16, 32, 0], orientation: core.quaternionFromDegrees([0, 0, 45]) },
  };
  const parentFrame = { position: [99, -8, 4], orientation: core.quaternionFromDegrees([0, 90, 0]), scale: 3 };
  const pose = core.ikComputedTargetPoseWorld(goal, target, parentFrame);
  // rotZ90([2,4,0]) = [-4,2,0] (scale 2); plus goal [1,2,3] = [-3,4,3]; orientation rotZ90*rotZ45 = rotZ135.
  pose.position.forEach((v, i) => close(v, [-3, 4, 3][i], 1e-9));
  const expected = core.quaternionFromDegrees([0, 0, 135]);
  pose.orientation.forEach((v, i) => close(v, expected[i], 1e-9));
  assert.equal(pose.scale, 2);
  // Plain target equals explicit compose of goal * offset.
  const offsetGoal = core.ikComputedTargetPoseWorld(goal, { id: "plain" }, parentFrame);
  assert.deepEqual(offsetGoal.position, [1, 2, 3]);
  assert.deepEqual(offsetGoal.orientation, goal.orientation);
  assert.equal(offsetGoal.scale, 2);
});
test('computed target pose mixes per-axis constants in the goal parent frame', () => {
  const goal = { position: [10, 20, 30], orientation: [0, 0, 0, 1], scale: 1 };
  const parentFrame = { position: [2, 0, 0], orientation: core.quaternionFromDegrees([0, 0, 90]), scale: 1 };
  const target = {
    id: "goal_target",
    source_offset: { position: [0, 0, 0], orientation: [0, 0, 0, 1] },
    constant_channels: { px: true, py: false, pz: true, rx: false, ry: false, rz: false },
    constant_pose: { position: [16, 0, 0], orientation: core.quaternionFromDegrees([0, 0, 45]) },
  };
  // parentFrame * constant: rotZ90([1,0,0]) = [0,1,0]; + [2,0,0] = [2,1,0]; x/z fixed, y follows goal.
  const mixed = core.ikComputedTargetPoseWorld(goal, target, parentFrame);
  assert.deepEqual(mixed.position, [2, 20, 0]);
  assert.deepEqual(mixed.orientation, [0, 0, 0, 1]);
  target.constant_channels.rx = target.constant_channels.ry = target.constant_channels.rz = true;
  const oriented = core.ikComputedTargetPoseWorld(goal, target, parentFrame);
  assert.deepEqual(oriented.position, [2, 20, 0]);
  const expected = core.quaternionFromDegrees([0, 0, 135]);
  oriented.orientation.forEach((v, i) => close(v, expected[i], 1e-9));
  // Source offset is rotated by the live goal and composed before constants.
  const offsetGoal = { position: [0, 0, 0], orientation: core.quaternionFromDegrees([0, 0, 90]), scale: 1 };
  target.source_offset = { position: [16, 0, 0], orientation: [0, 0, 0, 1] };
  const viaOffset = core.ikComputedTargetPoseWorld(offsetGoal, target, parentFrame);
  // goal*offset moves x=0,y=1,z=0; constants override x=2,z=0, keep y=1.
  assert.deepEqual(viaOffset.position, [2, 1, 0]);
  viaOffset.orientation.forEach((v, i) => close(v, expected[i], 1e-9));
  // And it agrees with the shared compose step used by the solver.
  const manual = core.ikComposeTargetPose(core.ikComputedTargetPoseWorld(offsetGoal,
    { id: "base", source_offset: target.source_offset }), target, parentFrame);
  assert.deepEqual(manual.position, viaOffset.position);
  manual.orientation.forEach((v, i) => close(v, viaOffset.orientation[i], 1e-9));
  // When the goal moves/rotates, only the non-constant channels follow it.
  const moved = { position: [50, 60, 70], orientation: core.quaternionFromDegrees([0, 0, 90]), scale: 1 };
  target.source_offset = { position: [0, 0, 0], orientation: [0, 0, 0, 1] };
  target.constant_channels = { px: false, py: true, pz: false, rx: false, ry: false, rz: false };
  const partial = core.ikComputedTargetPoseWorld(moved, target, parentFrame);
  assert.deepEqual(partial.position, [50, 1, 70]);
  const movedQ = core.quaternionFromDegrees([0, 0, 90]);
  partial.orientation.forEach((v, i) => close(v, movedQ[i], 1e-9));
});
test('constant_pose editable flags gate each position axis and the whole orientation unit', () => {
  assert.deepEqual(core.ikConstantPoseEditable({ px: true, py: false, pz: true, rx: false, ry: false, rz: false }),
    { position: [true, false, true], orientation: false });
  assert.deepEqual(core.ikConstantPoseEditable({ px: false, py: true, pz: false, rx: true, ry: true, rz: true }),
    { position: [false, true, false], orientation: true });
  assert.deepEqual(core.ikConstantPoseEditable(undefined), { position: [false, false, false], orientation: false });
  assert.deepEqual(core.ikConstantPoseEditable({ px: true, py: true, pz: true, rx: true, ry: true, rz: false }),
    { position: [true, true, true], orientation: false });
});
test('constant channels pin px/pz and orientation while py follows the goal in a solve', () => {
  const { runtime, target } = single(), angle = .4;
  target.mask = mask(["px", "py", "pz", "rx", "ry", "rz"]);
  target.constant_channels = { px: true, py: false, pz: true, rx: true, ry: true, rz: true };
  target.constant_pose = {
    position: [Math.cos(angle) * 16, 0, 0],
    orientation: core.quaternionFromDegrees([0, 0, angle * 180 / Math.PI]),
  };
  const goal = { position: [100, Math.sin(angle), 5], orientation: core.quaternionFromDegrees([0, 0, 90]) };
  const composed = core.ikComposeTargetPose(goal, target);
  composed.position.forEach((v, i) => close(v, [Math.cos(angle), Math.sin(angle), 0][i], 1e-12));
  const result = runtime.solve(composed, target);
  assert.equal(result.status, "SATISFIED");
  assert.ok(Math.abs(result.angles[0] - angle) < 1e-4);
  assert.ok(result.positionResidual < 1e-4);
  assert.ok(result.orientationResidual < 1e-3);
});
