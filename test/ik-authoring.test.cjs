const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const core = require("../kasuga_model_components.js");
const copy = value => JSON.parse(JSON.stringify(value));
const roles = ["j1", "j2", "j3", "j4", "j5", "j6", "tip", "goal"];
// Minimal DOM boundary for form events; no layout/Blockbench claims are made here.
class Node {
  constructor(tag) { this.tagName = tag; this.children = []; this.dataset = {}; this.attributes = {}; }
  append(...children) { children.forEach(child => { if (typeof child === "object") child.parentNode = this; this.children.push(child); }); }
  setAttribute(key, value) { this.attributes[key] = value; }
  removeAttribute(key) { delete this.attributes[key]; }
  querySelectorAll(tag) { return this.children.flatMap(child => typeof child !== "object" ? [] :
    [...(child.tagName === tag ? [child] : []), ...child.querySelectorAll(tag)]); }
  dispatchEvent(event) { this.oninput?.(event); }
  focus() { this.focused = true; }
  get lastElementChild() { return this.children.at(-1); }
  get valueAsNumber() { return this.value === "" ? NaN : Number(this.value); }
}
function fixture() {
  const groups = roles.map((role, i) => ({
    uuid: `10000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`, name: role,
    origin: [0, i * 8, 0], rotation: [0, 0, 0], export: true, children: [],
    kasuga_bone: { ik_role: role }, kasuga_components: {},
  }));
  groups.forEach((g, i) => { if (i > 0 && i < 7) { g.parent = groups[i - 1]; g.parent.children.push(g); } });
  groups[7].origin = [4, 32, 0];
  const asset = core.createIkAsset(roles);
  const axes = [[0, 1, 0], [0, 0, 1], [0, 0, 1], [1, 0, 0], [0, 0, 1], [1, 0, 0]];
  asset.chains[0].links.forEach((link, i) => { link.axis = axes[i]; link.reference_direction = i === 3 || i === 5 ? [0, 1, 0] : [1, 0, 0]; });
  asset.chains[0].effector_offset = { position: [1, 2, 3], orientation: core.quaternionFromDegrees([10, 20, 30]) };
  const ik = core.captureIk(asset, groups);
  const bones = groups.map(g => ({ ...g.kasuga_bone, id: g.uuid, name: g.name, parent: g.parent?.uuid ?? null,
    pivot: g.origin.slice(), rotation: g.rotation.slice(), components: {} }));
  return { groups, asset, ik, data: { version: 1, bones, emitters: [], lights: [], bindings: [], ik } };
}
function host(groups, metadata = {}) {
  class Group {
    constructor(data, uuid) { Object.assign(this, data, { uuid, children: [], rotation: data.rotation || [0, 0, 0], kasuga_bone: {}, kasuga_components: {} }); }
    init() { Group.all.push(this); return this; }
  }
  // Preserve native Group identity for sourceGroup / parent checks.
  groups.forEach(g => Object.setPrototypeOf(g, Group.prototype));
  Group.all = groups; Group.multi_selected = [];
  const errors = [], edits = [], dialogs = [];
  class Dialog {
    constructor(id, options) { Object.assign(this, options); dialogs.push(this); }
    show() { return this; }
    hide() {}
  }
  const context = vm.createContext({ Group, Locator: { all: [] },
    Plugin: { register() {} }, Project: { kasuga_metadata: copy(metadata) },
    Canvas: { updateAll() {} }, Blockbench: { showMessageBox: value => errors.push(value.message) },
    console: { error() {} },
    Dialog, guid: () => "30000000-0000-4000-8000-000000000001",
    Undo: { initEdit: aspects => edits.push(aspects), finishEdit() {} },
    document: { createElement: tag => new Node(tag), createTextNode: text => new Node("text") },
    Event: class { constructor(type) { this.type = type; } },
  });
  const source = fs.readFileSync(require.resolve("../kasuga_model_components.js"), "utf8");
  // Expose the actual host adapters without installing the unrelated editor GUI.
  vm.runInContext(source.replace('  Plugin.register("kasuga_model_components", {',
    '  globalThis.hostApi = {capture, hydrate, exportModel, commitLibIk, createLibIk, renderLibIk};\n  Plugin.register("kasuga_model_components", {'), context);
  return { api: context.hostApi, project: context.Project, groups: Group.all, errors, edits, dialogs };
}

