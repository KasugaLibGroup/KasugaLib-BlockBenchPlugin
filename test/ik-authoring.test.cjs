const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const core = require("../kasuga_model_components.js");
const copy = value => JSON.parse(JSON.stringify(value));
const roles = ["j1", "j2", "j3", "j4", "j5", "j6", "tip", "goal"];
// Minimal DOM boundary for form events; no layout/Blockbench claims are made here.
class Node {
  static all = [];
  constructor(tag) { this.tagName = tag; this.children = []; this.dataset = {}; this.attributes = {};
    this.style = { setProperty: (key, value) => { this.style[key] = value; } }; Node.all.push(this); }
  append(...children) { children.forEach(child => { if (typeof child === "object") child.parentNode = this; this.children.push(child); }); }
  setAttribute(key, value) { this.attributes[key] = value; }
  removeAttribute(key) { delete this.attributes[key]; }
  remove() { const parent=this.parentNode;if(parent){const i=parent.children.indexOf(this);if(i>=0)parent.children.splice(i,1)}this.parentNode=undefined; }
  replaceChildren(...nodes) { this.children = nodes.filter(n => typeof n === "object"); nodes.forEach(n => { if (typeof n === "object") n.parentNode = this; }); }
  after(...nodes) { const parent=this.parentNode,i=parent.children.indexOf(this);nodes.forEach(node=>{node.parentNode=parent});parent.children.splice(i+1,0,...nodes); }
  querySelector(tag) { return this.querySelectorAll(tag)[0]; }
  contains(node) { return this.children.includes(node) || this.children.some(child => child.contains?.(node)); }
  querySelectorAll(tag) { return this.children.flatMap(child => typeof child !== "object" ? [] :
    [...((tag.startsWith(".") ? (child.className || "").split(" ").includes(tag.slice(1)) : child.tagName === tag) ? [child] : []), ...child.querySelectorAll(tag)]); }
  dispatchEvent(event) { this.oninput?.(event); }
  focus() { this.focused = true; }
  get lastElementChild() { return this.children.at(-1); }
  get valueAsNumber() { return this.value === "" ? NaN : Number(this.value); }
}
function fixture() {
  const groups = roles.map((role, i) => ({
    uuid: `10000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`, name: role,
    origin: [0, i * 8, 0], rotation: [0, 0, 0], export: true, children: [],
    lattice_bone: { ik_role: role }, lattice_components: {},
  }));
  groups.forEach((g, i) => { if (i > 0 && i < 7) { g.parent = groups[i - 1]; g.parent.children.push(g); } });
  groups[7].origin = [4, 32, 0];
  const asset = core.createIkAsset(roles);
  const axes = [[0, 1, 0], [0, 0, 1], [0, 0, 1], [1, 0, 0], [0, 0, 1], [1, 0, 0]];
  asset.chains[0].links.forEach((link, i) => { link.axis = axes[i]; link.reference_direction = i === 3 || i === 5 ? [0, 1, 0] : [1, 0, 0]; });
  asset.chains[0].effector_offset = { position: [1, 2, 3], orientation: core.quaternionFromDegrees([10, 20, 30]) };
  const ik = core.captureIk(asset, groups);
  const bones = groups.map(g => ({ ...g.lattice_bone, id: g.uuid, name: g.name, parent: g.parent?.uuid ?? null,
    pivot: g.origin.slice(), rotation: g.rotation.slice(), components: {} }));
  return { groups, asset, ik, data: { version: 1, bones, emitters: [], lights: [], bindings: [], ik } };
}
function ikGroups(defs) {
  const groups = defs.map((def, i) => ({
    uuid: def.uuid || `80000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`,
    name: def.name, origin: def.origin || [0, i * 8, 0], rotation: [0, 0, 0],
    export: true, children: [], lattice_bone: def.role ? { ik_role: def.role } : {}, lattice_components: {},
  }));
  const byName = new Map(defs.map((def, i) => [def.name, groups[i]]));
  defs.forEach((def, i) => {
    if (!def.parent) return;
    const parent = byName.get(def.parent);
    if (!parent) throw Error("missing test parent " + def.parent);
    groups[i].parent = parent; parent.children.push(groups[i]);
  });
  return groups;
}
function multiIk(specs, groups) {
  const assets = specs.map((spec) => {
    const asset = core.createIkAsset([...spec.links, spec.tip, spec.goal], spec.id);
    asset.roles = [...new Set(asset.roles)];
    spec.mutate?.(asset.chains[0]);
    return asset;
  });
  const asset = assets[0];
  for (const next of assets.slice(1)) {
    asset.chains.push(...next.chains);
    asset.targets.push(...next.targets);
    asset.roles = [...new Set([...asset.roles, ...next.roles])];
  }
  return core.captureIk(asset, groups);
}
function ikData(ik, groups) {
  return { version: 1, bones: groups.map(g => ({ ...g.lattice_bone, id: g.uuid, name: g.name,
    parent: g.parent?.uuid ?? null, pivot: g.origin.slice(), rotation: g.rotation.slice(), components: {} })),
    emitters: [], lights: [], bindings: [], ik: copy(ik) };
}
function overheadScenario() {
  const groups = ikGroups([
    { name: "arm1_j", role: "arm1_j" },
    { name: "slide", role: "slide", parent: "arm1_j" },
    { name: "arm_tip", role: "arm_tip", parent: "slide" },
    { name: "cantilever", role: "cantilever", parent: "slide" },
    { name: "goal1", role: "goal1" },
    { name: "outer_w", role: "outer_w" },
    { name: "attach_tip", role: "attach_tip", parent: "outer_w" },
    { name: "goal2", role: "goal2", parent: "outer_w" },
    { name: "internal_j", role: "internal_j" },
    { name: "internal_tip", role: "internal_tip", parent: "internal_j" },
  ]);
  const specs = [
    { id: "arm1", links: ["arm1_j", "slide"], tip: "arm_tip", goal: "goal1",
      mutate: chain => {
        chain.links[1] = { role: "slide", type: "PRISMATIC", reference: "BIND",
          frame_orientation: [0, 0, 0, 1], axis: [1, 0, 0], min: -10, max: 10 };
      } },
    { id: "attach", links: ["outer_w"], tip: "attach_tip", goal: "cantilever" },
    { id: "internal", links: ["internal_j"], tip: "internal_tip", goal: "goal2" },
  ];
  return { groups, specs };
}
function host(groups, metadata = {}) {
  const BarItems={},Toolbars={};
  class NumSlider {
    constructor(id,options) {
      this.id=id;this.get=options.get;this.change=options.change;this.onBefore=options.onBefore;this.onAfter=options.onAfter;
      this.node=Object.assign(new Node("div"),{className:"tool wide widget nslide_tool is_colored"});this.node.setAttribute("toolbar_item",id);
      this.node.style.setProperty("--corner-color","var(--color-axis-"+options.color+")");
      this.input=Object.assign(new Node("div"),{className:"nslide"});this.input.oninput=()=>this.change(()=>Number(this.input.value));this.node.append(this.input);BarItems[id]=this;
    }
    update(){this.value=this.get();this.input.value=this.input.textContent=String(this.value)}
    setWidth(width){this.width=width}
    delete(){delete BarItems[this.id]}
  }
  class Toolbar {
    constructor(options){Object.assign(this,options);this.node=Object.assign(new Node("div"),{className:"toolbar"});this.content=Object.assign(new Node("div"),{className:"content"});this.node.append(this.content);this.children.forEach(s=>this.content.append(s.node));Toolbars[this.id]=this}
    update(){this.children.forEach(slider=>slider.update())}
    remove(slider){this.children=this.children.filter(s=>s!==slider)}
  }
  const panel={toolbars:[],addToolbar(toolbar,anchorId){const anchor=Node.all.findLast(n=>n.attributes.toolbar_id===anchorId && n.parentNode);toolbar.label_node=Object.assign(new Node("p"),{className:"panel_toolbar_label",textContent:toolbar.name});anchor.after(toolbar.label_node,toolbar.node);this.toolbars.push(toolbar)}};
  class Group {
    constructor(data, uuid) { Object.assign(this, data, { uuid, children: [], rotation: data.rotation || [0, 0, 0], lattice_bone: {}, lattice_components: {} }); }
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
  // A component boundary shim: native widget behavior is verified in the real host.
  class Vue {
    static component() { return {options:{template:"native-tree-boundary"}}; }
    static compile() { return {staticRenderFns:[],render(h) {
      const node=this.node;
      return h("li",{staticClass:"outliner_node",class:{parent_li:!!node.children?.length},attrs:{id:node.uuid},style:{"--indentation":this.depth}},[
        h("div",{staticClass:"outliner_object",class:{selected:node.selected},on:{click:()=>node.clickSelect(),contextmenu:()=>node.showContextMenu()}},[
          h("i",{staticClass:"icon-open-state fa",class:node.isOpen ? "fa-angle-down":"fa-angle-right",on:{click:()=>{node.isOpen=!node.isOpen}}}),
          h("dynamic-icon",{props:{icon:node.icon}}),h("input",{staticClass:"cube_name tab_target",attrs:{disabled:true},domProps:{value:node.name},on:{input:event=>{node.name=event.target.value}}}),
        ]),
        h("ul",{attrs:{hidden:!node.isOpen}},(node.children || []).map(child=>h(this.$options.components["vue-tree-item"],{props:{node:child,depth:this.depth+1,options:this.options}}))),
      ]);
    }}; }
    constructor(options) {
      this.options = options; Object.assign(this, options.data()); this.$refs = {};
      this.childComponents=[];
      for (const [name,method] of Object.entries(options.methods || {})) this[name] = method.bind(this);
    }
    $nextTick(fn) { fn(); }
    $destroy() {this.childComponents.forEach(child=>child.$options.beforeDestroy?.call(child))}
    $mount(container) {
      const classes = value => typeof value === "string" ? value : Array.isArray(value) ? value.map(classes).filter(Boolean).join(" ")
        : Object.keys(value || {}).filter(key => value[key]).join(" ");
      const h = (tag,data,children) => {
        if (Array.isArray(data) || typeof data === "string" || typeof data === "number") { children = data; data = {}; }
        data ||= {};
        if(typeof tag === "object") {
          const instance = {...data.props,$options:tag,$emit:(event,value)=>data.on?.[event]?.(value)};
          if(tag.mounted){instance.panel ||= panel;this.childComponents.push(instance)}
          const node=tag.render.call(instance,h);
          instance.$el=node;tag.mounted?.call(instance);
          const apply = child => {
            if(child.data?.staticClass || child.data?.class) child.className = classes([child.data?.staticClass,child.data?.class]);
            for(const [key,value] of Object.entries(child.data?.attrs || {})) {
              child.setAttribute(key,value);if(key.startsWith("data-"))child.dataset[key.slice(5).replace(/-([a-z])/g,(_,c)=>c.toUpperCase())]=value;
              else child[key]=value;
            }
            if(!["numeric-input","select-input"].includes(child.tag))for(const [key,fn] of Object.entries(child.data?.on || {}))child["on"+key]=event=>fn(event || {target:child});
            child.children.forEach(apply);
          };apply(node);return node;
        }
        let node;
        if (tag === "numeric-input") {
          const control = new context.Interface.CustomElements.NumericInput("", {...data.props,onChange:data.on.input});
          node = control.node;
        } else if (tag === "select-input") {
          node = Object.assign(new Node("div"),{className:"bb-select",value:data.props.value});
          node.oninput = () => data.on.input(node.value);
        } else if (tag === "dynamic-icon") node = Object.assign(new Node("i"),{textContent:data.props.icon});
        else node = new Node(tag);
        node.data = data; node.tag = tag;
        if (tag === "dynamic-icon") node.componentOptions = {tag};
        if (data.staticClass || data.class) node.className = classes([data.staticClass,data.class]);
        for (const [key,value] of Object.entries(data.attrs || {})) {
          node.setAttribute(key,value); if (key.startsWith("data-")) node.dataset[key.slice(5).replace(/-([a-z])/g,(_,c)=>c.toUpperCase())] = value;
          else node[key === "for" ? "htmlFor" : key] = value;
        }
        Object.assign(node,data.domProps || {});
        for(const [key,value] of Object.entries(data.style || {})) node.style.setProperty(key,value);
        if (!["numeric-input","select-input"].includes(tag)) for(const [key,fn] of Object.entries(data.on || {})) node["on"+key] = event => fn(event || {target:node});
        if (typeof children === "string") node.textContent = children;
        else if (Array.isArray(children)) node.append(...children.flat().filter(Boolean));
        if (data.ref) this.$refs[data.ref] = node;
        return node;
      };
      this.$el = this.options.render.call(this,h);container.append(this.$el);this.options.mounted?.call(this);return this;
    }
  }
  const modeSwitches = [];
  const Modes = { id: "kasuga_ik_mode", edit: false, options: { edit: { select() { modeSwitches.push("edit"); } } } };
  class Action {
    constructor(id, options) { Object.assign(this, { id, ...options }); this.node = new Node("div"); BarItems[id] = this; }
    update() {}
    delete() { delete BarItems[this.id]; }
  }
  class Menu { constructor(structure) { this.structure = structure; } open() {} }
  const Language = { data: {}, addTranslations(language, entries) { Object.assign(this.data, entries); } };
  const context = vm.createContext({ Group, Locator: { all: [] }, Modes,
    Vue,NumSlider,Toolbar,BarItems,Toolbars,Action,Menu,Language,
    Plugin: { register() {} }, Project: { lattice_metadata: copy(metadata) },
    Canvas: { updateAll() {} }, Blockbench: { showMessageBox: value => errors.push(value.message), getIconNode: name => Object.assign(new Node("i"), {textContent: name}) },
    console: { error() {} },
    Dialog, guid: () => "30000000-0000-4000-8000-000000000001",
    Undo: { initEdit: aspects => edits.push(aspects), finishEdit() {},cancelEdit(){} },
    document: { createElement: tag => new Node(tag), createElementNS: (_, tag) => new Node(tag), createTextNode: text => new Node("text") },
    Interface: { CustomElements: { NumericInput: class {
      constructor(id, options) {
        this.node = Object.assign(new Node("div"), {className: "numeric_input"});
        this.input = Object.assign(new Node("input"), {id, value: String(options.value)});
        this.input.oninput = () => options.onChange(Number(this.input.value));
        this.slider = Object.assign(new Node("div"), {className: "numeric_input_slider"});
        this.node.append(this.input, this.slider);
      }
      get value() { return Number(this.input.value); }
      set value(next) { this.input.value = String(next); }
    } } },
    Event: class { constructor(type) { this.type = type; } },
  });
  const source = fs.readFileSync(require.resolve("../kasuga_model_components.js"), "utf8");
  // Expose the actual host adapters without installing the unrelated editor GUI.
  vm.runInContext(source.replace('  Plugin.register("kasuga_model_components", {',
    '  globalThis.hostApi = {capture, hydrate, exportModel, commitLibIk, createLibIk, renderLibIk, createLibIkPreviewRow, syncLibIkPreviewRow, nativeIkOutlinerCss, mountCoordinateToolbar,coordinateTransaction,disposeCoordinateToolbars,syncLibIkSelectionFromOutliner,updateIkArrows,clearIkArrows,refreshConfig,setConfigPanel:value=>{configPanel=value}};\n  Plugin.register("kasuga_model_components", {'), context);
  return { api: context.hostApi, project: context.Project, groups: Group.all, Group, Modes, modeSwitches, errors, edits, dialogs, document: context.document,BarItems,Toolbars,panel };
}

test("lib IK schema generates matching degree/pixel DLS settings for any chain length", () => {
  const f = fixture();
  assert.equal(core.validate(f.data), f.data);
  assert.equal(f.asset.chains[0].links.length, 6);
  assert.deepEqual(Object.keys(f.asset.chains[0].solver).sort(), ["algorithm", "position_tolerance", "orientation_tolerance",
    "max_rotation_step", "total_step_budget", "iterations", "damping", "max_translation_step",
    "characteristic_length", "variable_scales", "seed_strategy"].sort());
  assert.deepEqual(f.asset.units, { length: "pixel", angle: "degree" });
  const other = core.createIkAsset(roles); other.chains[0].solver.variable_scales[0] = 4;
  assert.equal(core.createIkAsset(roles).chains[0].solver.variable_scales[0], 1);
  const short = core.createIkAsset(roles.slice(0, 5));
  assert.equal(short.chains[0].links.length, 3);
  assert.deepEqual(short.chains[0].solver.variable_scales, [1, 1, 1]);
  assert.throws(() => core.createIkAsset(roles.slice(0, 2)), /1 to 32 hinges/);
  assert.throws(() => core.createIkAsset(Array.from({ length: core.IK_MAX_HINGES + 3 }, (_, i) => "r" + i)), /1 to 32 hinges/);
});

test("lib IK mapping follows UUID through rename and requires exact unique role keys", () => {
  const f = fixture(); f.groups[0].name = "renamed_joint";
  assert.deepEqual(core.captureIk(f.asset, f.groups).role_bindings, f.ik.role_bindings);
  for (const [change, error] of [
    [f => f.groups[1].lattice_bone.ik_role = "j1", /duplicate role/],
    [f => f.groups[0].lattice_bone.ik_role = "", /nonempty identifier/],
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
    [d => d.ik.asset.chains[0].links[0].type = "SWING_TWIST", /type.*HINGE/],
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
    [d => d.bones[7].parent = d.bones[2].id, /chain dependency cycle arm -> arm/],
    [d => d.ik.asset.targets[0].source_kind = "EXTERNAL", /only POSE \/ BONE/],
    [d => d.bones[6].components.ik = {}, /cannot mix legacy/],
    [d => d.ik.asset.unrecognized = {}, /unrecognized.*unsupported/],
  ];
  for (const [change, error] of changes) { const d = fixture().data; change(d); assert.throws(() => core.validate(d), error); }
});

test("IK goals may be empty Groups at any hierarchy depth", () => {
  const f = fixture();
  const outer = { uuid: "90000000-0000-4000-8000-000000000001", name: "outer_mount", parent: null,
    origin: [0, 0, 0], rotation: [0, 0, 0], export: true, children: [], lattice_bone: {}, lattice_components: {} };
  const mount = { uuid: "90000000-0000-4000-8000-000000000002", name: "mount", parent: outer,
    origin: [0, 0, 0], rotation: [0, 0, 0], export: true, children: [f.groups[7]], lattice_bone: {}, lattice_components: {} };
  outer.children.push(mount); f.groups[7].parent = mount; f.groups.push(outer, mount);
  const ik = core.captureIk(f.asset, f.groups), data = ikData(ik, f.groups);
  assert.equal(ik.role_bindings.goal, f.groups[7].uuid);
  assert.deepEqual(core.validate(data), data);
});

test("overhead-line chain dependencies accept topological order and reject wrong order", () => {
  const { groups, specs } = overheadScenario();
  const ik = multiIk(specs, groups), data = ikData(ik, groups);
  assert.deepEqual(ik.asset.chains.map(chain => chain.id), ["arm1", "attach", "internal"]);
  assert.deepEqual(core.validate(data), data);
  assert.throws(() => multiIk([specs[0], specs[2], specs[1]], groups),
    /chain internal depends on attach; chain attach must be declared before chain internal/);
  assert.throws(() => multiIk([specs[1], specs[0], specs[2]], groups),
    /chain attach depends on arm1; chain arm1 must be declared before chain attach/);
});

test("IK target dependency cycles report the full chain path", () => {
  const direct = ikGroups([
    { name: "self_j", role: "self_j" },
    { name: "self_tip", role: "self_tip", parent: "self_j" },
  ]);
  assert.throws(() => multiIk([{ id: "self", links: ["self_j"], tip: "self_tip", goal: "self_j" }], direct),
    /chain dependency cycle self -> self/);
  const subgroup = ikGroups([
    { name: "sub_j", role: "sub_j" },
    { name: "sub_tip", role: "sub_tip", parent: "sub_j" },
    { name: "sub_goal", role: "sub_goal", parent: "sub_j" },
  ]);
  assert.throws(() => multiIk([{ id: "sub", links: ["sub_j"], tip: "sub_tip", goal: "sub_goal" }], subgroup),
    /chain dependency cycle sub -> sub/);
  const mutual = ikGroups([
    { name: "a_j", role: "a_j" }, { name: "a_tip", role: "a_tip", parent: "a_j" },
    { name: "b_j", role: "b_j" }, { name: "b_tip", role: "b_tip", parent: "b_j" },
  ]);
  assert.throws(() => multiIk([
    { id: "a", links: ["a_j"], tip: "a_tip", goal: "b_j" },
    { id: "b", links: ["b_j"], tip: "b_tip", goal: "a_j" },
  ], mutual), /chain dependency cycle a -> b -> a/);
  const triple = ikGroups([
    { name: "t_a_j", role: "t_a_j" }, { name: "t_a_tip", role: "t_a_tip", parent: "t_a_j" },
    { name: "t_b_j", role: "t_b_j" }, { name: "t_b_tip", role: "t_b_tip", parent: "t_b_j" },
    { name: "t_c_j", role: "t_c_j" }, { name: "t_c_tip", role: "t_c_tip", parent: "t_c_j" },
  ]);
  assert.throws(() => multiIk([
    { id: "a", links: ["t_a_j"], tip: "t_a_tip", goal: "t_b_j" },
    { id: "b", links: ["t_b_j"], tip: "t_b_tip", goal: "t_c_j" },
    { id: "c", links: ["t_c_j"], tip: "t_c_tip", goal: "t_a_j" },
  ], triple), /chain dependency cycle a -> b -> c -> a/);
});

test("IK targets with child Groups or cubes remain rejected", () => {
  const f = fixture();
  const child = { uuid: "90000000-0000-4000-8000-000000000003", name: "goal_child", parent: f.groups[7],
    origin: [0, 0, 0], rotation: [0, 0, 0], export: true, children: [], lattice_bone: {}, lattice_components: {} };
  f.groups[7].children.push(child); f.groups.push(child);
  assert.throws(() => core.captureIk(f.asset, f.groups), /goal Group must be empty/);
  assert.throws(() => core.validate(ikData(f.ik, f.groups)), /goal Group must be empty/);
  const cube = fixture();
  cube.groups[7].children.push({ type: "cube" });
  assert.throws(() => core.captureIk(cube.asset, cube.groups), /goal Group must be empty/);
});

test("unreferenced targets and zero-DOF or FIXED links do not create dependencies", () => {
  const f = fixture();
  const extra = { uuid: "90000000-0000-4000-8000-000000000004", name: "spare_goal", parent: f.groups[2],
    origin: [0, 0, 0], rotation: [0, 0, 0], export: true, children: [], lattice_bone: {}, lattice_components: {} };
  f.groups[2].children.push(extra);
  const next = core.appendIkTarget(f.ik, { id: extra.uuid, name: "spare_goal" });
  extra.lattice_bone.ik_role = next.asset.targets.at(-1).source_role;
  const groups = [...f.groups, extra], captured = core.captureIk(next.asset, groups),
    data = ikData(captured, groups);
  assert.equal(captured.asset.targets.length, 2);
  assert.deepEqual(core.validate(data), data);

  const fixedGroups = ikGroups([
    { name: "fixed_j", role: "fixed_j" },
    { name: "locked_j", role: "locked_j", parent: "fixed_j" },
    { name: "hinge_j", role: "hinge_j", parent: "locked_j" },
    { name: "f_tip", role: "f_tip", parent: "hinge_j" },
    { name: "f_goal", role: "f_goal" },
    { name: "fixed_marker", role: "fixed_marker", parent: "locked_j" },
    { name: "other_j", role: "other_j" },
    { name: "other_tip", role: "other_tip", parent: "other_j" },
  ]);
  const lockedDof = {
    rotation: { x: { state: "LOCKED" }, y: { state: "LOCKED" }, z: { state: "LOCKED" } },
  };
  const fixedSpecs = [
    { id: "other", links: ["other_j"], tip: "other_tip", goal: "fixed_marker" },
    { id: "fixed_chain", links: ["fixed_j", "locked_j", "hinge_j"], tip: "f_tip", goal: "f_goal",
      mutate: chain => {
        chain.links[0] = { role: "fixed_j", type: "FIXED", reference: "BIND", frame_orientation: [0, 0, 0, 1] };
        chain.links[1] = { role: "locked_j", type: "HINGE", reference: "BIND", frame_orientation: [0, 0, 0, 1],
          axis: [0, 0, 1], reference_direction: [1, 0, 0], dof: lockedDof };
        chain.solver.variable_scales = [1];
      } },
  ];
  const fixedIk = multiIk(fixedSpecs, fixedGroups), fixedData = ikData(fixedIk, fixedGroups);
  assert.deepEqual(fixedIk.asset.chains.map(chain => chain.id), ["other", "fixed_chain"]);
  assert.deepEqual(core.validate(fixedData), fixedData);
});

test("createLibIk accepts nested empty goals and rejects non-empty goals", () => {
  const f = fixture(), goal = f.groups[7];
  const outer = { uuid: "90000000-0000-4000-8000-000000000005", name: "outer_mount", parent: null,
    origin: [0, 0, 0], rotation: [0, 0, 0], export: true, children: [], lattice_bone: {}, lattice_components: {} };
  const mount = { uuid: "90000000-0000-4000-8000-000000000006", name: "mount", parent: outer,
    origin: [0, 0, 0], rotation: [0, 0, 0], export: true, children: [goal], lattice_bone: {}, lattice_components: {} };
  outer.children.push(mount); goal.parent = mount; f.groups.push(outer, mount);
  const h = host(f.groups);
  h.groups.forEach(g => { g.lattice_bone = {}; });
  h.api.createLibIk();
  const options = h.dialogs.at(-1).form.goal.options;
  assert.equal(options[goal.uuid], goal.name);
  assert.equal(options[outer.uuid], undefined);
  assert.equal(options[mount.uuid], undefined);
  h.dialogs.at(-1).onConfirm({ id: "nested", base: h.groups[0].uuid, tip: h.groups[6].uuid, goal: goal.uuid });
  assert.deepEqual(h.errors, []);
  const captured = h.api.capture().ik;
  assert.equal(captured.role_bindings[captured.asset.targets[0].source_role], goal.uuid);

  const bad = fixture();
  bad.groups[7].children.push({ type: "cube" });
  const hb = host(bad.groups);
  hb.groups.forEach(g => { g.lattice_bone = {}; });
  hb.api.createLibIk();
  hb.dialogs.at(-1).onConfirm({ id: "bad", base: hb.groups[0].uuid, tip: hb.groups[6].uuid, goal: hb.groups[7].uuid });
  assert.match(hb.errors[0], /目标必须是空 Group/);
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
  const f = fixture(); f.groups.forEach(g => { g.lattice_bone = {}; });
  f.groups[0].name = "renamed";
  assert.deepEqual(core.hydrateIk(f.ik, f.groups), f.ik);
  assert.deepEqual(core.captureIk(f.asset, f.groups), f.ik);
  const before = f.groups.map(g => copy(g.lattice_bone));
  f.groups[1].uuid = "changed-uuid";
  assert.throws(() => core.hydrateIk(f.ik, f.groups), /j2: missing UUID.*explicit rebinding/);
  assert.deepEqual(f.groups.map(g => g.lattice_bone), before);
});

test("actual capture/hydrate/exportModel adapters preserve asset and native JSON backups", () => {
  const f = fixture(), h = host(f.groups, { ik: f.ik });
  const first = copy(h.api.capture()); assert.deepEqual(first.ik, f.ik);
  const model = { meta: { format_version: "5.0" }, elements: [], groups: [], unhandled_root_fields: { vendor: 42 } };
  h.api.exportModel("bbmodel", { model });
  assert.deepEqual(copy(model.lattice.ik), f.ik);
  assert.deepEqual(copy(model.unhandled_root_fields.lattice), copy(model.lattice));
  assert.equal(model.unhandled_root_fields.vendor, 42);
  assert.deepEqual(model.elements, []);
  assert.ok(model.lattice.bones.every(b => !b.components.ik));
  assert.ok(h.groups.every(g => !g.lattice_components.ik));
  h.groups.forEach(g => { g.lattice_bone = {}; }); h.project.lattice_metadata = {};
  h.api.hydrate(copy(core.readExtension(model, "bbmodel")), "bbmodel");
  assert.deepEqual(h.errors, []);
  assert.deepEqual(copy(h.api.capture()), first);
  const savedWithoutPlugin = { unhandled_root_fields: copy(model.unhandled_root_fields) };
  assert.deepEqual(core.readExtension(savedWithoutPlugin, "bbmodel"), copy(model.lattice));
  assert.equal(core.readExtension({ lattice: { root: true }, ...savedWithoutPlugin }, "bbmodel").root, true);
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
  assert.ok(h.project.lattice_metadata.ik);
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
  assert.ok(h.project.lattice_ik_hydration_error);
  const rebound = copy(f.ik); rebound.role_bindings.j2 = "changed-uuid";
  h.api.commitLibIk(rebound);
  assert.equal(h.project.lattice_ik_hydration_error, undefined);
  assert.equal(h.api.capture().ik.role_bindings.j2, "changed-uuid");
  assert.equal(h.edits.length, 1);
  assert.equal(h.edits[0].lattice_metadata, true);
  const before = copy(h.api.capture());
  const invalid = copy(rebound); invalid.asset.chains[0].links[2].min = 200;
  assert.throws(() => h.api.commitLibIk(invalid), /min\/max/);
  assert.deepEqual(copy(h.api.capture()), before);
  assert.equal(h.edits.length, 1);
});

test("six-joint authoring creates one native empty goal and includes it in Undo", () => {
  const f = fixture(), h = host(f.groups.slice(0, 7));
  h.groups.forEach(g => { g.lattice_bone = {}; });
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
  assert.ok(h.groups.every(g => !g.lattice_components.ik));
});

test("checked-in six-hinge bbmodel is a real export with the same root and backup asset", () => {
  const model = JSON.parse(fs.readFileSync(require.resolve("../examples/ik-six-hinge.bbmodel"), "utf8"));
  assert.deepEqual(model.unhandled_root_fields.lattice, model.lattice);
  assert.equal(core.validate(model.lattice), model.lattice);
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
  h.api.hydrate(model.lattice, "bbmodel");
  assert.deepEqual(h.errors, []);
  const exported = { elements: copy(model.elements) };
  h.api.exportModel("bbmodel", {model: exported});
  assert.deepEqual(copy(exported.lattice.ik), model.lattice.ik);
  assert.deepEqual(exported.elements, model.elements);
});

test("authoring form commits independent role, axis, limit, offset, mask and solver edits", () => {
  const f = fixture(), h = host(f.groups, {ik: f.ik}), root = new Node("section");
  assert.equal(h.api.renderLibIk(root), true);
  const form = root.querySelectorAll("form")[0];
  const row = root.querySelectorAll("fieldset").find(n => n.children[0].textContent === "1. j1");
  const control = (parent, label, tag = "input") => parent.querySelectorAll("label").find(n => n.textContent === label)
    .parentNode.querySelectorAll(tag === "select" ? ".bb-select" : tag)[0];
  const edit = (node, value) => { node.value = value; node.oninput(); };
  edit(control(row, "role"), "shoulder");
  const reference = row.querySelectorAll("div").find(n => n.dataset.coordinateLabel?.startsWith("reference_direction"));
  const referenceInputs = reference.querySelectorAll(".nslide");
  edit(referenceInputs[0], "0"); edit(referenceInputs[1], "1");
  edit(control(row, "min"), "-30"); edit(control(row, "max"), "60");
  edit(control(row, "轴预设", "select"), "X");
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
  assert.equal(f.groups[0].lattice_bone.ik_role, "shoulder");
});

function secondSkeleton() {
  const groups = fixture().groups;
  groups.forEach(g => { g.uuid = g.uuid.replace(/^1/, "2"); g.name += "_second"; });
  return groups;
}
const describe = g => ({id: g.uuid, name: g.name, ik_role: g.lattice_bone?.ik_role});
const chainRows = root => root.querySelectorAll("li").filter(n => n.className.includes("kasuga-ik-chain"));

test("multi-chain append unions roles and exact UUID bindings without stealing names", () => {
  const f = fixture(), second = secondSkeleton(), groups = [...f.groups, ...second];
  const next = core.appendIkChain(f.ik, second.slice(0, 7).map(describe), describe(second[7]), "second");
  assert.equal(f.ik.asset.chains.length, 1);
  assert.equal(next.asset.chains.length, 2);
  assert.equal(next.asset.targets.length, 2);
  assert.deepEqual(next.asset.roles.slice(8), roles.map(r => r + "_2"));
  assert.deepEqual(Object.keys(next.role_bindings).sort(), next.asset.roles.slice().sort());
  core.hydrateIk(next, groups);
  assert.deepEqual(core.captureIk(next.asset, groups), next);
  assert.equal(core.validateIk(next, groups.map(g => ({...describe(g), parent: g.parent?.uuid ?? null, components: {}}))), next);
  assert.throws(() => core.appendIkChain(next, second.slice(0,7).map(describe), describe(second[7]), "arm"), /duplicate chain/);
});

test("deleting a chain keeps its target and goal role while reclaiming its driven roles", () => {
  const f = fixture(), second = secondSkeleton(), h = host([...f.groups, ...second], {ik: f.ik});
  const next = core.appendIkChain(f.ik, second.slice(0,7).map(describe), describe(second[7]), "second");
  h.api.commitLibIk(next);
  h.api.commitLibIk(core.removeIkChain(next, "arm"));
  const captured = copy(h.api.capture().ik);
  assert.deepEqual(captured.asset.chains.map(c => c.id), ["second"]);
  // The released chain's target and goal role are authored data, not garbage.
  assert.deepEqual(captured.asset.targets.map(t => t.id), ["arm_goal", "second_goal"]);
  assert.deepEqual(captured.asset.roles.slice().sort(),
    [...roles.slice(0, 7).map(r => r + "_2"), "goal", "goal_2"].sort());
  assert.deepEqual(Object.keys(captured.role_bindings).sort(), captured.asset.roles.slice().sort());
  assert.equal(captured.role_bindings.goal, f.groups[7].uuid);
  assert.ok(f.groups.slice(0, 7).every(g => g.lattice_bone.ik_role === undefined));
  assert.equal(f.groups[7].lattice_bone.ik_role, "goal");
  assert.ok(second.every(g => g.lattice_bone.ik_role));
  // The orphaned goal can be attached to the surviving chain.
  const reattached = copy(captured);
  reattached.asset.chains[0].target_id = "arm_goal";
  core.hydrateIk(reattached, [...f.groups, ...second]);
  assert.deepEqual(core.captureIk(reattached.asset, [...f.groups, ...second]), reattached);
  h.api.commitLibIk(core.removeIkChain(captured, "second"));
  assert.equal(h.project.lattice_metadata.ik, undefined);
  assert.equal(h.api.capture().ik, undefined);
  assert.ok(h.groups.every(g => g.lattice_bone.ik_role === undefined));
  assert.equal(h.edits.length, 3);
});

test("third chain survives removing the middle chain with an exact role union", () => {
  const f=fixture(),second=secondSkeleton(),third=fixture().groups;
  third.forEach(g=>{g.uuid=g.uuid.replace(/^1/,"4");g.name+="_third"});
  const two=core.appendIkChain(f.ik,second.slice(0,7).map(describe),describe(second[7]),"second");
  const three=core.appendIkChain(two,third.slice(0,7).map(describe),describe(third[7]),"third");
  const groups=[...f.groups,...second,...third];core.hydrateIk(three,groups);
  assert.equal(three.asset.chains.length,3);assert.equal(three.asset.roles.length,24);
  const removed=core.removeIkChain(three,"second");core.hydrateIk(removed,groups);
  assert.deepEqual(removed.asset.chains.map(c=>c.id),["arm","third"]);
  // The middle chain's goal survives as an unattached target.
  assert.deepEqual(removed.asset.targets.map(t=>t.id),["arm_goal","second_goal","third_goal"]);
  assert.deepEqual(removed.asset.roles,[...roles,"goal_2",...roles.map(r=>r+"_3")]);
  assert.deepEqual(Object.keys(removed.role_bindings).sort(),removed.asset.roles.slice().sort());
  assert.deepEqual(core.captureIk(removed.asset,groups),removed);
  assert.ok(second.slice(0,7).every(g=>g.lattice_bone.ik_role===undefined));
  assert.equal(second[7].lattice_bone.ik_role,"goal_2");
});

test("shared goal bindings survive deletion and shared driven joints remain forbidden", () => {
  const f = fixture(), second = secondSkeleton().slice(0,7), groups = [...f.groups, ...second];
  const next = core.appendIkChain(f.ik, second.map(describe), describe(f.groups[7]), "second");
  core.hydrateIk(next, groups);
  const removed = core.removeIkChain(next, "arm");
  assert.equal(removed.role_bindings.goal, f.groups[7].uuid);
  assert.equal(removed.asset.targets[0].source_role, "goal");
  core.hydrateIk(removed, groups);
  assert.deepEqual(core.captureIk(removed.asset, groups), removed);
  const shared = core.appendIkChain(f.ik, f.groups.slice(0,7).map(describe), describe(f.groups[7]), "bad");
  assert.throws(() => core.hydrateIk(shared, fixture().groups), /driven role shared/);
});

test("lib IK panel drops the DLS heading and mounts the preview toggle row", () => {
  const f = fixture(), h = host(f.groups), empty = new Node("section");
  h.api.renderLibIk(empty);
  assert.equal(empty.querySelectorAll("h3").length, 0);
  assert.equal(empty.querySelectorAll("input").filter(n => n.id === "kasuga-lib-ik-preview").length, 0);
  const row = h.api.createLibIkPreviewRow();
  assert.equal(row.className, "kasuga-lib-ik-preview");
  const label = row.children.find(n => n.tagName === "label");
  const input = row.children.find(n => n.tagName === "input");
  assert.equal(label.textContent, "IK 预览");
  assert.equal(label.htmlFor, "kasuga-lib-ik-preview");
  assert.equal(input.id, "kasuga-lib-ik-preview");
  assert.equal(input.type, "checkbox");
  assert.equal(input.className, "focusable_input toggle_switch");
  h.api.syncLibIkPreviewRow();
  assert.equal(input.disabled, true);
  assert.equal(input.checked, false);
  h.project.lattice_metadata = { ik: f.ik };
  h.api.syncLibIkPreviewRow();
  assert.equal(input.disabled, false);
  const filled = new Node("section"); assert.equal(h.api.renderLibIk(filled), true);
  assert.equal(filled.querySelectorAll("h3").length, 0);
  assert.equal(filled.querySelectorAll("input").filter(n => n.id === "kasuga-lib-ik-preview").length, 0);
});

test("empty and multi-chain panels build the native tree and expand only the appended chain", () => {
  const f = fixture(), second = secondSkeleton().slice(0,7), h = host([...f.groups, ...second]);
  h.groups.forEach(g => { g.lattice_bone = {}; });
  const empty = new Node("section");
  assert.equal(h.api.renderLibIk(empty), true);
  assert.equal(chainRows(empty).length, 0);
  assert.equal(empty.querySelectorAll("div").filter(n => n.className.includes("kasuga-ik-toolbar")).length, 1);
  h.api.createLibIk(); h.dialogs.at(-1).onConfirm({id:"arm", base:f.groups[0].uuid, tip:f.groups[6].uuid, goal:f.groups[7].uuid});
  h.api.createLibIk(); h.dialogs.at(-1).onConfirm({id:"second", base:second[0].uuid, tip:second[6].uuid, goal:""});
  assert.deepEqual(h.errors, []);
  const root = new Node("section"); assert.equal(h.api.renderLibIk(root), true);
  const rows = chainRows(root); assert.equal(rows.length, 2);
  assert.equal(rows[0].children[1].hidden, true); assert.equal(rows[1].children[1].hidden, false);
  assert.equal(rows[1].children[0].children[1].tagName, "svg");
  assert.equal(rows[1].children[1].children.filter(n => n.className.includes("outliner_node")).length, 9);
  assert.equal(rows[1].children[1].children[0].style["--indentation"], 1);
  assert.equal(h.edits.length, 2);
  assert.equal(h.api.capture().ik.asset.chains.length, 2);
});

test("IK mode renders the lib IK empty panel with no legacy fields or prompts and can create a chain", () => {
  const f = fixture(), h = host(f.groups);
  h.groups.forEach(g => { g.lattice_bone = {}; });
  const root = new Node("div"),
    configPanel = {
      node: root, toolbars: [], width: 350, folded: false, update() {},
      addToolbar(toolbar, anchorId) {
        const anchor = Node.all.findLast(n => n.attributes.toolbar_id === anchorId && n.parentNode);
        if (anchor) {
          toolbar.label_node = Object.assign(new Node("p"), { className: "panel_toolbar_label", textContent: toolbar.name });
          anchor.after(toolbar.label_node, toolbar.node);
        }
        this.toolbars.push(toolbar);
      },
    };
  h.api.setConfigPanel(configPanel);
  h.api.refreshConfig(true);
  const text = (node) => [node.textContent || "", ...node.children.filter(n => typeof n === "object").map(text)].join(" ");
  const rendered = text(root);
  assert.match(rendered, /IK 配置/);
  assert.match(rendered, /IK 预览/);
  for (const legacy of ["legacy IK", "一键创建 IK 目标", "目标骨骼", "链根骨骼", "菱形闭环", "开始预览", "只显示所选"])
    assert.ok(!rendered.includes(legacy), legacy + " must not appear in IK mode");
  for (const key of ["target", "root", "target_position", "enabled", "iterations", "tolerance", "max_step", "minimum", "maximum"])
    assert.equal(root.querySelector(`[data-field="${key}"]`), undefined, key + " must not appear in IK mode");
  assert.ok(root.querySelector(".kasuga-ik-toolbar"));
  assert.ok(h.BarItems.kasuga_ik_add, "lib IK add toolbar action must be mounted");
  const before = h.dialogs.length;
  h.BarItems.kasuga_ik_add.click();
  assert.equal(h.dialogs.length, before + 1, "add toolbar must open the lib IK chain dialog");
  assert.match(h.dialogs.at(-1).title, /新建 lib IK/);
  const f2 = fixture(), h2 = host(f2.groups);
  h2.groups.forEach(g => { g.lattice_bone = {}; });
  const emptyRoot = new Node("section");
  assert.equal(h2.api.renderLibIk(emptyRoot), true);
  h2.api.createLibIk();
  h2.dialogs.at(-1).onConfirm({ id: "first", base: h2.groups[0].uuid, tip: h2.groups[6].uuid, goal: "" });
  assert.deepEqual(h2.errors, []);
  assert.equal(h2.api.capture().ik.asset.chains.length, 1);
  assert.ok(h2.groups.every(g => !g.lattice_components.ik));
});

test("legacy IK editor strings and functions are removed from the plugin", () => {
  const source = fs.readFileSync(require.resolve("../kasuga_model_components.js"), "utf8");
  for (const token of [
    "一键创建 IK 目标", "目标骨骼", "链根骨骼", "legacy IK 创建已停用", "菱形闭环",
    "editDiamonds", "createIkTarget", "createRodControls", "disableLegacyIkCreation",
    "LEGACY_IK_CREATE_REASON", "DEFAULT_IK", "kasuga_diamonds", "move-target", "create-ik", "rod-controls",
  ]) assert.ok(!source.includes(token), token + " must be removed from the legacy IK editor");
});

test("native coordinate edits capture positions and quaternion rotations exactly", () => {
  const f = fixture(), h = host(f.groups, {ik:f.ik}), root = new Node("section"); h.api.renderLibIk(root);
  const editVector = (label, values) => {
    const row = root.querySelectorAll("div").find(n => n.dataset.coordinateLabel === label);
    assert.equal(row.children[0].className, "panel_toolbar_label");
    const inputs = row.querySelectorAll(".nslide"); assert.equal(inputs.length, 3);
    assert.equal(row.querySelectorAll(".nslide_tool").length, 3);
    assert.equal(row.querySelectorAll(".numeric_input_slider").length, 0);
    inputs.forEach((input,i) => { input.value = String(values[i]); input.oninput(); });
  };
  editVector("axis", [0,0,1]);
  editVector("reference_direction", [1,0,0]);
  editVector("轴框架旋转", [10,20,30]);
  editVector("TCP offset 位置", [4,5,6]); editVector("TCP offset 旋转", [15,25,35]);
  editVector("source offset 位置", [-2,3,4]); editVector("source offset 旋转", [-10,30,45]);
  root.querySelector("form").onsubmit({preventDefault(){}});
  const captured = copy(h.api.capture().ik), c = captured.asset.chains[0], t = captured.asset.targets[0];
  assert.deepEqual(c.links[0].axis, [0,0,1]); assert.deepEqual(c.links[0].reference_direction, [1,0,0]);
  assert.deepEqual(c.links[0].frame_orientation, core.quaternionFromDegrees([10,20,30]));
  assert.deepEqual(c.effector_offset.position, [4,5,6]); assert.deepEqual(c.effector_offset.orientation, core.quaternionFromDegrees([15,25,35]));
  assert.deepEqual(t.source_offset.position, [-2,3,4]); assert.deepEqual(t.source_offset.orientation, core.quaternionFromDegrees([-10,30,45]));
});

test("multi-chain bbmodel exports retain both native backups and hydrate by UUID", () => {
  const f = fixture(), second = secondSkeleton(), groups = [...f.groups,...second], h = host(groups, {ik:f.ik});
  h.api.commitLibIk(core.appendIkChain(f.ik, second.slice(0,7).map(describe), describe(second[7]), "second"));
  const model = {elements:[], unhandled_root_fields:{vendor:42}}; h.api.exportModel("bbmodel", {model});
  const saved = copy(model); assert.deepEqual(saved.lattice, saved.unhandled_root_fields.lattice);
  assert.equal(core.validate(saved.lattice), saved.lattice);
  const fresh = host(groups.map(g => ({...g,lattice_bone:{}})));
  fresh.api.hydrate(core.readExtension(saved,"bbmodel"),"bbmodel"); assert.deepEqual(fresh.errors,[]);
  assert.deepEqual(copy(fresh.api.capture().ik), saved.lattice.ik);
});

test("outliner reuses scoped host CSS through imports and layers with nested CSSStyleRules", () => {
  const h = host(fixture().groups);
  const imported = {cssRules:[{selectorText:"#cubes_list ul",cssRules:[],cssText:"#cubes_list ul { position: relative; }"},
    {selectorText:"#cubes_list .outliner_line_guide",cssRules:[],cssText:"#cubes_list .outliner_line_guide { border-color: var(--color-guidelines); }"},
    {selectorText:".outliner_object",cssRules:[],cssText:".outliner_object { height: 28px; }"}]};
  const restricted = {get cssRules() {throw Error("Cross-origin stylesheet");}};
  h.document.styleSheets = [{cssRules:[{cssRules:[{styleSheet:imported}]}]},restricted];
  const copied = h.api.nativeIkOutlinerCss();
  assert.match(copied,/\.kasuga-ik-tree ul \{ position: relative;/);
  assert.match(copied,/\.kasuga-ik-tree \.outliner_line_guide.*var\(--color-guidelines\)/);
  assert.doesNotMatch(copied,/#cubes_list|\.outliner_object/);
});

test("NumSlider toolbar updates external values and releases every registered item", () => {
  const h=host(fixture().groups),parent=new Node("section");let values=[1,2,3];
  const resource=h.api.mountCoordinateToolbar(parent,"坐标",()=>values,next=>{values=copy(next)},{panel:h.panel});
  assert.equal(parent.children[0].className,"panel_toolbar_label");
  assert.equal(parent.children[0].textContent,"坐标");
  assert.equal(Object.keys(h.BarItems).length,3);assert.equal(Object.keys(h.Toolbars).length,1);
  resource.sliders.forEach((slider,i)=>{assert.equal(slider.slider_vector,resource.sliders);assert.equal(slider.node.style["--corner-color"],"var(--color-axis-"+["x","y","z"][i]+")")});
  values=[4,5,6];resource.update();assert.deepEqual(copy(resource.sliders.map(s=>s.input.textContent)),["4","5","6"]);
  resource.sliders[1].change(n=>n+2);assert.deepEqual(values,[4,7,6]);
  resource.dispose();resource.dispose();
  assert.equal(Object.keys(h.BarItems).length,0);assert.equal(Object.keys(h.Toolbars).length,0);
  assert.equal(h.panel.toolbars.length,0);assert.equal(parent.children.length,0);
});

test("coordinate gesture commits multiple changes in exactly one Undo transaction", () => {
  const f=fixture(),h=host(f.groups,{ik:f.ik}),draft=copy(f.ik),parent=new Node("section");
  const transaction=h.api.coordinateTransaction(()=>h.api.commitLibIk(draft,true));
  const resource=h.api.mountCoordinateToolbar(parent,"TCP",()=>draft.asset.chains[0].effector_offset.position,
    value=>{draft.asset.chains[0].effector_offset.position=copy(value)},{panel:h.panel,transaction});
  resource.sliders[0].onBefore();resource.sliders[0].change(n=>n+1);resource.sliders[0].change(n=>n+2);resource.sliders[0].onAfter();
  assert.equal(h.edits.length,1);assert.equal(h.edits[0].lattice_metadata,true);
  assert.deepEqual(copy(h.api.capture().ik.asset.chains[0].effector_offset.position),[4,2,3]);
  resource.dispose();
});

test("IK panel menus list node entries and disable what the asset cannot do", () => {
  const ids = (items) => items.filter((item) => item !== "_").map((item) => item.id);
  assert.deepEqual(ids(core.ikContextMenu("chain", { baseBound: true })),
    ["rename", "select_base", "add_hinge", "add_target", "delete"]);
  const unboundBase = core.ikContextMenu("chain", { baseBound: false, baseRole: "j1" });
  assert.equal(unboundBase.find((item) => item.id === "select_base").disabled, true);
  assert.match(unboundBase.find((item) => item.id === "select_base").reason, /j1/);
  assert.equal(unboundBase.find((item) => item.id === "rename").keybind, "F2");
  assert.equal(core.ikContextMenu("chain", { baseBound: true, hinges: 32 }).find((item) => item.id === "add_hinge").disabled, true);
  assert.equal(core.ikContextMenu("chain", { baseBound: true, hinges: 6 }).find((item) => item.id === "add_hinge").disabled, undefined);
  assert.deepEqual(ids(core.ikContextMenu("joint", { bound: true })),
    ["rename", "select_group", "copy_role", "add_hinge", "delete_hinge"]);
  assert.equal(core.ikContextMenu("joint", { bound: false, role: "j2" }).find((item) => item.id === "select_group").disabled, true);
  const middle = core.ikContextMenu("joint", { bound: true, hinges: 7, tail: false }).find((item) => item.id === "delete_hinge");
  assert.equal(middle.disabled, true);
  assert.match(middle.reason, /链尾/);
  const tail = core.ikContextMenu("joint", { bound: true, hinges: 7, tail: true }).find((item) => item.id === "delete_hinge");
  assert.equal(tail.disabled, undefined);
  assert.equal(core.ikContextMenu("joint", { bound: true, hinges: 1, tail: true }).find((item) => item.id === "delete_hinge").disabled, true);
  assert.deepEqual(ids(core.ikContextMenu("tip", { bound: true })), ["rename", "select_group"]);
  const referenced = core.ikContextMenu("target", { bound: true, referencedBy: "arm" }).find((item) => item.id === "delete");
  assert.equal(referenced.disabled, true);
  assert.match(referenced.reason, /arm/);
  assert.equal(core.ikContextMenu("target", { bound: true }).find((item) => item.id === "delete").disabled, undefined);
  assert.deepEqual(ids(core.ikContextMenu("target", { bound: true, chains: ["arm"] })),
    ["rename", "select_goal", "attach", "delete"]);
  const attachTwo = core.ikContextMenu("target", { bound: true, chains: ["arm", "second"] }).find((item) => item.id === "attach");
  assert.equal(attachTwo.name, "设为链的目标");
  assert.deepEqual(attachTwo.chains, ["arm", "second"]);
  assert.equal(core.ikContextMenu("target", { bound: true, chains: ["arm"] }).find((item) => item.id === "attach").name,
    "设为 arm 的目标");
  assert.equal(core.ikContextMenu("target", { bound: true, chains: [] }).find((item) => item.id === "attach").disabled, true);
  assert.deepEqual(ids(core.ikContextMenu("solver")), []);
  const withChain = core.ikAddMenuItems({ chainId: "arm", hinges: 6 });
  assert.deepEqual(ids(withChain), ["chain", "target", "hinge"]);
  assert.equal(withChain[1].disabled, undefined);
  assert.equal(withChain[2].disabled, undefined);
  assert.equal(core.ikAddMenuItems({})[1].disabled, true);
  assert.match(core.ikAddMenuItems({})[1].reason, /IK 链/);
  assert.equal(core.ikAddMenuItems({})[2].disabled, true);
  assert.match(core.ikAddMenuItems({})[2].reason, /IK 链/);
  assert.equal(core.ikAddMenuItems({ chainId: "arm", hinges: 32 })[2].disabled, true);
  assert.match(core.ikAddMenuItems({ chainId: "arm", hinges: 32 })[2].reason, /32/);
});

test("chain length is authored data: 1 to 32 hinges validate, export and only change at the tail", () => {
  const longFixture = (count) => {
    const groups = [], hinges = [];
    for (let i = 0; i < count; i++) {
      const name = "h" + (i + 1), group = {
        uuid: "60000000-0000-4000-8000-" + String(i + 1).padStart(12, "0"), name, origin: [0, i * 8, 0],
        rotation: [0, 0, 0], export: true, children: [], lattice_bone: { ik_role: name }, lattice_components: {},
      };
      if (i > 0) { group.parent = groups[i - 1]; groups[i - 1].children.push(group); }
      groups.push(group); hinges.push(name);
    }
    const tip = { uuid: "70000000-0000-4000-8000-000000000001", name: "tip_long", origin: [0, count * 8, 0],
      rotation: [0, 0, 0], export: true, children: [], lattice_bone: { ik_role: "tip_long" }, lattice_components: {} };
    tip.parent = groups[count - 1]; groups[count - 1].children.push(tip);
    const goal = { uuid: "70000000-0000-4000-8000-000000000002", name: "goal_long", origin: [8, count * 8, 0],
      rotation: [0, 0, 0], export: true, children: [], lattice_bone: { ik_role: "goal_long" }, lattice_components: {} };
    groups.push(tip, goal);
    const asset = core.createIkAsset([...hinges, "tip_long", "goal_long"]);
    return { groups, asset, ik: core.captureIk(asset, groups),
      bones: groups.map(g => ({ ...g.lattice_bone, id: g.uuid, name: g.name, parent: g.parent?.uuid ?? null,
        pivot: g.origin.slice(), components: {} })) };
  };
  for (const count of [1, 5, 7, 32]) {
    const f = longFixture(count), chain = f.ik.asset.chains[0];
    assert.equal(chain.links.length, count);
    assert.deepEqual(chain.solver.variable_scales, Array(count).fill(1));
    assert.deepEqual(core.captureIk(f.asset, f.groups), f.ik);
    const data = { version: 1, bones: f.bones, emitters: [], lights: [], bindings: [], ik: f.ik };
    assert.deepEqual(core.validate(data), data);
    const model = { elements: [] };
    core.attachExtension(model, data, "bbmodel");
    assert.deepEqual(core.readExtension(model, "bbmodel").ik.asset.chains[0].links.length, count);
  }
  const five = longFixture(5), hinge = { id: "70000000-0000-4000-8000-0000000000aa", name: "arm_j6" };
  const grown = core.appendIkChainLink(five.ik, "arm", hinge);
  assert.deepEqual(grown.asset.chains[0].links.at(-1), { role: "arm_j6", type: "HINGE", reference: "BIND",
    frame_orientation: [0, 0, 0, 1], axis: [0, 0, 1], reference_direction: [1, 0, 0], min: -180, max: 180 });
  assert.deepEqual(grown.asset.chains[0].solver.variable_scales, [1, 1, 1, 1, 1, 1]);
  assert.equal(grown.role_bindings.arm_j6, hinge.id);
  assert.deepEqual(grown.asset.roles.at(-1), "arm_j6");
  const trimmed = core.removeIkChainLink(grown, "arm");
  assert.deepEqual(trimmed, five.ik);
  // The removed tail keeps its Group and only loses the role tag.
  const withTail = [...five.groups, { uuid: hinge.id, name: "arm_j6", origin: [0, 0, 0], export: true,
    children: [], lattice_bone: { ik_role: "arm_j6" }, lattice_components: {} }];
  core.hydrateIk(trimmed, withTail);
  assert.equal(withTail.at(-1).lattice_bone.ik_role, undefined);
  const single = longFixture(1).ik;
  assert.throws(() => core.removeIkChainLink(single, "arm"), /at least one HINGE/);
  const wideFixture = longFixture(32), wide = wideFixture.ik;
  assert.throws(() => core.appendIkChainLink(wide, "arm", hinge), /at most 32/);
  const tooWide = copy(wide);
  tooWide.asset.chains[0].links.push({ ...tooWide.asset.chains[0].links[0], role: "extra" });
  assert.throws(() => core.validateIk(tooWide, wideFixture.bones), /1 to 32/);
});

test("an IK target exists without a chain, exports, and can be attached later", () => {
  const f = fixture(), goal = { id: "40000000-0000-4000-8000-000000000001", name: "arm_goal" };
  const next = core.appendIkTarget(f.ik, goal);
  // No chain is hijacked: the existing target stays referenced.
  assert.equal(next.asset.chains[0].target_id, "arm_goal");
  assert.deepEqual(next.asset.targets.map((t) => [t.id, t.source_role]),
    [["arm_goal", "goal"], ["arm_goal_2", "arm_goal"]]);
  assert.equal(next.role_bindings.arm_goal, goal.id);
  const groups = f.groups.map((g) => ({ ...g, lattice_bone: { ...g.lattice_bone } }));
  groups.push({ uuid: goal.id, name: goal.name, parent: null, origin: [0, 0, 0], children: [],
    lattice_bone: { ik_role: "arm_goal" }, lattice_components: {} });
  // The unreferenced target is legal and round trips through the codec.
  assert.deepEqual(core.captureIk(next.asset, groups), next);
  const model = { elements: [] };
  const data = { version: 1, bones: groups.map((g) => ({ ...g.lattice_bone, id: g.uuid, name: g.name,
    parent: g.parent?.uuid ?? null, pivot: g.origin.slice(), components: {} })), emitters: [], lights: [], bindings: [], ik: next };
  core.attachExtension(model, data, "bbmodel");
  const reread = core.readExtension(model, "bbmodel");
  assert.deepEqual(reread.ik.asset.targets.map((t) => t.id), ["arm_goal", "arm_goal_2"]);
  assert.deepEqual(core.validate({ ...data, ik: reread.ik }), { ...data, ik: reread.ik });
  // Attaching swaps which target the chain points at; the old one stays.
  const attached = copy(next);
  attached.asset.chains[0].target_id = "arm_goal_2";
  assert.deepEqual(core.captureIk(attached.asset, groups), attached);
  assert.equal(attached.asset.targets.length, 2);
  // Deleting the newly attached target is refused while a chain points at it.
  assert.throws(() => core.removeIkTarget(attached, "arm_goal_2"), /still referenced by chain arm/);
  // Explicit deletion of the unreferenced one returns the original asset.
  assert.deepEqual(core.removeIkTarget(core.appendIkTarget(f.ik, goal), "arm_goal_2").asset.targets.map((t) => t.id), ["arm_goal"]);
});

const setValue = (node, value) => { node.value = String(value); node.oninput(); };
function axisFields(row, axis) {
  const fields = row.querySelectorAll("div").filter((node) => (node.className || "").includes("kasuga-field"));
  const state = fields.find((node) => node.querySelectorAll("label").some((label) => label.textContent === "旋转 " + axis));
  const limit = (kind) => fields.find((node) => node.querySelectorAll("label").some((label) =>
    label.textContent === kind && (label.title || "").startsWith("旋转 " + axis + " ")));
  return {
    select: state.querySelectorAll(".bb-select")[0],
    minField: limit("min"), maxField: limit("max"),
    minInput: limit("min")?.querySelectorAll("input")[0],
    maxInput: limit("max")?.querySelectorAll("input")[0],
  };
}
function translationFields(row, axis) {
  const fields = row.querySelectorAll("div").filter((node) => (node.className || "").includes("kasuga-field"));
  const state = fields.find((node) => node.querySelectorAll("label").some((label) => label.textContent === "平移 " + axis));
  const limit = (kind) => fields.find((node) => node.querySelectorAll("label").some((label) =>
    label.textContent === kind && (label.title || "").startsWith("平移 " + axis + " ")));
  return {
    select: state.querySelectorAll(".bb-select")[0],
    minField: limit("min"), maxField: limit("max"),
    minInput: limit("min")?.querySelectorAll("input")[0],
    maxInput: limit("max")?.querySelectorAll("input")[0],
    minTitle: limit("min")?.querySelectorAll("label")[0].title,
  };
}
function presetControl(row) {
  return row.querySelectorAll("label").find((label) => label.textContent === "预设")
    .parentNode.querySelectorAll(".bb-select")[0];
}
function setDof(data, index, dof, type = "HINGE") {
  const joint = data.ik.asset.chains[0].links[index];
  delete joint.min; delete joint.max;
  joint.type = type;
  joint.dof = dof;
  if (type !== "HINGE") { delete joint.axis; delete joint.reference_direction; }
  return joint;
}
const LOCKED = { state: "LOCKED" }, FREE = { state: "FREE" };
const LIMITED = (min, max) => ({ state: "LIMITED", min, max });
const singleDof = (axis) => ({ rotation: {
  x: axis === "x" ? LIMITED(-30, 60) : LOCKED,
  y: axis === "y" ? LIMITED(-30, 60) : LOCKED,
  z: axis === "z" ? LIMITED(-30, 60) : LOCKED,
} });

test("joint preset expands HINGE into one LIMITED axis and two LOCKED axes", () => {
  const f = fixture(), h = host(f.groups, { ik: f.ik }), root = new Node("section");
  assert.equal(h.api.renderLibIk(root), true);
  const row = root.querySelectorAll("fieldset").find((n) => n.children[0].textContent === "1. j1");
  const preset = presetControl(row);
  assert.equal(preset.value, "hinge");
  const legacyAxis = axisFields(row, "Y");
  assert.equal(legacyAxis.select.value, "LIMITED");
  setValue(legacyAxis.minInput, "-30");
  setValue(legacyAxis.maxInput, "60");
  assert.equal("dof" in f.ik.asset.chains[0].links[0], false);
  preset.value = "hinge"; preset.oninput();
  root.querySelector("form").onsubmit({ preventDefault() {} });
  const link = h.api.capture().ik.asset.chains[0].links[0];
  assert.equal(link.type, "HINGE");
  assert.equal("min" in link, false); assert.equal("max" in link, false);
  assert.deepEqual(copy(link.dof.rotation), {
    x: { state: "LOCKED" }, y: { state: "LIMITED", min: -30, max: 60 }, z: { state: "LOCKED" },
  });
  assert.deepEqual(copy(link.axis), [0, 1, 0]);
  assert.deepEqual(copy(h.api.capture().ik.asset.chains[0].solver.variable_scales), [1, 1, 1, 1, 1, 1]);
  const root2 = new Node("section"); h.api.renderLibIk(root2);
  const row2 = root2.querySelectorAll("fieldset").find((n) => n.children[0].textContent === "1. j1");
  assert.equal(presetControl(row2).value, "hinge");
  assert.ok(axisFields(row2, "Y").minInput);
  assert.ok(axisFields(row2, "Y").maxInput);
  assert.equal(axisFields(row2, "X").minField, undefined);
  assert.equal(axisFields(row2, "X").minInput, undefined);
  assert.equal(axisFields(row2, "Z").maxField, undefined);
  assert.equal(axisFields(row2, "Z").maxInput, undefined);
});

test("manual axis edit flips the preset to custom and supports FREE/FIXED presets", () => {
  const f = fixture(), h = host(f.groups, { ik: f.ik }), root = new Node("section");
  h.api.renderLibIk(root);
  const row = root.querySelectorAll("fieldset").find((n) => n.children[0].textContent === "1. j1");
  const x = axisFields(row, "X");
  x.select.value = "FREE"; x.select.oninput();
  root.querySelector("form").onsubmit({ preventDefault() {} });
  let captured = h.api.capture().ik, link = captured.asset.chains[0].links[0];
  assert.equal(link.type, "FREE_ROTATION");
  assert.equal("axis" in link, false); assert.equal("reference_direction" in link, false);
  assert.deepEqual(copy(link.dof.rotation), {
    x: { state: "FREE" }, y: { state: "LIMITED", min: -180, max: 180 }, z: { state: "LOCKED" },
  });
  assert.equal(core.ikJointPreset(link), "custom");
  assert.deepEqual(copy(captured.asset.chains[0].solver.variable_scales), [1, 1, 1, 1, 1, 1, 1]);
  const root2 = new Node("section"); h.api.renderLibIk(root2);
  const row2 = root2.querySelectorAll("fieldset").find((n) => n.children[0].textContent === "1. j1");
  assert.equal(presetControl(row2).value, "custom");
  assert.equal(axisFields(row2, "X").select.value, "FREE");
  assert.equal(axisFields(row2, "Y").select.value, "LIMITED");
  assert.equal(axisFields(row2, "Z").select.value, "LOCKED");
  assert.equal(row2.querySelectorAll("div").some((n) => n.dataset.coordinateLabel?.startsWith("axis")), false);
  presetControl(row2).value = "free"; presetControl(row2).oninput();
  root2.querySelector("form").onsubmit({ preventDefault() {} });
  captured = h.api.capture().ik; link = captured.asset.chains[0].links[0];
  assert.equal(link.type, "FREE_ROTATION");
  assert.deepEqual(copy(link.dof.rotation), { x: { state: "FREE" }, y: { state: "FREE" }, z: { state: "FREE" } });
  assert.equal(core.ikJointPreset(link), "free");
  assert.deepEqual(copy(captured.asset.chains[0].solver.variable_scales), [1, 1, 1, 1, 1, 1, 1, 1]);
  const root3 = new Node("section"); h.api.renderLibIk(root3);
  const row3 = root3.querySelectorAll("fieldset").find((n) => n.children[0].textContent === "1. j1");
  presetControl(row3).value = "fixed"; presetControl(row3).oninput();
  root3.querySelector("form").onsubmit({ preventDefault() {} });
  captured = h.api.capture().ik; link = captured.asset.chains[0].links[0];
  assert.equal(link.type, "FIXED");
  assert.deepEqual(copy(link.dof.rotation), { x: { state: "LOCKED" }, y: { state: "LOCKED" }, z: { state: "LOCKED" } });
  assert.equal(core.ikJointPreset(link), "fixed");
  assert.deepEqual(copy(captured.asset.chains[0].solver.variable_scales), [1, 1, 1, 1, 1]);
  assert.match(core.ikPreviewRejectReason(captured.asset), /FIXED/);
  const root4 = new Node("section"); h.api.renderLibIk(root4);
  const row4 = root4.querySelectorAll("fieldset").find((n) => n.children[0].textContent === "1. j1");
  assert.ok(row4.querySelectorAll("div").some((n) => n.dataset.warning === "ik-fixed"));
});

test("joint translation controls write LIMITED pixel limits and resize variable_scales", () => {
  const f = fixture(), h = host(f.groups, { ik: f.ik }), root = new Node("section");
  h.api.renderLibIk(root);
  const jointRow = () => root.querySelectorAll("fieldset").find((n) => n.children[0].textContent === "1. j1");
  const row = jointRow(), x = translationFields(row, "X");
  assert.equal(x.select.value, "LOCKED");
  assert.deepEqual(Object.keys(x.select.data.props.options), ["LIMITED", "LOCKED"]);
  assert.equal(x.minField, undefined);
  assert.equal(x.minInput, undefined);
  x.select.value = "LIMITED"; x.select.oninput();
  root.querySelector("form").onsubmit({ preventDefault() {} });
  let captured = copy(h.api.capture()).ik, link = captured.asset.chains[0].links[0];
  assert.deepEqual(link.dof.translation.x, { state: "LIMITED", min: -16, max: 16 });
  const rootMin = new Node("section"); h.api.renderLibIk(rootMin);
  const rowMin = rootMin.querySelectorAll("fieldset").find((n) => n.children[0].textContent === "1. j1");
  assert.match(translationFields(rowMin, "X").minTitle, /px/);
  setValue(translationFields(rowMin, "X").minInput, "-8");
  setValue(translationFields(rowMin, "X").maxInput, "24");
  rootMin.querySelector("form").onsubmit({ preventDefault() {} });
  captured = copy(h.api.capture()).ik; link = captured.asset.chains[0].links[0];
  assert.deepEqual(link.dof.translation.x, { state: "LIMITED", min: -8, max: 24 });
  assert.equal(link.dof.translation.y.state, "LOCKED");
  assert.deepEqual(copy(link.dof.rotation), {
    x: { state: "LOCKED" }, y: { state: "LIMITED", min: -180, max: 180 }, z: { state: "LOCKED" },
  });
  assert.deepEqual(copy(captured.asset.chains[0].solver.variable_scales), [1, 1, 1, 1, 1, 1, 1]);
  assert.deepEqual(copy(core.validateIk(captured, f.data.bones)), captured);
  assert.equal(core.ikPreviewRejectReason(captured.asset), null);
  assert.equal(core.ikJointPreset(link), "custom");
  // Adding a second translation axis grows the shared scale array again.
  const root2 = new Node("section"); h.api.renderLibIk(root2);
  const row2 = root2.querySelectorAll("fieldset").find((n) => n.children[0].textContent === "1. j1");
  const y = translationFields(row2, "Y");
  y.select.value = "LIMITED"; y.select.oninput();
  root2.querySelector("form").onsubmit({ preventDefault() {} });
  captured = copy(h.api.capture()).ik;
  assert.deepEqual(copy(captured.asset.chains[0].solver.variable_scales), [1, 1, 1, 1, 1, 1, 1, 1]);
  // Locking both translation axes returns to the original rotation-only count.
  const root3 = new Node("section"); h.api.renderLibIk(root3);
  const row3 = root3.querySelectorAll("fieldset").find((n) => n.children[0].textContent === "1. j1");
  for (const axis of ["X", "Y"]) {
    const control = translationFields(row3, axis).select;
    control.value = "LOCKED"; control.oninput();
  }
  root3.querySelector("form").onsubmit({ preventDefault() {} });
  captured = copy(h.api.capture()).ik;
  assert.deepEqual(copy(captured.asset.chains[0].solver.variable_scales), [1, 1, 1, 1, 1, 1]);
  assert.equal(core.ikJointPreset(captured.asset.chains[0].links[0]), "hinge");
  // Authored bounds still obey the shared translation interval rules.
  const bad = copy(captured); bad.asset.chains[0].links[0].dof.translation.x = { state: "LIMITED", min: 10, max: 30 };
  assert.throws(() => core.validateIk(bad, f.data.bones), /LIMITED bounds must contain zero/);
});

test("PRISMATIC preset maps to one LIMITED translation axis and validates axis consistency", () => {
  const f = fixture(), h = host(f.groups, { ik: f.ik }), root = new Node("section");
  h.api.renderLibIk(root);
  const row = root.querySelectorAll("fieldset").find((n) => n.children[0].textContent === "1. j1");
  const preset = presetControl(row);
  assert.ok(Object.keys(preset.data.props.options).includes("prismatic"));
  preset.value = "prismatic"; preset.oninput();
  root.querySelector("form").onsubmit({ preventDefault() {} });
  const captured = copy(h.api.capture()), link = captured.ik.asset.chains[0].links[0];
  assert.equal(link.type, "PRISMATIC");
  assert.deepEqual(copy(link.axis), [0, 1, 0]);
  assert.deepEqual(copy(link.dof.rotation), {
    x: { state: "LOCKED" }, y: { state: "LOCKED" }, z: { state: "LOCKED" },
  });
  assert.deepEqual(copy(link.dof.translation), {
    x: { state: "LOCKED" }, y: { state: "LIMITED", min: -16, max: 16 }, z: { state: "LOCKED" },
  });
  assert.deepEqual(copy(captured.ik.asset.chains[0].solver.variable_scales), [1, 1, 1, 1, 1, 1]);
  assert.deepEqual(copy(core.validateIk(captured.ik, f.data.bones)), captured.ik);
  assert.equal(core.ikPreviewRejectReason(captured.ik.asset), null);
  assert.equal(core.ikJointPreset(link), "prismatic");
  assert.equal("reference_direction" in link, false);
  // The axis sign is only for hinge-style consistency; the frame axis itself must match.
  const flipped = copy(captured.ik); flipped.asset.chains[0].links[0].axis = [0, -1, 0];
  assert.deepEqual(copy(core.validateIk(flipped, f.data.bones)), flipped);
  const mismatch = copy(captured.ik);
  mismatch.asset.chains[0].links[0].dof.translation.x = LIMITED(-16, 16);
  assert.throws(() => core.validateIk(mismatch, f.data.bones), /axis does not match the unlocked translation DOF axis/);
  // Explicit rotation DOFs stay independent of the PRISMATIC slide axis.
  const rotated = copy(captured.ik);
  rotated.asset.chains[0].links[0].dof.rotation.z = LIMITED(-30, 30);
  rotated.asset.chains[0].solver.variable_scales.push(1);
  assert.deepEqual(copy(core.validateIk(rotated, f.data.bones)), rotated);
});
test("legacy PRISMATIC scalar limits stay pixel and must contain zero", () => {
  const f = fixture();
  const link = f.data.ik.asset.chains[0].links[0];
  const withReference = copy(f.data.ik);
  withReference.asset.chains[0].links[0].type = "PRISMATIC";
  assert.throws(() => core.validateIk(withReference, f.data.bones), /PRISMATIC does not use reference_direction/);
  link.type = "PRISMATIC"; link.min = -16; link.max = 16;
  delete link.reference_direction;
  assert.deepEqual(copy(core.validateIk(f.data.ik, f.data.bones)), f.data.ik);
  assert.equal(core.ikJointVariableCount(link), 1);
  assert.equal(core.ikRotationDofCount(link), 0);
  assert.equal(core.ikPreviewRejectReason(f.data.ik.asset), null);
  const shifted = copy(f.data.ik); shifted.asset.chains[0].links[0].min = 10;
  assert.throws(() => core.validateIk(shifted, f.data.bones), /translation limits must contain zero/);
  const skewed = copy(f.data.ik); skewed.asset.chains[0].links[0].axis = [0.6, 0.8, 0];
  assert.throws(() => core.validateIk(skewed, f.data.bones), /signed joint-frame X\/Y\/Z axis/);
});

test("dof validation rejects scalar coexistence, axis mismatch, bad reference and FREE/LOCKED bounds", () => {
  const withDof = (change) => { const d = fixture().data; change(d); return d; };
  assert.throws(() => core.validate(withDof((d) => {
    setDof(d, 0, singleDof("y")); d.ik.asset.chains[0].links[0].min = -30;
  })), /dof.*min\/max|不能同时出现/);
  assert.throws(() => core.validate(withDof((d) => setDof(d, 0, singleDof("x")))), /\.axis:.*does not match.*axis/);
  assert.throws(() => core.validate(withDof((d) => {
    setDof(d, 0, singleDof("y")); d.ik.asset.chains[0].links[0].axis = [0.6, 0, 0.8];
  })), /\.axis:.*signed joint-frame X\/Y\/Z axis/);
  assert.throws(() => core.validate(withDof((d) => {
    setDof(d, 0, singleDof("y")); d.ik.asset.chains[0].links[0].reference_direction = [0, 1, 0];
  })), /reference_direction:.*orthogonal to axis/);
  assert.throws(() => core.validate(withDof((d) => {
    setDof(d, 0, singleDof("y")); d.ik.asset.chains[0].links[0].reference_direction = [2, 0, 0];
  })), /reference_direction:.*normalized/);
  for (const state of ["FREE", "LOCKED"]) {
    assert.throws(() => core.validate(withDof((d) => {
      setDof(d, 0, { rotation: { x: LOCKED, y: { state, min: 0, max: 0 }, z: LOCKED } });
    })), new RegExp(state + " must omit min/max"));
  }
  assert.throws(() => core.validate(withDof((d) => {
    setDof(d, 0, { rotation: { x: LOCKED, y: LIMITED(10, 60), z: LOCKED } });
  })), /LIMITED bounds must contain zero/);
  assert.throws(() => core.validate(withDof((d) => {
    setDof(d, 0, { rotation: { x: LOCKED, y: LIMITED(-181, 60), z: LOCKED } });
  })), /within \[-180, 180\]/);
});

test("imported multi-axis and translation dof assets restore panel state and roundtrip intact", () => {
  const f = fixture(), translation = { x: LIMITED(-32, 16), y: FREE, z: { state: "LOCKED" } };
  const link = f.data.ik.asset.chains[0].links[0];
  delete link.min; delete link.max; delete link.axis; delete link.reference_direction;
  link.type = "FREE_ROTATION";
  link.dof = {
    rotation: { x: LIMITED(-30, 45), y: FREE, z: { state: "LOCKED" } },
    translation,
  };
  f.data.ik.asset.chains[0].solver.variable_scales = [1, 1, 1, 1, 1, 1, 1, 1, 1];
  assert.equal(core.validate(f.data), f.data);
  assert.match(core.ikPreviewRejectReason(f.data.ik.asset), /translation FREE/);
  const h = host(f.groups, { ik: f.ik });
  h.api.hydrate(f.data, "bbmodel");
  assert.deepEqual(h.errors, []);
  const root = new Node("section"); h.api.renderLibIk(root);
  const row = root.querySelectorAll("fieldset").find((n) => n.children[0].textContent === "1. j1");
  assert.equal(presetControl(row).value, "custom");
  assert.equal(axisFields(row, "X").select.value, "LIMITED");
  assert.equal(axisFields(row, "Y").select.value, "FREE");
  assert.equal(axisFields(row, "Z").select.value, "LOCKED");
  assert.ok(axisFields(row, "X").minInput);
  assert.equal(axisFields(row, "Y").minField, undefined);
  assert.equal(axisFields(row, "Y").minInput, undefined);
  const marker = row.querySelectorAll("div").find((n) => n.dataset.unsupported === "translation");
  assert.ok(marker);
  assert.equal(marker.children[1].textContent, "未支持");
  const limitedX = translationFields(row, "X"), freeY = translationFields(row, "Y");
  assert.equal(limitedX.select.value, "LIMITED");
  assert.equal(freeY.select.value, "FREE");
  assert.deepEqual(Object.keys(freeY.select.data.props.options), ["FREE", "LIMITED", "LOCKED"]);
  assert.deepEqual(Object.keys(limitedX.select.data.props.options), ["LIMITED", "LOCKED"]);
  assert.match(limitedX.minTitle, /px/);
  assert.ok(limitedX.minInput);
  assert.equal(freeY.minField, undefined);
  assert.equal(freeY.minInput, undefined);
  assert.equal(translationFields(row, "Z").select.value, "LOCKED");
  setValue(axisFields(row, "X").minInput, "-15");
  root.querySelector("form").onsubmit({ preventDefault() {} });
  const captured = copy(h.api.capture());
  const capturedLink = captured.ik.asset.chains[0].links[0];
  assert.deepEqual(capturedLink.dof.translation, translation);
  assert.deepEqual(capturedLink.dof.rotation.x, { state: "LIMITED", min: -15, max: 45 });
  const model = { elements: [] };
  h.api.exportModel("bbmodel", { model });
  assert.deepEqual(copy(model.lattice.ik.asset.chains[0].links[0].dof.translation), translation);
  assert.deepEqual(copy(model.unhandled_root_fields.lattice.ik.asset.chains[0].links[0].dof.translation), translation);
  const fresh = host(f.groups.map((g) => ({ ...g, lattice_bone: {} })));
  fresh.api.hydrate(core.readExtension(model, "bbmodel"), "bbmodel");
  assert.deepEqual(fresh.errors, []);
  assert.deepEqual(copy(fresh.api.capture()), captured);
});

test("preview accepts LIMITED/LOCKED translation and spherical DOF but rejects FREE translation and FIXED", () => {
  const f = fixture(), sphere = copy(f.ik.asset), link = sphere.chains[0].links[0];
  delete link.min; delete link.max; delete link.axis; delete link.reference_direction;
  link.type = "FREE_ROTATION";
  link.dof = { rotation: { x: FREE, y: LIMITED(-30, 45), z: { state: "LOCKED" } } };
  sphere.chains[0].solver.variable_scales = [1, 1, 1, 1, 1, 1, 1];
  assert.equal(core.ikPreviewRejectReason(sphere), null);
  assert.deepEqual(core.ikPreviewChain(sphere.chains[0]).links[0].dof, link.dof);
  const preset = copy(sphere); delete preset.chains[0].links[0].dof;
  assert.equal(core.ikPreviewRejectReason(preset), null);
  const translated = copy(sphere);
  translated.chains[0].links[0].dof = {
    rotation: { x: LIMITED(-30, 45), y: LOCKED, z: LOCKED },
    translation: { x: LOCKED, y: LOCKED, z: LOCKED },
  };
  // LOCKED translation costs no variable, so a rotating joint stays previewable.
  assert.equal(core.ikPreviewRejectReason(translated), null);
  translated.chains[0].links[0].dof.translation.y = LIMITED(-16, 16);
  assert.equal(core.ikPreviewRejectReason(translated), null);
  translated.chains[0].links[0].dof.translation.y = FREE;
  assert.match(core.ikPreviewRejectReason(translated), /translation FREE/);
  const fixed = copy(f.ik.asset);
  fixed.chains[0].links[0].dof = { rotation: { x: LOCKED, y: LOCKED, z: LOCKED } };
  delete fixed.chains[0].links[0].min; delete fixed.chains[0].links[0].max;
  fixed.chains[0].solver.variable_scales = [1, 1, 1, 1, 1];
  assert.match(core.ikPreviewRejectReason(fixed), /FIXED/);
  const single = copy(f.ik.asset), singleLink = single.chains[0].links[0];
  singleLink.dof = { rotation: { x: LOCKED, y: LIMITED(-30, 60), z: LOCKED } };
  delete singleLink.min; delete singleLink.max;
  assert.equal(core.ikPreviewRejectReason(single), null);
  const chain = copy(single.chains[0]);
  chain.links[0].axis = [0, -1, 0];
  const mapped = core.ikPreviewChain(chain).links[0];
  assert.deepEqual(copy(mapped.axis), [0, 1, 0]);
  assert.equal(mapped.min, -30); assert.equal(mapped.max, 60);
  assert.deepEqual(mapped.dof, chain.links[0].dof);
  singleLink.dof.rotation.y = FREE;
  assert.equal(core.ikPreviewRejectReason(single), null);
});

const close3 = (v, expected, eps = 1e-5) => v.forEach((x, i) => assert.ok(Math.abs(x - expected[i]) < eps, `${x} != ${expected[i]}`));
const treeNodeById = (root, id) => root.querySelectorAll("li").find(node => node.id === id);
const outlinerHeader = (li) => li?.children?.[0];

test("axis presets fix a non-orthogonal reference_direction and preserve an orthogonal one", () => {
  const f = fixture(), joint = f.asset.chains[0].links[0];
  assert.deepEqual(copy(joint.axis), [0, 1, 0]);
  assert.deepEqual(copy(joint.reference_direction), [1, 0, 0]);
  // +Y -> +X preset with +X reference: still orthogonal, keep the user value.
  core.ikSetJointAxis(joint, [1, 0, 0]);
  assert.deepEqual(copy(joint.axis), [1, 0, 0]);
  assert.deepEqual(copy(joint.reference_direction), [0, 1, 0]);
  assert.deepEqual(copy(core.ikDefaultReferenceDirection([1, 0, 0])), [0, 1, 0]);
  assert.deepEqual(copy(core.ikDefaultReferenceDirection([0, 1, 0])), [1, 0, 0]);
  assert.deepEqual(copy(core.ikDefaultReferenceDirection([0, 0, 1])), [1, 0, 0]);
  assert.deepEqual(copy(core.ikDefaultReferenceDirection([0, -1, 0])), [1, 0, 0]);
  // +X axis with +X reference: not orthogonal, replace with deterministic default +Y.
  const diagonal = { ...copy(joint), axis: [0, 0, 1], reference_direction: [1, 0, 0] };
  core.ikSetJointAxis(diagonal, [1, 0, 0]);
  assert.deepEqual(copy(diagonal.axis), [1, 0, 0]);
  assert.deepEqual(copy(diagonal.reference_direction), [0, 1, 0]);
  // Orthogonal reference survives a preset change (old +Z axis with +X reference -> +Y axis).
  const preserved = { ...copy(joint), axis: [0, 0, 1], reference_direction: [1, 0, 0] };
  core.ikSetJointAxis(preserved, [0, 1, 0]);
  assert.deepEqual(copy(preserved.axis), [0, 1, 0]);
  assert.deepEqual(copy(preserved.reference_direction), [1, 0, 0]);
  // Manual arbitrary axis input repairs non-orthogonality too.
  const manual = { ...copy(joint), axis: [0, 0, 1], reference_direction: [1, 0, 0] };
  const s = Math.SQRT1_2;
  core.ikSetJointAxis(manual, [s, s, 0]);
  assert.ok(Math.abs(core.ikReferenceWorldDirection([0, 0, 0, 1], manual).reduce((sum, v, i) => sum + v * manual.axis[i], 0)) < 1e-5);
  assert.equal(Math.abs(manual.reference_direction.reduce((sum, v) => sum + v * v, 0) - 1) < 1e-5, true);
  // PRISMATIC never gains reference_direction.
  const prismatic = { ...copy(joint), type: "PRISMATIC" };
  delete prismatic.reference_direction;
  core.ikSetJointAxis(prismatic, [1, 0, 0]);
  assert.equal("reference_direction" in prismatic, false);
  // Validate a repaired HINGE asset end-to-end.
  const f2 = fixture(), fixed = f2.asset.chains[0].links[0];
  core.ikSetJointAxis(fixed, [1, 0, 0]);
  const ik = core.captureIk(f2.asset, f2.groups);
  assert.deepEqual(core.validate({ ...f2.data, ik }), { ...f2.data, ik });
});

test("chain warning titles combine solve status, diagnostics and config reasons", () => {
  const freeJoint = {
    type: "HINGE", axis: [0, 0, 1], dof: {
      rotation: { x: LOCKED, y: LOCKED, z: LIMITED(-90, 90) },
      translation: { x: FREE, y: LOCKED, z: LOCKED },
    },
  };
  const title = core.ikChainWarningTitle({
    status: "INVALID_INPUT",
    message: "ik.asset.chains.arm.links[0] (j1): translation FREE 尚未支持预览",
    chain: { links: [freeJoint] },
  });
  assert.match(title, /INVALID_INPUT/);
  assert.match(title, /translation FREE 尚未支持预览/);
  assert.match(title, /FREE 平移未支持/);
  assert.equal(title.includes("\n"), false);
  const fixedChain = {
    links: [{ type: "FIXED", dof: { rotation: { x: LOCKED, y: LOCKED, z: LOCKED } } }],
  };
  const fixedTitle = core.ikChainWarningTitle({
    status: "STALLED",
    text: "STALLED · p=0.100000 block · R=0.200000 rad",
    validationError: "ik.reference_direction: must be orthogonal",
    chain: fixedChain,
  });
  assert.match(fixedTitle, /STALLED/);
  assert.match(fixedTitle, /p=0\.100000/);
  assert.match(fixedTitle, /FIXED 全 LOCKED/);
  assert.match(fixedTitle, /must be orthogonal/);
  assert.equal(fixedTitle.includes("\n"), false);
  // Duplicate wording is not repeated in one title.
  const deduped = core.ikChainWarningTitle({
    status: "INVALID_INPUT", message: "FREE 平移未支持", chain: { links: [freeJoint] },
  });
  assert.equal(deduped.split("FREE 平移未支持").length - 1, 1);
});

test("reference arrow world direction composes Group world rotation with frame_orientation", () => {
  const joint = { reference_direction: [1, 0, 0], frame_orientation: [0, 0, 0, 1] };
  close3(core.ikReferenceWorldDirection([0, 0, 0, 1], joint), [1, 0, 0]);
  const z90 = [0, 0, Math.SQRT1_2, Math.SQRT1_2];
  close3(core.ikReferenceWorldDirection(z90, joint), [0, 1, 0]);
  const framed = { reference_direction: [1, 0, 0], frame_orientation: z90 };
  close3(core.ikReferenceWorldDirection([0, 0, 0, 1], framed), [0, 1, 0]);
  close3(core.ikReferenceWorldDirection(z90, framed), [-1, 0, 0]);
  const diagonal = { reference_direction: [0, 1, 0], frame_orientation: core.quaternionFromDegrees([0, 0, 90]) };
  close3(core.ikReferenceWorldDirection(core.quaternionFromDegrees([90, 0, 0]), diagonal), [-1, 0, 0], 1e-5);
  assert.equal(core.ikReferenceWorldDirection([0, 0, 0, 1], { frame_orientation: [0, 0, 0, 1] }), null);
});

test("outliner group selection expands its tree node without collapsing and node clicks select one Group", () => {
  const f = fixture(), h = host(f.groups, { ik: f.ik }), root = new Node("section");
  assert.equal(h.api.renderLibIk(root), true);
  // Collapse the chain first via its native opener.
  const chainLi = treeNodeById(root, "kasuga-ik-arm");
  assert.equal(chainLi.children[1].hidden, false);
  const opener = chainLi.children[0].children.find(n => n.className.includes("icon-open-state"));
  opener.onclick();
  const rootCollapsed = new Node("section");
  h.api.renderLibIk(rootCollapsed);
  assert.equal(treeNodeById(rootCollapsed, "kasuga-ik-arm").children[1].hidden, true);
  // Selecting j3's Group expands the chain and selects its joint row.
  h.Group.multi_selected = [h.groups[2]];
  assert.equal(h.api.syncLibIkSelectionFromOutliner(), true);
  const root2 = new Node("section");
  h.api.renderLibIk(root2);
  const expandedChain = treeNodeById(root2, "kasuga-ik-arm");
  assert.equal(expandedChain.children[1].hidden, false);
  const joint2 = treeNodeById(root2, "kasuga-ik-arm:joint:2");
  assert.ok(outlinerHeader(joint2).className.includes("selected"));
  // Selecting again keeps it expanded (never toggles closed); only one node is selected.
  assert.equal(h.api.syncLibIkSelectionFromOutliner(), true);
  const root3 = new Node("section");
  h.api.renderLibIk(root3);
  assert.equal(treeNodeById(root3, "kasuga-ik-arm").children[1].hidden, false);
  assert.equal(root3.querySelectorAll("div").filter(n => (n.className || "").includes("outliner_object") &&
    (n.className || "").includes("selected")).length, 1);
  // Unbound Group is a no-op.
  const unbound = { uuid: "not-bound", name: "unbound" };
  h.Group.multi_selected = [unbound];
  assert.equal(h.api.syncLibIkSelectionFromOutliner(), false);
  // Clicking a tree node selects it, syncs the bound Group and clears the previous node.
  const beforeSelected = h.groups[2].selected;
  const root4 = new Node("section");
  h.api.renderLibIk(root4);
  const tipLi = treeNodeById(root4, "kasuga-ik-arm:tip");
  h.groups[6].select = function () { this.selected = true; };
  outlinerHeader(tipLi).onclick();
  assert.equal(h.groups[6].selected, true);
  const root5 = new Node("section");
  h.api.renderLibIk(root5);
  assert.ok(outlinerHeader(treeNodeById(root5, "kasuga-ik-arm:tip")).className.includes("selected"));
  const selectedNodes = root5.querySelectorAll("div").filter(n => (n.className || "").includes("outliner_object") &&
    (n.className || "").includes("selected"));
  assert.equal(selectedNodes.length, 1);
  assert.equal(beforeSelected, undefined);
});

test("tree to outliner sync is reentrant-safe and recursive outliner selection does not override the click", () => {
  const f = fixture(), h = host(f.groups, { ik: f.ik }), root = new Node("section");
  h.api.renderLibIk(root);
  let recursiveResult;
  h.groups[1].select = function () {
    h.Group.multi_selected = [h.groups[3]];
    recursiveResult = h.api.syncLibIkSelectionFromOutliner();
  };
  const joint1 = treeNodeById(root, "kasuga-ik-arm:joint:1");
  outlinerHeader(joint1).onclick();
  assert.equal(recursiveResult, false);
  const root2 = new Node("section");
  h.api.renderLibIk(root2);
  assert.ok(outlinerHeader(treeNodeById(root2, "kasuga-ik-arm:joint:1")).className.includes("selected"));
  assert.equal(outlinerHeader(treeNodeById(root2, "kasuga-ik-arm:joint:3")).className.includes("selected"), false);
  // After the guarded call returns, normal outliner -> tree sync still works.
  assert.equal(h.api.syncLibIkSelectionFromOutliner(), true);
  const root3 = new Node("section");
  h.api.renderLibIk(root3);
  assert.ok(outlinerHeader(treeNodeById(root3, "kasuga-ik-arm:joint:3")).className.includes("selected"));
});

test("tree node clicks keep the current config mode while the outline button still switches to edit", () => {
  const f = fixture(), h = host(f.groups, { ik: f.ik }), root = new Node("section");
  assert.equal(h.api.renderLibIk(root), true);
  const bindSelect = (group) => {
    group.select = function () {
      this.selected = true;
      h.Group.multi_selected = [this];
    };
  };
  f.groups.slice(0, 7).forEach(bindSelect);
  outlinerHeader(treeNodeById(root, "kasuga-ik-arm:joint:1")).onclick();
  assert.deepEqual(h.modeSwitches, []);
  assert.equal(h.Modes.id, "kasuga_ik_mode");
  assert.equal(f.groups[1].selected, true);
  assert.deepEqual(h.Group.multi_selected, [f.groups[1]]);
  const root2 = new Node("section");
  h.api.renderLibIk(root2);
  const selectedNodes = root2.querySelectorAll("div").filter(n => (n.className || "").includes("outliner_object") &&
    (n.className || "").includes("selected"));
  assert.equal(selectedNodes.length, 1);
  assert.ok(outlinerHeader(treeNodeById(root2, "kasuga-ik-arm:joint:1")).className.includes("selected"));
  // Physics config mode also stays put for node clicks.
  h.Modes.id = "kasuga_physics_mode";
  outlinerHeader(treeNodeById(root2, "kasuga-ik-arm:tip")).onclick();
  assert.deepEqual(h.modeSwitches, []);
  assert.equal(h.Modes.id, "kasuga_physics_mode");
  assert.equal(f.groups[6].selected, true);
  // In plain edit mode a node click still targets edit mode.
  h.Modes.id = "edit";
  const root3 = new Node("section");
  h.api.renderLibIk(root3);
  outlinerHeader(treeNodeById(root3, "kasuga-ik-arm")).onclick();
  assert.deepEqual(h.modeSwitches, ["edit"]);
  // The explicit "在大纲选择" button keeps switching to edit mode from config mode.
  h.Modes.id = "kasuga_ik_mode";
  h.modeSwitches.length = 0;
  const root4 = new Node("section");
  h.api.renderLibIk(root4);
  const outlineButton = root4.querySelectorAll("button").find(n => n.textContent === "在大纲选择");
  assert.ok(outlineButton);
  outlineButton.onclick();
  assert.deepEqual(h.modeSwitches, ["edit"]);
});

test("constant_channels validation accepts BONE targets and rejects malformed mixes", () => {
  const constant = (overrides = {}) => ({
    px: true, py: false, pz: true, rx: true, ry: true, rz: true, ...overrides,
  });
  const pose = () => ({ position: [160, 320, 0], orientation: [0, 0, 0, 1] });
  const accepted = (mutate) => {
    const d = fixture().data;
    mutate(d.ik.asset.targets[0]);
    return core.validate(d);
  };
  assert.equal(accepted(() => {}).ik.asset.targets[0].constant_channels, undefined);
  assert.equal(accepted(() => {}).ik.asset.targets[0].constant_pose, undefined);
  const added = core.appendIkTarget(fixture().ik, { id: "40000000-0000-4000-8000-000000000001", name: "spare" });
  assert.equal(added.asset.targets[1].constant_channels, undefined);
  assert.equal(added.asset.targets[1].constant_pose, undefined);
  // All-false is valid without a pose; active channels require a valid pose.
  accepted((t) => { t.constant_channels = constant({ px: false, pz: false, rx: false, ry: false, rz: false }); });
  accepted((t) => { t.constant_channels = constant(); t.constant_pose = pose(); });
  accepted((t) => { t.constant_channels = constant({ rx: false, ry: false, rz: false }); t.constant_pose = pose(); });
  const changes = [
    [t => { t.constant_channels = null; }, /constant_channels: object required/],
    [t => { t.constant_channels = constant({ extra: true }); }, /constant_channels.extra: unsupported field/],
    [t => { t.constant_channels = { px: true, py: false }; }, /constant_channels.pz: boolean required/],
    [t => { t.constant_channels = constant({ px: 1 }); }, /constant_channels.px: boolean required/],
    [t => { t.constant_channels = constant({ rz: false }); }, /constant_channels: rotation channels rx\/ry\/rz must be equal/],
    [t => { t.constant_channels = constant(); }, /constant_pose: required/],
    [t => { t.constant_channels = constant({ px: false, pz: false, rx: false, ry: false, rz: false }); t.constant_pose = pose(); }, /constant_pose: forbidden/],
    [t => { t.constant_pose = pose(); }, /constant_pose: forbidden/],
    [t => { t.constant_channels = constant(); t.constant_pose = { position: [0, 0], orientation: [0, 0, 0, 1] }; }, /constant_pose.position/],
    [t => { t.constant_channels = constant(); t.constant_pose = { position: [0, 0, 0], orientation: [0, 0, 0, 0] }; }, /constant_pose.orientation/],
    [t => { t.source_kind = "CONSTANT"; t.constant_channels = constant(); t.constant_pose = pose(); }, /constant_channels: only BONE/],
    [t => { t.mode = "LEGACY_DIRECTION"; t.constant_channels = constant(); t.constant_pose = pose(); }, /constant_channels: only BONE/],
    [t => { t.mode = "OTHER"; t.constant_channels = constant({ px: false, pz: false, rx: false, ry: false, rz: false }); }, /constant_channels: only BONE/],
    [t => { t.source_kind = "CONSTANT"; t.constant_channels = constant({ px: false, pz: false, rx: false, ry: false, rz: false }); }, /constant_channels: only BONE/],
  ];
  for (const [change, error] of changes) {
    const d = fixture().data; change(d.ik.asset.targets[0]);
    assert.throws(() => core.validate(d), error);
  }
});

test("constant channel toggle helper is atomic, whole-unit for rotation and clears both fields when off", () => {
  const target = {
    id: "goal_target",
    mask: Object.fromEntries(["px", "py", "pz", "rx", "ry", "rz"].map(k => [k, true])),
    weights: { position: 1, orientation: 1 },
  };
  let captures = 0;
  const capture = () => { captures++; return { position: [16, 32, 48], orientation: [0, 0, 0, 1] }; };
  core.ikSetTargetConstantChannel(target, "px", true, capture);
  assert.equal(captures, 1);
  assert.deepEqual(target.constant_channels, { px: true, py: false, pz: false, rx: false, ry: false, rz: false });
  assert.deepEqual(target.constant_pose, { position: [16, 32, 48], orientation: [0, 0, 0, 1] });
  core.ikSetTargetConstantChannel(target, "px", true, capture);
  assert.equal(captures, 1);
  core.ikSetTargetConstantChannel(target, "rz", true, capture);
  assert.deepEqual(target.constant_channels, { px: true, py: false, pz: false, rx: true, ry: true, rz: true });
  core.ikSetTargetConstantChannel(target, "px", false, capture);
  assert.equal(target.constant_channels.px, false);
  assert.ok(target.constant_pose);
  core.ikSetTargetConstantChannel(target, "rx", false, capture);
  assert.equal("constant_channels" in target, false);
  assert.equal("constant_pose" in target, false);
  assert.equal(captures, 1);
  assert.ok(Object.values(target.mask).every(Boolean));
  const bare = { id: "goal_target", mask: target.mask, weights: target.weights };
  assert.throws(() => core.ikSetTargetConstantChannel(bare, "py", true), /constant_pose: required/);
  assert.equal(bare.constant_channels, undefined);
  assert.throws(() => core.ikSetTargetConstantChannel(bare, "py", true, () => { throw Error("goal missing"); }), /goal missing/);
  assert.equal(bare.constant_channels, undefined);
  assert.equal(bare.constant_pose, undefined);
});

test("constant target fields survive capture, hydrate, export and target id rename", () => {
  const f = fixture(), t = f.asset.targets[0];
  t.constant_channels = { px: true, py: false, pz: true, rx: true, ry: true, rz: true };
  t.constant_pose = { position: [16, 32, 0], orientation: core.quaternionFromDegrees([10, 20, 30]) };
  const ik = core.captureIk(f.asset, f.groups);
  assert.deepEqual(copy(ik.asset.targets[0].constant_channels), t.constant_channels);
  assert.deepEqual(copy(ik.asset.targets[0].constant_pose), t.constant_pose);
  const h = host(f.groups, { ik }), root = new Node("section");
  h.api.renderLibIk(root);
  const targetSet = root.querySelectorAll("fieldset").find(n => n.children[0].textContent.startsWith("目标 arm_goal"));
  assert.ok(targetSet);
  assert.match(targetSet.children[0].textContent, /常量 px\/pz\/rx\/ry\/rz/);
  const label = (scope, text) => scope.querySelectorAll("label").find(n => n.textContent === text);
  const idInput = label(targetSet, "目标 id").parentNode.querySelectorAll("input")[0];
  idInput.value = "renamed_goal"; idInput.oninput();
  const editCoord = (scope, text, values) => {
    const row = scope.querySelectorAll("div").find(n => n.dataset.coordinateLabel === text);
    assert.ok(row, text + " row");
    const inputs = row.querySelectorAll(".nslide");
    assert.equal(inputs.length, 3);
    inputs.forEach((input, i) => { input.value = String(values[i]); input.oninput(); });
  };
  const positionRow = targetSet.querySelectorAll("div").find(n => n.dataset.coordinateLabel === "constant_pose 位置"),
    rotationRow = targetSet.querySelectorAll("div").find(n => n.dataset.coordinateLabel === "constant_pose 旋转");
  assert.equal(positionRow.attributes["data-disabled-axes"], "y");
  assert.equal(rotationRow.attributes["data-disabled-axes"], "");
  editCoord(targetSet, "constant_pose 位置", [32, 64, 16]);
  editCoord(targetSet, "constant_pose 旋转", [0, 45, 0]);
  const toggle = (text) => label(targetSet, text).parentNode.querySelectorAll("input")[0];
  assert.equal(toggle("X 读常量").checked, true);
  assert.equal(toggle("朝向读常量").checked, true);
  const x = toggle("X 读常量"); x.checked = false; x.oninput();
  const rotation = toggle("朝向读常量"); rotation.checked = false; rotation.oninput();
  root.querySelector("form").onsubmit({ preventDefault() {} });
  assert.deepEqual(h.errors, []);
  const captured = copy(h.api.capture().ik).asset.targets[0];
  assert.equal(captured.id, "renamed_goal");
  assert.equal(h.api.capture().ik.asset.chains[0].target_id, "renamed_goal");
  assert.deepEqual(captured.constant_channels, { px: false, py: false, pz: true, rx: false, ry: false, rz: false });
  assert.deepEqual(captured.constant_pose.position, [32, 32, 16]);
  assert.deepEqual(captured.constant_pose.orientation, core.quaternionFromDegrees([0, 45, 0]));
  assert.ok(Object.values(captured.mask).every(Boolean));
  // Turning the final constant channel off deletes both fields on the live draft.
  const next = new Node("section");
  h.api.renderLibIk(next);
  const nextSet = next.querySelectorAll("fieldset").find(n => n.children[0].textContent.startsWith("目标 renamed_goal"));
  const pz = label(nextSet, "Z 读常量").parentNode.querySelectorAll("input")[0];
  assert.equal(pz.checked, true); pz.checked = false; pz.oninput();
  next.querySelector("form").onsubmit({ preventDefault() {} });
  const cleared = copy(h.api.capture().ik).asset.targets[0];
  assert.equal("constant_channels" in cleared, false);
  assert.equal("constant_pose" in cleared, false);
  assert.ok(Object.values(cleared.mask).every(Boolean));
  // Roundtrip through export remains exact.
  const model = { elements: [] };
  h.api.exportModel("bbmodel", { model });
  assert.equal(core.validate(model.lattice), model.lattice);
});

test("constant channel toggles render in one row and gate constant_pose axes and orientation", () => {
  const f = fixture(), t = f.asset.targets[0];
  t.constant_channels = { px: true, py: false, pz: true, rx: false, ry: false, rz: false };
  t.constant_pose = { position: [16, 32, 48], orientation: [0, 0, 0, 1] };
  const ik = core.captureIk(f.asset, f.groups), h = host(f.groups, { ik }), root = new Node("section");
  h.api.renderLibIk(root);
  const targetSet = root.querySelectorAll("fieldset").find(n => n.children[0].textContent.startsWith("目标 arm_goal"));
  assert.ok(targetSet);
  const row = targetSet.querySelectorAll(".kasuga-constant-toggles")[0];
  assert.ok(row, "single toggle row");
  assert.ok(row.className.includes("kasuga-row"));
  const inputs = row.querySelectorAll("input");
  assert.equal(inputs.length, 4);
  assert.deepEqual(inputs.map(input => input.type), ["checkbox", "checkbox", "checkbox", "checkbox"]);
  assert.deepEqual(inputs.map(input => input.attributes["aria-label"]),
    ["X 轴读常量", "Y 轴读常量", "Z 轴读常量", "朝向读常量"]);
  assert.deepEqual(row.querySelectorAll("label").map(label => label.textContent),
    ["X 读常量", "Y 读常量", "Z 读常量", "朝向读常量"]);
  assert.equal(inputs[0].checked, true);
  assert.equal(inputs[1].checked, false);
  assert.equal(inputs[2].checked, true);
  assert.equal(inputs[3].checked, false);
  const positionRow = targetSet.querySelectorAll("div").find(n => n.dataset.coordinateLabel === "constant_pose 位置"),
    rotationRow = targetSet.querySelectorAll("div").find(n => n.dataset.coordinateLabel === "constant_pose 旋转");
  assert.equal(positionRow.attributes["data-disabled-axes"], "y");
  assert.equal(rotationRow.attributes["data-disabled-axes"], "xyz");
  assert.equal(positionRow.querySelectorAll(".kasuga-ik-coordinate-disabled").length, 1);
  assert.equal(rotationRow.querySelectorAll(".kasuga-ik-coordinate-disabled").length, 3);
});

test("target mask checkboxes render as two rows of three and still write t.mask", () => {
  const f = fixture(), h = host(f.groups, { ik: f.ik }), root = new Node("section");
  assert.equal(h.api.renderLibIk(root), true);
  const targetSet = root.querySelectorAll("fieldset").find(n => n.children[0].textContent.startsWith("目标 arm_goal"));
  assert.ok(targetSet);
  const rows = targetSet.querySelectorAll(".kasuga-mask-toggles");
  assert.equal(rows.length, 2);
  assert.deepEqual(rows.map(row => row.querySelectorAll("label").map(label => label.textContent)),
    [["mask.px", "mask.py", "mask.pz"], ["mask.rx", "mask.ry", "mask.rz"]]);
  for (const row of rows) {
    assert.ok(row.className.includes("kasuga-row"));
    assert.equal(row.querySelectorAll(".kasuga-field").length, 3);
    assert.deepEqual(row.querySelectorAll("input").map(input => input.attributes.type),
      ["checkbox", "checkbox", "checkbox"]);
  }
  const inputs = rows.flatMap(row => row.querySelectorAll("input"));
  assert.equal(inputs.length, 6);
  assert.ok(inputs.every(input => input.checked === true));
  const ry = rows[1].querySelectorAll("label").find(n => n.textContent === "mask.ry")
    .parentNode.querySelectorAll("input")[0];
  ry.checked = false; ry.oninput();
  root.querySelector("form").onsubmit({ preventDefault() {} });
  assert.deepEqual(h.errors, []);
  const mask = copy(h.api.capture().ik).asset.targets[0].mask;
  assert.deepEqual(mask, { px: true, py: true, pz: true, rx: true, ry: false, rz: true });
});

test("coordinate toolbar disabled axes ignore edits and follow setDisabledAxes", () => {
  const h = host(fixture().groups), parent = new Node("section");
  let values = [1, 2, 3];
  const resource = h.api.mountCoordinateToolbar(parent, "门控坐标", () => values,
    next => { values = copy(next); }, { panel: h.panel, disabledAxes: [false, true, false] });
  assert.equal(resource.sliders[1].disabled, true);
  assert.equal(resource.sliders[1].node.attributes["aria-disabled"], "true");
  assert.equal(resource.sliders[0].disabled, false);
  resource.sliders[1].change(n => n + 5);
  assert.deepEqual(values, [1, 2, 3]);
  resource.setDisabledAxes([true, false, false]);
  assert.equal(resource.sliders[0].disabled, true);
  assert.equal(resource.sliders[1].disabled, false);
  resource.sliders[0].change(n => n + 5);
  assert.deepEqual(values, [1, 2, 3]);
  resource.sliders[1].change(n => n + 5);
  assert.deepEqual(values, [1, 7, 3]);
  resource.dispose();
});
