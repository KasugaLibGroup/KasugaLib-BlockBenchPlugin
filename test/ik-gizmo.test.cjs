const { test } = require("node:test");
const assert = require("node:assert/strict");
const core = require("../kasuga_model_components.js");
const close = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) <= eps, `${a} != ${b}`);
const close3 = (a, b, eps = 1e-6) => a.forEach((v, i) => close(v, b[i], eps));

test("gizmo screen-constant length converts perspective and orthographic pixels to world units", () => {
  const perspective = { isOrtho: false, fov: 90 };
  close(core.ikGizmoWorldPerPixel(perspective, 100, 600), 100 * 2 / 600);
  close(core.ikGizmoWorldLength(perspective, 100, 600, 72), 24);
  const ortho = { isOrtho: true, top: 7.5, bottom: -7.5, zoom: 0.5 };
  close(core.ikGizmoWorldPerPixel(ortho, 999, 600), 15 / 0.5 / 600);
  close(core.ikGizmoWorldLength(ortho, 999, 600, 72), 3.6);
  // Halving viewport height doubles world length per pixel; distance does not affect ortho.
  close(core.ikGizmoWorldLength(perspective, 100, 300, 72), 48);
  close(core.ikGizmoWorldLength(ortho, 10, 600, 72), core.ikGizmoWorldLength(ortho, 900, 600, 72));
  assert.equal(core.ikGizmoWorldPerPixel(perspective, 100, 0), 0);
});

test("rotation gizmo specs give sector start/sweep, full circles, and omit locked axes", () => {
  const hinge = { type: "HINGE", frame_orientation: [0, 0, 0, 1], axis: [0, 0, 1],
    reference_direction: [1, 0, 0], min: -45, max: 45 };
  let specs = core.ikRotationGizmoSpecs(hinge);
  assert.equal(specs.length, 1);
  assert.equal(specs[0].axisIndex, 2);
  close(specs[0].start, -Math.PI / 4);
  close(specs[0].sweep, Math.PI / 2);
  assert.equal(specs[0].full, false);
  close3(specs[0].axis, [0, 0, 1]);
  close3(specs[0].zero, [1, 0, 0]);

  const full = core.ikRotationGizmoSpecs({ ...hinge, min: -180, max: 180 })[0];
  assert.equal(full.full, true);
  close(full.start, 0);
  close(full.sweep, Math.PI * 2);

  const explicit = { type: "FREE_ROTATION", frame_orientation: [0, 0, 0, 1], dof: {
    rotation: {
      x: { state: "LOCKED" }, y: { state: "LOCKED" },
      z: { state: "LIMITED", min: -90, max: 30 },
    },
  } };
  specs = core.ikRotationGizmoSpecs(explicit);
  assert.equal(specs.length, 1);
  assert.equal(specs[0].axisIndex, 2);
  close(specs[0].start, -Math.PI / 2);
  close(specs[0].sweep, (120 * Math.PI) / 180);
  assert.equal(specs[0].full, false);
  close3(specs[0].zero, core.ikDefaultReferenceDirection([0, 0, 1]));

  const free = core.ikRotationGizmoSpecs({ type: "FREE_ROTATION", frame_orientation: [0, 0, 0, 1], dof: {
    rotation: { x: { state: "FREE" }, y: { state: "LOCKED" }, z: { state: "LOCKED" } },
  } });
  assert.equal(free.length, 1);
  assert.equal(free[0].full, true);
  close(free[0].sweep, Math.PI * 2);

  assert.deepEqual(core.ikRotationGizmoSpecs({ type: "FREE_ROTATION", frame_orientation: [0, 0, 0, 1], dof: {
    rotation: { x: { state: "LOCKED" }, y: { state: "LOCKED" }, z: { state: "LOCKED" } },
  } }), []);
  assert.equal(core.ikRotationGizmoSpecs({ type: "FREE_ROTATION", frame_orientation: [0, 0, 0, 1] }).length, 3);
  assert.deepEqual(core.ikRotationGizmoSpecs({ type: "FIXED", frame_orientation: [0, 0, 0, 1] }), []);
});

test("translation gizmo segments span pivot + axis*min/max and skip FREE/LOCKED", () => {
  const legacy = { type: "PRISMATIC", frame_orientation: [0, 0, 0, 1], axis: [1, 0, 0], min: -8, max: 24 };
  let segments = core.ikTranslationGizmoSegments(legacy, [10, 0, 0], [0, 0, 0, 1]);
  assert.equal(segments.length, 1);
  close3(segments[0].start, [2, 0, 0]);
  close3(segments[0].end, [34, 0, 0]);

  const rotated = { ...legacy, axis: [1, 0, 0], frame_orientation: core.quaternionFromDegrees([0, 0, 90]) };
  segments = core.ikTranslationGizmoSegments(rotated, [0, 0, 0], [0, 0, 0, 1]);
  close3(segments[0].start, [0, -8, 0], 1e-5);
  close3(segments[0].end, [0, 24, 0], 1e-5);

  const explicit = { type: "PRISMATIC", frame_orientation: [0, 0, 0, 1], dof: {
    translation: {
      x: { state: "LOCKED" }, y: { state: "LIMITED", min: -4, max: 12 }, z: { state: "FREE" },
    },
  } };
  segments = core.ikTranslationGizmoSegments(explicit, [1, 2, 3], [0, 0, 0, 1]);
  assert.equal(segments.length, 1);
  close3(segments[0].start, [1, -2, 3]);
  close3(segments[0].end, [1, 14, 3]);

  const none = { type: "PRISMATIC", frame_orientation: [0, 0, 0, 1], dof: {
    translation: {
      x: { state: "LOCKED" }, y: { state: "FREE" }, z: { state: "LOCKED" },
    },
  } };
  assert.deepEqual(core.ikTranslationGizmoSegments(none, [0, 0, 0], [0, 0, 0, 1]), []);
  assert.deepEqual(core.ikTranslationGizmoSegments(legacy, [0, 0, 0], null), []);
});