test("lib IK schema generates complete six-hinge degree/pixel DLS settings independently", () => {
  const f = fixture();
  assert.equal(core.validate(f.data), f.data);
  assert.equal(f.asset.chains[0].links.length, 6);
  assert.deepEqual(Object.keys(f.asset.chains[0].solver).sort(), ["algorithm", "position_tolerance", "orientation_tolerance",
    "max_rotation_step", "total_step_budget", "iterations", "damping", "max_translation_step",
    "characteristic_length", "variable_scales", "seed_strategy"].sort());
  assert.deepEqual(f.asset.units, { length: "pixel", angle: "degree" });
  const other = core.createIkAsset(roles); other.chains[0].solver.variable_scales[0] = 4;
  assert.equal(core.createIkAsset(roles).chains[0].solver.variable_scales[0], 1);
  assert.throws(() => core.createIkAsset(roles.slice(1)), /six hinges/);
});

test("lib IK mapping follows UUID through rename and requires exact unique role keys", () => {
  const f = fixture(); f.groups[0].name = "renamed_joint";
  assert.deepEqual(core.captureIk(f.asset, f.groups).role_bindings, f.ik.role_bindings);
  for (const [change, error] of [
    [f => f.groups[1].kasuga_bone.ik_role = "j1", /duplicate role/],
    [f => f.groups[0].kasuga_bone.ik_role = "", /nonempty identifier/],
    [f => f.groups[0].export = false, /missing exported Group/],
    [f => f.groups[0].name = "  ", /name: nonempty/],
    [f => f.groups[1].name = "j1", /duplicate name/],
    [f => f.groups.push({ ...f.groups[0], export: false, uuid: "extra" }), /duplicate name/],
    [f => f.asset.roles.push("j1"), /duplicate role/],
    [f => f.groups[7].children.push({ type: "cube" }), /goal Group must be empty/],
  ]) { const bad = fixture(); change(bad); assert.throws(() => core.captureIk(bad.asset, bad.groups), error); }
  const extra = copy(f.data); extra.ik.role_bindings.extra = "extra";
  assert.throws(() => core.validate(extra), /ik.role_bindings.extra/);
  const missing = copy(f.data); delete missing.ik.role_bindings.j2;
  assert.throws(() => core.validate(missing), /keys must exactly equal/);
  const mismatch = copy(f.data); mismatch.ik.role_bindings.j1 = mismatch.bones[1].id;
  assert.throws(() => core.validate(mismatch), /UUID disagrees/);
});

test("lib IK validation names chain fields and rejects unsupported or malformed assets", () => {
  const changes = [
    [d => d.ik.asset.chains[0].links.reverse(), /chains.arm.links\[0\].*contiguous/],
    [d => d.bones[3].parent = d.bones[1].id, /chains.arm.links.*contiguous/],
    [d => d.bones[3].parent = d.bones[4].id, /chains.arm.links: parent cycle/],
    [d => d.ik.asset.chains[0].links[0].min = 181, /chains.arm.links\[0\].*min\/max/],
    [d => d.ik.asset.chains[0].links[0].axis = [0, 2, 0], /chains.arm.links\[0\].*axis.*normalized/],
    [d => d.ik.asset.chains[0].links[0].reference_direction = [0, 1, 0], /reference_direction.*orthogonal/],
    [d => d.ik.asset.chains[0].links[0].type = "PRISMATIC", /type.*HINGE/],
    [d => d.ik.asset.chains[0].links[0].type = "ROTOR", /type.*HINGE/],
    [d => d.ik.asset.chains[0].links[0].reference = "INPUT", /reference.*BIND/],
    [d => d.ik.asset.chains[0].terminal_joint = {}, /terminal_joint.*unsupported/],
    [d => d.ik.asset.diamonds = [{}], /diamonds.*unsupported/],
    [d => d.ik.asset.chains[0].failure_policy = "RESET", /failure_policy/],
    [d => d.ik.asset.chains[0].pose_policy = "OVERRIDE", /pose_policy/],
    [d => delete d.ik.asset.chains[0].solver.damping, /solver.damping/],
    [d => d.ik.asset.chains[0].solver.iterations = 1.5, /solver.iterations.*integer/],
    [d => d.ik.asset.chains[0].solver.total_step_budget = 0, /solver.total_step_budget/],
    [d => d.ik.asset.chains[0].solver.variable_scales.pop(), /solver.variable_scales/],
    [d => d.ik.asset.chains[0].solver.seed_strategy = "random", /solver.seed_strategy/],
    [d => d.ik.asset.chains[0].effector_offset.orientation = [0, 0, 0, 0], /effector_offset.orientation/],
    [d => d.ik.asset.targets[0].mask.rx = 1, /mask.rx.*boolean/],
    [d => d.ik.asset.targets[0].weights.orientation = -1, /weights.orientation/],
    [d => d.bones[7].parent = d.bones[2].id, /source_role.*independent/],
    [d => d.ik.asset.targets[0].source_kind = "EXTERNAL", /only POSE \/ BONE/],
    [d => d.bones[6].components.ik = {}, /cannot mix legacy/],
    [d => d.ik.asset.unrecognized = {}, /unrecognized.*unsupported/],
  ];
  for (const [change, error] of changes) { const d = fixture().data; change(d); assert.throws(() => core.validate(d), error); }
});

test("lib IK collects tip ancestors then reverses them and validates rotated parents", () => {
  const f = fixture();
  assert.deepEqual(core.collectIkChain(f.data.bones, f.data.bones[0].id, f.data.bones[6].id).map(b => b.ik_role), roles.slice(0, 6));
  const mount = { id: "mount", name: "mount", parent: null, pivot: [2, 1, 0], rotation: [0, 45, 0], components: {} };
  f.data.bones[0].parent = mount.id; f.data.bones.push(mount);
  assert.equal(core.validate(f.data), f.data);
  assert.throws(() => core.collectIkChain(f.data.bones, f.data.bones[7].id, f.data.bones[6].id), /root.*ancestor/);
});

test("lib IK capture/hydrate roundtrip restores roles strictly by UUID without partial mutation", () => {
  const f = fixture(); f.groups.forEach(g => { g.kasuga_bone = {}; });
  f.groups[0].name = "renamed";
  assert.deepEqual(core.hydrateIk(f.ik, f.groups), f.ik);
  assert.deepEqual(core.captureIk(f.asset, f.groups), f.ik);
  const before = f.groups.map(g => copy(g.kasuga_bone));
  f.groups[1].uuid = "changed-uuid";
  assert.throws(() => core.hydrateIk(f.ik, f.groups), /j2: missing UUID.*explicit rebinding/);
  assert.deepEqual(f.groups.map(g => g.kasuga_bone), before);
});

test("actual capture/hydrate/exportModel adapters preserve asset and native JSON backups", () => {
  const f = fixture(), h = host(f.groups, { ik: f.ik });
  const first = copy(h.api.capture()); assert.deepEqual(first.ik, f.ik);
  const model = { meta: { format_version: "5.0" }, elements: [], groups: [], unhandled_root_fields: { vendor: 42 } };
  h.api.exportModel("bbmodel", { model });
  assert.deepEqual(copy(model.kasuga_lib.ik), f.ik);
  assert.deepEqual(copy(model.unhandled_root_fields.kasuga_lib), copy(model.kasuga_lib));
  assert.equal(model.unhandled_root_fields.vendor, 42);
  assert.deepEqual(model.elements, []);
  assert.ok(model.kasuga_lib.bones.every(b => !b.components.ik));
  assert.ok(h.groups.every(g => !g.kasuga_components.ik));
  h.groups.forEach(g => { g.kasuga_bone = {}; }); h.project.kasuga_metadata = {};
  h.api.hydrate(copy(core.readExtension(model, "bbmodel")), "bbmodel");
  assert.deepEqual(h.errors, []);
  assert.deepEqual(copy(h.api.capture()), first);
  const savedWithoutPlugin = { unhandled_root_fields: copy(model.unhandled_root_fields) };
  assert.deepEqual(core.readExtension(savedWithoutPlugin, "bbmodel"), copy(model.kasuga_lib));
  assert.equal(core.readExtension({ kasuga_lib: { root: true }, ...savedWithoutPlugin }, "bbmodel").root, true);
  assert.throws(() => h.api.exportModel("bbmodel", { model: {}, options: { collection: true } }), /完整模型/);
  h.groups[1].export = false;
  assert.throws(() => h.api.exportModel("bbmodel", { model: {} }), /j2.*missing exported/);
});

test("actual hydrate never creates or name-matches replacement Groups for lib IK", () => {
  const f = fixture(), h = host(f.groups);
  h.groups[1].uuid = "different-uuid-with-same-name";
  const count = h.groups.length;
  h.api.hydrate(f.data, "bbmodel");
  assert.equal(h.groups.length, count);
  assert.match(h.errors[0], /missing native Group UUID/);
  assert.ok(h.project.kasuga_metadata.ik);
  assert.throws(() => h.api.capture(), /missing native Group UUID/);
});

test("IK orientation controls preserve nonzero quaternion offsets and frame rotations", () => {
  for (const degrees of [[0, 0, 0], [10, 20, 30], [-45, 60, 120], [0, 90, 0]]) {
    const q = core.quaternionFromDegrees(degrees), roundtrip = core.quaternionFromDegrees(core.degreesFromQuaternion(q));
    assert.ok(Math.abs(q.reduce((sum, v, i) => sum + v * roundtrip[i], 0)) > 1 - 1e-9);
  }
});

test("explicit authoring rebind clears hydration failure and invalid edits are atomic", () => {
  const f = fixture(), h = host(f.groups);
  h.groups[1].uuid = "changed-uuid";
  h.api.hydrate(f.data, "bbmodel");
  assert.ok(h.project.kasuga_ik_hydration_error);
  const rebound = copy(f.ik); rebound.role_bindings.j2 = "changed-uuid";
  h.api.commitLibIk(rebound);
  assert.equal(h.project.kasuga_ik_hydration_error, undefined);
  assert.equal(h.api.capture().ik.role_bindings.j2, "changed-uuid");
  assert.equal(h.edits.length, 1);
  assert.equal(h.edits[0].kasuga_metadata, true);
  const before = copy(h.api.capture());
  const invalid = copy(rebound); invalid.asset.chains[0].links[2].min = 200;
  assert.throws(() => h.api.commitLibIk(invalid), /min\/max/);
  assert.deepEqual(copy(h.api.capture()), before);
  assert.equal(h.edits.length, 1);
});

test("six-joint authoring creates one native empty goal and includes it in Undo", () => {
  const f = fixture(), h = host(f.groups.slice(0, 7));
  h.groups.forEach(g => { g.kasuga_bone = {}; });
  h.api.createLibIk();
  h.dialogs[0].onConfirm({id: "created_arm", base: h.groups[0].uuid, tip: h.groups[6].uuid, goal: ""});
  assert.deepEqual(h.errors, []);
  assert.equal(h.groups.length, 8);
  assert.equal(h.groups[7].name, "created_arm_goal");
  assert.deepEqual(h.groups[7].children, []);
  assert.equal(h.groups[7].parent, undefined);
  assert.equal(h.edits[0].groups.length, 8);
  assert.equal(h.edits[0].outliner, true);
  assert.equal(h.api.capture().ik.asset.chains[0].links.length, 6);
  assert.ok(h.groups.every(g => !g.kasuga_components.ik));
});

test("checked-in six-hinge bbmodel is a real export with the same root and backup asset", () => {
  const model = JSON.parse(fs.readFileSync(require.resolve("../examples/ik-six-hinge.bbmodel"), "utf8"));
  assert.deepEqual(model.unhandled_root_fields.kasuga_lib, model.kasuga_lib);
  assert.equal(core.validate(model.kasuga_lib), model.kasuga_lib);
  const groups = model.groups.map(g => ({ ...g, children: [] }));
  const byId = new Map(groups.map(g => [g.uuid, g]));
  const link = (entries, parent) => entries.forEach(entry => {
    if (typeof entry === "string") { parent.children.push({type: "cube"}); return; }
    const group = byId.get(entry.uuid); group.parent = parent;
    if (parent) parent.children.push(group);
    link(entry.children || [], group);
  });
  link(model.outliner);
  const h = host(groups);
  h.api.hydrate(model.kasuga_lib, "bbmodel");
  assert.deepEqual(h.errors, []);
  const exported = { elements: copy(model.elements) };
  h.api.exportModel("bbmodel", {model: exported});
  assert.deepEqual(copy(exported.kasuga_lib.ik), model.kasuga_lib.ik);
  assert.deepEqual(exported.elements, model.elements);
});

test("authoring form commits independent role, axis, limit, offset, mask and solver edits", () => {
  const f = fixture(), h = host(f.groups, {ik: f.ik}), root = new Node("section");
  assert.equal(h.api.renderLibIk(root), true);
  const form = root.querySelectorAll("form")[0];
  const row = root.querySelectorAll("fieldset").find(n => n.children[0].textContent === "1. j1 · HINGE");
  const control = (parent, label, tag = "input") => parent.querySelectorAll("label").find(n => n.textContent === label)
    .parentNode.children.find(n => n.tagName === tag);
  const edit = (node, value) => { node.value = value; node.oninput(); };
  edit(control(row, "role（与骨骼名称独立）"), "shoulder");
  edit(control(row, "轴预设", "select"), "X");
  const reference = row.querySelectorAll("fieldset").find(n => n.children[0].textContent.startsWith("reference_direction"));
  const referenceInputs = reference.querySelectorAll("input");
  edit(referenceInputs[0], "0"); edit(referenceInputs[1], "1");
  edit(control(row, "min / °"), "-30"); edit(control(row, "max / °"), "60");
  edit(control(root, "阻尼"), "0.25");
  const mask = control(root, "mask.rz"); mask.checked = false; mask.oninput();
  form.onsubmit({preventDefault() {}});
  assert.equal(h.edits.length, 1);
  const result = h.api.capture().ik;
  assert.equal(result.asset.chains[0].root, "shoulder");
  assert.equal(result.asset.chains[0].links[0].role, "shoulder");
  assert.deepEqual(copy(result.asset.chains[0].links[0].axis), [1,0,0]);
  assert.deepEqual(copy(result.asset.chains[0].links[0].reference_direction), [0,1,0]);
  assert.equal(result.asset.chains[0].links[0].min, -30);
  assert.equal(result.asset.chains[0].links[0].max, 60);
  assert.equal(result.asset.chains[0].solver.damping, 0.25);
  assert.equal(result.asset.targets[0].mask.rz, false);
  assert.equal(result.role_bindings.shoulder, f.groups[0].uuid);
  assert.equal(result.role_bindings.j1, undefined);
  assert.deepEqual(copy(result.asset.chains[0].effector_offset), f.asset.chains[0].effector_offset);
  assert.equal(f.groups[0].kasuga_bone.ik_role, "shoulder");
});
