/* Lattice Model Components — one-file Blockbench plugin and testable authoring core. */
(function () {
  "use strict";
  const clone = (value) => JSON.parse(JSON.stringify(value));
  const add = (a, b) => a.map((v, i) => v + b[i]),
    sub = (a, b) => a.map((v, i) => v - b[i]);
  const mul = (a, s) => a.map((v) => v * s),
    dot = (a, b) => a.reduce((s, v, i) => s + v * b[i], 0);
  const cross = (a, b) => [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
  const length = (a) => Math.hypot(...a),
    distance = (a, b) => length(sub(a, b));
  const norm = (a) => (length(a) > 1e-10 ? mul(a, 1 / length(a)) : [0, 0, 0]);
  function rotate(v, axis, angle) {
    const c = Math.cos(angle),
      s = Math.sin(angle);
    return add(
      add(mul(v, c), mul(cross(axis, v), s)),
      mul(axis, dot(axis, v) * (1 - c)),
    );
  }
  function finite(value, path, min = -Infinity, max = Infinity) {
    if (
      typeof value !== "number" ||
      !Number.isFinite(value) ||
      value < min ||
      value > max
    )
      throw Error(`${path}: expected finite number in [${min}, ${max}]`);
  }
  function vector(v, path) {
    if (!Array.isArray(v) || v.length !== 3)
      throw Error(`${path}: expected vector3`);
    v.forEach((n, i) => finite(n, `${path}[${i}]`));
  }
  // New lib IK is a model-level asset. Legacy components.ik data stays readable and cannot mix with lib IK.
  const IK_MASK = ["px", "py", "pz", "rx", "ry", "rz"];
  const IK_SOLVER = {
    algorithm: "lattice:dls", position_tolerance: 0.16, orientation_tolerance: 0.57,
    max_rotation_step: 10, total_step_budget: 2048, iterations: 64, damping: 0.1,
    max_translation_step: 1, characteristic_length: 16,
    variable_scales: [1, 1, 1, 1, 1, 1], seed_strategy: "current",
  };
  const identityPose = () => ({ position: [0, 0, 0], orientation: [0, 0, 0, 1] });
  // IkAssetJsonDecoder.PIXELS_PER_BLOCK and KsgBbModelLoader.BlockBenchTransform.
  const IK_PIXELS_PER_BLOCK = 16, IK_RAD = Math.PI / 180;
  function ikQuatMultiply(a, b, out) {
    const x = a[0], y = a[1], z = a[2], w = a[3], X = b[0], Y = b[1], Z = b[2], W = b[3];
    out[0] = w * X + x * W + y * Z - z * Y;
    out[1] = w * Y - x * Z + y * W + z * X;
    out[2] = w * Z + x * Y - y * X + z * W;
    out[3] = w * W - x * X - y * Y - z * Z;
    return out;
  }
  function ikQuatInverse(q, out) {
    out[0] = -q[0]; out[1] = -q[1]; out[2] = -q[2]; out[3] = q[3]; return out;
  }
  function ikQuatRotate(q, v, out) {
    const x = v[0], y = v[1], z = v[2], tx = 2 * (q[1] * z - q[2] * y),
      ty = 2 * (q[2] * x - q[0] * z), tz = 2 * (q[0] * y - q[1] * x);
    out[0] = x + q[3] * tx + q[1] * tz - q[2] * ty;
    out[1] = y + q[3] * ty + q[2] * tx - q[0] * tz;
    out[2] = z + q[3] * tz + q[0] * ty - q[1] * tx; return out;
  }
  // Math.rint in HingeJointModel uses ties-to-even, unlike Math.round.
  function ikRint(v) { const f = Math.floor(v), d = v - f; return d === .5 ? (f % 2 ? f + 1 : f) : Math.round(v); }
  function projectHingeAngle(q, seed, min, max) {
    finite(q, "hinge angle");
    if (q >= min && q <= max) return q;
    const period = Math.PI * 2, low = Math.ceil((min - q) / period), high = Math.floor((max - q) / period);
    if (low <= high) return q + Math.max(low, Math.min(high, Number.isFinite(seed) ? ikRint((seed - q) / period) : low)) * period;
    let best = q, bestDistance = Infinity, bestSeed = Infinity;
    const base = Math.floor((min - q) / period);
    for (let turns = base - 1; turns <= base + 2; turns++) {
      const value = q + turns * period, d = value < min ? min - value : value > max ? value - max : 0, s = Math.abs(value - seed);
      if (d < bestDistance - 1e-9 || (Math.abs(d - bestDistance) <= 1e-9 && s < bestSeed)) { best = value; bestDistance = d; bestSeed = s; }
    }
    return Math.max(min, Math.min(max, best));
  }
  function hingeLocalRotation(bind, joint, angle, out = [0, 0, 0, 1]) {
    const s = Math.sin(angle / 2), axis = joint.axis, frame = joint.frame_orientation;
    ikQuatMultiply(bind, frame, out);
    ikQuatMultiply(out, [axis[0] * s, axis[1] * s, axis[2] * s, Math.cos(angle / 2)], out);
    ikQuatMultiply(out, [-frame[0], -frame[1], -frame[2], frame[3]], out);
    const n = Math.hypot(...out); for (let i = 0; i < 4; i++) out[i] /= n; return out;
  }
  function extractHingeAngle(bind, joint, local, seed = 0) {
    const frame = joint.frame_orientation, q = [0, 0, 0, 1], v = [0, 0, 0];
    ikQuatMultiply(ikQuatInverse(frame, q), [-bind[0], -bind[1], -bind[2], bind[3]], q);
    ikQuatMultiply(q, local, q); ikQuatMultiply(q, frame, q);
    ikQuatRotate(q, joint.reference_direction, v);
    const axis = joint.axis, parallel = dot(axis, v); for (let i = 0; i < 3; i++) v[i] -= axis[i] * parallel;
    const n = Math.hypot(...v), raw = n <= 1e-6 ? 0 : Math.atan2(dot(mul(v, 1 / n), cross(axis, joint.reference_direction)), Math.max(-1, Math.min(1, dot(mul(v, 1 / n), joint.reference_direction))));
    return Number.isFinite(seed) ? raw + ikRint((seed - raw) / (2 * Math.PI)) * 2 * Math.PI : raw;
  }
  const ikNearestAngle = (q, seed) => Number.isFinite(seed) ? q + ikRint((seed - q) / (2 * Math.PI)) * 2 * Math.PI : q;
  function ikRotationVariables(joint) {
    if (!joint.dof) {
      if (joint.type === "FREE_ROTATION") return [0, 1, 2].map(axis => ({axis, state: "FREE"}));
      if (joint.type === "FIXED") return [];
      return [{axis: ikFrameAxisIndex(joint.axis), state: "LIMITED", min: joint.min * IK_RAD, max: joint.max * IK_RAD}];
    }
    return IK_DOF_AXES.flatMap((key, axis) => {
      const limit = joint.dof.rotation?.[key];
      return !limit || limit.state === "LOCKED" ? [] : [{axis, state: limit.state, min: limit.min * IK_RAD, max: limit.max * IK_RAD}];
    });
  }
  function projectRotationVariable(variable, q, seed) {
    finite(q, "rotation angle");
    return variable.state === "FREE" ? ikNearestAngle(q, seed) : projectHingeAngle(q, seed, variable.min, variable.max);
  }
  // Translation limits are authored in pixel and solved in block units.
  function projectTranslationVariable(variable, q) {
    finite(q, "translation offset");
    return Math.max(variable.min, Math.min(variable.max, q));
  }
  // Explicit dof variables are joint-frame X/Y/Z; the legacy PRISMATIC preset
  // keeps its declared unit axis and scalar pixel limits.
  function ikTranslationVariables(joint) {
    if (!joint.dof) {
      if (joint.type !== "PRISMATIC") return [];
      const index = ikDisplayAxisIndex(joint), direction = [0, 0, 0];
      if (Array.isArray(joint.axis) && joint.axis.length === 3) for (let i = 0; i < 3; i++) direction[i] = joint.axis[i];
      else direction[index] = 1;
      return [{ kind: "translation", axis: index, direction, state: "LIMITED",
        min: (Number.isFinite(joint.min) ? joint.min : 0) / IK_PIXELS_PER_BLOCK,
        max: (Number.isFinite(joint.max) ? joint.max : 0) / IK_PIXELS_PER_BLOCK }];
    }
    const translation = joint.dof.translation;
    if (!translation) return [];
    return IK_DOF_AXES.flatMap((key, axis) => {
      const limit = translation[key];
      if (!limit || limit.state === "LOCKED") return [];
      const direction = [0, 0, 0]; direction[axis] = 1;
      return [{ kind: "translation", axis, direction, state: limit.state,
        min: (Number.isFinite(limit.min) ? limit.min : 0) / IK_PIXELS_PER_BLOCK,
        max: (Number.isFinite(limit.max) ? limit.max : 0) / IK_PIXELS_PER_BLOCK }];
    });
  }
  // Chain order, then rotation X/Y/Z, then translation X/Y/Z; LOCKED axes never allocate.
  function ikJointVariables(joint) {
    return [...ikRotationVariables(joint).map(variable => ({ kind: "rotation", ...variable })),
      ...ikTranslationVariables(joint)];
  }
  function projectSphericalAngles(joint, values, seed = [0, 0, 0]) {
    vector(Array.from(values), "spherical angles");
    const result = [0, 0, 0];
    for (const variable of ikRotationVariables(joint))
      result[variable.axis] = projectRotationVariable(variable, values[variable.axis], seed[variable.axis]);
    return result;
  }
  function sphericalLocalRotation(bind, joint, values, out = [0, 0, 0, 1]) {
    // rotationZYX: Rz(z) Ry(y) Rx(x); LOCKED coordinates are always zero.
    const states = ikJointDofStates(joint), x = states[0] === "LOCKED" ? 0 : values[0] / 2,
      y = states[1] === "LOCKED" ? 0 : values[1] / 2, z = states[2] === "LOCKED" ? 0 : values[2] / 2,
      sx = Math.sin(x), sy = Math.sin(y), sz = Math.sin(z), cx = Math.cos(x), cy = Math.cos(y), cz = Math.cos(z),
      frame = joint.frame_orientation;
    ikQuatMultiply(bind, frame, out);
    ikQuatMultiply(out, [sx * cy * cz - cx * sy * sz, cx * sy * cz + sx * cy * sz, cx * cy * sz - sx * sy * cz, cx * cy * cz + sx * sy * sz], out);
    ikQuatMultiply(out, [-frame[0], -frame[1], -frame[2], frame[3]], out);
    const n = Math.hypot(...out); for (let i = 0; i < 4; i++) out[i] /= n; return out;
  }
  function extractSphericalAngles(bind, joint, local, seed = [0, 0, 0]) {
    const n = Math.hypot(...local);
    if (!Number.isFinite(n) || n <= 1e-6) throw Error("localRotation must be finite and normalizable");
    const reference = seed?.length === 3 && seed.every(Number.isFinite) ? seed : [0, 0, 0], frame = joint.frame_orientation, r = [0, 0, 0, 1];
    ikQuatMultiply(ikQuatInverse(frame, r), [-bind[0], -bind[1], -bind[2], bind[3]], r);
    ikQuatMultiply(r, local.map(v => v / n), r); ikQuatMultiply(r, frame, r);
    const [x, y, z, w] = r, norm = dot(r, r), m00 = 1 - 2 * (y * y + z * z) / norm,
      m10 = 2 * (x * y + w * z) / norm, sinY = Math.max(-1, Math.min(1, 2 * (w * y - z * x) / norm)),
      cosY = Math.hypot(m00, m10), pitch = Math.atan2(sinY, cosY);
    let branches;
    if (cosY <= 1e-6) {
      const coupled = Math.atan2(-2 * (x * y - w * z) / norm, 1 - 2 * (x * x + z * z) / norm), sign = sinY >= 0 ? 1 : -1,
        low = projectSphericalAngles(joint, [-Math.PI, -Math.PI, -Math.PI], reference), high = projectSphericalAngles(joint, [Math.PI, Math.PI, Math.PI], reference);
      branches = [reference[0], 0, low[0], high[0], sign * (reference[2] - coupled), sign * (low[2] - coupled), sign * (high[2] - coupled)]
        .map(roll => [roll, pitch, coupled + sign * roll]);
    } else {
      const roll = Math.atan2(2 * (w * x + y * z) / norm, 1 - 2 * (x * x + y * y) / norm), yaw = Math.atan2(m10, m00);
      branches = [[roll, pitch, yaw], [roll + Math.PI, Math.PI - pitch, yaw + Math.PI]];
    }
    let best, bestError = Infinity, bestDistance = Infinity;
    for (const branch of branches) {
      const equivalent = branch.map((v, i) => ikNearestAngle(v, reference[i])), projected = projectSphericalAngles(joint, equivalent, reference),
        desired = sphericalLocalRotation(bind, joint, projected), error = Math.min(...[1, -1].map(sign => local.reduce((sum, v, i) => sum + (v / n - sign * desired[i]) ** 2, 0))),
        distance = projected.reduce((sum, v, i) => sum + (v - reference[i]) ** 2, 0);
      if (error < bestError - 1e-10 || (Math.abs(error - bestError) <= 1e-10 && distance < bestDistance)) {
        best = equivalent; bestError = error; bestDistance = distance;
      }
    }
    return best;
  }
  // Pure DlsChainKinematics / DlsSolver port. All geometry is block/radian;
  // iteration buffers are retained by the runtime, never allocated inside FK/line search.
  function createDlsRuntime(chain, locals, rootParent = identityPose(), effectorRelative = identityPose()) {
    chain = ikPreviewChain(chain);
    const reject = ikPreviewRejectReason({chains: [chain]}); if (reject) throw Error(reject);
    // Joint slices expand in chain order, then rotation X/Y/Z, then translation X/Y/Z, omitting LOCKED axes.
    const jointCount = chain.links.length, jointOffsets = [0], rotationCounts = [], variables = [],
      layoutOf = joint => ikJointVariables(joint).map(v => v.kind[0] + v.axis).join(","),
      layout = chain.links.map(layoutOf).join(":");
    chain.links.forEach(joint => {
      const active = ikJointVariables(joint);
      rotationCounts.push(ikRotationVariables(joint).length);
      variables.push(...active); jointOffsets.push(variables.length);
    });
    const n = variables.length, buffer = size => new Float64Array(size),
      sample = () => ({position: buffer(3), orientation: buffer(4), pivots: Array.from({length: n}, () => buffer(3)), axes: Array.from({length: n}, () => buffer(3))}),
      a = sample(), b = sample(), angles = buffer(n), trial = buffer(n), delta = buffer(n),
      normal = buffer(n * n), lower = buffer(n * n), gradient = buffer(n), y = buffer(n),
      row = buffer(n), error = buffer(6), p = buffer(3), q = buffer(4), localQ = buffer(4), tempQ = buffer(4), temp = buffer(3),
      localAxes = Array.from({length: jointCount}, () => buffer(3)), binds = locals.map(l => l.orientation.slice()),
      dense = buffer(3), parentFrame = buffer(4), frameQ = buffer(4);
    let lastValid = null, current = a, probe = b, hasTranslation = variables.some(v => v.kind === "translation");
    const offset = identityPose();
    function configure(next) {
      next = ikPreviewChain(next);
      if (next.links.map(layoutOf).join(":") !== layout)
        throw Error("DOF layout changed; recreate runtime");
      chain = next;
      offset.position = next.effector_offset.position.map(v => v / IK_PIXELS_PER_BLOCK);
      offset.orientation = next.effector_offset.orientation;
      for (let i = 0; i < jointCount; i++) {
        const active = ikJointVariables(next.links[i]);
        for (let k = 0; k < active.length; k++) variables[jointOffsets[i] + k] = active[k];
        if (rotationCounts[i] === 1) ikQuatRotate(next.links[i].frame_orientation, next.links[i].axis, localAxes[i]);
      }
      hasTranslation = variables.some(v => v.kind === "translation");
    }
    configure(chain);
    const projectVariable = (variable, angle, seed) =>
      variable.kind === "translation" ? projectTranslationVariable(variable, angle) : projectRotationVariable(variable, angle, seed);
    function evaluate(values, out = a) {
      p.set(rootParent.position); q.set(rootParent.orientation);
      let scale = rootParent.scale ?? 1;
      for (let i = 0; i < jointCount; i++) {
        const l = locals[i], j = chain.links[i], frame = j.frame_orientation, begin = jointOffsets[i], end = jointOffsets[i + 1],
          rotEnd = begin + rotationCounts[i];
        temp[0] = l.position[0] * scale; temp[1] = l.position[1] * scale; temp[2] = l.position[2] * scale;
        ikQuatRotate(q, temp, temp); for (let k = 0; k < 3; k++) p[k] += temp[k];
        if (rotEnd < end) {
          // T·R: the translation offset is added to the base translation along joint-frame axes.
          ikQuatMultiply(binds[i], frame, frameQ);
          temp[0] = 0; temp[1] = 0; temp[2] = 0;
          for (let k = rotEnd; k < end; k++) {
            const direction = variables[k].direction, v = values[k];
            temp[0] += direction[0] * v; temp[1] += direction[1] * v; temp[2] += direction[2] * v;
          }
          ikQuatRotate(frameQ, temp, temp);
          for (let c = 0; c < 3; c++) temp[c] *= scale;
          ikQuatRotate(q, temp, temp); for (let c = 0; c < 3; c++) p[c] += temp[c];
          for (let k = rotEnd; k < end; k++) {
            ikQuatRotate(frameQ, variables[k].direction, temp);
            ikQuatRotate(q, temp, out.axes[k]);
            // Java keeps the ancestor scale in the translation column instead of normalizing it.
            for (let c = 0; c < 3; c++) out.axes[k][c] *= scale;
          }
        }
        // Rotation pivots sit at the translated joint origin so T·R never leaks the slid offset into the lever arm.
        for (let k = begin; k < rotEnd; k++) out.pivots[k].set(p);
        if (rotEnd === begin) localQ.set(binds[i]);
        else {
          ikQuatMultiply(binds[i], frame, localQ);
          if (rotEnd - begin === 1) {
            const s = Math.sin(values[begin] / 2);
            tempQ[0] = j.axis[0] * s; tempQ[1] = j.axis[1] * s; tempQ[2] = j.axis[2] * s; tempQ[3] = Math.cos(values[begin] / 2);
          } else {
            dense.fill(0); for (let k = begin; k < rotEnd; k++) dense[variables[k].axis] = values[k];
            ikQuatMultiply(q, localQ, parentFrame);
            const sx = Math.sin(dense[0] / 2), sy = Math.sin(dense[1] / 2), sz = Math.sin(dense[2] / 2),
              cx = Math.cos(dense[0] / 2), cy = Math.cos(dense[1] / 2), cz = Math.cos(dense[2] / 2);
            tempQ[0] = sx * cy * cz - cx * sy * sz; tempQ[1] = cx * sy * cz + sx * cy * sz;
            tempQ[2] = cx * cy * sz - sx * sy * cz; tempQ[3] = cx * cy * cz + sx * sy * sz;
          }
          ikQuatMultiply(localQ, tempQ, localQ); ikQuatInverse(frame, tempQ); ikQuatMultiply(localQ, tempQ, localQ);
        }
        ikQuatMultiply(q, localQ, q);
        const normQ = Math.hypot(q[0], q[1], q[2], q[3]); for (let k = 0; k < 4; k++) q[k] /= normQ;
        scale *= l.scale ?? 1;
        for (let k = begin; k < rotEnd; k++) {
          if (rotEnd - begin === 1) ikQuatRotate(q, localAxes[i], out.axes[k]);
          else {
            const axis = variables[k].axis, sy = Math.sin(dense[1]), cy = Math.cos(dense[1]), sz = Math.sin(dense[2]), cz = Math.cos(dense[2]);
            // Spatial ZYX derivatives: A Rz Ry X, A Rz Y, A Z.
            temp[0] = axis === 0 ? cz * cy : axis === 1 ? -sz : 0;
            temp[1] = axis === 0 ? sz * cy : axis === 1 ? cz : 0;
            temp[2] = axis === 0 ? -sy : axis === 1 ? 0 : 1;
            ikQuatRotate(parentFrame, temp, out.axes[k]);
            const normAxis = Math.hypot(out.axes[k][0], out.axes[k][1], out.axes[k][2]); for (let c = 0; c < 3; c++) out.axes[k][c] /= normAxis;
          }
        }
      }
      for (const pose of [effectorRelative, offset]) {
        for (let k = 0; k < 3; k++) temp[k] = pose.position[k] * scale;
        ikQuatRotate(q, temp, temp); for (let k = 0; k < 3; k++) p[k] += temp[k];
        ikQuatMultiply(q, pose.orientation, q); scale *= pose.scale ?? 1;
      }
      out.position.set(p); out.orientation.set(q); return out;
    }
    function residual(s, goal, target) {
      for (let k = 0; k < 3; k++) error[k] = goal.position[k] - s.position[k];
      ikQuatInverse(s.orientation, tempQ); ikQuatMultiply(goal.orientation, tempQ, tempQ);
      const nq = Math.hypot(tempQ[0], tempQ[1], tempQ[2], tempQ[3]), sign = tempQ[3] < 0 ? -1 : 1; for (let k = 0; k < 4; k++) tempQ[k] *= sign / nq;
      const sn = Math.hypot(tempQ[0], tempQ[1], tempQ[2]), factor = sn < 1e-12 ? 0 : 2 * Math.atan2(sn, Math.abs(tempQ[3])) / sn;
      for (let k = 0; k < 3; k++) error[k + 3] = tempQ[k] * factor;
      let ep = 0, er = 0;
      for (let k = 0; k < 6; k++) if (target.mask[IK_MASK[k]] && target.weights[k < 3 ? "position" : "orientation"] > 0) {
        if (k < 3) ep += error[k] * error[k]; else er += error[k] * error[k];
      }
      return [Math.sqrt(ep), Math.sqrt(er)];
    }
    function extractSeed(localRotations = locals.map(l => l.orientation), reference = Array(n).fill(0)) {
      const seed = [];
      for (let i = 0; i < jointCount; i++) {
        const begin = jointOffsets[i], rotEnd = begin + rotationCounts[i], end = jointOffsets[i + 1], joint = chain.links[i];
        if (rotEnd - begin === 1) seed.push(extractHingeAngle(binds[i], joint, localRotations[i], reference[begin]));
        else if (rotEnd - begin > 1) {
          const denseSeed = [0, 0, 0]; for (let k = begin; k < rotEnd; k++) denseSeed[variables[k].axis] = reference[k];
          const extracted = projectSphericalAngles(joint, extractSphericalAngles(binds[i], joint, localRotations[i], denseSeed), denseSeed);
          for (let k = begin; k < rotEnd; k++) seed.push(extracted[variables[k].axis]);
        }
        // Translation has no bind measurement; preview restarts every slide at zero.
        for (let k = rotEnd; k < end; k++) seed.push(0);
      }
      return seed;
    }
    function localRotation(joint, values, out) {
      const begin = jointOffsets[joint], rotEnd = begin + rotationCounts[joint];
      if (rotEnd === begin) return binds[joint].slice();
      if (rotEnd - begin === 1) return hingeLocalRotation(binds[joint], chain.links[joint], values[begin], out);
      const xyz = [0, 0, 0]; for (let k = begin; k < rotEnd; k++) xyz[variables[k].axis] = values[k];
      return sphericalLocalRotation(binds[joint], chain.links[joint], xyz, out);
    }
    function localTranslation(joint, values, out = [0, 0, 0]) {
      const begin = jointOffsets[joint], rotEnd = begin + rotationCounts[joint], end = jointOffsets[joint + 1];
      out[0] = 0; out[1] = 0; out[2] = 0;
      if (rotEnd === end) return out;
      for (let k = rotEnd; k < end; k++) {
        const direction = variables[k].direction, v = values[k];
        out[0] += direction[0] * v; out[1] += direction[1] * v; out[2] += direction[2] * v;
      }
      ikQuatMultiply(binds[joint], chain.links[joint].frame_orientation, frameQ);
      return ikQuatRotate(frameQ, out, out);
    }
    function maxRotationIncrement(values) {
      let largest = 0;
      for (let i = 0; i < jointCount; i++) {
        const begin = jointOffsets[i], rotEnd = begin + rotationCounts[i];
        if (rotEnd === begin) continue;
        let size = Math.abs(values[begin]);
        if (rotEnd - begin > 1) { let squared = 0; for (let k = begin; k < rotEnd; k++) squared += values[k] * values[k]; size = Math.sqrt(squared); }
        largest = Math.max(largest, size);
      }
      return largest;
    }
    function maxTranslationIncrement(values) {
      // The solver caps the whole chain's translation L2 so several slides cannot each spend a full step.
      let squared = 0;
      for (let i = 0; i < jointCount; i++) {
        const rotEnd = jointOffsets[i] + rotationCounts[i], end = jointOffsets[i + 1];
        for (let k = rotEnd; k < end; k++) squared += values[k] * values[k];
      }
      return Math.sqrt(squared);
    }
    function solve(goal, target, seed = extractSeed()) {
      const settings = chain.solver, characteristic = settings.characteristic_length / IK_PIXELS_PER_BLOCK,
        positionTolerance = settings.position_tolerance / IK_PIXELS_PER_BLOCK, orientationTolerance = settings.orientation_tolerance * IK_RAD,
        translationStep = settings.max_translation_step / IK_PIXELS_PER_BLOCK, rotationStep = settings.max_rotation_step * IK_RAD,
        scales = settings.variable_scales, positionActive = target.weights.position > 0 && IK_MASK.slice(0, 3).some(k => target.mask[k]);
      const satisfied = r => r[0] <= positionTolerance && r[1] <= orientationTolerance,
        weighted = r => target.weights.position * r[0] ** 2 + target.weights.orientation * (characteristic * r[1]) ** 2;
      if (seed.length !== n) throw Error(`seed length must equal DOF count (${n})`);
      if (scales.length !== n) throw Error(`variable_scales length must equal DOF count (${n})`);
      scales.forEach((v, i) => finite(v, `variable_scales[${i}]`, Number.MIN_VALUE));
      for (let i = 0; i < n; i++) angles[i] = projectVariable(variables[i], settings.seed_strategy === "bind" ? 0 : seed[i], 0);
      let work = 1, iterations = 0, status = "STALLED";
      evaluate(angles, current); let r = residual(current, goal, target);
      if (satisfied(r)) status = "SATISFIED";
      while (status !== "SATISFIED" && iterations < settings.iterations) {
        if (work + 1 > settings.total_step_budget) { status = "BUDGET_EXHAUSTED"; break; }
        work++; normal.fill(0); gradient.fill(0); residual(current, goal, target);
        for (let k = 0; k < 6; k++) {
          const weight = target.weights[k < 3 ? "position" : "orientation"];
          if (!target.mask[IK_MASK[k]] || weight <= 0) continue;
          const w = Math.sqrt(weight) * (k < 3 ? 1 : characteristic);
          for (let i = 0; i < n; i++) {
            if (variables[i].kind === "translation") {
              // A translation column is a pure line velocity, never a lever arm.
              row[i] = (k < 3 ? current.axes[i][k] : 0) * scales[i] * w;
              continue;
            }
            const axis = current.axes[i], pivot = current.pivots[i];
            for (let c = 0; c < 3; c++) temp[c] = current.position[c] - pivot[c];
            const column = k === 0 ? axis[1] * temp[2] - axis[2] * temp[1] : k === 1 ? axis[2] * temp[0] - axis[0] * temp[2] : k === 2 ? axis[0] * temp[1] - axis[1] * temp[0] : axis[k - 3];
            row[i] = column * scales[i] * w;
          }
          for (let i = 0; i < n; i++) { gradient[i] += row[i] * error[k] * w; for (let j = 0; j < n; j++) normal[i * n + j] += row[i] * row[j]; }
        }
        const lambda = settings.damping * characteristic || 1e-6; for (let i = 0; i < n; i++) normal[i * n + i] += lambda * lambda;
        lower.fill(0); let singular = false;
        for (let i = 0; i < n; i++) for (let j = 0; j <= i; j++) {
          let sum = normal[i * n + j]; for (let k = 0; k < j; k++) sum -= lower[i * n + k] * lower[j * n + k];
          if (i === j && (!(sum > 1e-12) || !Number.isFinite(sum))) { singular = true; break; }
          lower[i * n + j] = i === j ? Math.sqrt(sum) : sum / lower[j * n + j];
        }
        if (singular) break;
        for (let i = 0; i < n; i++) { let sum = gradient[i]; for (let k = 0; k < i; k++) sum -= lower[i * n + k] * y[k]; y[i] = sum / lower[i * n + i]; }
        for (let i = n - 1; i >= 0; i--) { let sum = y[i]; for (let k = i + 1; k < n; k++) sum -= lower[k * n + i] * delta[k]; delta[i] = sum / lower[i * n + i]; }
        for (let i = 0; i < n; i++) delta[i] *= scales[i];
        const largest = maxRotationIncrement(delta), slide = maxTranslationIncrement(delta);
        if (!hasTranslation) {
          let factor = largest > rotationStep ? rotationStep / largest : 1;
          temp.fill(0);
          if (positionActive && translationStep > 0) {
            for (let i = 0; i < n; i++) {
              const axis = current.axes[i], pivot = current.pivots[i], x = current.position[0] - pivot[0], Y = current.position[1] - pivot[1], z = current.position[2] - pivot[2];
              temp[0] += (axis[1] * z - axis[2] * Y) * delta[i]; temp[1] += (axis[2] * x - axis[0] * z) * delta[i]; temp[2] += (axis[0] * Y - axis[1] * x) * delta[i];
            }
            const d = Math.hypot(temp[0], temp[1], temp[2]); if (d > translationStep) factor = Math.min(factor, translationStep / d);
          }
          if (!(factor > 0) || !Number.isFinite(factor) || largest * factor < 1e-9) break;
          for (let i = 0; i < n; i++) delta[i] *= factor;
        } else {
          // Rotation caps per joint L2, translation caps the whole chain L2; the
          // channels scale separately so max_rotation_step=0 never freezes a slide.
          const rotationFactor = largest > rotationStep ? rotationStep / largest : 1,
            translationFactor = slide > translationStep ? translationStep / slide : 1;
          if (!(rotationFactor > 0) && !(translationFactor > 0)) break;
          for (let i = 0; i < n; i++) delta[i] *= variables[i].kind === "translation" ? translationFactor : rotationFactor;
          let fine = 1;
          temp.fill(0);
          if (positionActive && translationStep > 0) {
            for (let i = 0; i < n; i++) {
              const axis = current.axes[i], deltaI = delta[i];
              if (variables[i].kind === "translation") {
                temp[0] += axis[0] * deltaI; temp[1] += axis[1] * deltaI; temp[2] += axis[2] * deltaI;
                continue;
              }
              const pivot = current.pivots[i], x = current.position[0] - pivot[0], Y = current.position[1] - pivot[1], z = current.position[2] - pivot[2];
              temp[0] += (axis[1] * z - axis[2] * Y) * deltaI; temp[1] += (axis[2] * x - axis[0] * z) * deltaI; temp[2] += (axis[0] * Y - axis[1] * x) * deltaI;
            }
            const d = Math.hypot(temp[0], temp[1], temp[2]);
            if (d > translationStep) fine = translationStep / d;
            if (!(fine > 0) || !Number.isFinite(fine)) break;
            if (fine !== 1) for (let i = 0; i < n; i++) delta[i] *= fine;
          }
          let step = 0; for (let i = 0; i < n; i++) step = Math.max(step, Math.abs(delta[i]));
          if (step < 1e-9) break;
        }
        const oldError = weighted(r); let accepted = false;
        for (let attempt = 0; attempt <= 8; attempt++) {
          if (attempt) {
            let step = 0; for (let i = 0; i < n; i++) { delta[i] *= .5; step = Math.max(step, Math.abs(delta[i])); }
            if (step < 1e-9) break;
          }
          for (let i = 0; i < n; i++) trial[i] = projectVariable(variables[i], angles[i] + delta[i], angles[i]);
          if (work + 1 > settings.total_step_budget) { status = "BUDGET_EXHAUSTED"; break; }
          work++; evaluate(trial, probe);
          if (positionActive && translationStep > 0 && Math.hypot(probe.position[0] - current.position[0], probe.position[1] - current.position[1], probe.position[2] - current.position[2]) > translationStep * 1.0001) continue;
          const next = residual(probe, goal, target);
          if (!(weighted(next) <= oldError - Math.max(1e-12, oldError * 1e-10))) continue;
          angles.set(trial); const swap = current; current = probe; probe = swap; r = next; iterations++; accepted = true; break;
        }
        if (status === "BUDGET_EXHAUSTED" || !accepted) break;
        if (satisfied(r)) status = "SATISFIED";
      }
      // Runtime's KEEP_LAST_VALID commits only satisfied, legal candidates.
      if (status === "SATISFIED") lastValid = Array.from(angles);
      return {status, angles: lastValid?.slice() ?? null, candidate: Array.from(angles), positionResidual: r[0], orientationResidual: r[1], iterations, workUnits: work, position: Array.from(current.position), orientation: Array.from(current.orientation)};
    }
    return {configure, evaluate, solve, extractSeed, localRotation, localTranslation, maxRotationIncrement, maxTranslationIncrement, dofCount: n, locals, rootParent, effectorRelative, get lastValid() { return lastValid; }};
  }
  function identifier(value, path) {
    if (typeof value !== "string" || !value.trim()) throw Error(`${path}: nonempty identifier required`);
  }
  function objectFields(value, allowed, path) {
    if (!value || typeof value !== "object" || Array.isArray(value)) throw Error(`${path}: object required`);
    for (const key of Object.keys(value))
      if (!allowed.includes(key)) throw Error(`${path}.${key}: unsupported field`);
  }
  function unitVector(value, path, size = 3) {
    if (!Array.isArray(value) || value.length !== size) throw Error(`${path}: vector${size} required`);
    value.forEach((v, i) => finite(v, `${path}[${i}]`));
    if (Math.abs(length(value) - 1) > 1e-5) throw Error(`${path}: normalized vector required`);
  }
  function validatePose(value, path) {
    objectFields(value, ["position", "orientation"], path);
    vector(value.position, `${path}.position`);
    unitVector(value.orientation, `${path}.orientation`, 4);
  }
  function quaternionFromDegrees(degrees) {
    vector(degrees, "rotation / degree");
    const [x, y, z] = degrees.map(v => v * Math.PI / 360),
      [sx, sy, sz] = [x, y, z].map(Math.sin), [cx, cy, cz] = [x, y, z].map(Math.cos);
    return [sx * cy * cz + cx * sy * sz, cx * sy * cz - sx * cy * sz,
      cx * cy * sz + sx * sy * cz, cx * cy * cz - sx * sy * sz];
  }
  function degreesFromQuaternion(q) {
    unitVector(q, "orientation", 4);
    const [x, y, z, w] = q, m13 = 2 * (x * z + y * w),
      pitch = Math.asin(Math.max(-1, Math.min(1, m13)));
    const roll = Math.abs(m13) < 0.9999999 ? Math.atan2(2 * (x * w - y * z), 1 - 2 * (x * x + y * y))
      : Math.atan2(2 * (y * z + x * w), 1 - 2 * (x * x + z * z));
    const yaw = Math.abs(m13) < 0.9999999 ? Math.atan2(2 * (z * w - x * y), 1 - 2 * (y * y + z * z)) : 0;
    return [roll, pitch, yaw].map(v => v * 180 / Math.PI);
  }
  // Pose composition in block units (position in blocks, unit orientation, optional uniform scale).
  function ikPoseMultiply(a, b) {
    const q = ikQuatMultiply(a.orientation, b.orientation, [0, 0, 0, 1]),
      n = Math.hypot(...q),
      p = ikQuatRotate(a.orientation, mul(b.position, a.scale ?? 1), [0, 0, 0]);
    return { position: add(a.position, p), orientation: q.map(v => v / n),
      ...(a.scale === undefined ? {} : { scale: a.scale }) };
  }
  // Preview target pose: BONE goal pose (already source_offset-adjusted) overlaid with the
  // selected constant channels. Plain targets return the input object unchanged.
  // constant_pose lives in the goal Group's parent frame (goalParentFrameWorld).
  function ikComposeTargetPose(goal, target, goalParentFrameWorld = identityPose()) {
    const channels = target?.constant_channels;
    if (!channels || !IK_MASK.some(k => channels[k] === true)) return goal;
    const constant = target.constant_pose;
    if (!constant) throw Error(`ik.asset.targets.${target.id ?? "?"}.constant_pose: required with active constant_channels`);
    const fixed = ikPoseMultiply(goalParentFrameWorld, {
      position: mul(constant.position, 1 / IK_PIXELS_PER_BLOCK),
      orientation: constant.orientation.slice(),
    });
    return { ...goal,
      position: goal.position.map((v, i) => channels[IK_MASK[i]] ? fixed.position[i] : v),
      orientation: channels.rx ? fixed.orientation.slice() : goal.orientation.slice() };
  }
  // Solver/marker shared target pose (block units): goal world pose composed with source_offset,
  // then overlaid with active constant channels in the goal Group's parent frame.
  function ikComputedTargetPoseWorld(goalWorldPose, target, goalParentFrameWorld = identityPose()) {
    const offset = target?.source_offset ?? identityPose();
    const goal = ikPoseMultiply(goalWorldPose, {
      position: mul(offset.position, 1 / IK_PIXELS_PER_BLOCK),
      orientation: offset.orientation.slice(),
    });
    return ikComposeTargetPose(goal, target, goalParentFrameWorld);
  }
  // Per-axis editing flags for constant_pose: a position axis is editable only when its
  // constant channel is on, and rotation only when the whole-unit orientation channel is on.
  function ikConstantPoseEditable(channels) {
    const on = (key) => channels?.[key] === true;
    return {
      position: [on("px"), on("py"), on("pz")],
      orientation: on("rx") && on("ry") && on("rz"),
    };
  }
  // Authoring capture: inverse(goalParentFrameWorld) * (goalWorldPose * sourceOffset), stored
  // as position px and local quaternion in the goal Group's parent frame. With an identity
  // source_offset this equals the goal Group's own local transform relative to its parent.
  function ikConstantPoseFromGoal(goalParentFrameWorld, goalWorldPose, sourceOffset = identityPose()) {
    const targetWorld = ikPoseMultiply(goalWorldPose, {
      position: mul(sourceOffset.position, 1 / IK_PIXELS_PER_BLOCK),
      orientation: sourceOffset.orientation.slice(),
    });
    const invParent = ikQuatInverse(goalParentFrameWorld.orientation, [0, 0, 0, 1]),
      local = ikQuatRotate(invParent, sub(targetWorld.position, goalParentFrameWorld.position), [0, 0, 0])
        .map(v => v / (goalParentFrameWorld.scale ?? 1) * IK_PIXELS_PER_BLOCK),
      q = ikQuatMultiply(invParent, targetWorld.orientation, [0, 0, 0, 1]),
      n = Math.hypot(...q);
    return { position: local, orientation: q.map(v => v / n) };
  }
  // Panel toggle: rotation is whole-unit (rx/ry/rz together); off-all removes both fields.
  function ikSetTargetConstantChannel(target, channel, on, capture) {
    if (!IK_MASK.includes(channel)) throw Error(`ik.asset.targets.${target?.id ?? "?"}.constant_channels: unknown channel ${channel}`);
    if (typeof on !== "boolean") throw Error(`ik.asset.targets.${target?.id ?? "?"}.constant_channels.${channel}: boolean required`);
    const next = Object.fromEntries(IK_MASK.map(key => [key, !!target.constant_channels?.[key]]));
    if (channel === "rx" || channel === "ry" || channel === "rz") next.rx = next.ry = next.rz = on;
    else next[channel] = on;
    const active = IK_MASK.some(key => next[key]);
    if (!active) {
      delete target.constant_channels;
      delete target.constant_pose;
      return target;
    }
    let pose = target.constant_pose;
    if (!pose) {
      if (typeof capture !== "function")
        throw Error(`ik.asset.targets.${target?.id ?? "?"}.constant_pose: required with active constant_channels`);
      pose = capture();
      if (!pose) throw Error(`ik.asset.targets.${target?.id ?? "?"}.constant_pose: capture returned no pose`);
    }
    target.constant_channels = next;
    target.constant_pose = pose;
    return target;
  }
  function collectIkChain(bones, baseId, tipId, path = "ik.chain") {
    const byId = new Map(bones.map(b => [b.id, b])), tip = byId.get(tipId);
    if (!tip) throw Error(`${path}.effector_role: missing UUID ${tipId}`);
    const links = [], seen = new Set([tipId]);
    for (let id = tip.parent; id != null;) {
      const bone = byId.get(id);
      if (!bone) throw Error(`${path}.links: missing UUID ${id}`);
      if (seen.has(id)) throw Error(`${path}.links: parent cycle at ${id}`);
      seen.add(id); links.push(bone);
      if (id === baseId) return links.reverse();
      id = bone.parent;
    }
    throw Error(`${path}.root: UUID ${baseId} must be an ancestor of tip ${tipId}`);
  }
  // Chain length is authored data: up to 32 rotation joints, with one
  // variable scale per active DOF (up to three per joint).
  const IK_MAX_HINGES = 32;
  const IK_DOF_AXES = ["x", "y", "z"];
  const IK_SUPPORTED_TYPES = ["HINGE", "FIXED", "FREE_ROTATION", "PRISMATIC"];
  function ikFrameAxisIndex(axis) {
    if (!Array.isArray(axis) || axis.length !== 3) return -1;
    for (let index = 0; index < 3; index++) {
      const sign = axis[index] > 0 ? 1 : axis[index] < 0 ? -1 : 0;
      if (!sign) continue;
      let matches = true;
      for (let other = 0; other < 3; other++)
        if (Math.abs(axis[other] - (other === index ? sign : 0)) > 1e-4) { matches = false; break; }
      if (matches) return index;
    }
    return -1;
  }
  function ikDisplayAxisIndex(joint) {
    const index = ikFrameAxisIndex(joint.axis);
    if (index >= 0) return index;
    if (Array.isArray(joint.axis) && joint.axis.length === 3) {
      let best = 0;
      for (let i = 1; i < 3; i++) if (Math.abs(joint.axis[i]) > Math.abs(joint.axis[best])) best = i;
      return best;
    }
    return 0;
  }
  function ikJointDofStates(joint) {
    if (joint.dof?.rotation)
      return IK_DOF_AXES.map(key => joint.dof.rotation[key]?.state ?? "LOCKED");
    if (joint.dof) return ["LOCKED", "LOCKED", "LOCKED"];
    if (joint.type === "FIXED" || joint.type === "PRISMATIC") return ["LOCKED", "LOCKED", "LOCKED"];
    if (joint.type === "FREE_ROTATION") return ["FREE", "FREE", "FREE"];
    const index = ikDisplayAxisIndex(joint);
    return IK_DOF_AXES.map((_, i) => i === index ? "LIMITED" : "LOCKED");
  }
  function ikTranslationDofStates(joint) {
    if (joint.dof?.translation)
      return IK_DOF_AXES.map(key => joint.dof.translation[key]?.state ?? "LOCKED");
    if (!joint.dof && joint.type === "PRISMATIC") {
      const index = ikDisplayAxisIndex(joint);
      return IK_DOF_AXES.map((_, i) => i === index ? "LIMITED" : "LOCKED");
    }
    return ["LOCKED", "LOCKED", "LOCKED"];
  }
  function ikRotationDofCount(joint) {
    if (joint.dof != null) {
      const rotation = joint.dof.rotation;
      if (!rotation) return 0;
      return IK_DOF_AXES.reduce((count, key) =>
        count + (rotation[key]?.state && rotation[key].state !== "LOCKED" ? 1 : 0), 0);
    }
    if (joint.type === "FIXED" || joint.type === "PRISMATIC") return 0;
    if (joint.type === "FREE_ROTATION") return 3;
    return 1;
  }
  function ikTranslationDofCount(joint) {
    return ikTranslationDofStates(joint).filter(state => state !== "LOCKED").length;
  }
  // variable_scales, seeds and DLS buffers all size by rotation + translation.
  function ikJointVariableCount(joint) {
    return ikRotationDofCount(joint) + ikTranslationDofCount(joint);
  }
  function ikJointPreset(joint) {
    const rotationStates = ikJointDofStates(joint), translationStates = ikTranslationDofStates(joint),
      anyTranslation = translationStates.some(state => state !== "LOCKED");
    if (!joint.dof) {
      if (joint.type === "FIXED") return "fixed";
      if (joint.type === "FREE_ROTATION") return "free";
      if (joint.type === "PRISMATIC") return "prismatic";
      return "hinge";
    }
    if (joint.type === "PRISMATIC") {
      const index = ikFrameAxisIndex(joint.axis), active = [];
      translationStates.forEach((state, i) => { if (state !== "LOCKED") active.push({ state, i }); });
      if (active.length === 1 && active[0].state === "LIMITED" && active[0].i === index &&
        rotationStates.every(state => state === "LOCKED")) return "prismatic";
    }
    if (anyTranslation) return "custom";
    if (rotationStates.every(state => state === "LOCKED")) return "fixed";
    if (rotationStates.every(state => state === "FREE") && joint.type === "FREE_ROTATION") return "free";
    if (joint.type === "HINGE") {
      const index = ikFrameAxisIndex(joint.axis), active = [];
      rotationStates.forEach((state, i) => { if (state !== "LOCKED") active.push({ state, i }); });
      if (active.length === 1 && active[0].state === "LIMITED" && active[0].i === index) return "hinge";
    }
    return "custom";
  }
  function ikNormalizeLimited(min, max, rotation = true) {
    const clamp = (value, low, high) =>
      Math.min(high, Math.max(low, Number.isFinite(value) ? value : 0));
    let lower = clamp(min, rotation ? -180 : -1e9, 0),
      upper = clamp(max, 0, rotation ? 180 : 1e9);
    if (lower >= upper) { lower = rotation ? -180 : -1; upper = rotation ? 180 : 1; }
    return { state: "LIMITED", min: lower, max: upper };
  }
  function ikEnsureRotationDof(joint) {
    if (joint.dof?.rotation) return joint.dof.rotation;
    if (joint.type === "PRISMATIC" && !joint.dof?.translation) ikEnsureTranslationDof(joint);
    const states = ikJointDofStates(joint), rotation = {};
    IK_DOF_AXES.forEach((key, i) => {
      if (states[i] === "LIMITED")
        rotation[key] = ikNormalizeLimited(joint.dof ? undefined : joint.min, joint.dof ? undefined : joint.max, true);
      else rotation[key] = { state: states[i] };
    });
    if (joint.dof) joint.dof.rotation = rotation;
    else joint.dof = { rotation };
    delete joint.min; delete joint.max;
    return rotation;
  }
  function ikFindLimited(rotation) {
    if (!rotation) return undefined;
    for (const key of IK_DOF_AXES) {
      const axis = rotation[key];
      if (axis?.state === "LIMITED") return { ...axis };
    }
    return undefined;
  }
  function ikEnsureTranslationDof(joint) {
    if (joint.dof?.translation) return joint.dof.translation;
    if (joint.type === "HINGE" && !joint.dof?.rotation) ikEnsureRotationDof(joint);
    const states = ikTranslationDofStates(joint), translation = {},
      lower = Number.isFinite(joint.min) ? joint.min : -16,
      upper = Number.isFinite(joint.max) ? joint.max : 16;
    IK_DOF_AXES.forEach((key, i) => {
      translation[key] = states[i] === "LIMITED" ? ikNormalizeLimited(lower, upper, false) : { state: states[i] };
    });
    if (joint.dof) joint.dof.translation = translation;
    else joint.dof = { translation };
    delete joint.min; delete joint.max;
    return translation;
  }
  function ikSetJointPreset(joint, preset) {
    if (preset === "custom") { ikEnsureRotationDof(joint); return; }
    if (preset === "prismatic") {
      const wasPrismatic = joint.type === "PRISMATIC";
      let index = ikFrameAxisIndex(joint.axis);
      if (index < 0) {
        joint.axis = [0, 0, 1];
        index = 2;
      }
      delete joint.reference_direction;
      joint.type = "PRISMATIC";
      if (joint.reference === undefined) joint.reference = "BIND";
      const previous = joint.dof?.translation,
        existing = previous && IK_DOF_AXES.map(key => previous[key]).find(axis => axis?.state === "LIMITED"),
        // Legacy scalar limits are pixel only for a PRISMATIC input; rotation degrees never become pixels.
        fallback = wasPrismatic ? [joint.min ?? -16, joint.max ?? 16] : [-16, 16],
        limit = ikNormalizeLimited(existing ? existing.min : fallback[0], existing ? existing.max : fallback[1], false),
        translation = {}, rotation = {};
      IK_DOF_AXES.forEach((key, i) => { translation[key] = i === index ? limit : { state: "LOCKED" }; });
      IK_DOF_AXES.forEach(key => { rotation[key] = { state: "LOCKED" }; });
      if (joint.dof) { joint.dof.translation = translation; joint.dof.rotation = rotation; }
      else joint.dof = { rotation, translation };
      delete joint.min; delete joint.max;
      return;
    }
    const previous = joint.dof?.rotation;
    if (joint.dof) delete joint.dof.translation;
    if (preset === "hinge") {
      let index = ikFrameAxisIndex(joint.axis);
      if (index < 0) {
        joint.axis = [0, 0, 1];
        index = 2;
      }
      if (!Array.isArray(joint.reference_direction))
        joint.reference_direction = index === 0 ? [0, 1, 0] : [1, 0, 0];
      ikFixReferenceDirection(joint);
      joint.type = "HINGE";
      if (joint.reference === undefined) joint.reference = "BIND";
      const existing = ikFindLimited(previous) ||
        ikNormalizeLimited(joint.min ?? -180, joint.max ?? 180, true);
      const limit = ikNormalizeLimited(existing.min, existing.max, true);
      const rotation = {};
      IK_DOF_AXES.forEach((key, i) => {
        rotation[key] = i === index ? limit : { state: "LOCKED" };
      });
      if (joint.dof) joint.dof.rotation = rotation;
      else joint.dof = { rotation };
    } else {
      joint.type = preset === "fixed" ? "FIXED" : "FREE_ROTATION";
      delete joint.axis; delete joint.reference_direction;
      const state = preset === "fixed" ? "LOCKED" : "FREE";
      const rotation = {};
      IK_DOF_AXES.forEach(key => { rotation[key] = { state }; });
      if (joint.dof) joint.dof.rotation = rotation;
      else joint.dof = { rotation };
    }
    delete joint.min; delete joint.max;
  }
  // Deterministic unit reference direction orthogonal to axis: ±X -> +Y, ±Y / ±Z -> +X.
  function ikDefaultReferenceDirection(axis) {
    const unit = Array.isArray(axis) && axis.length === 3 && length(axis) > 1e-10 ? norm(axis) : [0, 0, 1];
    let best = [1, 0, 0], bestDot = Infinity;
    for (const candidate of [[1, 0, 0], [0, 1, 0], [0, 0, 1]]) {
      const d = Math.abs(dot(unit, candidate));
      if (d < bestDot - 1e-9) { bestDot = d; best = candidate; }
    }
    if (bestDot <= 1e-9) return best.slice();
    return norm(sub(best, mul(unit, dot(unit, best))));
  }
  function ikFixReferenceDirection(joint) {
    if (!joint || joint.type === "PRISMATIC") return false;
    if (!Array.isArray(joint.axis) || joint.axis.length !== 3) return false;
    if (!Array.isArray(joint.reference_direction)) return false;
    const axisLength = length(joint.axis);
    if (!(axisLength > 1e-10)) return false;
    const unitAxis = mul(joint.axis, 1 / axisLength), ref = joint.reference_direction,
      refLength = Array.isArray(ref) && ref.length === 3 ? length(ref) : 0;
    if (refLength > 1e-10 && Math.abs(dot(unitAxis, mul(ref, 1 / refLength))) <= 1e-4) return false;
    joint.reference_direction = ikDefaultReferenceDirection(joint.axis);
    return true;
  }
  function ikSetJointAxis(joint, axis) {
    const previousIndex = ikFrameAxisIndex(joint.axis), nextIndex = ikFrameAxisIndex(axis);
    joint.axis = axis.slice();
    if (joint.type !== "PRISMATIC") ikFixReferenceDirection(joint);
    if (nextIndex < 0 || previousIndex === nextIndex) return;
    const move = (axes) => {
      if (!axes) return;
      const active = IK_DOF_AXES
        .map((key, i) => ({ axis: axes[key], i }))
        .filter(entry => entry.axis?.state && entry.axis.state !== "LOCKED");
      if (active.length !== 1) return;
      const from = IK_DOF_AXES[active[0].i], to = IK_DOF_AXES[nextIndex];
      if (from === to) return;
      axes[to] = axes[from];
      axes[from] = { state: "LOCKED" };
    };
    move(joint.type === "PRISMATIC" ? joint.dof?.translation : joint.dof?.rotation);
  }
  function ikSetAxisState(joint, key, state) {
    const rotation = ikEnsureRotationDof(joint), axis = rotation[key] || { state: "LOCKED" };
    if (state === "LIMITED")
      rotation[key] = {
        state: "LIMITED",
        min: Number.isFinite(axis.min) ? axis.min : -180,
        max: Number.isFinite(axis.max) ? axis.max : 180,
      };
    else rotation[key] = { state };
    if (joint.type !== "HINGE") return;
    const states = IK_DOF_AXES.map(k => rotation[k].state),
      active = states.map((value, i) => ({ value, i })).filter(entry => entry.value !== "LOCKED"),
      frameAxis = ikFrameAxisIndex(joint.axis);
    if (active.length > 1 || (active.length === 1 && active[0].i !== frameAxis)) {
      joint.type = "FREE_ROTATION";
      delete joint.axis; delete joint.reference_direction;
    }
  }
  function ikSetAxisLimit(joint, key, field, value) {
    if (joint.dof?.rotation) {
      const axis = joint.dof.rotation[key];
      if (axis?.state === "LIMITED") axis[field] = value;
      return;
    }
    if (joint.type === "HINGE" && IK_DOF_AXES.indexOf(key) === ikDisplayAxisIndex(joint))
      joint[field] = value;
  }
  function ikSetTranslationState(joint, key, state) {
    const translation = ikEnsureTranslationDof(joint), axis = translation[key] || { state: "LOCKED" };
    if (state === "LIMITED")
      translation[key] = {
        state: "LIMITED",
        min: Number.isFinite(axis.min) ? axis.min : -16,
        max: Number.isFinite(axis.max) ? axis.max : 16,
      };
    else translation[key] = { state };
    if (joint.type !== "PRISMATIC") return;
    const states = IK_DOF_AXES.map(k => translation[k].state),
      active = states.map((value, i) => ({ value, i })).filter(entry => entry.value !== "LOCKED"),
      frameAxis = ikFrameAxisIndex(joint.axis);
    if (active.length !== 1 || active[0].i !== frameAxis || active[0].value !== "LIMITED") {
      joint.type = "FREE_ROTATION";
      delete joint.axis; delete joint.reference_direction;
    }
  }
  function ikSetTranslationLimit(joint, key, field, value) {
    if (joint.dof?.translation) {
      const axis = joint.dof.translation[key];
      if (axis?.state === "LIMITED") axis[field] = value;
      return;
    }
    if (joint.type === "PRISMATIC" && IK_DOF_AXES.indexOf(key) === ikDisplayAxisIndex(joint))
      joint[field] = value;
  }
  function ikResizeVariableScales(chain, previousCounts) {
    if (!Array.isArray(chain.solver?.variable_scales)) return;
    const old = previousCounts || chain.links.map(joint => ikJointVariableCount(joint)),
      oldScales = chain.solver.variable_scales, next = [];
    let offset = 0;
    chain.links.forEach((joint, index) => {
      const before = old[index] ?? ikJointVariableCount(joint),
        after = ikJointVariableCount(joint),
        segment = oldScales.slice(offset, offset + before);
      while (segment.length < after) segment.push(1);
      next.push(...segment.slice(0, after));
      offset += before;
    });
    chain.solver.variable_scales = next;
  }
  function ikPreviewRejectReason(asset) {
    for (const chain of asset.chains) for (const [index, joint] of chain.links.entries()) {
      const path = `ik.asset.chains.${chain.id}.links[${index}] (${joint.role})`;
      if (!joint.dof) {
        if (joint.type === "HINGE" || joint.type === "FREE_ROTATION" || joint.type === "PRISMATIC") continue;
        if (joint.type === "FIXED") return `${path}: 三轴旋转均 LOCKED（FIXED），不参与求解`;
        return `${path}: 不支持的关节类型 ${joint.type}`;
      }
      const translation = joint.dof.translation;
      if (translation && IK_DOF_AXES.some(key => translation[key]?.state === "FREE"))
        return `${path}: translation FREE 尚未支持预览`;
      const rotation = joint.dof.rotation;
      const active = rotation
        ? IK_DOF_AXES.map(key => ({ key, axis: rotation[key] })).filter(entry => entry.axis && entry.axis.state !== "LOCKED")
        : [];
      const slides = translation
        ? IK_DOF_AXES.map(key => translation[key]).filter(axis => axis && axis.state !== "LOCKED")
        : [];
      if (!active.length && !slides.length)
        return translation
          ? `${path}: 旋转与平移均 LOCKED，不参与求解`
          : `${path}: 三轴旋转均 LOCKED（FIXED），不参与求解`;
    }
    return null;
  }
  function ikPreviewChain(chain) {
    if (!chain.links.some(joint => joint.dof)) return chain;
    const next = clone(chain);
    for (const joint of next.links) {
      if (!joint.dof) continue;
      const rotation = joint.dof.rotation;
      if (rotation && ikRotationDofCount(joint) === 1) {
        const index = IK_DOF_AXES.findIndex(key => rotation[key]?.state !== "LOCKED");
        if (index >= 0) {
          const axis = rotation[IK_DOF_AXES[index]], vector = [0, 0, 0];
          vector[index] = 1;
          joint.axis = vector;
          joint.min = axis.min; joint.max = axis.max;
          if (joint.type !== "HINGE")
            joint.reference_direction = index === 0 ? [0, 1, 0] : [1, 0, 0];
        }
      }
    }
    return next;
  }
  // Concise configuration reason(s) for a chain row warning title.
  function ikChainConfigIssue(chain) {
    const issues = [];
    for (const joint of chain?.links || []) {
      if (!joint) continue;
      const rotation = ikJointDofStates(joint), translation = ikTranslationDofStates(joint);
      if (translation.includes("FREE")) issues.push("FREE 平移未支持（translation）");
      if (rotation.every(state => state === "LOCKED") && translation.every(state => state === "LOCKED"))
        issues.push("FIXED 全 LOCKED");
    }
    const prismatic = (chain?.links || []).some(joint => joint?.type === "PRISMATIC");
    if (prismatic && (chain?.links || []).some(joint => joint?.type === "PRISMATIC" &&
      ikTranslationDofStates(joint).every(state => state === "LOCKED")))
      issues.push("translation 未支持");
    return [...new Set(issues)].join("；");
  }
  function ikChainWarningTitle({ status, message, text, reason, validationError, chain } = {}) {
    const parts = [];
    const add = (part) => {
      if (!part) return;
      const value = String(part).trim();
      if (!value || parts.some(existing => existing === value || existing.includes(value))) return;
      const shorter = parts.findIndex(existing => value.includes(existing));
      if (shorter >= 0) parts[shorter] = value;
      else parts.push(value);
    };
    add(status);
    add(message || text);
    add(reason || ikChainConfigIssue(chain));
    add(validationError);
    return parts.join(" · ");
  }
  // Left tree node corresponding to an asset role (joint / tip / target / chain row).
  function ikRoleNode(asset, role) {
    if (!asset || !role) return null;
    const target = (asset.targets || []).find(t => t.source_role === role);
    if (target) {
      const chain = (asset.chains || []).find(c => c.target_id === target.id);
      return chain
        ? { key: `${chain.id}:target`, chainId: chain.id, kind: "target" }
        : { key: `orphan:${target.id}`, chainId: null, kind: "target", expandRows: ["unattached"] };
    }
    for (const chain of asset.chains || []) {
      if (chain.effector_role === role) return { key: `${chain.id}:tip`, chainId: chain.id, kind: "tip" };
      if (chain.root === role) return { key: chain.id, chainId: chain.id, kind: "chain" };
      const index = (chain.links || []).findIndex(joint => joint.role === role);
      if (index >= 0) return { key: `${chain.id}:joint:${index}`, chainId: chain.id, kind: "joint", index };
    }
    return null;
  }
  // World direction = Group world rotation × frame_orientation × joint-frame vector.
  function ikFrameWorldDirection(worldQuaternion, joint, local) {
    if (!Array.isArray(local) || local.length !== 3) return null;
    if (!Array.isArray(worldQuaternion) || worldQuaternion.length !== 4) return null;
    const q = [0, 0, 0, 1];
    ikQuatMultiply(worldQuaternion, joint?.frame_orientation || [0, 0, 0, 1], q);
    const out = [0, 0, 0];
    ikQuatRotate(q, local, out);
    return out;
  }
  // World reference direction = Group world rotation × frame_orientation × reference_direction.
  function ikReferenceWorldDirection(worldQuaternion, joint) {
    if (!joint || !Array.isArray(joint.reference_direction)) return null;
    return ikFrameWorldDirection(worldQuaternion, joint, joint.reference_direction);
  }
  // Screen-constant sizes follow Blockbench Preview.calculateControlScale (preview.ts:1695):
  // perspective camera height at distance = 2·dist·tan(fov/2); orthographic visible height is
  // (top-bottom)/zoom. Blockbench's own 13.4px control maps to the same ratios (preview.ts:1534).
  const IK_GIZMO_ARROW_PIXELS = 72, IK_GIZMO_SECTOR_RATIO = 0.6, IK_GIZMO_ENDPOINT_PIXELS = 4;
  function ikGizmoWorldPerPixel(camera, distance, viewportHeight) {
    if (!(viewportHeight > 0) || !Number.isFinite(viewportHeight)) return 0;
    if (camera?.isOrtho || camera?.isOrthographicCamera) {
      const top = Number(camera.top), bottom = Number(camera.bottom), zoom = Number(camera.zoom);
      if (!(Math.abs(top - bottom) > 1e-9) || !(zoom > 0)) return 0;
      return Math.abs(top - bottom) / zoom / viewportHeight;
    }
    const fov = Number(camera?.fov);
    if (!(fov > 0) || !Number.isFinite(distance) || distance < 0) return 0;
    return distance * 2 * Math.tan(fov * IK_RAD / 2) / viewportHeight;
  }
  function ikGizmoWorldLength(camera, distance, viewportHeight, pixels) {
    return ikGizmoWorldPerPixel(camera, distance, viewportHeight) * pixels;
  }
  function ikRotationGizmoSpec(axisIndex, axis, zero, state, minDeg, maxDeg, full = false) {
    const limited = state === "LIMITED";
    const min = limited ? (Number.isFinite(minDeg) ? minDeg : 0) * IK_RAD : 0;
    const max = limited ? (Number.isFinite(maxDeg) ? maxDeg : 360) * IK_RAD : Math.PI * 2;
    const span = max - min, whole = state === "FREE" || full || span >= Math.PI * 2 - 1e-6;
    return {
      axisIndex, axis: norm(axis), zero: norm(zero), state,
      min: limited ? min : 0, max: limited ? max : Math.PI * 2,
      start: whole ? 0 : min, sweep: whole ? Math.PI * 2 : Math.max(0, span), full: whole,
    };
  }
  // Rotation visualization descriptors in joint frame. Explicit dof axes are joint-frame X/Y/Z;
  // legacy HINGE uses its signed axis/reference_direction. Zero angle for generic dof axes uses
  // ikDefaultReferenceDirection(axis), so positive sweep is right-handed around +axis.
  function ikRotationGizmoSpecs(joint) {
    if (!joint) return [];
    if (!joint.dof) {
      if (joint.type === "FIXED" || joint.type === "PRISMATIC") return [];
      if (joint.type === "FREE_ROTATION")
        return IK_DOF_AXES.map((_, index) => {
          const axis = [0, 0, 0]; axis[index] = 1;
          return ikRotationGizmoSpec(index, axis, ikDefaultReferenceDirection(axis), "FREE", 0, 360);
        });
      const index = ikDisplayAxisIndex(joint);
      const axis = Array.isArray(joint.axis) && joint.axis.length === 3 ? norm(joint.axis) : [0, 0, 1];
      const zero = Array.isArray(joint.reference_direction) && joint.reference_direction.length === 3
        ? norm(joint.reference_direction) : ikDefaultReferenceDirection(axis);
      return [ikRotationGizmoSpec(index, axis, zero, "LIMITED", joint.min, joint.max)];
    }
    const states = ikJointDofStates(joint);
    return IK_DOF_AXES.flatMap((key, index) => {
      const state = states[index];
      if (state === "LOCKED") return [];
      let axis;
      if (joint.type === "HINGE" && Array.isArray(joint.axis) && joint.axis.length === 3) axis = norm(joint.axis);
      else { axis = [0, 0, 0]; axis[index] = 1; }
      const zero = joint.type === "HINGE" && Array.isArray(joint.reference_direction) && joint.reference_direction.length === 3
        ? norm(joint.reference_direction) : ikDefaultReferenceDirection(axis);
      const limit = joint.dof.rotation?.[key];
      return [ikRotationGizmoSpec(index, axis, zero, state, limit?.min, limit?.max)];
    });
  }
  // Translation visualization descriptors in model pixels (joint-frame direction).
  function ikTranslationGizmoSpecs(joint) {
    if (!joint) return [];
    if (!joint.dof) {
      if (joint.type !== "PRISMATIC") return [];
      const index = ikDisplayAxisIndex(joint), axis = [0, 0, 0];
      if (Array.isArray(joint.axis) && joint.axis.length === 3) {
        const unit = norm(joint.axis); for (let i = 0; i < 3; i++) axis[i] = unit[i];
      } else axis[index] = 1;
      const min = Number.isFinite(joint.min) ? joint.min : 0, max = Number.isFinite(joint.max) ? joint.max : 0;
      return min < max ? [{ axisIndex: index, axis, state: "LIMITED", min, max }] : [];
    }
    const translation = joint.dof.translation;
    if (!translation) return [];
    const states = ikTranslationDofStates(joint);
    return IK_DOF_AXES.flatMap((key, index) => {
      if (states[index] !== "LIMITED") return [];
      const limit = translation[key];
      if (!limit || limit.state !== "LIMITED") return [];
      const axis = [0, 0, 0]; axis[index] = 1;
      const min = Number.isFinite(limit.min) ? limit.min : 0, max = Number.isFinite(limit.max) ? limit.max : 0;
      return min < max ? [{ axisIndex: index, axis, state: "LIMITED", min, max }] : [];
    });
  }
  function ikTranslationGizmoSegments(joint, pivot, worldQuaternion) {
    if (!Array.isArray(pivot) || pivot.length !== 3) return [];
    return ikTranslationGizmoSpecs(joint).map(spec => {
      const world = ikFrameWorldDirection(worldQuaternion, joint, spec.axis);
      if (!world) return null;
      const axis = norm(world);
      if (length(axis) < 0.5) return null;
      return {
        axisIndex: spec.axisIndex, axis, state: spec.state, min: spec.min, max: spec.max,
        start: add(pivot, mul(axis, spec.min)), end: add(pivot, mul(axis, spec.max)),
      };
    }).filter(Boolean);
  }
  function hingeLink(role) {
    return { role, type: "HINGE", reference: "BIND", frame_orientation: [0, 0, 0, 1],
      axis: [0, 0, 1], reference_direction: [1, 0, 0], min: -180, max: 180 };
  }
  function createIkAsset(roles, id = "arm") {
    if (!Array.isArray(roles) || roles.length < 3 || roles.length > IK_MAX_HINGES + 2)
      throw Error(`ik.roles: 1 to ${IK_MAX_HINGES} hinges, tip and goal required`);
    const hinges = roles.slice(0, -2);
    return {
      format_version: 1, units: { length: "pixel", angle: "degree" }, roles: roles.slice(),
      chains: [{ id, root: hinges[0], effector_role: roles[roles.length - 2], target_id: `${id}_goal`,
        links: hinges.map(hingeLink),
        effector_offset: identityPose(), failure_policy: "KEEP_LAST_VALID", pose_policy: "COMPOSE",
        solver: { ...clone(IK_SOLVER), variable_scales: hinges.map(() => 1) } }],
      targets: [{ id: `${id}_goal`, mode: "POSE", source_kind: "BONE", source_role: roles[roles.length - 1],
        source_offset: identityPose(), mask: Object.fromEntries(IK_MASK.map(key => [key, true])),
        weights: { position: 1, orientation: 1 } }], diamonds: [],
    };
  }
  function uniqueIkName(preferred, used) {
    identifier(preferred, "ik.identifier");
    let name = preferred, suffix = 2;
    while (used.has(name)) name = preferred + "_" + suffix++;
    used.add(name); return name;
  }
  // Reuse a role only for the same UUID. New Groups never steal old bindings.
  function appendIkChain(ik, participants, goal, id) {
    identifier(id, "ik.asset.chains.id");
    if (ik?.asset.chains.some(c => c.id === id)) throw Error("ik.asset.chains.id: duplicate chain " + id);
    const used = new Set(ik?.asset.roles || []), bindings = { ...ik?.role_bindings };
    const roles = [...participants, goal].map(b => {
      const existing = Object.keys(bindings).find(role => bindings[role] === b.id);
      if (existing) return existing;
      const role = uniqueIkName(b.ik_role ?? b.name, used);
      bindings[role] = b.id; return role;
    });
    const added = createIkAsset(roles, id), asset = ik ? clone(ik.asset) : added;
    if (ik) {
      const targetId = uniqueIkName(added.targets[0].id, new Set(asset.targets.map(t => t.id)));
      added.targets[0].id = added.chains[0].target_id = targetId;
      asset.chains.push(added.chains[0]); asset.targets.push(added.targets[0]);
      asset.roles = [...new Set([...asset.roles, ...roles])];
    }
    return { asset, role_bindings: bindings };
  }
  // Tail-only growth and trim: the format needs one contiguous base→tip path,
  // so middle joints can neither be inserted nor removed.
  function appendIkChainLink(ik, chainId, hinge) {
    identifier(chainId, "ik.asset.chains.id");
    if (!hinge?.id) throw Error("ik.links.role: missing Group UUID");
    identifier(hinge.name, "ik.links.name");
    const result = clone(ik), a = result.asset, chain = a.chains.find(c => c.id === chainId);
    if (!chain) throw Error("ik.asset.chains.id: missing chain " + chainId);
    if (chain.links.length >= IK_MAX_HINGES)
      throw Error(`ik.asset.chains.${chainId}.links: at most ${IK_MAX_HINGES} HINGE links`);
    const role = uniqueIkName(hinge.name, new Set(a.roles));
    result.role_bindings[role] = hinge.id;
    a.roles.push(role);
    chain.links.push(hingeLink(role));
    chain.solver.variable_scales.push(1);
    return result;
  }
  function removeIkChainLink(ik, chainId) {
    identifier(chainId, "ik.asset.chains.id");
    const result = clone(ik), a = result.asset, chain = a.chains.find(c => c.id === chainId);
    if (!chain) throw Error("ik.asset.chains.id: missing chain " + chainId);
    if (chain.links.length <= 1) throw Error(`ik.asset.chains.${chainId}.links: at least one HINGE required`);
    chain.links.pop();
    chain.solver.variable_scales.pop();
    const used = new Set(a.chains.flatMap(c => [c.root, c.effector_role, ...c.links.map(j => j.role)]));
    a.targets.forEach(t => used.add(t.source_role));
    a.roles = a.roles.filter(r => used.has(r));
    result.role_bindings = Object.fromEntries(a.roles.map(r => [r, result.role_bindings[r]]));
    return result;
  }
  function removeIkChain(ik, id) {
    const result = clone(ik), a = result.asset;
    if (!a.chains.some(c => c.id === id)) throw Error("ik.asset.chains.id: missing chain " + id);
    a.chains = a.chains.filter(c => c.id !== id);
    // A lib asset requires at least one chain; deleting the last removes the asset.
    if (!a.chains.length) return undefined;
    // Targets and goal roles survive; only the released chain roles are dropped.
    const used = new Set(a.chains.flatMap(c => [c.root, c.effector_role, ...c.links.map(j => j.role)]));
    a.targets.forEach(t => used.add(t.source_role));
    a.roles = a.roles.filter(r => used.has(r));
    result.role_bindings = Object.fromEntries(a.roles.map(r => [r, result.role_bindings[r]]));
    return result;
  }
  // A goal may be authored before any chain points at it: the format only
  // requires that chain targets exist, not that every target is used.
  function appendIkTarget(ik, goal) {
    if (!goal?.id) throw Error("ik.target.source_role: missing goal UUID");
    identifier(goal.name, "ik.target.name");
    const result = clone(ik), a = result.asset,
      role = uniqueIkName(goal.name, new Set(a.roles)),
      id = uniqueIkName(goal.name, new Set(a.targets.map(t => t.id)));
    result.role_bindings[role] = goal.id;
    a.roles.push(role);
    a.targets.push({
      id, mode: "POSE", source_kind: "BONE", source_role: role, source_offset: identityPose(),
      mask: Object.fromEntries(IK_MASK.map(key => [key, true])), weights: { position: 1, orientation: 1 },
    });
    return result;
  }
  function removeIkTarget(ik, id) {
    identifier(id, "ik.asset.targets.id");
    const result = clone(ik), a = result.asset, target = a.targets.find(t => t.id === id);
    if (!target) throw Error("ik.asset.targets.id: missing target " + id);
    const chain = a.chains.find(c => c.target_id === id);
    if (chain) throw Error(`ik.asset.targets.${id}: still referenced by chain ${chain.id}`);
    a.targets = a.targets.filter(t => t.id !== id);
    const used = new Set(a.chains.flatMap(c => [c.root, c.effector_role, ...c.links.map(j => j.role)]));
    a.targets.forEach(t => used.add(t.source_role));
    a.roles = a.roles.filter(r => used.has(r));
    result.role_bindings = Object.fromEntries(a.roles.map(r => [r, result.role_bindings[r]]));
    return result;
  }
  // Panel menu structures stay pure so condition and disable rules are testable.
  // A disabled entry carries the reason that the host menu shows as its tooltip.
  const IK_HINGE_ADD = "在链尾插入一节 HINGE，tip 挂到新关节下";
  const IK_HINGE_REMOVE = "删除链尾的 HINGE，tip 挂回上一节；Group 保留在模型里";
  function ikContextMenu(kind, context = {}) {
    const missing = (role) => ({ disabled: true, reason: `role ${role} 没有绑定 Group` });
    const full = (context.hinges ?? 0) >= IK_MAX_HINGES
      ? { disabled: true, reason: `已达 ${IK_MAX_HINGES} 个 HINGE 上限` } : {};
    switch (kind) {
      case "chain":
        return [
          { id: "rename", name: "重命名链", icon: "edit", keybind: "F2" },
          { id: "select_base", name: "在大纲选择 base", icon: "account_tree",
            ...(context.baseBound ? {} : missing(context.baseRole)) },
          { id: "add_hinge", name: "添加 HINGE（链尾）", icon: "add_link", description: IK_HINGE_ADD, ...full },
          { id: "add_target", name: "添加目标", icon: "flag",
            description: "新建空 Group 目标并把这条链的 target_id 指向它；原目标保留为未挂接目标" },
          "_",
          { id: "delete", name: "删除链", icon: "delete" },
        ];
      case "joint":
        return [
          { id: "rename", name: "重命名 role", icon: "edit" },
          { id: "select_group", name: "在大纲选择该 Group", icon: "account_tree",
            ...(context.bound ? {} : missing(context.role)) },
          { id: "copy_role", name: "复制 role 名", icon: "content_copy" },
          "_",
          { id: "add_hinge", name: "添加 HINGE（链尾）", icon: "add_link", description: IK_HINGE_ADD, ...full },
          { id: "delete_hinge", name: "删除关节（链尾）", icon: "delete", description: IK_HINGE_REMOVE,
            ...(context.tail
              ? ((context.hinges ?? 0) <= 1 ? { disabled: true, reason: "链至少保留一个 HINGE" } : {})
              : { disabled: true, reason: "只允许从链尾删除；中间关节会破坏 base→tip 连续" }) },
        ];
      case "tip":
        return [
          { id: "rename", name: "重命名 role", icon: "edit" },
          { id: "select_group", name: "在大纲选择该 Group", icon: "account_tree",
            ...(context.bound ? {} : missing(context.role)) },
        ];
      case "target":
        return [
          { id: "rename", name: "重命名目标 id", icon: "edit" },
          { id: "select_goal", name: "在大纲选择 goal Group", icon: "account_tree",
            ...(context.bound ? {} : missing(context.role)) },
          "_",
          { id: "attach", name: (context.chains?.length === 1 ? `设为 ${context.chains[0]} 的目标` : "设为链的目标"),
            icon: "link", description: "把某条链的 target_id 指向这个目标；原目标不受影响",
            chains: context.chains ?? [],
            ...((context.chains?.length ?? 0) ? {} : { disabled: true, reason: "没有可挂接的链" }) },
          { id: "delete", name: "删除目标", icon: "delete",
            ...(context.referencedBy
              ? { disabled: true, reason: `仍被链 ${context.referencedBy} 的 target_id 引用` }
              : {}) },
        ];
    }
    return [];
  }
  function ikAddMenuItems(context = {}) {
    const noChain = context.chainId ? {} : { disabled: true, reason: "先添加一条 IK 链" };
    const full = (context.hinges ?? 0) >= IK_MAX_HINGES
      ? { disabled: true, reason: `已达 ${IK_MAX_HINGES} 个 HINGE 上限` } : noChain;
    return [
      { id: "chain", name: "添加 IK 链", icon: "link",
        description: "选择 base、tip 与目标，创建一条 HINGE 链" },
      { id: "target", name: "添加 IK 目标", icon: "flag",
        description: "新建空 Group 目标，不挂到任何链上；之后在目标行右键把它设为某条链的目标",
        ...(context.chainId ? {} : { disabled: true, reason: "先添加一条 IK 链" }) },
      { id: "hinge", name: "添加 HINGE", icon: "add_link",
        description: IK_HINGE_ADD, ...full },
    ];
  }
  function roleBindings(bones, roles) {
    if (!Array.isArray(roles)) throw Error("ik.asset.roles: array required");
    const required = new Set(), entries = [], seen = new Set();
    for (const role of roles) {
      identifier(role, "ik.asset.roles");
      if (required.has(role)) throw Error(`ik.asset.roles.${role}: duplicate role`);
      required.add(role);
    }
    for (const bone of bones) {
      if (bone.ik_role === undefined) continue;
      identifier(bone.ik_role, `ik.role_bindings (bone ${bone.name || bone.id}).ik_role`);
      if (seen.has(bone.ik_role)) throw Error(`ik.role_bindings.${bone.ik_role}: duplicate role on bone ${bone.name || bone.id}`);
      if (!required.has(bone.ik_role)) throw Error(`ik.role_bindings.${bone.ik_role}: role absent from asset.roles`);
      seen.add(bone.ik_role); entries.push([bone.ik_role, bone.id]);
    }
    for (const role of roles)
      if (!seen.has(role)) throw Error(`ik.role_bindings.${role}: missing exported Group / UUID`);
    return Object.fromEntries(entries);
  }
  function ikValidateDofAxis(axis, path, rotation) {
    objectFields(axis, ["state", "min", "max"], path);
    if (!["FREE", "LIMITED", "LOCKED"].includes(axis.state))
      throw Error(`${path}.state: FREE / LIMITED / LOCKED required`);
    if (axis.state !== "LIMITED") {
      if (Object.prototype.hasOwnProperty.call(axis, "min") || Object.prototype.hasOwnProperty.call(axis, "max"))
        throw Error(`${path}: ${axis.state} must omit min/max; only LIMITED permits min/max`);
      return;
    }
    if (!Object.prototype.hasOwnProperty.call(axis, "min")) throw Error(`${path}.min: required for LIMITED`);
    if (!Object.prototype.hasOwnProperty.call(axis, "max")) throw Error(`${path}.max: required for LIMITED`);
    finite(axis.min, `${path}.min`); finite(axis.max, `${path}.max`);
    if (axis.min > 0 || axis.max < 0)
      throw Error(`${path}: LIMITED bounds must contain zero and satisfy min <= 0 <= max`);
    if (axis.min >= axis.max) throw Error(`${path}: LIMITED bounds must satisfy min < max`);
    if (rotation && (axis.min < -180 || axis.max > 180))
      throw Error(`${path}: rotation DOF bounds must be within [-180, 180]`);
  }
  function ikValidateDofAxes(axes, path, rotation) {
    objectFields(axes, IK_DOF_AXES, path);
    for (const key of IK_DOF_AXES) {
      if (!Object.prototype.hasOwnProperty.call(axes, key))
        throw Error(`${path}.${key}: all x, y, z axes are required`);
      ikValidateDofAxis(axes[key], `${path}.${key}`, rotation);
    }
  }
  function ikValidateDof(dof, path) {
    objectFields(dof, ["rotation", "translation"], path);
    if (dof.rotation === undefined && dof.translation === undefined)
      throw Error(`${path}: dof requires rotation or translation`);
    if (dof.rotation !== undefined) ikValidateDofAxes(dof.rotation, `${path}.rotation`, true);
    if (dof.translation !== undefined) ikValidateDofAxes(dof.translation, `${path}.translation`, false);
  }
  function validateIk(ik, bones) {
    objectFields(ik, ["asset", "role_bindings"], "ik");
    const a = ik.asset, p = "ik.asset";
    objectFields(a, ["format_version", "units", "roles", "chains", "targets", "diamonds"], p);
    if (a.format_version !== 1) throw Error(`${p}.format_version: only 1 is supported`);
    objectFields(a.units, ["length", "angle"], `${p}.units`);
    if (a.units.length !== "pixel" || a.units.angle !== "degree") throw Error(`${p}.units: pixel / degree required`);
    const generated = roleBindings(bones, a.roles), bindings = ik.role_bindings;
    objectFields(bindings, a.roles, "ik.role_bindings");
    if (Object.keys(bindings).length !== a.roles.length) throw Error("ik.role_bindings: keys must exactly equal asset.roles");
    const byId = new Map(bones.map(b => [b.id, b])), names = new Set();
    for (const bone of bones) {
      identifier(bone.name, `ik.bones.${bone.id}.name`);
      if (names.has(bone.name)) throw Error(`ik.bones.${bone.id}.name: duplicate name ${bone.name}`);
      names.add(bone.name);
      if (bone.components?.ik) throw Error(`ik.bones.${bone.id}.components.ik: cannot mix legacy and lib IK`);
    }
    for (const role of a.roles) {
      identifier(bindings[role], `ik.role_bindings.${role}`);
      if (!byId.has(bindings[role])) throw Error(`ik.role_bindings.${role}: missing UUID ${bindings[role]}`);
      if (generated[role] !== bindings[role]) throw Error(`ik.role_bindings.${role}: UUID disagrees with Group ik_role`);
    }
    if (!Array.isArray(a.chains) || !a.chains.length) throw Error(`${p}.chains: nonempty array required`);
    if (!Array.isArray(a.targets)) throw Error(`${p}.targets: array required`);
    if (!Array.isArray(a.diamonds) || a.diamonds.length) throw Error(`${p}.diamonds: unsupported; must be empty`);
    const roleBone = (role, path) => {
      if (!a.roles.includes(role)) throw Error(`${path}: unknown role ${role}`);
      return byId.get(bindings[role]);
    };
    const targets = new Map(), driven = new Set(), chainIds = new Set();
    for (const t of a.targets) {
      const path = `${p}.targets.${t?.id || "?"}`;
      objectFields(t, ["id", "mode", "source_kind", "source_role", "source_offset", "constant_channels", "constant_pose", "mask", "weights"], path);
      identifier(t.id, `${path}.id`);
      if (targets.has(t.id)) throw Error(`${path}.id: duplicate target`);
      targets.set(t.id, t);
      if (t.constant_channels !== undefined && (t.source_kind !== "BONE" || t.mode !== "POSE"))
        throw Error(`${path}.constant_channels: only BONE targets in POSE mode (not LEGACY_DIRECTION) support constant channels`);
      if (t.mode !== "POSE" || t.source_kind !== "BONE") throw Error(`${path}: only POSE / BONE supported`);
      roleBone(t.source_role, `${path}.source_role`);
      validatePose(t.source_offset, `${path}.source_offset`);
      if (t.constant_channels !== undefined) {
        objectFields(t.constant_channels, IK_MASK, `${path}.constant_channels`);
        for (const key of IK_MASK)
          if (typeof t.constant_channels[key] !== "boolean") throw Error(`${path}.constant_channels.${key}: boolean required`);
        if (!(t.constant_channels.rx === t.constant_channels.ry && t.constant_channels.ry === t.constant_channels.rz))
          throw Error(`${path}.constant_channels: rotation channels rx/ry/rz must be equal`);
      }
      const constantActive = t.constant_channels !== undefined && IK_MASK.some(key => t.constant_channels[key]);
      if (constantActive) {
        if (t.constant_pose === undefined) throw Error(`${path}.constant_pose: required with active constant_channels`);
        validatePose(t.constant_pose, `${path}.constant_pose`);
      } else if (t.constant_pose !== undefined)
        throw Error(`${path}.constant_pose: forbidden without active constant_channels`);
      objectFields(t.mask, IK_MASK, `${path}.mask`);
      for (const key of IK_MASK) if (typeof t.mask[key] !== "boolean") throw Error(`${path}.mask.${key}: boolean required`);
      if (!IK_MASK.some(key => t.mask[key])) throw Error(`${path}.mask: at least one channel required`);
      objectFields(t.weights, ["position", "orientation"], `${path}.weights`);
      finite(t.weights.position, `${path}.weights.position`, 0);
      finite(t.weights.orientation, `${path}.weights.orientation`, 0);
      for (const [keys, key] of [[IK_MASK.slice(0, 3), "position"], [IK_MASK.slice(3), "orientation"]])
        if (keys.some(k => t.mask[k]) && t.weights[key] <= 0) throw Error(`${path}.weights.${key}: active channels require positive weight`);
    }
    for (const c of a.chains) {
      const path = `${p}.chains.${c?.id || "?"}`;
      objectFields(c, ["id", "root", "effector_role", "target_id", "links", "effector_offset", "failure_policy", "pose_policy", "solver"], path);
      identifier(c.id, `${path}.id`);
      if (chainIds.has(c.id)) throw Error(`${path}.id: duplicate chain`);
      chainIds.add(c.id);
      if (c.failure_policy !== "KEEP_LAST_VALID") throw Error(`${path}.failure_policy: only KEEP_LAST_VALID supported`);
      if (c.pose_policy !== "COMPOSE") throw Error(`${path}.pose_policy: only COMPOSE supported`);
      if (!Array.isArray(c.links) || !c.links.length || c.links.length > IK_MAX_HINGES)
        throw Error(`${path}.links: 1 to ${IK_MAX_HINGES} HINGE links and a separate tip required`);
      const root = roleBone(c.root, `${path}.root`), tip = roleBone(c.effector_role, `${path}.effector_role`);
      const collected = collectIkChain(bones, root.id, tip.id, path);
      if (collected.length !== c.links.length) throw Error(`${path}.links: chain must be contiguous base to tip`);
      for (const [i, joint] of c.links.entries()) {
        const field = `${path}.links[${i}] (${joint?.role || "?"})`;
        objectFields(joint, ["role", "type", "reference", "frame_orientation", "axis", "reference_direction", "min", "max", "dof"], field);
        const bone = roleBone(joint.role, `${field}.role`);
        if (bone.id !== collected[i].id) throw Error(`${field}.role: chain must follow contiguous base to tip order`);
        if (driven.has(joint.role)) throw Error(`${field}.role: driven role shared across chains`);
        driven.add(joint.role);
        if (!IK_SUPPORTED_TYPES.includes(joint.type))
          throw Error(`${field}.type: only HINGE, FIXED, FREE_ROTATION, PRISMATIC are supported`);
        const hasDof = joint.dof !== undefined && joint.dof !== null;
        if (hasDof) {
          if (Object.prototype.hasOwnProperty.call(joint, "min") || Object.prototype.hasOwnProperty.call(joint, "max"))
            throw Error(`${field}.min/max: dof and scalar min/max cannot coexist (dof 与标量 min/max 不能同时出现)`);
          if (joint.reference !== undefined && joint.reference !== "BIND")
            throw Error(`${field}.reference: dof limits are relative to BIND; INPUT is not supported`);
          ikValidateDof(joint.dof, `${field}.dof`);
          unitVector(joint.frame_orientation, `${field}.frame_orientation`, 4);
          if (joint.type === "HINGE") {
            if (joint.axis === undefined)
              throw Error(`${field}.axis: dof requires a signed joint-frame X/Y/Z axis (axis 不匹配)`);
            unitVector(joint.axis, `${field}.axis`);
            const frameAxis = ikFrameAxisIndex(joint.axis);
            if (frameAxis < 0)
              throw Error(`${field}.axis: dof requires a signed joint-frame X/Y/Z axis (axis 不匹配)`);
            if (joint.reference_direction === undefined)
              throw Error(`${field}.reference_direction: dof requires a unit reference direction orthogonal to axis`);
            unitVector(joint.reference_direction, `${field}.reference_direction`);
            if (Math.abs(dot(joint.axis, joint.reference_direction)) > 1e-4)
              throw Error(`${field}.reference_direction: must be unit and orthogonal to axis`);
            const rotation = joint.dof.rotation;
            let active = 0;
            if (rotation) for (let index = 0; index < 3; index++) {
              const state = rotation[IK_DOF_AXES[index]].state;
              if (state !== "LOCKED") {
                active++;
                if (index !== frameAxis)
                  throw Error(`${field}.axis: axis does not match the unlocked rotation DOF axis (axis 不匹配)`);
              }
            }
            if (active > 1)
              throw Error(`${field}.dof.rotation: HINGE dof requires a single unlocked rotation axis`);
          } else if (joint.type === "PRISMATIC") {
            if (joint.axis === undefined)
              throw Error(`${field}.axis: dof requires a signed joint-frame X/Y/Z axis (axis 不匹配)`);
            unitVector(joint.axis, `${field}.axis`);
            const frameAxis = ikFrameAxisIndex(joint.axis);
            if (frameAxis < 0)
              throw Error(`${field}.axis: dof requires a signed joint-frame X/Y/Z axis (axis 不匹配)`);
            if (joint.reference_direction !== undefined)
              throw Error(`${field}.reference_direction: PRISMATIC does not use reference_direction`);
            const translation = joint.dof.translation;
            if (translation) for (let index = 0; index < 3; index++) {
              if (translation[IK_DOF_AXES[index]].state !== "LOCKED" && index !== frameAxis)
                throw Error(`${field}.axis: axis does not match the unlocked translation DOF axis (axis 不匹配)`);
            }
          } else {
            for (const key of ["axis", "reference_direction"])
              if (Object.prototype.hasOwnProperty.call(joint, key))
                throw Error(`${field}.${key}: explicit dof uses joint-frame axes; preset axis fields require HINGE or PRISMATIC`);
          }
        } else if (joint.type === "HINGE") {
          if (joint.reference !== "BIND") throw Error(`${field}.reference: only BIND supported`);
          unitVector(joint.frame_orientation, `${field}.frame_orientation`, 4);
          unitVector(joint.axis, `${field}.axis`); unitVector(joint.reference_direction, `${field}.reference_direction`);
          if (Math.abs(dot(joint.axis, joint.reference_direction)) > 1e-5) throw Error(`${field}.reference_direction: must be orthogonal to axis`);
          finite(joint.min, `${field}.min`); finite(joint.max, `${field}.max`);
          if (joint.min > joint.max) throw Error(`${field}.min/max: min must be <= max`);
        } else if (joint.type === "PRISMATIC") {
          if (joint.reference !== "BIND") throw Error(`${field}.reference: only BIND supported`);
          unitVector(joint.frame_orientation, `${field}.frame_orientation`, 4);
          unitVector(joint.axis, `${field}.axis`);
          if (ikFrameAxisIndex(joint.axis) < 0)
            throw Error(`${field}.axis: PRISMATIC preset requires a signed joint-frame X/Y/Z axis (axis 不匹配)`);
          if (Object.prototype.hasOwnProperty.call(joint, "reference_direction"))
            throw Error(`${field}.reference_direction: PRISMATIC does not use reference_direction`);
          finite(joint.min, `${field}.min`); finite(joint.max, `${field}.max`);
          if (joint.min > 0 || joint.max < 0)
            throw Error(`${field}: translation limits must contain zero and satisfy min <= 0 <= max`);
          if (joint.min >= joint.max) throw Error(`${field}: translation limits must satisfy min < max`);
        } else {
          unitVector(joint.frame_orientation, `${field}.frame_orientation`, 4);
          if (Object.prototype.hasOwnProperty.call(joint, "min") || Object.prototype.hasOwnProperty.call(joint, "max"))
            throw Error(`${field}.min/max: scalar limits require legacy HINGE without dof`);
          if (joint.reference !== undefined && !["BIND", "INPUT"].includes(joint.reference))
            throw Error(`${field}.reference: BIND / INPUT required`);
          if (Object.prototype.hasOwnProperty.call(joint, "axis")) unitVector(joint.axis, `${field}.axis`);
          if (Object.prototype.hasOwnProperty.call(joint, "reference_direction"))
            unitVector(joint.reference_direction, `${field}.reference_direction`);
        }
      }
      if (!targets.has(c.target_id)) throw Error(`${path}.target_id: missing target ${c.target_id}`);
      validatePose(c.effector_offset, `${path}.effector_offset`);
      const s = c.solver, sp = `${path}.solver`;
      objectFields(s, Object.keys(IK_SOLVER), sp);
      if (s.algorithm !== "lattice:dls") throw Error(`${sp}.algorithm: only lattice:dls supported`);
      for (const key of ["position_tolerance", "orientation_tolerance", "damping", "max_translation_step", "characteristic_length"]) {
        finite(s[key], `${sp}.${key}`, Number.MIN_VALUE, 1e30);
      }
      finite(s.max_rotation_step, `${sp}.max_rotation_step`, 0, 1e30);
      for (const key of ["iterations", "total_step_budget"]) {
        finite(s[key], `${sp}.${key}`, 1, 2147483647);
        if (!Number.isInteger(s[key])) throw Error(`${sp}.${key}: integer required`);
      }
      const variableCount = c.links.reduce((sum, joint) => sum + ikJointVariableCount(joint), 0);
      if (!Array.isArray(s.variable_scales) || s.variable_scales.length !== variableCount)
        throw Error(`${sp}.variable_scales: one scale per active rotation and translation DOF required (${variableCount})`);
      s.variable_scales.forEach((v, i) => finite(v, `${sp}.variable_scales[${i}]`, Number.MIN_VALUE, 1e30));
      if (!["current", "bind", "previous"].includes(s.seed_strategy)) throw Error(`${sp}.seed_strategy: current / bind / previous required`);
    }
    // A target dependency edge X -> Y means X's source bone lies in Y's driven
    // subtree (Y's driven bone itself or any descendant Group). Unreferenced
    // targets produce no edges: an unattached goal is authored, not an error.
    const chainOrder = a.chains.map(c => c.id);
    const chainDriven = new Map(a.chains.map(c => [c.id, new Set(
      c.links
        .filter(joint => ikRotationDofCount(joint) + ikTranslationDofCount(joint) > 0)
        .map(joint => roleBone(joint.role, `${p}.chains.${c.id}.links.${joint.role}.role`).id)
    )]));
    const parentOf = new Map(bones.map(b => [b.id, b.parent ?? null]));
    const dependencies = new Map(chainOrder.map(id => [id, new Set()]));
    for (const chain of a.chains) {
      const target = targets.get(chain.target_id);
      if (target.source_kind !== "BONE") continue;
      const source = roleBone(target.source_role, `${p}.targets.${target.id}.source_role`);
      const ancestors = new Set();
      for (let id = source.id; id != null && !ancestors.has(id); id = parentOf.get(id)) ancestors.add(id);
      for (const other of a.chains) {
        for (const drivenId of chainDriven.get(other.id))
          if (ancestors.has(drivenId)) { dependencies.get(chain.id).add(other.id); break; }
      }
    }
    const state = new Map(), stack = [];
    let cycle = null;
    const visit = (id) => {
      state.set(id, 1); stack.push(id);
      for (const next of chainOrder) if (dependencies.get(id).has(next)) {
        const seen = state.get(next) ?? 0;
        if (seen === 1) { cycle = [...stack.slice(stack.indexOf(next)), next]; return true; }
        if (seen === 0 && visit(next)) return true;
      }
      stack.pop(); state.set(id, 2); return false;
    };
    for (const id of chainOrder) if (!(state.get(id) ?? 0) && visit(id)) break;
    if (cycle)
      throw Error(`ik.asset.chains.${cycle[0]}.target_id: chain dependency cycle ${cycle.join(" -> ")}`);
    const position = new Map(chainOrder.map((id, index) => [id, index]));
    for (const chain of a.chains)
      for (const dep of chainOrder)
        if (dependencies.get(chain.id).has(dep) && position.get(dep) > position.get(chain.id))
          throw Error(`ik.asset.chains.${chain.id}.target_id: chain ${chain.id} depends on ${dep}; chain ${dep} must be declared before chain ${chain.id} (asset.chains order is topological)`);
    // Empty Group check runs after dependency validation so a driven target
    // subtree still reports its cycle/order violation.
    for (const t of a.targets) {
      const goal = roleBone(t.source_role, `${p}.targets.${t.id}.source_role`);
      if (bones.some(b => b.parent === goal.id))
        throw Error(`${p}.targets.${t.id}.source_role: goal Group must be empty`);
    }
    return ik;
  }
  function ikBonesFromGroups(groups) {
    return groups.filter(g => g.export !== false).map(g => ({
      id: g.uuid, name: g.name, parent: g.parent?.uuid ?? null, pivot: g.origin?.slice() ?? [0, 0, 0],
      ik_role: g.lattice_bone?.ik_role, components: clone(g.lattice_components || {}),
    }));
  }
  function captureIk(asset, groups) {
    const names = new Set();
    for (const group of groups) {
      identifier(group.name, `ik.bones.${group.uuid}.name`);
      if (names.has(group.name)) throw Error(`ik.bones.${group.uuid}.name: duplicate name ${group.name}`);
      names.add(group.name);
    }
    const bones = ikBonesFromGroups(groups), ik = { asset: clone(asset), role_bindings: roleBindings(bones, asset.roles) };
    validateIk(ik, bones);
    for (const target of asset.targets) {
      const goal = groups.find(g => g.uuid === ik.role_bindings[target.source_role]);
      if (goal.children?.length) throw Error(`ik.asset.targets.${target.id}.source_role: goal Group must be empty`);
    }
    return ik;
  }
  function hydrateIk(ik, groups) {
    if (!Array.isArray(ik?.asset?.roles)) throw Error("ik.asset.roles: array required");
    const bindings = ik?.role_bindings;
    objectFields(bindings, ik?.asset?.roles || [], "ik.role_bindings");
    const available = new Map(groups.filter(g => g.export !== false).map(g => [g.uuid, g]));
    for (const role of ik.asset.roles)
      if (!available.has(bindings[role])) throw Error(`ik.role_bindings.${role}: missing UUID ${bindings[role]}; explicit rebinding required`);
    const roles = new Map(Object.entries(bindings).map(([role, id]) => [id, role]));
    const bones = ikBonesFromGroups(groups).map(b => ({ ...b, ik_role: roles.get(b.id) }));
    validateIk(ik, bones);
    for (const target of ik.asset.targets)
      if (available.get(bindings[target.source_role]).children?.length) throw Error(`ik.asset.targets.${target.id}.source_role: goal Group must be empty`);
    // Commit only after the complete UUID table and current hierarchy have passed.
    for (const group of groups) {
      group.lattice_bone = { ...group.lattice_bone };
      delete group.lattice_bone.ik_role;
      if (roles.has(group.uuid)) group.lattice_bone.ik_role = roles.get(group.uuid);
    }
    return clone(ik);
  }
  // Same artistic temperature fit as Kasuga's LightColor (Tanner Helland, 2012).
  function lightTint(light) {
    if (light.temperature === undefined) return light.color ?? "#ffffff";
    const temperature = light.temperature / 100;
    const red = temperature <= 66 ? 255 : 329.698727446 * Math.pow(temperature - 60, -.1332047592);
    const green = temperature <= 66 ? 99.4708025861 * Math.log(temperature) - 161.1195681661
      : 288.1221695283 * Math.pow(temperature - 60, -.0755148492);
    const blue = temperature >= 66 ? 255 : temperature <= 19 ? 0 : 138.5177312231 * Math.log(temperature - 10) - 305.0447927307;
    return "#" + [red, green, blue].map(value => Math.round(Math.max(0, Math.min(255, value))).toString(16).padStart(2, "0")).join("");
  }
  function validate(data) {
    if (!data || data.version !== 1)
      throw Error("lattice.version: only version 1 is editable");
    if (
      !Array.isArray(data.bones) ||
      !Array.isArray(data.emitters) ||
      !Array.isArray(data.bindings)
    )
      throw Error("lattice: bones, bindings and emitters must be arrays");
    if (data.ik !== undefined) validateIk(data.ik, data.bones);
    const bones = new Map(),
      names = new Set(),
      ids = new Set();
    for (const b of data.bones) {
      if (!b.id || ids.has(b.id) || !b.name || names.has(b.name))
        throw Error("bones: duplicate/empty id or name");
      ids.add(b.id);
      names.add(b.name);
      bones.set(b.id, b);
      vector(b.pivot, `bones.${b.id}.pivot`);
    }
    const ref = (id, path) => {
      if (!bones.has(id)) throw Error(`${path}: missing bone ${id}`);
      return bones.get(id);
    };
    // Check the whole hierarchy before following any IK target's ancestors.
    for (const bone of data.bones) {
      const seen = new Set([bone.id]);
      for (
        let parent = bone.parent;
        parent != null;
        parent = bones.get(parent).parent
      ) {
        ref(parent, `bones.${bone.id}.parent`);
        if (seen.has(parent)) throw Error(`bones.${bone.id}: parent cycle`);
        seen.add(parent);
      }
    }
    for (const b of data.bones) {
      const seen = new Set([b.id]);
      let p = b.parent;
      while (p != null) {
        ref(p, `bones.${b.id}.parent`);
        if (seen.has(p)) throw Error(`bones.${b.id}: parent cycle`);
        seen.add(p);
        p = bones.get(p).parent;
      }
      const c = b.components || {};
      if (c.ik) {
        const k = c.ik;
        ref(k.target, `ik.${b.id}.target`);
        if (seen.has(k.target))
          throw Error(`ik.${b.id}: target must be outside driven chain`);
        if (!Array.isArray(k.links) || !k.links.length)
          throw Error(`ik.${b.id}.links: empty`);
        let child = b;
        for (const l of [...k.links].reverse()) {
          const link = ref(l.bone, `ik.${b.id}.links`);
          if (child.parent !== link.id)
            throw Error(
              `ik.${b.id}: links must be contiguous base to tip ancestors`,
            );
          child = link;
          if (l.min || l.max) {
            vector(l.min, "ik.min");
            vector(l.max, "ik.max");
            if (l.min.some((v, i) => v > l.max[i]))
              throw Error("ik: reversed limits");
          }
        }
        let targetAncestor = bones.get(k.target);
        while (targetAncestor) {
          if (targetAncestor.id === child.id)
            throw Error(`ik.${b.id}: target cannot descend from a driven link`);
          targetAncestor = bones.get(targetAncestor.parent);
        }
        finite(k.iterations ?? 32, "ik.iterations", 1, 256);
        if (!Number.isInteger(k.iterations ?? 32))
          throw Error("ik.iterations: integer required");
        finite(k.tolerance ?? 0.01, "ik.tolerance", 0.000001, 16);
        finite(k.max_step ?? 45, "ik.max_step", 0, 180);
      }
      if (c.physics) {
        const p = c.physics;
        if (!["sphere", "box", "capsule"].includes(p.shape ?? "capsule"))
          throw Error("physics.shape");
        if (
          !["kinematic", "dynamic", "rotation"].includes(p.mode ?? "rotation")
        )
          throw Error("physics.mode");
        vector(p.size ?? [1, 4, 1], "physics.size");
        if ((p.size ?? [1, 4, 1]).some((v) => v <= 0))
          throw Error("physics.size: positive dimensions required");
        vector(p.position ?? [0, 0, 0], "physics.position");
        vector(p.rotation ?? [0, 0, 0], "physics.rotation");
        vector(p.gravity ?? [0, -9.8, 0], "physics.gravity");
        finite(p.mass ?? 1, "physics.mass", 0, 1e6);
        finite(p.linear_damping ?? 0.2, "physics.linear_damping", 0, 1);
        finite(p.angular_damping ?? 0.2, "physics.angular_damping", 0, 1);
        finite(p.stiffness ?? 80, "physics.stiffness", 0, 10000);
        finite(p.friction ?? 0.5, "physics.friction", 0, 10);
        finite(p.restitution ?? 0, "physics.restitution", 0, 1);
        finite(p.collision_group ?? 0, "physics.collision_group", 0, 63);
        finite(
          p.non_collision_mask ?? 0,
          "physics.non_collision_mask",
          -2147483648,
          2147483647,
        );
        if (
          !Number.isInteger(p.collision_group ?? 0) ||
          !Number.isInteger(p.non_collision_mask ?? 0)
        )
          throw Error("physics: integer collision filter required");
        if (p.parent_body) {
          const parent = ref(p.parent_body, "physics.parent_body");
          if (!parent.components?.physics)
            throw Error("physics.parent_body: missing rigid body");
          if (parent === b) throw Error("physics.parent_body: self joint");
        }
        if (p.joint) {
          for (const key of ["rotation_min", "rotation_max", "rotation_spring"])
            vector(p.joint[key] ?? [0, 0, 0], `physics.joint.${key}`);
          if (
            (p.joint.rotation_min ?? [0, 0, 0]).some(
              (v, i) => v > (p.joint.rotation_max ?? [0, 0, 0])[i],
            )
          )
            throw Error("physics.joint: reversed limits");
        }
      }
    }
    const diamondIds = new Set(), closedChains = new Set();
    for (const diamond of data.diamonds || []) {
      if (!diamond.id || diamondIds.has(diamond.id)) throw Error("diamonds: duplicate/empty id");
      diamondIds.add(diamond.id);
      if (diamond.first === diamond.second) throw Error("diamond: two different branches required");
      for (const id of [diamond.first, diamond.second]) {
        if (!ref(id, "diamond.branch").components?.ik) throw Error("diamond.branch: missing IK");
        if (closedChains.has(id)) throw Error("diamond.branch: branch already belongs to a diamond");
        closedChains.add(id);
      }
      finite(diamond.iterations ?? 64, "diamond.iterations", 1, 256);
      if (!Number.isInteger(diamond.iterations ?? 64)) throw Error("diamond.iterations: integer required");
      finite(diamond.tolerance ?? 0.01, "diamond.tolerance", 0.000001, 16);
    }
    const bindingIndices = new Set();
    for (const b of data.bindings) {
      if (
        !Number.isInteger(b.element) ||
        b.element < 0 ||
        bindingIndices.has(b.element)
      )
        throw Error("bindings: duplicate/invalid element");
      bindingIndices.add(b.element);
      if (b.bone != null) ref(b.bone, "bindings.bone");
    }
    for (const e of data.emitters) {
      if (!e.id || ids.has(e.id)) throw Error("emitters: duplicate/empty id");
      ids.add(e.id);
      if (e.bone != null) ref(e.bone, `emitters.${e.id}.bone`);
      vector(e.position, "emitter.position");
      vector(e.rotation, "emitter.rotation");
      finite(e.rate ?? 20, "emitter.rate", 0, 10000);
      finite(e.max_particles ?? 256, "emitter.max_particles", 1, 4096);
      if (!Number.isInteger(e.max_particles ?? 256))
        throw Error("emitter.max_particles: integer");
      if (!["local", "world"].includes(e.space ?? "world"))
        throw Error("emitter.space");
      const p = e.particle || {};
      finite(p.lifetime ?? 1, "particle.lifetime", 0.01, 60);
      finite(p.speed ?? 8, "particle.speed", 0, 10000);
      finite(p.spread ?? 15, "particle.spread", 0, 180);
      finite(p.size ?? 1, "particle.size", 0.01, 256);
      vector(p.gravity ?? [0, 0, 0], "particle.gravity");
      if (!/^#[0-9a-f]{6}$/i.test(p.color ?? "#ff8844"))
        throw Error("particle.color: hex RGB");
    }
    if (data.lights !== undefined && !Array.isArray(data.lights)) throw Error("lights: array required");
    for (const light of data.lights || []) {
      if (!light.id || ids.has(light.id)) throw Error("lights: duplicate/empty id");
      ids.add(light.id);
      if (light.bone != null) ref(light.bone, "light.bone");
      vector(light.position, "light.position");
      vector(light.rotation, "light.rotation");
      if (!["point", "area", "volumetric"].includes(light.type ?? "point")) throw Error("light.type");
      if (!/^#[0-9a-f]{6}$/i.test(light.color ?? "#ffffff")) throw Error("light.color: hex RGB");
      finite(light.intensity ?? 4, "light.intensity", 0, 1e6);
      finite(light.range ?? 256, "light.range", .001, 1e6);
      finite(light.width ?? 16, "light.width", .001, 1e6);
      finite(light.height ?? 16, "light.height", .001, 1e6);
      finite(light.density ?? .08, "light.density", 0, 100);
      finite(light.anisotropy ?? 0, "light.anisotropy", -.9, .9);
      if (light.temperature !== undefined) finite(light.temperature, "light.temperature", 1000, 40000);
    }
    return data;
  }
  const DEFAULT_PHYSICS = {
      mode: "rotation",
      shape: "capsule",
      size: [1, 4, 1],
      position: [0, 4, 0],
      rotation: [0, 0, 0],
      gravity: [0, -156.8, 0],
      mass: 1,
      linear_damping: 0.2,
      angular_damping: 0.2,
      stiffness: 80,
      friction: 0.5,
      restitution: 0,
      collision_group: 0,
      non_collision_mask: 0,
    };
  function applyComponentBatch(data, boneIds, mode, change) {
    if (mode !== "physics") throw Error(`batch: unsupported component mode ${mode}`);
    const result = clone(data),
      ids = new Set(boneIds || []),
      fields = change?.fields || {},
      values = change?.values || {},
      bones = new Map(result.bones.map((bone) => [bone.id, bone]));
    if (!ids.size) throw Error("至少选择一个骨骼");
    for (const id of ids) {
      const bone = bones.get(id);
      if (!bone) throw Error(`batch: missing bone ${id}`);
      bone.components ||= {};
      if (fields.parent_group) bone.parent = values.parent_group || null;
      if (fields.pivot) {
        vector(values.pivot, "bone.pivot");
        bone.pivot = clone(values.pivot);
      }
      const componentFields = Object.keys(fields).filter(
        (key) => !["parent_group", "pivot"].includes(key),
      );
      if (mode === "physics") {
        if (fields.enabled && values.enabled === false) {
          delete bone.components.physics;
          continue;
        }
        if (
          fields.enabled ||
          componentFields.some((key) => key !== "enabled" && fields[key])
        )
          bone.components.physics = {
            ...clone(DEFAULT_PHYSICS),
            ...clone(bone.components.physics || {}),
          };
        const physics = bone.components.physics;
        if (!physics) continue;
        for (const key of Object.keys(DEFAULT_PHYSICS))
          if (fields[key]) physics[key] = clone(values[key]);
        if (fields.parent_body) {
          if (values.parent_body) physics.parent_body = values.parent_body;
          else delete physics.parent_body;
        }
        if (fields.joint_min || fields.joint_max) {
          physics.joint = {
            ...(physics.joint || {}),
            ...(fields.joint_min
              ? { rotation_min: clone(values.joint_min) }
              : {}),
            ...(fields.joint_max
              ? { rotation_max: clone(values.joint_max) }
              : {}),
          };
        }
      }
    }
    validate(result);
    return result;
  }
  function writeLivePack(fileSystem, pathModule, config, model) {
    const match =
      /^([a-z0-9_.-]+):(models\/[a-z0-9_./-]+\.(?:bbmodel|json))$/.exec(
        config.resource || "",
      );
    if (
      !match ||
      match[2].split("/").some((part) => part === "." || part === ".." || !part)
    )
      throw Error(
        "模型资源 ID 必须形如 namespace:models/path/model.bbmodel（小写）",
      );
    if (!config.directory || !pathModule.isAbsolute(config.directory))
      throw Error("请选择预览资源包的绝对路径");
    const root = pathModule.resolve(config.directory),
      resolve = (relative) => {
        const result = pathModule.resolve(root, relative);
        if (!result.startsWith(root + pathModule.sep))
          throw Error("同步路径超出资源包");
        // Never follow existing symlinks out of the selected pack.
        let cursor = result;
        while (cursor !== root) {
          if (
            fileSystem.existsSync(cursor) &&
            fileSystem.lstatSync(cursor).isSymbolicLink()
          )
            throw Error("同步目标含符号链接，请选择普通目录");
          cursor = pathModule.dirname(cursor);
        }
        return result;
      };
    fileSystem.mkdirSync(root, { recursive: true });
    const atomicWrite = (relative, content) => {
      const destination = resolve(relative);
      fileSystem.mkdirSync(pathModule.dirname(destination), {
        recursive: true,
      });
      const temporary = destination + ".lattice-tmp";
      // The temporary path itself must pass the same symlink checks.
      resolve(relative + ".lattice-tmp");
      try {
        fileSystem.writeFileSync(temporary, content);
        fileSystem.renameSync(temporary, destination);
      } finally {
        if (fileSystem.existsSync(temporary)) fileSystem.unlinkSync(temporary);
      }
    };
    const metadata = resolve("pack.mcmeta");
    if (!fileSystem.existsSync(metadata))
      atomicWrite(
        "pack.mcmeta",
        JSON.stringify(
          {
            pack: {
              pack_format: 34,
              description: "Lattice Blockbench live preview",
            },
          },
          null,
          2,
        ),
      );
    const proxyPath = "assets/lattice_live/models/model_proxy.json",
      proxyFile = resolve(proxyPath),
      proxy = fileSystem.existsSync(proxyFile)
        ? JSON.parse(fileSystem.readFileSync(proxyFile, "utf8"))
        : {};
    const [_, namespace, resourcePath] = match;
    if (proxy[namespace] && !Array.isArray(proxy[namespace]))
      throw Error("预览包 model_proxy.json 格式不正确");
    proxy[namespace] ||= [];
    if (!proxy[namespace].includes(resourcePath))
      proxy[namespace].push(resourcePath);
    atomicWrite(
      `assets/${namespace}/${resourcePath}`,
      typeof model === "string" ? model : JSON.stringify(model, null, 2),
    );
    atomicWrite(proxyPath, JSON.stringify(proxy, null, 2));
    atomicWrite(
      ".lattice-sync.json",
      JSON.stringify({
        version: 1,
        resource: config.resource,
        generation: `${Date.now()}-${Math.random()}`,
      }),
    );
    return pathModule.join(root, "assets", namespace, resourcePath);
  }
  /* CCD positions are immutable input, radians; segment lengths are preserved. */
  function solveCCD(
    input,
    target,
    iterations = 32,
    tolerance = 0.01,
    maxStep = Math.PI / 4,
  ) {
    const points = input.map((p) => p.slice());
    for (
      let n = 0;
      n < iterations && distance(points.at(-1), target) > tolerance;
      n++
    )
      for (let i = points.length - 2; i >= 0; i--) {
        const a = norm(sub(points.at(-1), points[i])),
          b = norm(sub(target, points[i]));
        if (length(a) < 1e-10 || length(b) < 1e-10) continue;
        let axis = norm(cross(a, b)),
          angle = Math.acos(Math.max(-1, Math.min(1, dot(a, b))));
        if (length(axis) < 1e-10) {
          if (angle < 1e-8) continue;
          axis = norm(cross(a, Math.abs(a[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0]));
        }
        angle = Math.min(maxStep, angle);
        for (let j = i + 1; j < points.length; j++)
          points[j] = add(
            points[i],
            rotate(sub(points[j], points[i]), axis, angle),
          );
      }
    return points;
  }
  function springStep(state, target, p, dt) {
    const stiffness = (p.stiffness ?? 80) / Math.max(0.001, p.mass ?? 1);
    const denominator =
      1 + (p.linear_damping ?? 0.2) * 30 * dt + stiffness * dt * dt;
    for (let i = 0; i < 3; i++) {
      state.velocity[i] =
        (state.velocity[i] +
          dt *
            (stiffness * (target[i] - state.position[i]) +
              (p.gravity ?? [0, -9.8, 0])[i])) /
        denominator;
      state.position[i] += state.velocity[i] * dt;
    }
  }
  const particleState = () => ({ particles: [], remainder: 0 });
  function stepParticles(
    state,
    emitter,
    dt,
    random = Math.random,
    spawn = null,
  ) {
    dt = Math.max(0, Math.min(dt, 0.1));
    const spec = emitter.particle || {},
      gravity = spec.gravity ?? [0, 0, 0];
    state.particles = state.particles.filter((p) => {
      p.age += dt;
      if (p.age >= p.lifetime) return false;
      for (let i = 0; i < 3; i++) {
        p.velocity[i] += p.gravity[i] * dt;
        p.position[i] += p.velocity[i] * dt;
      }
      return true;
    });
    if (emitter.enabled === false) return state;
    state.remainder += (emitter.rate ?? 20) * dt;
    const count = Math.floor(state.remainder + 1e-9);
    state.remainder -= count;
    const available = Math.min(
      count,
      (emitter.max_particles ?? 256) - state.particles.length,
    );
    for (let n = 0; n < available; n++) {
      const theta = random() * Math.PI * 2,
        c =
          1 - random() * (1 - Math.cos(((spec.spread ?? 15) * Math.PI) / 180)),
        s = Math.sqrt(Math.max(0, 1 - c * c));
      let p = {
        position: [0, 0, 0],
        velocity: mul(
          [s * Math.cos(theta), c, s * Math.sin(theta)],
          spec.speed ?? 8,
        ),
        gravity: gravity.slice(),
        age: 0,
        lifetime: spec.lifetime ?? 1,
      };
      if (spawn) p = spawn(p);
      state.particles.push(p);
    }
    return state;
  }
  function attachExtension(model, data, kind) {
    const destination =
      kind === "bedrock" ? model["minecraft:geometry"][0] : model;
    destination.lattice = clone(data);
    if (kind === "bbmodel" && data.ik) {
      model.unhandled_root_fields = { ...model.unhandled_root_fields, lattice: clone(data) };
    }
    return model;
  }
  function readExtension(model, kind) {
    const destination = kind === "bedrock" ? model["minecraft:geometry"]?.[0] : model;
    return destination?.lattice ?? model.unhandled_root_fields?.lattice;
  }
  // Unit profile along local +Y: a flat, rounded root at -1 and a pointed tail at +1.
  // Keep the endpoints unchanged so viewport picking and all drag transforms retain their frame.
  function boneHandleProfile() {
    return [[0, -1], [0.55, -1], [0.85, -0.9], [1, -0.65],
      [0.9, -0.4], [0.65, 0], [0.35, 0.45], [0, 1]];
  }
  const api = {
    validate,
    applyComponentBatch,
    writeLivePack,
    solveCCD,
    springStep,
    particleState,
    stepParticles,
    distance,
    attachExtension,
    boneHandleProfile,
    lightTint,
    createIkAsset, appendIkChain, removeIkChain, appendIkChainLink, removeIkChainLink,
    appendIkTarget, removeIkTarget, ikContextMenu, ikAddMenuItems, IK_MAX_HINGES,
    collectIkChain, roleBindings, validateIk, captureIk, hydrateIk,
    ikFrameAxisIndex, ikJointDofStates, ikTranslationDofStates, ikJointPreset, ikRotationDofCount,
    ikTranslationDofCount, ikJointVariableCount, ikTranslationVariables, ikJointVariables,
    ikPreviewRejectReason, ikPreviewChain, ikSetJointPreset, ikSetAxisState, ikSetAxisLimit,
    ikSetTranslationState, ikSetTranslationLimit, ikSetJointAxis, ikResizeVariableScales,
    ikDefaultReferenceDirection, ikFixReferenceDirection, ikChainConfigIssue, ikChainWarningTitle,
    ikRoleNode, ikReferenceWorldDirection, ikFrameWorldDirection,
    ikGizmoWorldPerPixel, ikGizmoWorldLength, ikRotationGizmoSpecs, ikTranslationGizmoSpecs,
    ikTranslationGizmoSegments,
    quaternionFromDegrees, degreesFromQuaternion, readExtension,
    ikComposeTargetPose, ikComputedTargetPoseWorld, ikConstantPoseEditable,
    ikConstantPoseFromGoal, ikSetTargetConstantChannel,
    IK_PIXELS_PER_BLOCK, projectHingeAngle, hingeLocalRotation, extractHingeAngle, createDlsRuntime,
    projectSphericalAngles, sphericalLocalRotation, extractSphericalAngles,
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (typeof Plugin === "undefined") return;
  let actions = [],
    properties = [],
    listeners = [],
    preview = null;
  let originalJavaLocators;
  // render_frame ends the host's draw cycle; all viewports in that cycle share one solve.
  let previewFrame = 0;
  const groupList = () => Group.all;
  const locatorList = () => Locator.all;
  const sourceGroup = (node) =>
    node?.parent instanceof Group ? node.parent : null;
  const boneOptions = (allowNone = false, accept = () => true) =>
    Object.fromEntries([
      ...(allowNone ? [["", "无"]] : []),
      ...groupList().filter(accept).map((g) => [g.uuid, g.name]),
    ]);
  function capture(includeIk = true) {
    if (includeIk && Project.lattice_ik_hydration_error) throw Error(Project.lattice_ik_hydration_error);
    const groups = groupList().filter((g) => g.export !== false),
      ids = new Set(groups.map((g) => g.uuid));
    const bones = groups.map((g) => ({
      ...clone(g.lattice_bone || {}),
      id: g.uuid,
      name: g.name,
      parent: ids.has(g.parent?.uuid) ? g.parent.uuid : null,
      pivot: g.origin.slice(),
      rotation: g.rotation.slice(),
      components: clone(g.lattice_components || {}),
    }));
    const emitters = locatorList()
      .filter((l) => l.lattice_emitter?.particle && l.export !== false)
      .map((l) => {
        const parent = sourceGroup(l);
        return {
          ...clone(l.lattice_emitter),
          id: l.uuid,
          name: l.name,
          bone: parent?.uuid ?? null,
          position: sub(l.position, parent?.origin ?? [0, 0, 0]),
          rotation: l.rotation.slice(),
        };
      });
    const lights = locatorList().filter((node) => node.lattice_light?.type && node.export !== false).map((node) => ({
      ...clone(node.lattice_light), id: node.uuid, name: node.name,
      bone: sourceGroup(node)?.uuid ?? null,
      position: sub(node.position, sourceGroup(node)?.origin ?? [0, 0, 0]),
      rotation: node.rotation.slice(),
    }));
    const data = {
      ...clone(Project.lattice_metadata || {}),
      version: Project.lattice_metadata?.version ?? 1,
      bones,
      emitters,
      lights,
      bindings: [],
    };
    if (!includeIk) delete data.ik;
    if (includeIk && Project.lattice_metadata?.ik) {
      data.ik = captureIk(Project.lattice_metadata.ik.asset, groupList());
      // Do not collapse a missing/non-exported parent into a root for new IK.
      for (const b of data.bones) b.parent = groupList().find(g => g.uuid === b.id).parent?.uuid ?? null;
    }
    return data;
  }
  function active(data) {
    return (
      data.emitters.length ||
      data.lights.length ||
      data.bones.some((b) => Object.keys(b.components).length) ||
      Object.keys(Project.lattice_metadata || {}).length
    );
  }
  function report(error) {
    console.error("[Lattice Model Components]", error);
    Blockbench.showMessageBox({
      title: "Lattice 模型组件",
      message: String(error.message || error),
    });
  }
  function guarded(fn) {
    return function (...args) {
      try {
        return fn.apply(this, args);
      } catch (error) {
        stopPreview();
        report(error);
      }
    };
  }
  function saveNode(node, property, value, label) {
    stopPreview();
    const data = capture();
    if (property === "lattice_components")
      data.bones.find((b) => b.id === node.uuid).components = clone(value);
    else
      Object.assign(
        (property === "lattice_light" ? data.lights : data.emitters).find((e) => e.id === node.uuid),
        value,
      );
    validate(data);
    Undo.initEdit(
      node instanceof Group ? { groups: [node] } : { elements: [node] },
    );
    node[property] = clone(value);
    Undo.finishEdit(label);
    Project.saved = false;
  }
  function hydrate(data, kind) {
    stopPreview();
    delete Project.lattice_ik_hydration_error;
    data = clone(data);
    Project.lattice_metadata = clone(data);
    try {
      if (data.ik && Array.isArray(data.bones)) {
        const roles = new Map(Object.entries(data.ik.role_bindings || {}).map(([role, uuid]) => [uuid, role]));
        data.bones.forEach(b => { delete b.ik_role; if (roles.has(b.id)) b.ik_role = roles.get(b.id); });
      }
      validate(data);
      if (data.ik) {
        // Native bbmodel groups already exist at parsed; no UUID/name fallback.
        for (const b of data.bones)
          if (!groupList().some(g => g.uuid === b.id)) throw Error(`ik.bones.${b.id}: missing native Group UUID; explicit rebinding required`);
        hydrateIk(data.ik, groupList());
      }
    } catch (error) {
      if (data.ik) Project.lattice_ik_hydration_error = error.message;
      report(error);
      return;
    }
    Project.lattice_metadata = clone(data);
    const mapping = new Map(),
      available = groupList().slice();
    for (const b of data.bones) {
      let g = available.find((g) => g.uuid === b.id) ||
        (!data.ik && available.find((g) => g.name === b.name));
      if (!g)
        g = new Group(
          {
            name: b.name,
            origin: b.pivot,
            rotation: kind === "java" ? [0, 0, 0] : b.rotation || [0, 0, 0],
          },
          b.id,
        ).init();
      mapping.set(b.id, g);
    }
    const remap = (id) => mapping.get(id)?.uuid ?? id;
    for (const diamond of Project.lattice_metadata.diamonds || []) {
      diamond.first = remap(diamond.first);
      diamond.second = remap(diamond.second);
    }
    for (const b of data.bones) {
      const g = mapping.get(b.id);
      g.lattice_bone = clone(b);
      if (data.ik) {
        delete g.lattice_bone.ik_role;
        const role = Object.keys(data.ik.role_bindings).find(role => data.ik.role_bindings[role] === g.uuid);
        if (role !== undefined) g.lattice_bone.ik_role = role;
      }
      g.lattice_components = clone(b.components || {});
      const c = g.lattice_components;
      if (c.ik) {
        c.ik.target = remap(c.ik.target);
        c.ik.links.forEach((l) => (l.bone = remap(l.bone)));
      }
      if (c.physics?.parent_body)
        c.physics.parent_body = remap(c.physics.parent_body);
      if (kind === "java")
        g.addTo(b.parent == null ? "root" : mapping.get(b.parent));
    }
    if (kind === "java") {
      const cubes = Cube.all.slice();
      for (const binding of data.bindings) {
        if (binding.element >= cubes.length)
          throw Error("bindings: imported element index out of range");
        cubes[binding.element].addTo(
          binding.bone == null ? "root" : mapping.get(binding.bone),
        );
      }
    }
    for (const e of data.emitters) {
      const parent = mapping.get(e.bone),
        position = add(e.position, parent?.origin ?? [0, 0, 0]);
      let l =
        locatorList().find((l) => l.uuid === e.id) ||
        locatorList().find(
          (l) => l.name === e.name && sourceGroup(l) === parent,
        );
      if (!l)
        l = new Locator({ name: e.name, position, rotation: e.rotation }, e.id)
          .addTo(parent || "root")
          .init();
      l.lattice_emitter = clone(e);
    }
    for (const light of data.lights || []) {
      const parent = mapping.get(light.bone);
      let node = locatorList().find((entry) => entry.uuid === light.id);
      if (!node) node = new Locator({name: light.name || "light", position: add(light.position, parent?.origin ?? [0, 0, 0]),
        rotation: light.rotation}, light.id).addTo(parent || "root").init();
      node.lattice_light = clone(light);
    }
    Canvas.updateAll();
  }
  function exportModel(kind, event) {
    if (preview?.libIk) preview.restore(); else stopPreview();
    let data = capture();
    if (!active(data)) return;
    if (data.version !== 1) {
      if (kind === "bedrock")
        event.model["minecraft:geometry"][0].lattice = clone(
          Project.lattice_metadata,
        );
      else event.model.lattice = clone(Project.lattice_metadata);
      return;
    }
    if (event.options?.collection_only || event.options?.collection)
      throw Error("Lattice 组件请导出完整模型，集合导出会截断骨骼引用。");
    if (kind === "java") {
      const cubes = [];
      const walk = (nodes) =>
        nodes.forEach((node) => {
          if (node instanceof Group) walk(node.children);
          else if (
            node instanceof Cube &&
            node.export !== false &&
            Object.values(node.faces).some((f) => f.texture !== null)
          )
            cubes.push(node);
        });
      walk(Outliner.root);
      if (cubes.length !== (event.model.elements || []).length)
        throw Error(
          "Java codec element order changed; cannot safely bind bones",
        );
      data.bindings = cubes.map((cube, i) => ({
        element: i,
        bone: sourceGroup(cube)?.uuid ?? null,
      }));
    }
    validate(data);
    if (kind === "bedrock") {
      const geometry = event.model["minecraft:geometry"][0];
      // All control bones remain in the extension; native geometry stays untouched.
      attachExtension(event.model, data, "bedrock");
    } else attachExtension(event.model, data, kind);
  }
  function editIk() {
    enterConfigMode("ik");
  }
  function editPhysics() {
    enterConfigMode("physics");
  }
  let configPanel,
    configMode = "ik",
    editor = null,
    picking = null,
    drag = null;
  const modes = [],
    configDisposers = [],
    syncConfigs = new WeakMap();
  let panelState = { values: {}, fields: {}, bones: [] },
    selectionKey = "";
  const inConfigMode = () =>
    !!Project && /^kasuga_(ik|physics)_mode$/.test(Modes.id);
  const selectedBones = () =>
    (Group.multi_selected || []).filter((g) => !g.locked && g.export !== false);
  const configFields = {
    physics: [
      ["parent_group", "父级骨骼（组层级）", "bone", ""],
      ["pivot", "骨骼枢轴 / px", "vector", [0, 0, 0]],
      ["enabled", "启用刚体", "boolean", false],
      ["parent_body", "父级刚体骨骼", "bone", ""],
      [
        "mode",
        "运动方式",
        "select",
        "rotation",
        {
          kinematic: "跟随骨骼",
          rotation: "动态旋转",
          dynamic: "动态位置和旋转",
        },
      ],
      [
        "shape",
        "碰撞体",
        "select",
        "capsule",
        { capsule: "胶囊", box: "盒体", sphere: "球体" },
      ],
      ["position", "局部位置 / px", "vector", [0, 4, 0]],
      ["rotation", "局部旋转 / °", "vector", [0, 0, 0]],
      [
        "size",
        "尺寸 / px（盒半长、球半径、胶囊半径及柱高）",
        "vector",
        [1, 4, 1],
      ],
      ["mass", "质量", "number", 1],
      ["linear_damping", "线性阻尼", "number", 0.2],
      ["angular_damping", "角阻尼", "number", 0.2],
      ["friction", "摩擦", "number", 0.5],
      ["restitution", "恢复系数", "number", 0],
      ["joint_min", "关节最小角 / °", "vector", [-45, -45, -45]],
      ["joint_max", "关节最大角 / °", "vector", [45, 45, 45]],
      ["collision_group", "碰撞组 0–63", "number", 0],
      ["non_collision_mask", "排除组掩码", "number", 0],
      ["stiffness", "BB 预览弹性", "number", 80],
      ["gravity", "BB 预览重力", "vector", [0, -156.8, 0]],
    ],
  };
  let handleMode = "translate";
  let focusBones = false;
  const advancedOpen = { ik: false, physics: false };
  function element(tag, attrs = {}, content) {
    const node = document.createElement(tag);
    Object.assign(node, attrs);
    if (content != null) node.textContent = content;
    return node;
  }
  function button(label, fn, parent, id) {
    const node = element(
      "button",
      { type: "button", onclick: () => panelGuard(fn) },
      label,
    );
    if (id) node.dataset.action = id;
    parent.append(node);
    return node;
  }
  function panelGuard(fn) {
    try {
      fn();
    } catch (error) {
      if (configPanel)
        configPanel.node.querySelector(".kasuga-status").textContent =
          error.message;
      else report(error);
    }
  }
  function currentField(bone, key, fallback) {
    const c = bone.lattice_components?.[configMode];
    if (key === "parent_group")
      return bone.parent instanceof Group ? bone.parent.uuid : "";
    if (key === "pivot") return bone.origin.slice();
    if (key === "enabled") return !!c;
    if (key === "joint_min") return c?.joint?.rotation_min ?? fallback;
    if (key === "joint_max") return c?.joint?.rotation_max ?? fallback;
    return c?.[key] ?? fallback;
  }
  let committingLibIk = false;
  function commitLibIk(ik, undoOpen = false, options = {}) {
    const candidates = groupList().map(g => ({ ...g, lattice_bone: clone(g.lattice_bone || {}) }));
    if (ik) hydrateIk(ik, candidates);
    else candidates.forEach(g => { delete g.lattice_bone.ik_role; });
    const captured = ik ? captureIk(ik.asset, candidates) : undefined, data = capture(false);
    if (captured) data.ik = captured; else delete data.ik;
    data.bones = data.bones.map(b => {
      const g = candidates.find(g => g.uuid === b.id);
      return { ...b, parent: g.parent?.uuid ?? null, ik_role: g.lattice_bone.ik_role };
    });
    validate(data);
    if (preview?.libIk && captured) preview.restore(); else stopPreview();
    if (!undoOpen) Undo.initEdit({ groups: groupList().slice(), lattice_metadata: true });
    for (const g of groupList()) g.lattice_bone = clone(candidates.find(c => c.uuid === g.uuid).lattice_bone);
    Project.lattice_metadata = { ...Project.lattice_metadata, ik: captured };
    if (!captured) delete Project.lattice_metadata.ik;
    delete Project.lattice_ik_hydration_error;
    committingLibIk = options.refresh === false;
    try { if (options.finishUndo !== false) Undo.finishEdit("编辑 lib IK 资产"); }
    finally { committingLibIk = false; }
    Project.saved = false;
    if (options.refresh !== false) refreshConfig(true);
  }
  const ikTreeState = new WeakMap();
  function createLibIk(existing = Project.lattice_metadata?.ik) {
    const project = Project, selected = selectedBones()[0];
    const dialog = new Dialog("kasuga_lib_ik_create", {
      title: "新建 lib IK · HINGE 链 + 独立 tip",
      form: {
        id: { label: "链 id", type: "text", value: uniqueIkName("arm", new Set(existing?.asset.chains.map(c => c.id))) },
        base: { label: "第一个关节 Group（base）", type: "select", options: boneOptions(), value: groupList()[0]?.uuid },
        tip: { label: "独立末端 Group（tip，最后一节的子组）", type: "select", options: boneOptions(), value: selected?.uuid },
        goal: { label: "任意层级空目标 Group（留空创建）", type: "select", options: boneOptions(true, (g) => !g.children?.length), value: "" },
      },
      onConfirm: guarded(values => {
        if (Project !== project) throw Error("项目已切换，请重新打开创建窗口");
        const data = capture(false), links = collectIkChain(data.bones, values.base, values.tip, `ik.asset.chains.${values.id}`);
        if (!links.length || links.length > IK_MAX_HINGES)
          throw Error(`ik.asset.chains.${values.id}.links: 需要 1–${IK_MAX_HINGES} 个关节；当前 ${links.length} 个`);
        identifier(values.id, "ik.asset.chains.id");
        let goal = groupList().find(g => g.uuid === values.goal);
        if (values.goal && !goal) throw Error("ik.target.source_role: missing goal UUID");
        if (goal && goal.children?.length) throw Error("ik.target.source_role: 目标必须是空 Group");
        const tip = groupList().find(g => g.uuid === values.tip);
        const participating = [...links.map(b => groupList().find(g => g.uuid === b.id)), tip];
        if (goal && participating.includes(goal)) throw Error("ik.target.source_role: 目标不能是链内骨骼");
        // Validate the prospective skeleton before opening an Undo edit or creating a goal.
        const goalId = goal?.uuid || guid(), goalName = goal?.name || uniqueIkName(values.id + "_goal", new Set(groupList().map(g => g.name)));
        const describe = g => ({ id: g.uuid, name: g.name, ik_role: g.lattice_bone?.ik_role });
        const next = appendIkChain(existing, participating.map(describe),
          goal ? describe(goal) : { id: goalId, name: goalName }, values.id);
        const roleById = new Map(Object.entries(next.role_bindings).map(([r, uuid]) => [uuid, r]));
        const candidate = clone(data);
        candidate.bones.forEach(b => { b.parent = groupList().find(g => g.uuid === b.id).parent?.uuid ?? null; });
        if (!goal) candidate.bones.push({ id: goalId, name: goalName, parent: null, pivot: tip.origin.slice(), components: {} });
        candidate.bones.forEach(b => { delete b.ik_role; if (roleById.has(b.id)) b.ik_role = roleById.get(b.id); });
        candidate.ik = next;
        validate(candidate);
        stopPreview();
        const undoGroups = groupList().slice();
        Undo.initEdit({ groups: undoGroups, outliner: true, lattice_metadata: true });
        if (!goal) { goal = new Group({ name: goalName, origin: tip.origin.slice() }, goalId).init(); undoGroups.push(goal); }
        groupList().forEach(g => {
          g.lattice_bone = { ...g.lattice_bone }; delete g.lattice_bone.ik_role;
          if (roleById.has(g.uuid)) g.lattice_bone.ik_role = roleById.get(g.uuid);
        });
        Project.lattice_metadata = { ...Project.lattice_metadata, ik: clone(candidate.ik) };
        ikTreeState.set(Project, { selected: values.id, open: new Set([values.id]), rows: new Set() });
        delete Project.lattice_ik_hydration_error;
        Undo.finishEdit("创建 lib IK HINGE 链与目标");
        Project.saved = false; dialog.hide(); refreshConfig(true); Canvas.updateAll();
      }),
    });
    dialog.show();
  }
  let ikInputSerial = 0;
  const coordinateToolbars = new Set(),
    pendingCoordinateRows = new Map();
  let coordinateSerial = 0;
  function coordinateTransaction(commit, options = {}) {
    const project = Project;
    let open = false;
    return {
      before() {
        if (open) return;
        if (Project !== project) throw Error("项目已切换，请重新编辑");
        if (options.preservePreview && preview?.libIk) preview.restore(); else stopPreview();
        Undo.initEdit({
          groups: groupList().slice(),
          outliner: true,
          lattice_metadata: true,
        });
        open = true;
      },
      after() {
        if (!open) return;
        try {
          if (Project !== project) throw Error("项目已切换，请重新编辑");
          commit();
        } catch (error) {
          Undo.cancelEdit();
          if (options.onError) options.onError(error);
          else { refreshConfig(true); report(error); }
        } finally {
          open = false;
        }
      },
      cancel() {
        if (open) {
          Undo.cancelEdit();
          open = false;
        }
      },
      get open() { return open; },
    };
  }
  function mountCoordinateToolbar(parent, label, get, change, options = {}) {
    const id = "kasuga_coordinate_" + ++coordinateSerial;
    const panel = configPanel || options.panel;
    if (!panel) throw Error("Lattice coordinate toolbar requires a Panel");
    const transaction = options.transaction || {
      before() {},
      after() {},
      cancel() {},
    };
    const disabledAxes = [0, 1, 2].map((i) => !!options.disabledAxes?.[i]);
    const markDisabled = (slider, axis) => {
      const disabled = disabledAxes[axis],
        node = slider.node;
      slider.disabled = disabled;
      if (!node) return;
      const className = "kasuga-ik-coordinate-disabled";
      if (node.classList) node.classList[disabled ? "add" : "remove"](className);
      else if (typeof node.className === "string") {
        const names = new Set(node.className.split(/\s+/).filter(Boolean));
        if (disabled) names.add(className);
        else names.delete(className);
        node.className = [...names].join(" ");
      }
      if (disabled) node.setAttribute?.("aria-disabled", "true");
      else node.removeAttribute?.("aria-disabled");
      if (node.dataset) node.dataset.disabled = disabled ? "true" : "false";
      node.querySelectorAll?.("input").forEach?.((input) => {
        input.disabled = disabled;
      });
    };
    const sliders = ["x", "y", "z"].map(
      (color, axis) =>
        new NumSlider(id + "_" + color, {
          name: label + " · " + color.toUpperCase(),
          color,
          get: () => get()[axis],
          getInterval: (event) =>
            (options.step || 1) *
            (event?.shiftKey ? 0.25 : event?.ctrlOrCmd ? 0.1 : 1),
          change: (modify) => {
            if (disabledAxes[axis]) return;
            const values = get().slice();
            values[axis] = modify(values[axis]);
            change(values);
            sliders.forEach((slider) => slider.update());
          },
          onBefore: () => transaction.before(),
          onAfter: () => transaction.after(),
        }),
    );
    sliders.forEach((slider, axis) => {
      slider.slider_vector = sliders;
      markDisabled(slider, axis);
      const inner = slider.node.querySelector(".nslide"),
        lock = inner.requestPointerLock?.bind(inner);
      if (lock)
        inner.requestPointerLock = (...args) => {
          // Pointer lock is optional; the native drag still uses movementX when it is refused.
          const failed = (error) => {
            if (
              inner.isConnected &&
              !["WrongDocumentError", "AbortError"].includes(error.name)
            )
              throw error;
          };
          try {
            const request = lock(...args);
            return request?.catch ? request.catch(failed) : request;
          } catch (error) {
            return failed(error);
          }
        };
    });
    const toolbar = new Toolbar({
      id,
      name: label.split("（")[0].trim(),
      label: true,
      children: sliders,
    });
    const anchor = element("div", { className: "toolbar" });
    anchor.setAttribute("toolbar_id", id + "_anchor");
    parent.append(anchor);
    panel.addToolbar(toolbar, id + "_anchor");
    anchor.remove();
    toolbar.update(true);
    let disposed = false;
    const resource = {
      toolbar,
      sliders,
      update() {
        sliders.forEach((slider) => slider.update());
      },
      setDisabledAxes(next) {
        for (let axis = 0; axis < 3; axis++) disabledAxes[axis] = !!next?.[axis];
        sliders.forEach((slider, axis) => markDisabled(slider, axis));
      },
      dispose() {
        if (disposed) return;
        disposed = true;
        transaction.cancel();
        sliders.forEach((slider) => {
          toolbar.remove(slider, false);
          slider.delete();
        });
        if (typeof toolbar.delete === "function") toolbar.delete();
        else {
          toolbar.node.remove();
          toolbar.label_node?.remove();
          if (Toolbars[toolbar.id] === toolbar) delete Toolbars[toolbar.id];
        }
        if (typeof BARS !== "undefined") delete BARS.stored[toolbar.id];
        const index = panel.toolbars.indexOf(toolbar);
        if (index >= 0) panel.toolbars.splice(index, 1);
        coordinateToolbars.delete(resource);
      },
    };
    coordinateToolbars.add(resource);
    resource.update();
    return resource;
  }
  function disposeCoordinateToolbars() {
    [...coordinateToolbars].forEach((resource) => resource.dispose());
    pendingCoordinateRows.clear();
  }
  function nativeVectorInput(parent, label, value, change, options = {}) {
    const node = element("div"),
      id = "kasuga-coordinate-row-" + ++coordinateSerial;
    node.dataset.coordinateRow = id;
    parent.append(node);
    let values = value.slice();
    pendingCoordinateRows.set(id, () =>
      mountCoordinateToolbar(
        node,
        label,
        () => values,
        (next) => {
          values = next;
          change(next);
        },
        options,
      ),
    );
    return node;
  }
  function mountPendingCoordinateToolbars(root) {
    root.querySelectorAll("[data-coordinate-row]").forEach((node) => {
      const mount = pendingCoordinateRows.get(node.dataset.coordinateRow);
      if (mount) {
        pendingCoordinateRows.delete(node.dataset.coordinateRow);
        mount();
      }
    });
  }
  const CoordinateToolbarComponent = {
    props: {
      value: Array,
      label: String,
      title: String,
      step: Number,
      transaction: Object,
      panel: Object,
      disabledAxes: Array,
    },
    watch: {
      disabledAxes: {
        deep: true,
        handler(next) {
          this.coordinateResource?.setDisabledAxes(next);
        },
      },
      value: {
        deep: true,
        handler(next) {
          if (!Array.isArray(next) || !this.coordinateResource) return;
          this.coordinateValues = next.slice();
          this.coordinateResource.update();
        },
      },
    },
    render(h) {
      const disabled = this.disabledAxes || [false, false, false];
      return h("div", {
        attrs: {
          "data-coordinate-label": this.label,
          "data-disabled-axes": disabled.map((off, i) => off ? "xyz"[i] : "").join(""),
          ...(this.title ? { title: this.title } : {}),
        },
      });
    },
    mounted() {
      this.coordinateValues = this.value.slice();
      this.coordinateResource = mountCoordinateToolbar(
        this.$el,
        this.label,
        () => this.coordinateValues,
        (value) => {
          this.coordinateValues = value;
          this.$emit("input", value);
        },
        { step: this.step, transaction: this.transaction, panel: this.panel, disabledAxes: this.disabledAxes },
      );
    },
    updated() {
      this.coordinateValues = this.value.slice();
      this.coordinateResource?.setDisabledAxes(this.disabledAxes);
      this.coordinateResource?.update();
    },
    beforeDestroy() {
      this.coordinateResource?.dispose();
    },
  };
  let libIkVue;
  let libIkPreviewInput = null;
  // Set in renderLibIk while the liber IK panel is mounted; used by outliner/tree sync.
  let libIkSelectionSync = null;
  // Reentrancy guard: tree click -> native outliner select must not feed back into tree sync.
  let ikSelectionSyncing = false;
  let ikArrowOverlay = null, ikTargetMarkersSuppressed = false;
  const ikArrowObjects = new Map(), IK_ARROW_COLOR = 0xff8c00, IK_AXIS_COLOR = 0x00bcd4, IK_ARROW_LENGTH = 16;
  const IK_TARGET_MARKER_COLOR = 0xffa500, IK_TARGET_MARKER_PIXELS = 6, IK_TARGET_MARKER_FALLBACK_RADIUS = 2;
  const ikGizmoScratch = {};
  // One native toolbar per plugin instance: a new Action or Toolbar on every panel
  // render would grow BarItems and Toolbars across plugin reloads.
  let libIkBar;
  // BarItem descriptions resolve through tl() with an empty default, so the host
  // tooltip text must be registered instead of passed as a literal.
  const IK_BAR_STRINGS = {
    "kasuga_ik_add.desc": "从元素类型列表中添加 IK 链或 IK 目标",
  };
  const libIkAddState = { handlers: null, chainId: undefined, hinges: 0 };
  function ikAddStructure() {
    return ikAddMenuItems({ chainId: libIkAddState.chainId, hinges: libIkAddState.hinges })
      .map((spec) => ({
        name: spec.name,
        icon: spec.disabled ? "block" : spec.icon,
        description: spec.disabled ? spec.reason : spec.description,
        disabled: !!spec.disabled,
        click: spec.disabled ? () => {} : () => libIkAddState.handlers?.[spec.id]?.(),
      }));
  }
  function createLibIkBar() {
    Language?.addTranslations?.("en", IK_BAR_STRINGS);
    // Same first-available-item rule as the outliner's add_element action.
    const action = new Action("kasuga_ik_add", {
      name: "添加",
      icon: "add_2",
      description: "kasuga_ik_add.desc",
      side_menu: new Menu(ikAddStructure),
      click() {
        for (const item of ikAddStructure()) {
          if (item.disabled) continue;
          return item.click();
        }
      },
    });
    const toolbar = new Toolbar({ id: "kasuga_ik_add", children: [action] });
    return { action, toolbar };
  }
  function disposeLibIkBar() {
    const bar = libIkBar;
    libIkBar = null;
    if (!bar) return;
    bar.action.delete();
    bar.toolbar.node?.remove();
    bar.toolbar.label_node?.remove();
    if (Toolbars[bar.toolbar.id] === bar.toolbar) delete Toolbars[bar.toolbar.id];
    if (typeof BARS !== "undefined") delete BARS.stored[bar.toolbar.id];
    if (typeof Language !== "undefined")
      for (const [key, value] of Object.entries(IK_BAR_STRINGS))
        if (Language.data[key] === value) delete Language.data[key];
    const index = configPanel ? configPanel.toolbars.indexOf(bar.toolbar) : -1;
    if (index >= 0) configPanel.toolbars.splice(index, 1);
  }
  // Panel.addToolbar positions a toolbar after an anchor node, keeping it inside
  // this panel section instead of the panel's own subtree.
  function mountLibIkBar(host) {
    const placeholder = host?.querySelector?.(".kasuga-ik-toolbar");
    if (!placeholder || !configPanel) return;
    const bar = (libIkBar ||= createLibIkBar()),
      anchorId = bar.toolbar.id + "_anchor",
      anchor = element("div", { className: "toolbar" });
    anchor.setAttribute("toolbar_id", anchorId);
    placeholder.append(anchor);
    if (configPanel.toolbars.includes(bar.toolbar)) {
      if (bar.toolbar.label_node) anchor.after(bar.toolbar.label_node);
      anchor.after(bar.toolbar.node);
      anchor.remove();
    } else configPanel.addToolbar(bar.toolbar, anchorId);
    bar.toolbar.update(true);
  }
  function destroyLibIkUI() {
    libIkVue?.$destroy();
    libIkVue = null;
    libIkSelectionSync = null;
    libIkAddState.handlers = null;
  }
  function selectedOutlinerGroup() {
    const candidates = [];
    if (typeof Group !== "undefined" && Array.isArray(Group.multi_selected)) candidates.push(...Group.multi_selected);
    if (typeof Outliner !== "undefined" && Array.isArray(Outliner.selected)) candidates.push(...Outliner.selected);
    for (const node of candidates) {
      let current = node;
      for (let depth = 0; current && depth < 64; depth++) {
        if (typeof Group !== "undefined" && current instanceof Group)
          return { group: current, hasSelection: true };
        current = current.parent && current.parent !== "root" ? current.parent : null;
      }
    }
    return { group: null, hasSelection: candidates.length > 0 };
  }
  function scrollIkNodeIntoView(key) {
    if (!key || typeof document === "undefined" || !document.getElementById) return false;
    const node = document.getElementById("kasuga-ik-" + key);
    if (!node || typeof node.scrollIntoView !== "function") return false;
    node.scrollIntoView({ block: "nearest" });
    return true;
  }
  function syncLibIkSelectionFromOutliner() {
    if (ikSelectionSyncing) return false;
    if (!Project || configMode !== "ik") return false;
    const sync = libIkSelectionSync;
    if (!sync || sync.project !== Project || !sync.draft) return false;
    const state = sync.state, { group, hasSelection } = selectedOutlinerGroup();
    if (!group) {
      if (!hasSelection && state.selectedNode != null) {
        state.selectedNode = null;
        state.pendingScroll = null;
        return true;
      }
      return false;
    }
    const bindings = sync.draft.role_bindings || {};
    const role = Object.keys(bindings).find(key => bindings[key] === group.uuid);
    if (!role) return false;
    const target = ikRoleNode(sync.draft.asset, role);
    if (!target) return false;
    if (target.chainId) {
      state.open.add(target.chainId);
      state.selected = target.chainId;
    }
    for (const row of target.expandRows || []) state.rows.add(row);
    state.selectedNode = target.key;
    state.pendingScroll = target.key;
    return true;
  }
  function disposeIkArrowObject(object) {
    if (!object) return;
    object.parent?.remove?.(object);
    object.traverse?.((child) => {
      child.geometry?.dispose?.();
      if (Array.isArray(child.material)) child.material.forEach(material => material.dispose?.());
      else child.material?.dispose?.();
    });
  }
  function clearIkArrows() {
    for (const entry of ikArrowObjects.values()) disposeIkArrowObject(entry.object);
    ikArrowObjects.clear();
    if (ikArrowOverlay) {
      ikArrowOverlay.parent?.remove?.(ikArrowOverlay);
      ikArrowOverlay.traverse?.((child) => {
        child.geometry?.dispose?.();
        if (Array.isArray(child.material)) child.material.forEach(material => material.dispose?.());
        else child.material?.dispose?.();
      });
      ikArrowOverlay = null;
    }
  }
  function ikSelectedGizmoJoints(currentState) {
    if (!Project || configMode !== "ik") return [];
    const sync = libIkSelectionSync;
    const ik = sync && sync.project === Project && sync.draft ? sync.draft : Project.lattice_metadata?.ik;
    const selectedNode = currentState?.selectedNode ?? ikTreeState.get(Project)?.selectedNode;
    if (!ik?.asset || !ik.role_bindings || !selectedNode) return [];
    const joints = [];
    const addJoint = (chain, joint, index) => {
      if (!joint) return;
      if (ikJointDofStates(joint).every(state => state === "LOCKED") &&
          ikTranslationGizmoSpecs(joint).length === 0) return;
      const uuid = ik.role_bindings[joint.role];
      const group = groupList().find(candidate => candidate.uuid === uuid);
      if (!group?.mesh) return;
      const worldQ = group.mesh.getWorldQuaternion(new THREE.Quaternion()).toArray();
      const origin = group.mesh.getWorldPosition(new THREE.Vector3());
      joints.push({ key: `${chain.id}:${index}`, joint, origin, worldQ });
    };
    for (const chain of ik.asset.chains || []) {
      if (selectedNode === chain.id) {
        (chain.links || []).forEach((joint, index) => addJoint(chain, joint, index));
        return joints;
      }
      const prefix = chain.id + ":joint:";
      if (selectedNode.startsWith(prefix)) {
        const index = Number(selectedNode.slice(prefix.length));
        if (Number.isInteger(index) && chain.links?.[index]) addJoint(chain, chain.links[index], index);
        return joints;
      }
    }
    return joints;
  }
  // Live world pose in solver units (block units for position; model pixel scale kept).
  function ikLiveWorldPose(obj) {
    if (!obj?.getWorldPosition || !obj?.getWorldQuaternion) return null;
    obj.updateMatrixWorld?.(true);
    const p = obj.getWorldPosition(new THREE.Vector3()),
      q = obj.getWorldQuaternion(new THREE.Quaternion()),
      scale = obj.getWorldScale?.(new THREE.Vector3()).x ?? 1;
    if (![p.x, p.y, p.z, q.x, q.y, q.z, q.w].every(Number.isFinite)) return null;
    return {
      position: [p.x / IK_PIXELS_PER_BLOCK, p.y / IK_PIXELS_PER_BLOCK, p.z / IK_PIXELS_PER_BLOCK],
      orientation: [q.x, q.y, q.z, q.w],
      scale: Number.isFinite(scale) && scale > 0 ? scale : 1,
    };
  }
  function ikSelectedGoalTargets(currentState) {
    if (!Project || configMode !== "ik" || ikTargetMarkersSuppressed || typeof THREE === "undefined") return [];
    const sync = libIkSelectionSync;
    const ik = sync && sync.project === Project && sync.draft ? sync.draft : Project.lattice_metadata?.ik;
    if (!ik?.asset || !ik.role_bindings) return [];
    const selectedNode = currentState?.selectedNode ?? sync?.state?.selectedNode ?? ikTreeState.get(Project)?.selectedNode;
    const selectedIds = new Set();
    const selectedGroups = new Set();
    const addGroup = (node) => {
      for (let current = node, depth = 0; current && depth < 64; depth++) {
        if (typeof Group !== "undefined" && current instanceof Group) {
          if (current.uuid) selectedGroups.add(current.uuid);
          return;
        }
        current = current.parent && current.parent !== "root" ? current.parent : null;
      }
    };
    if (typeof Group !== "undefined") {
      for (const group of Group.multi_selected || []) addGroup(group);
      if (Array.isArray(Group.first_selected))
        for (const group of Group.first_selected) addGroup(group);
      else if (Group.first_selected) addGroup(Group.first_selected);
    }
    if (typeof Outliner !== "undefined" && Array.isArray(Outliner.selected))
      for (const node of Outliner.selected) addGroup(node);
    const nativeSelectionActive = selectedGroups.size > 0;
    for (const target of ik.asset.targets || []) {
      const bound = ik.role_bindings[target.source_role];
      if (bound && selectedGroups.has(bound)) selectedIds.add(target.id);
    }
    if (selectedNode) {
      const linkedChain = (ik.asset.chains || []).find((chain) => selectedNode === chain.id + ":target");
      const directTargets = [];
      if (linkedChain) {
        const target = (ik.asset.targets || []).find((t) => t.id === linkedChain.target_id);
        if (target) directTargets.push(target);
      }
      if (selectedNode.startsWith("orphan:")) {
        const target = (ik.asset.targets || []).find((t) => t.id === selectedNode.slice("orphan:".length));
        if (target) directTargets.push(target);
      }
      for (const target of directTargets) {
        const bound = ik.role_bindings[target.source_role];
        if (!nativeSelectionActive || (bound && selectedGroups.has(bound))) selectedIds.add(target.id);
      }
    }
    return (ik.asset.targets || []).filter((target) => selectedIds.has(target.id))
      .map((target) => ({ target, ik }));
  }
  function ikPrepareGizmoObject(object, name) {
    object.name = name;
    object.no_export = true;
    object.traverse?.((child) => {
      if (child.material) {
        child.material.depthTest = false;
        child.material.depthWrite = false;
        // Render after the host's transparent selection gizmo (renderOrder 999).
        child.material.transparent = true;
      }
      child.renderOrder = 1100;
    });
    return object;
  }
  function ikSectorGeometry(start, sweep) {
    const segments = Math.max(2, Math.ceil(Math.abs(sweep) / (Math.PI / 24)));
    const positions = [0, 0, 0];
    for (let i = 0; i <= segments; i++) {
      const angle = start + sweep * (i / segments);
      positions.push(Math.cos(angle), Math.sin(angle), 0);
    }
    const indices = [];
    for (let i = 0; i < segments; i++) indices.push(0, i + 1, i + 2);
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
    geometry.setIndex(indices);
    return geometry;
  }
  function ikGizmoScratchGet() {
    if (!ikGizmoScratch.dir) {
      ikGizmoScratch.dir = new THREE.Vector3();
      ikGizmoScratch.axis = new THREE.Vector3();
      ikGizmoScratch.zero = new THREE.Vector3();
      ikGizmoScratch.trans = new THREE.Vector3();
      ikGizmoScratch.basisX = new THREE.Vector3();
      ikGizmoScratch.basisY = new THREE.Vector3();
      ikGizmoScratch.basisZ = new THREE.Vector3();
      ikGizmoScratch.unitX = new THREE.Vector3(1, 0, 0);
      ikGizmoScratch.zeroOrigin = new THREE.Vector3();
      ikGizmoScratch.cameraPos = new THREE.Vector3();
      ikGizmoScratch.matrix = new THREE.Matrix4();
    }
    return ikGizmoScratch;
  }
  function ikOrientSector(object, origin, axisVec, zeroVec, radius) {
    const s = ikGizmoScratchGet(), z = s.basisZ.copy(axisVec).normalize(), x = s.basisX.copy(zeroVec);
    x.addScaledVector(z, -x.dot(z));
    if (x.lengthSq() < 1e-12) {
      x.set(1, 0, 0);
      if (Math.abs(z.x) > 0.9) x.set(0, 1, 0);
      x.addScaledVector(z, -x.dot(z));
    }
    x.normalize();
    const y = s.basisY.crossVectors(z, x).normalize();
    s.matrix.makeBasis(x, y, z);
    object.quaternion.setFromRotationMatrix(s.matrix);
    object.position.copy(origin);
    object.scale.setScalar(radius);
  }
  function updateIkArrows() {
    if (typeof THREE === "undefined" || typeof Canvas === "undefined" || !Canvas.scene) {
      clearIkArrows();
      return;
    }
    const joints = ikSelectedGizmoJoints(), goals = ikSelectedGoalTargets();
    if (!joints.length && !goals.length) {
      clearIkArrows();
      return;
    }
    Canvas.scene.updateMatrixWorld(true);
    if (!ikArrowOverlay || ikArrowOverlay.parent !== Canvas.scene) {
      if (ikArrowOverlay) clearIkArrows();
      ikArrowOverlay = new THREE.Group();
      ikArrowOverlay.name = "Lattice IK reference arrows";
      ikArrowOverlay.no_export = true;
      Canvas.scene.add(ikArrowOverlay);
    }
    const s = ikGizmoScratchGet();
    const view = typeof Preview !== "undefined" ? Preview.selected : null;
    const camera = view?.camera || null;
    const cameraInfo = camera ? {
      isOrtho: !!camera.isOrthographicCamera, fov: camera.fov, zoom: camera.zoom,
      top: camera.top, bottom: camera.bottom,
    } : null;
    let viewportHeight = Number(view?.height) || 0;
    if (!(viewportHeight > 0))
      viewportHeight = Number(view?.renderer?.domElement?.clientHeight) ||
        (typeof window !== "undefined" ? window.innerHeight : 0) || 1;
    const cameraPosition = camera
      ? (camera.getWorldPosition ? camera.getWorldPosition(s.cameraPos) : camera.position)
      : null;
    const active = new Set();
    const ensure = (key, kind, signature, create) => {
      active.add(key);
      let entry = ikArrowObjects.get(key);
      if (entry && (entry.kind !== kind || entry.signature !== signature)) {
        disposeIkArrowObject(entry.object);
        ikArrowObjects.delete(key);
        entry = null;
      }
      if (!entry) {
        const object = create();
        object.no_export = true;
        entry = { kind, signature, object };
        ikArrowObjects.set(key, entry);
      }
      if (entry.object.parent !== ikArrowOverlay) ikArrowOverlay.add(entry.object);
      return entry.object;
    };
    const makeArrow = (name, color) => ikPrepareGizmoObject(
      new THREE.ArrowHelper(new THREE.Vector3(0, 0, 1), s.zeroOrigin, 1, color, 0.25, 0.12), name);
    for (const item of joints) {
      const { key: jointKey, joint, origin, worldQ } = item;
      const distanceToJoint = cameraPosition ? cameraPosition.distanceTo(origin) : 0;
      const worldPerPixel = cameraInfo ? ikGizmoWorldPerPixel(cameraInfo, distanceToJoint, viewportHeight) : 0;
      const arrowLength = worldPerPixel > 0 ? worldPerPixel * IK_GIZMO_ARROW_PIXELS
        : (cameraInfo ? 1e-4 : IK_ARROW_LENGTH);
      const headLength = Math.max(arrowLength * 0.25, 1e-5);
      const headWidth = Math.max(arrowLength * 0.12, 1e-5);
      const sectorRadius = Math.max(arrowLength * IK_GIZMO_SECTOR_RATIO, 1e-5);
      const endpointRadius = Math.max(worldPerPixel > 0 ? worldPerPixel * IK_GIZMO_ENDPOINT_PIXELS : arrowLength / 18, 1e-4);
      const referenceWorld = ikReferenceWorldDirection(worldQ, joint);
      if (referenceWorld) {
        const dir = s.dir.set(referenceWorld[0], referenceWorld[1], referenceWorld[2]).normalize();
        const arrow = ensure(`${jointKey}:ref`, "arrow", "ref",
          () => makeArrow("Lattice IK reference arrow: " + jointKey, IK_ARROW_COLOR));
        arrow.position.copy(origin);
        arrow.setDirection(dir);
        arrow.setLength(arrowLength, headLength, headWidth);
        arrow.userData.ikGizmoLength = arrowLength;
      }
      for (const spec of ikRotationGizmoSpecs(joint)) {
        const worldAxis = ikFrameWorldDirection(worldQ, joint, spec.axis);
        if (!worldAxis) continue;
        const axis = s.axis.set(worldAxis[0], worldAxis[1], worldAxis[2]).normalize();
        const arrow = ensure(`${jointKey}:rot:${spec.axisIndex}`, "arrow", "axis",
          () => makeArrow(`Lattice IK axis arrow: ${jointKey}:${spec.axisIndex}`, IK_AXIS_COLOR));
        arrow.position.copy(origin);
        arrow.setDirection(axis);
        arrow.setLength(arrowLength, headLength, headWidth);
        arrow.userData.ikGizmoLength = arrowLength;
        const worldZero = ikFrameWorldDirection(worldQ, joint, spec.zero);
        if (!worldZero) continue;
        const zero = s.zero.set(worldZero[0], worldZero[1], worldZero[2]).normalize();
        const signature = `${spec.start.toFixed(6)}:${spec.sweep.toFixed(6)}`;
        const sector = ensure(`${jointKey}:sector:${spec.axisIndex}`, "sector", signature, () => {
          const material = new THREE.MeshBasicMaterial({
            color: IK_ARROW_COLOR, transparent: true, opacity: 0.25,
            depthWrite: false, side: THREE.DoubleSide,
          });
          return ikPrepareGizmoObject(new THREE.Mesh(ikSectorGeometry(spec.start, spec.sweep), material),
            `Lattice IK rotation sector: ${jointKey}:${spec.axisIndex}`);
        });
        ikOrientSector(sector, origin, axis, zero, sectorRadius);
      }
      for (const spec of ikTranslationGizmoSpecs(joint)) {
        const worldAxis = ikFrameWorldDirection(worldQ, joint, spec.axis);
        if (!worldAxis) continue;
        const axis = s.trans.set(worldAxis[0], worldAxis[1], worldAxis[2]).normalize();
        const baseKey = `${jointKey}:trans:${spec.axisIndex}`;
        const line = ensure(baseKey, "line", "limit", () => {
          const geometry = new THREE.BufferGeometry();
          geometry.setAttribute("position", new THREE.Float32BufferAttribute([0, 0, 0, 1, 0, 0], 3));
          const material = new THREE.LineBasicMaterial({ color: IK_ARROW_COLOR });
          return ikPrepareGizmoObject(new THREE.Line(geometry, material),
            `Lattice IK translation segment: ${baseKey}`);
        });
        line.position.copy(origin).addScaledVector(axis, spec.min);
        line.quaternion.setFromUnitVectors(s.unitX, axis);
        line.scale.set(spec.max - spec.min, 1, 1);
        for (let end = 0; end < 2; end++) {
          const point = ensure(`${baseKey}:p${end}`, "point", "endpoint", () => {
            const geometry = new THREE.SphereGeometry(1, 10, 8);
            const material = new THREE.MeshBasicMaterial({ color: IK_ARROW_COLOR });
            return ikPrepareGizmoObject(new THREE.Mesh(geometry, material),
              `Lattice IK translation endpoint: ${baseKey}:${end}`);
          });
          point.position.copy(origin).addScaledVector(axis, end ? spec.max : spec.min);
          point.scale.setScalar(endpointRadius);
        }
      }
    }
    for (const { target, ik } of goals) {
      try {
        const goalUuid = ik.role_bindings[target.source_role],
          goal = groupList().find((group) => group.uuid === goalUuid);
        if (!goal?.mesh) continue;
        const goalPose = ikLiveWorldPose(goal.mesh);
        if (!goalPose) continue;
        const goalParentFrame = goal.mesh.parent ?? Project.model_3d;
        let goalParentFrameWorld = identityPose();
        if (goalParentFrame) {
          goalParentFrameWorld = ikLiveWorldPose(goalParentFrame);
          if (!goalParentFrameWorld) continue;
        } else if (target.constant_channels && IK_MASK.some((key) => target.constant_channels[key])) continue;
        const composed = ikComputedTargetPoseWorld(goalPose, target, goalParentFrameWorld);
        const position = new THREE.Vector3(
          composed.position[0] * IK_PIXELS_PER_BLOCK,
          composed.position[1] * IK_PIXELS_PER_BLOCK,
          composed.position[2] * IK_PIXELS_PER_BLOCK,
        );
        if (![position.x, position.y, position.z].every(Number.isFinite)) continue;
        const marker = ensure(`ik-target:${target.id}`, "target-marker", "target-marker", () => {
          const material = new THREE.MeshBasicMaterial({
            color: IK_TARGET_MARKER_COLOR, transparent: true, opacity: 0.5, depthWrite: false,
          });
          return ikPrepareGizmoObject(new THREE.Mesh(new THREE.SphereGeometry(1, 16, 12), material),
            "Lattice IK target marker: " + target.id);
        });
        const distanceToMarker = cameraPosition ? cameraPosition.distanceTo(position) : 0,
          worldPerPixel = cameraInfo ? ikGizmoWorldPerPixel(cameraInfo, distanceToMarker, viewportHeight) : 0,
          radius = worldPerPixel > 0 ? worldPerPixel * IK_TARGET_MARKER_PIXELS
            : (cameraInfo ? 1e-4 : IK_TARGET_MARKER_FALLBACK_RADIUS);
        marker.position.copy(position);
        marker.scale.setScalar(radius);
      } catch (_) {
        // Markers are a live aid; missing or unreadable scene transforms never break the UI loop.
      }
    }
    for (const [key, entry] of [...ikArrowObjects]) {
      if (active.has(key)) continue;
      disposeIkArrowObject(entry.object);
      ikArrowObjects.delete(key);
    }
  }
  // Transplant only the native outliner rules scoped to #cubes_list.
  // All row/icon/name/hover/selection styles are global Blockbench classes.
  function nativeIkOutlinerCss() {
    const rules = [],
      seen = new Set();
    const walk = (sheet) => {
      if (!sheet || seen.has(sheet)) return;
      seen.add(sheet);
      try {
        for (const rule of sheet.cssRules) {
          if (
            ["#cubes_list ul", "#cubes_list .outliner_line_guide"].includes(
              rule.selectorText,
            )
          )
            rules.push(rule.cssText.replaceAll("#cubes_list", ".kasuga-ik-tree"));
          if (rule.styleSheet) walk(rule.styleSheet);
          else if (rule.cssRules?.length) walk(rule);
        }
      } catch (_) {
        /* Cross-origin sheets are unrelated to the local host theme. */
      }
    };
    [...document.styleSheets].forEach(walk);
    return rules.join("\n");
  }
  function libIkTreeComponent() {
    const NativeTree = Vue.component("vue-tree-item");
    if (!NativeTree)
      throw Error("Blockbench vue-tree-item component is unavailable");
    const compiled = Vue.compile(NativeTree.options.template);
    const component = {
      extends: NativeTree,
      staticRenderFns: compiled.staticRenderFns,
      computed: {
        // These nodes belong to an asset editor, not Outliner.root.
        visible_children() {
          return this.node.children || [];
        },
      },
      methods: {
        isNodeDisplayed() {
          return true;
        },
        renameOutliner() {},
      },
      render(h) {
        const node = this.node;
        if (node.fields)
          return h(
            "li",
            {
              class: "kasuga-ik-fields",
              style: { "--indentation": this.depth },
            },
            node.fields,
          );
        const tree = compiled.render.call(this, h),
          header = tree.children.find((v) => v.tag === "div");
        // Retain the native renderer; change only the asset-specific icon/name/summary.
        if (node.chainId !== undefined) {
          tree.data.class = [tree.data.class, "kasuga-ik-chain"];
          tree.data.attrs["data-chain"] = node.chainId;
          const childList = tree.children.find((v) => v.tag === "ul");
          if (childList)
            childList.data = { ...childList.data, class: "kasuga-ik-children" };
          const iconIndex = header.children.findIndex(
            (v) => v.componentOptions?.tag === "dynamic-icon",
          );
          header.children.splice(iconIndex, 1, node.chainIcon);
          if (node.statusIcon)
            header.children.splice(iconIndex + 1, 0, node.statusIcon);
          const input = header.children.find((v) => v.tag === "input");
          input.data.attrs.disabled = false;
          input.data.attrs["aria-label"] = "链 id";
          input.data.class = [input.data.class, "renaming"];
          input.data.on = {
            ...input.data.on,
            click: (event) => event.stopPropagation(),
            focus: node.selectOnly,
            input: (event) => {
              if (!event.target.composing) node.onRename(event.target.value);
            },
          };
        }
        const opener = header.children.find(
          (v) =>
            v.tag === "i" && v.data?.staticClass?.includes("icon-open-state"),
        );
        if (opener) {
          opener.data.attrs = {
            ...opener.data.attrs,
            role: "button",
            tabindex: 0,
            "aria-expanded": String(node.isOpen),
            "aria-label": (node.isOpen ? "收起 " : "展开 ") + node.name,
          };
          opener.data.on.keydown = (event) => {
            if (!event.isComposing && ["Enter", " "].includes(event.key)) {
              event.preventDefault();
              event.stopPropagation();
              node.isOpen = !node.isOpen;
            }
          };
        }
        return tree;
      },
    };
    component.components = { "vue-tree-item": component };
    return component;
  }
  function renderLibIk(root) {
    destroyLibIkUI();
    const container = element("section");
    root.append(container);
    const project = Project,
      existing = Project.lattice_metadata?.ik;
    const draft = existing ? clone(existing) : undefined,
      a = draft?.asset;
    const state = ikTreeState.get(project) || {
      selected: a?.chains[0].id,
      selectedNode: null,
      open: new Set(a ? [a.chains[0].id] : []),
      rows: new Set(),
    };
    if (!("selectedNode" in state)) state.selectedNode = null;
    if (a && !a.chains.some((c) => c.id === state.selected)) {
      state.selected = a.chains[0].id;
      state.open.add(state.selected);
    }
    if (existing) ikTreeState.set(project, state);
    const renamed = new Map((a?.roles || []).map((r) => [r, r])),
      chainKeys = new Map((a?.chains || []).map((c) => [c.id, c]));
    const result = () => {
      const next = clone(draft),
        rename = (role) => renamed.get(role) ?? role;
      next.asset.roles = a.roles.map(rename);
      if (new Set(next.asset.roles).size !== next.asset.roles.length)
        throw Error("ik.asset.roles: duplicate role");
      next.role_bindings = Object.fromEntries(
        Object.entries(draft.role_bindings).map(([r, uuid]) => [rename(r), uuid]),
      );
      next.asset.chains.forEach((c) => {
        c.root = rename(c.root);
        c.effector_role = rename(c.effector_role);
        c.links.forEach((j) => {
          j.role = rename(j.role);
        });
      });
      next.asset.targets.forEach((t) => {
        t.source_role = rename(t.source_role);
      });
      return next;
    };
    const remapKey = (key) => {
      if (key == null) return key;
      const old = [...chainKeys.keys()]
        .sort((x, y) => y.length - x.length)
        .find((id) => key === id || key.startsWith(id + ":"));
      return old ? chainKeys.get(old).id + key.slice(old.length) : key;
    };
    const nextState = () => ({
      selected: chainKeys.get(state.selected)?.id || state.selected,
      selectedNode: remapKey(state.selectedNode),
      pendingScroll: state.pendingScroll ? remapKey(state.pendingScroll) : null,
      open: new Set([...state.open].map((key) => chainKeys.get(key)?.id || key)),
      rows: new Set([...state.rows].map(remapKey)),
    });
    const groupOptions = () =>
      Object.fromEntries([
        ["", { name: "请选择 Group", icon: "help_outline" }],
        ...groupList()
          .filter((g) => g.export !== false)
          .map((g) => [g.uuid, { name: g.name, icon: "folder" }]),
      ]);
    const TreeItem = libIkTreeComponent();
    let liveTimer;
    const liveError = (error) => {
      if (libIkVue) libIkVue.status = error.message;
      if (preview?.project === project && preview.libIk) preview.validationError = error.message;
    };
    const applyDraft = (undoOpen = false, finishUndo = true) => {
      if (Project !== project) throw Error("项目已切换，请重新编辑");
      const savedState = nextState();
      const next = result();
      ikTreeState.set(project, savedState);
      if (undoOpen || JSON.stringify(next) !== JSON.stringify(Project.lattice_metadata?.ik)) commitLibIk(next, undoOpen, {refresh: false, finishUndo});
      if (preview?.libIk) preview.validationError = "";
      if (libIkVue) libIkVue.status = "";
    };
    const coordinateEdit = coordinateTransaction(() => {
      clearTimeout(liveTimer);
      applyDraft(true);
    }, {preservePreview: true, onError: liveError});
    libIkVue = new Vue({
      data: () => ({ draft, revision: 0, status: preview?.validationError || "", solveStatus: {}, previewActive: !!preview?.libIk }),
      methods: {
        changed(fn) {
          fn();
          this.revision++;
          ikTargetMarkersSuppressed = false;
          updateIkArrows();
          if (preview?.project === project && preview.libIk && draft) {
            clearTimeout(liveTimer);
            liveTimer = setTimeout(() => {
              if (!preview?.libIk || Project !== project) return;
              try { applyDraft(coordinateEdit.open, !coordinateEdit.open); } catch (error) { liveError(error); }
            }, 50);
          }
        },
        act(fn) {
          try {
            if (Project !== project) throw Error("项目已切换，请重新编辑");
            fn();
          } catch (error) {
            this.status = error.message;
            this.$nextTick(() => this.$refs.status?.focus());
          }
        },
        labelInputs() {
          this.$el.querySelectorAll(".numeric_input").forEach((node) => {
            const input = node.querySelector("input");
            input.id = input.name = node.dataset.inputId;
            input.setAttribute("aria-label", node.dataset.inputLabel);
            const disabled = node.disabled === true || node.disabled === "" ||
              node.hasAttribute?.("disabled");
            input.disabled = !!disabled;
            if (disabled) node.classList?.add("is-disabled");
            else node.classList?.remove("is-disabled");
          });
        },
        selectRole(role) {
          const group = groupList().find((g) => g.uuid === draft?.role_bindings[role]);
          if (!group) throw Error("ik.role_bindings." + role + ": missing UUID");
          if (typeof Modes !== "undefined" && Modes.options?.edit?.select) Modes.options.edit.select();
          if (typeof group.select === "function") group.select();
        },
        selectNodeGroup(role) {
          if (!role || !draft) return false;
          const group = groupList().find((g) => g.uuid === draft.role_bindings?.[role]);
          if (!group) return false;
          ikSelectionSyncing = true;
          try {
            // Selecting a tree node must not leave the config mode it belongs to.
            if (!inConfigMode() && typeof Modes !== "undefined" && Modes.options?.edit?.select)
              Modes.options.edit.select();
            if (typeof group.select === "function") group.select();
            else group.selected = true;
          } finally {
            ikSelectionSyncing = false;
          }
          updateIkArrows();
          return true;
        },
        focusChainName(node) {
          const input = document.getElementById?.(node?.uuid)?.querySelector("input");
          input?.focus();
          input?.select?.();
        },
        renameRole(role) {
          const previous = renamed.get(role) ?? role;
          new Dialog("kasuga_ik_rename_role", {
            title: "重命名 role",
            form: {
              role: {
                label: "role",
                type: "text",
                value: previous,
                description: "资产内的 role 名；骨骼 Group 名称保持不变。",
              },
            },
            onConfirm: (values) => this.act(() => this.changed(() => renamed.set(role, values.role))),
          }).show();
        },
        renameTargetId(target) {
          new Dialog("kasuga_ik_rename_target", {
            title: "重命名目标 id",
            form: {
              id: {
                label: "目标 id",
                type: "text",
                value: target.id,
                description: "引用这条目标的链的 target_id 会同步改为新 id。",
              },
            },
            onConfirm: (values) => this.act(() => this.changed(() => {
              a.chains.forEach((chain) => {
                if (chain.target_id === target.id) chain.target_id = values.id;
              });
              target.id = values.id;
            })),
          }).show();
        },
        copyRole(role) {
          const text = renamed.get(role) ?? role,
            clipboard = typeof navigator !== "undefined" ? navigator.clipboard : null;
          if (!clipboard?.writeText) throw Error("剪贴板不可用");
          clipboard.writeText(text).then(
            () => Blockbench.showQuickMessage?.("已复制 " + text),
            (error) => { this.status = error.message; },
          );
        },
        deleteChain(id) {
          commitLibIk(removeIkChain(result(), id));
        },
        deleteTarget(id) {
          commitLibIk(removeIkTarget(result(), id));
        },
        addHinge(chainId) {
          const next = result(), chain = next.asset.chains.find((c) => c.id === chainId);
          if (!chain) throw Error("ik.asset.chains.id: missing chain " + chainId);
          const last = groupList().find((g) => g.uuid === next.role_bindings[chain.links.at(-1).role]),
            tip = groupList().find((g) => g.uuid === next.role_bindings[chain.effector_role]);
          if (!last || !tip) throw Error(`ik.asset.chains.${chainId}: missing tail Group for a new hinge`);
          const name = uniqueIkName(chain.id + "_j" + (chain.links.length + 1), new Set(groupList().map((g) => g.name))),
            hinge = { id: guid(), name },
            asset = appendIkChainLink(next, chainId, hinge),
            roleById = new Map(Object.entries(asset.role_bindings).map(([role, uuid]) => [uuid, role]));
          // Validate the prospective hierarchy before opening an Undo edit.
          const candidate = clone(capture(false));
          candidate.bones.push({ id: hinge.id, name, parent: last.uuid, pivot: tip.origin?.slice?.() ?? [0, 0, 0], components: {} });
          candidate.bones.find((b) => b.id === tip.uuid).parent = hinge.id;
          candidate.bones.forEach((b) => {
            delete b.ik_role;
            if (roleById.has(b.id)) b.ik_role = roleById.get(b.id);
          });
          candidate.ik = asset;
          validate(candidate);
          stopPreview();
          const undoGroups = groupList().slice();
          Undo.initEdit({ groups: undoGroups, outliner: true, lattice_metadata: true });
          undoGroups.push(new Group({ name, origin: tip.origin?.slice?.() ?? [0, 0, 0] }, hinge.id).addTo(last).init());
          tip.addTo(groupList().find((g) => g.uuid === hinge.id));
          groupList().forEach((g) => {
            g.lattice_bone = { ...g.lattice_bone };
            delete g.lattice_bone.ik_role;
            if (roleById.has(g.uuid)) g.lattice_bone.ik_role = roleById.get(g.uuid);
          });
          Project.lattice_metadata = { ...Project.lattice_metadata, ik: clone(asset) };
          delete Project.lattice_ik_hydration_error;
          Undo.finishEdit("添加 HINGE");
          Project.saved = false;
          refreshConfig(true);
          Canvas.updateAll();
        },
        deleteHinge(chainId) {
          const next = result(), chain = next.asset.chains.find((c) => c.id === chainId);
          if (!chain) throw Error("ik.asset.chains.id: missing chain " + chainId);
          if (chain.links.length <= 1) throw Error(`ik.asset.chains.${chainId}.links: at least one HINGE required`);
          const previous = groupList().find((g) => g.uuid === next.role_bindings[chain.links.at(-2).role]),
            tip = groupList().find((g) => g.uuid === next.role_bindings[chain.effector_role]);
          if (!previous || !tip) throw Error(`ik.asset.chains.${chainId}: missing previous Group for the tip`);
          const asset = removeIkChainLink(next, chainId),
            roleById = new Map(Object.entries(asset.role_bindings).map(([role, uuid]) => [uuid, role]));
          const candidate = clone(capture(false));
          candidate.bones.find((b) => b.id === tip.uuid).parent = previous.uuid;
          candidate.bones.forEach((b) => {
            delete b.ik_role;
            if (roleById.has(b.id)) b.ik_role = roleById.get(b.id);
          });
          candidate.ik = asset;
          validate(candidate);
          stopPreview();
          Undo.initEdit({ groups: groupList().slice(), outliner: true, lattice_metadata: true });
          // The removed Group stays in the model; only the role tag is reclaimed.
          tip.addTo(previous);
          groupList().forEach((g) => {
            g.lattice_bone = { ...g.lattice_bone };
            delete g.lattice_bone.ik_role;
            if (roleById.has(g.uuid)) g.lattice_bone.ik_role = roleById.get(g.uuid);
          });
          Project.lattice_metadata = { ...Project.lattice_metadata, ik: clone(asset) };
          delete Project.lattice_ik_hydration_error;
          Undo.finishEdit("删除链尾关节");
          Project.saved = false;
          refreshConfig(true);
          Canvas.updateAll();
        },
        addTarget(chainId) {
          const next = result(),
            chain = chainId ? next.asset.chains.find((c) => c.id === chainId) : undefined;
          if (chainId && !chain) throw Error("ik.asset.chains.id: missing chain " + chainId);
          const tip = chain ? groupList().find((g) => g.uuid === next.role_bindings[chain.effector_role]) : undefined,
            name = uniqueIkName((chain?.id ?? "target") + "_goal", new Set(groupList().map((g) => g.name))),
            goal = { id: guid(), name },
            updated = appendIkTarget(next, goal),
            roleById = new Map(Object.entries(updated.role_bindings).map(([role, uuid]) => [uuid, role]));
          // A chain-scoped add also points that chain at the new goal.
          if (chain) chain.target_id = roleById.get(goal.id);
          // Validate the prospective hierarchy before opening an Undo edit.
          const candidate = clone(capture(false));
          candidate.bones.push({ id: goal.id, name, parent: null, pivot: tip?.origin?.slice() ?? [0, 0, 0], components: {} });
          candidate.bones.forEach((b) => {
            delete b.ik_role;
            if (roleById.has(b.id)) b.ik_role = roleById.get(b.id);
          });
          candidate.ik = updated;
          validate(candidate);
          stopPreview();
          const undoGroups = groupList().slice();
          Undo.initEdit({ groups: undoGroups, outliner: true, lattice_metadata: true });
          undoGroups.push(new Group({ name, origin: candidate.bones.find((b) => b.id === goal.id).pivot }, goal.id).init());
          groupList().forEach((g) => {
            g.lattice_bone = { ...g.lattice_bone };
            delete g.lattice_bone.ik_role;
            if (roleById.has(g.uuid)) g.lattice_bone.ik_role = roleById.get(g.uuid);
          });
          Project.lattice_metadata = { ...Project.lattice_metadata, ik: clone(updated) };
          delete Project.lattice_ik_hydration_error;
          Undo.finishEdit(chain ? "添加 IK 目标并挂到链" : "添加 IK 目标");
          Project.saved = false;
          refreshConfig(true);
          Canvas.updateAll();
        },
        attachTarget(chainId, targetId) {
          const next = result(), chain = next.asset.chains.find((c) => c.id === chainId);
          if (!chain) throw Error("ik.asset.chains.id: missing chain " + chainId);
          if (!next.asset.targets.some((t) => t.id === targetId)) throw Error("ik.asset.targets.id: missing target " + targetId);
          if (chain.target_id === targetId) return;
          chain.target_id = targetId;
          commitLibIk(next);
        },
      },
      mounted() {
        this.labelInputs();
      },
      updated() {
        this.labelInputs();
      },
      beforeDestroy() { clearTimeout(liveTimer); },
      render(h) {
        const view = this;
        void this.revision;
        const change = (fn) => (value) => this.changed(() => fn(value));
        const buttonNode = (label, fn, action) =>
          h(
            "button",
            {
              attrs: { type: "button", "data-action": action },
              on: { click: () => this.act(fn) },
            },
            label,
          );
        const numeric = (label, value, fn, step = 1, disabled = false) => {
          const id = "kasuga-ik-native-" + ++ikInputSerial;
          return h("numeric-input", {
            props: { value, min: -Infinity, max: Infinity, step },
            attrs: {
              "data-input-id": id,
              "data-input-label": label,
              ...(disabled ? { disabled: true, "aria-disabled": "true" } : {}),
            },
            on: { input: change(fn) },
          });
        };
        const field = (label, value, fn, options, title, disabled = false, ariaLabel = label) => {
          const id = "kasuga-ik-field-" + ++ikInputSerial;
          const labelNode = h(
            "label",
            {
              class: "kasuga-label",
              attrs: { for: id, ...(title ? { title } : {}) },
            },
            label,
          );
          let input;
          if (options)
            input = h("select-input", {
              props: { value, options },
              attrs: { id, "aria-label": ariaLabel, ...(disabled ? { disabled: true } : {}) },
              on: { input: change(fn) },
            });
          else if (typeof value === "number") {
            input = numeric(ariaLabel, value, fn, 1, disabled);
            input.data.attrs["data-input-id"] = id;
          } else
            input = h("input", {
              attrs: {
                id,
                name: id,
                type: typeof value === "boolean" ? "checkbox" : "text",
                required: typeof value !== "boolean",
                spellcheck: false,
                ...(disabled ? { disabled: true } : {}),
              },
              domProps:
                typeof value === "boolean" ? { checked: value } : { value },
              on: {
                input: (event) =>
                  change(fn)(
                    typeof value === "boolean"
                      ? event.target.checked
                      : event.target.value,
                  ),
              },
            });
          return h(
            "div",
            { class: "kasuga-field" + (disabled ? " is-disabled" : "") },
            typeof value === "boolean" ? [input, labelNode] : [labelNode, input],
          );
        };
        const vectorField = (label, values, fn, step = 1, title, disabledAxes) => h(CoordinateToolbarComponent, {
          props: {label, value: values, step, title, transaction: coordinateEdit, panel: configPanel, disabledAxes},
          on: {input: change(fn)},
        });
        const rotationField = (label, q, fn, title, disabledAxes) =>
          vectorField(
            label,
            degreesFromQuaternion(q),
            (degrees) => fn(quaternionFromDegrees(degrees)),
            1,
            title,
            disabledAxes,
          );
        // Checkbox whose mutation runs through act() so capture failures surface as status.
        const actionField = (label, value, fn, title, ariaLabel = label) => {
          const id = "kasuga-ik-field-" + ++ikInputSerial;
          const labelNode = h("label", {
            class: "kasuga-label",
            attrs: { for: id, ...(title ? { title } : {}) },
          }, label);
          const input = h("input", {
            attrs: { id, name: id, type: "checkbox", "aria-label": ariaLabel },
            domProps: { checked: !!value },
            on: {
              input: (event) =>
                this.act(() => this.changed(() => fn(!!(event || { target: input }).target.checked))),
            },
          });
          return h("div", { class: "kasuga-field" }, [input, labelNode]);
        };
        const treeNode = (key, label, symbol, children, set) => ({
          uuid: "kasuga-ik-" + key,
          name: label,
          icon: symbol,
          type: "kasuga_ik",
          children,
          buttons: [],
          color: -1,
          locked: false,
          title: label,
          parent: { selected: false },
          selected: false,
          scope: 0,
          get isOpen() {
            return set.has(key);
          },
          set isOpen(value) {
            if (value) set.add(key);
            else set.delete(key);
            view.revision++;
          },
          clickSelect() {
            this.isOpen = !this.isOpen;
          },
          showContextMenu() {},
        });
        const branch = (key, label, symbol, fields) =>
          treeNode(
            key,
            label,
            symbol,
            [{ uuid: "kasuga-fields-" + key, fields }],
            state.rows,
          );
        // Native Menu entries: icon, name and the host tooltip from description.
        // The host menu has no disabled state, so an unavailable entry keeps its
        // name, swaps to the block icon, explains itself and does nothing on click.
        // A target that no chain points at is still authorable, so the attach
        // entry becomes a submenu (one child per chain) when several exist.
        const menuItems = (kind, handlers, context = {}) =>
          ikContextMenu(kind, context).map((spec) => {
            if (spec === "_") return "_";
            const item = {
              name: spec.name,
              icon: spec.disabled ? "block" : spec.icon,
              description: spec.disabled ? spec.reason : spec.description,
              keybind: spec.keybind,
            };
            if (spec.disabled) item.click = () => {};
            else if (spec.id === "attach" && (spec.chains?.length ?? 1) > 1)
              item.children = spec.chains.map((id) => ({
                name: id,
                icon: "link",
                click: () => handlers?.attach(id),
              }));
            else if (spec.id === "attach")
              item.click = () => handlers?.attach(spec.chains?.[0]);
            else item.click = () => handlers?.[spec.id]?.(spec.chain);
            return item;
          });
        const openMenu = (event, kind, handlers, context) =>
          new Menu(menuItems(kind, handlers, context)).open(event);
        const selectTreeNode = (nodeKey, role, chainKey) => {
          view.changed(() => {
            state.selectedNode = nodeKey;
            if (chainKey) state.selected = chainKey;
            state.pendingScroll = null;
          });
          if (role) view.selectNodeGroup(role);
          updateIkArrows();
        };
        const roleFields = (role) => [
          field(
            "role",
            renamed.get(role) ?? role,
            (value) => renamed.set(role, value),
            undefined,
            "与骨骼名称独立；改 role 名不影响 Group 名称。",
          ),
          field(
            "绑定 Group",
            draft.role_bindings[role] ?? "",
            (value) => {
              draft.role_bindings[role] = value;
            },
            groupOptions(),
            "按 UUID 绑定；换绑只在这里显式选择。",
          ),
          buttonNode("在大纲选择", () => this.selectRole(role)),
        ];
        const roleBranch = (key, label, role, symbol, fields) =>
          branch(key, label, symbol, [
            h("fieldset", [h("legend", label), ...roleFields(role), ...fields]),
          ]);
        const targetRow = (key, t) => {
          // Capture the goal's current pose plus source_offset in the goal Group's parent frame.
          // The scene mesh owns the live world transform, including nested parent groups.
          const captureConstantPose = () => {
            const goalUuid = draft.role_bindings?.[t.source_role],
              goal = groupList().find((g) => g.uuid === goalUuid);
            if (!goal) throw Error(`ik.asset.targets.${t.id}.constant_pose: goal Group 未绑定，无法取常量姿态`);
            if (typeof THREE === "undefined" || !goal.mesh)
              throw Error(`ik.asset.targets.${t.id}.constant_pose: 无法读取场景变换`);
            const parentFrame = goal.mesh.parent ?? Project.model_3d;
            if (!parentFrame?.getWorldPosition || !parentFrame?.getWorldQuaternion)
              throw Error(`ik.asset.targets.${t.id}.constant_pose: 无法读取 goal Group 父级坐标帧`);
            const scenePose = (obj) => {
              obj.updateMatrixWorld?.(true);
              return {
                position: obj.getWorldPosition(new THREE.Vector3()).multiplyScalar(1 / IK_PIXELS_PER_BLOCK).toArray(),
                orientation: obj.getWorldQuaternion(new THREE.Quaternion()).toArray(),
                scale: obj.getWorldScale ? obj.getWorldScale(new THREE.Vector3()).x : 1,
              };
            };
            return ikConstantPoseFromGoal(scenePose(parentFrame), scenePose(goal.mesh), t.source_offset);
          };
          const constantActive = !!t.constant_channels && IK_MASK.some((k) => t.constant_channels[k]);
          const toggleConstant = (channel) => (value) => {
            ikSetTargetConstantChannel(t, channel, value, captureConstantPose);
          };
          const constantChannels = IK_MASK.filter((k) => t.constant_channels?.[k]);
          const constantEditable = ikConstantPoseEditable(t.constant_channels);
          const positionDisabled = constantEditable.position.map((enabled) => !enabled);
          const orientationDisabled = [0, 1, 2].map(() => !constantEditable.orientation);
          const target = roleBranch(
            key,
            "目标 " + t.id + " · " + IK_MASK.filter((k) => t.mask[k]).join(" / ") +
              (constantChannels.length ? " · 常量 " + constantChannels.join("/") : ""),
            t.source_role,
            "flag",
            [
              field("目标 id", t.id, (value) => {
                a.chains.forEach((chain) => {
                  if (chain.target_id === t.id) chain.target_id = value;
                });
                t.id = value;
              }),
              ...[IK_MASK.slice(0, 3), IK_MASK.slice(3)].map((keys) =>
                h("div", { class: "kasuga-row kasuga-mask-toggles" }, keys.map((k) =>
                  field("mask." + k, t.mask[k], (value) => {
                    t.mask[k] = value;
                  }),
                )),
              ),
              field("position weight", t.weights.position, (value) => {
                t.weights.position = value;
              }),
              field("orientation weight", t.weights.orientation, (value) => {
                t.weights.orientation = value;
              }),
              vectorField(
                "source offset 位置",
                t.source_offset.position,
                (value) => {
                  t.source_offset.position = value;
                },
                1,
                "px",
              ),
              rotationField(
                "source offset 旋转",
                t.source_offset.orientation,
                (value) => {
                  t.source_offset.orientation = value;
                },
                "°（XYZ）",
              ),
              h("div", { class: "kasuga-row kasuga-constant-toggles" }, [
                actionField("X 读常量", t.constant_channels?.px, toggleConstant("px"),
                  "开启后 X 使用 constant_pose，不再跟随目标 Group。", "X 轴读常量"),
                actionField("Y 读常量", t.constant_channels?.py, toggleConstant("py"),
                  "开启后 Y 使用 constant_pose，不再跟随目标 Group。", "Y 轴读常量"),
                actionField("Z 读常量", t.constant_channels?.pz, toggleConstant("pz"),
                  "开启后 Z 使用 constant_pose，不再跟随目标 Group。", "Z 轴读常量"),
                actionField("朝向读常量", t.constant_channels?.rx, toggleConstant("rx"),
                  "整组旋转读常量：rx/ry/rz 一起切换，不能逐轴混合。", "朝向读常量"),
              ]),
              ...(constantActive ? [
                vectorField(
                  "constant_pose 位置",
                  t.constant_pose.position,
                  (value) => {
                    t.constant_pose.position = value;
                  },
                  1,
                  "px（16 px = 1 方块），与 goal Group 同一坐标系（goal Group 的父级坐标系）；仅已勾选的轴可编辑",
                  positionDisabled,
                ),
                rotationField(
                  "constant_pose 旋转",
                  t.constant_pose.orientation,
                  (value) => {
                    t.constant_pose.orientation = value;
                  },
                  "°（XYZ）；朝向读常量开启时整组可编辑",
                  orientationDisabled,
                ),
                buttonNode(
                  "从目标当前姿态取常量",
                  () => this.changed(() => {
                    t.constant_pose = captureConstantPose();
                  }),
                  "ik-target-constant-recapture",
                ),
              ] : []),
            ],
          );
          const referencedBy = a.chains.find((chain) => chain.target_id === t.id)?.id;
          target.showContextMenu = (event) =>
            openMenu(
              event,
              "target",
              {
                rename: () => this.renameTargetId(t),
                select_goal: () => this.act(() => this.selectRole(t.source_role)),
                attach: (chainId) => this.act(() => this.attachTarget(chainId, t.id)),
                delete: () => this.act(() => this.deleteTarget(t.id)),
              },
              {
                role: t.source_role,
                bound: !!groupList().find((g) => g.uuid === draft.role_bindings[t.source_role]),
                referencedBy,
                chains: a.chains.map((chain) => chain.id),
              },
            );
          target.selected = state.selectedNode === key;
          target.clickSelect = () => {
            target.isOpen = !target.isOpen;
            selectTreeNode(key, t.source_role, referencedBy ?? null);
          };
          return target;
        };
        const rows = (a?.chains || []).map((c) => {
          const key = [...chainKeys].find(([, value]) => value === c)[0],
            t = a.targets.find((target) => target.id === c.target_id);
          const chainIcon = h(
            "svg",
            {
              class: "kasuga-chain-icon",
              attrs: { viewBox: "0 0 24 24", "aria-hidden": "true" },
            },
            [
              h("path", {
                attrs: {
                  d: "M10 13a5 5 0 0 0 7.1 0l3-3a5 5 0 0 0-7.1-7.1l-1.7 1.7M14 11a5 5 0 0 0-7.1 0l-3 3a5 5 0 0 0 7.1 7.1l1.7-1.7",
                  fill: "none",
                  stroke: "currentColor",
                  "stroke-width": 2,
                  "stroke-linecap": "round",
                },
              }),
            ],
          );
          const children = c.links.map((joint, i) => {
            const vectors = {
              X: [1, 0, 0],
              nX: [-1, 0, 0],
              Y: [0, 1, 0],
              nY: [0, -1, 0],
              Z: [0, 0, 1],
              nZ: [0, 0, -1],
            };
            const axes = {
              custom: { name: "任意向量", icon: "tune" },
              ...Object.fromEntries(
                Object.keys(vectors).map((k) => [
                  k,
                  {
                    name: k.startsWith("n") ? "−" + k.slice(1) : "+" + k,
                    icon: "arrow_forward",
                  },
                ]),
              ),
            };
            const preset =
              Object.keys(vectors).find(
                (k) => JSON.stringify(vectors[k]) === JSON.stringify(joint.axis),
              ) || "custom";
            const stateOptions = {
              FREE: { name: "自由", icon: "lock_open" },
              LIMITED: { name: "限位", icon: "linear_scale" },
              LOCKED: { name: "锁死", icon: "lock" },
            };
            const presetOptions = {
              hinge: { name: "HINGE", icon: "360" },
              prismatic: { name: "PRISMATIC", icon: "open_in_full" },
              fixed: { name: "FIXED", icon: "block" },
              free: { name: "FREE", icon: "open_with" },
              custom: { name: "自定义", icon: "tune" },
            };
            const dofStates = ikJointDofStates(joint);
            const translationStates = ikTranslationDofStates(joint);
            const withScales = (fn) => {
              const previousCounts = c.links.map((link) => ikJointVariableCount(link));
              fn();
              ikResizeVariableScales(c, previousCounts);
            };
            const jointFields = [];
            if (translationStates.includes("FREE")) {
              const unsupportedTitle = "FREE 平移未支持（translation）";
              jointFields.push(
                h("div", {
                  class: "kasuga-field",
                  attrs: { "data-unsupported": "translation" },
                }, [
                  h("label", { class: "kasuga-label", attrs: { title: unsupportedTitle } }, "translation"),
                  h("span", { class: "kasuga-dof-flag", attrs: { title: unsupportedTitle } }, "未支持"),
                ]),
              );
            }
            jointFields.push(
              field(
                "预设",
                ikJointPreset(joint),
                (value) => withScales(() => ikSetJointPreset(joint, value)),
                presetOptions,
                "展开为显式 dof：HINGE 一轴旋转限位+两轴锁死并对应 axis；PRISMATIC 一轴平移限位+两轴锁死并对应 axis；FIXED 三轴锁死（游戏运行时拒绝求解）；FREE 三轴自由；自定义逐轴设定。",
              ),
            );
            if (dofStates.every((state) => state === "LOCKED") &&
                translationStates.every((state) => state === "LOCKED")) {
              const fixedTitle = "FIXED 全 LOCKED，不参与求解";
              jointFields.push(
                h("div", {
                  class: "kasuga-field",
                  attrs: { "data-warning": "ik-fixed" },
                }, [
                  h("i", {
                    class: "material-icons notranslate icon",
                    attrs: { title: fixedTitle, "aria-label": "FIXED warning" },
                  }, "warning"),
                ]),
              );
            }
            if (joint.type === "HINGE" || joint.type === "PRISMATIC") {
              jointFields.push(
                field(
                  "轴预设",
                  preset,
                  (value) => {
                    if (value !== "custom") ikSetJointAxis(joint, vectors[value]);
                  },
                  axes,
                ),
                vectorField(
                  "axis",
                  joint.axis,
                  (value) => {
                    ikSetJointAxis(joint, value);
                  },
                  0.01,
                  "单位向量",
                ),
              );
              if (joint.type === "HINGE")
                jointFields.push(
                  vectorField(
                    "reference_direction",
                    joint.reference_direction,
                    (value) => {
                      joint.reference_direction = value;
                    },
                    0.01,
                    "单位向量，且与 axis 正交",
                  ),
                );
            }
            jointFields.push(
              rotationField(
                "轴框架旋转",
                joint.frame_orientation,
                (value) => {
                  joint.frame_orientation = value;
                },
                "°（XYZ）",
              ),
            );
            IK_DOF_AXES.forEach((axisKey, axisIndex) => {
              const letter = axisKey.toUpperCase(),
                state = dofStates[axisIndex],
                limited = state === "LIMITED",
                axisLimit = (prop) => {
                  if (joint.dof?.rotation) {
                    const value = joint.dof.rotation[axisKey]?.[prop];
                    return joint.dof.rotation[axisKey]?.state === "LIMITED" && Number.isFinite(value) ? value : 0;
                  }
                  if (joint.type === "HINGE" && axisIndex === ikDisplayAxisIndex(joint))
                    return Number.isFinite(joint[prop]) ? joint[prop] : 0;
                  return 0;
                };
              jointFields.push(
                field(
                  `旋转 ${letter}`,
                  state,
                  (value) => withScales(() => ikSetAxisState(joint, axisKey, value)),
                  stateOptions,
                  "FREE 自由 / LIMITED 限位 / LOCKED 锁死；相对 BIND 零位，限位必须包含 0。",
                ),
                ...(limited ? [
                  field(
                    "min",
                    axisLimit("min"),
                    (value) => ikSetAxisLimit(joint, axisKey, "min", value),
                    undefined,
                    `旋转 ${letter} min / °`,
                    false,
                    `旋转 ${letter} min`,
                  ),
                  field(
                    "max",
                    axisLimit("max"),
                    (value) => ikSetAxisLimit(joint, axisKey, "max", value),
                    undefined,
                    `旋转 ${letter} max / °`,
                    false,
                    `旋转 ${letter} max`,
                  ),
                ] : []),
              );
            });
            const translationStateOptions = {
              LIMITED: { name: "限位", icon: "linear_scale" },
              LOCKED: { name: "锁死", icon: "lock" },
            };
            IK_DOF_AXES.forEach((axisKey, axisIndex) => {
              const letter = axisKey.toUpperCase(),
                state = translationStates[axisIndex],
                limited = state === "LIMITED",
                options = state === "FREE"
                  ? { FREE: { name: "自由（未支持）", icon: "lock_open" }, ...translationStateOptions }
                  : translationStateOptions,
                axisLimit = (prop) => {
                  if (joint.dof?.translation) {
                    const value = joint.dof.translation[axisKey]?.[prop];
                    return joint.dof.translation[axisKey]?.state === "LIMITED" && Number.isFinite(value) ? value : 0;
                  }
                  if (joint.type === "PRISMATIC" && axisIndex === ikDisplayAxisIndex(joint))
                    return Number.isFinite(joint[prop]) ? joint[prop] : 0;
                  return 0;
                };
              jointFields.push(
                field(
                  `平移 ${letter}`,
                  state,
                  (value) => withScales(() => ikSetTranslationState(joint, axisKey, value)),
                  options,
                  "LIMITED 限位 / LOCKED 锁死；相对 BIND，沿关节帧轴，单位 pixel。FREE 平移游戏侧暂不支持，故不提供。",
                ),
                ...(limited ? [
                  field(
                    "min",
                    axisLimit("min"),
                    (value) => ikSetTranslationLimit(joint, axisKey, "min", value),
                    undefined,
                    `平移 ${letter} min / px`,
                    false,
                    `平移 ${letter} min`,
                  ),
                  field(
                    "max",
                    axisLimit("max"),
                    (value) => ikSetTranslationLimit(joint, axisKey, "max", value),
                    undefined,
                    `平移 ${letter} max / px`,
                    false,
                    `平移 ${letter} max`,
                  ),
                ] : []),
              );
            });
            const jointNode = roleBranch(
              key + ":joint:" + i,
              i + 1 + ". " + joint.role,
              joint.role,
              "adjust",
              jointFields,
            );
            jointNode.showContextMenu = (event) =>
              openMenu(
                event,
                "joint",
                {
                  rename: () => this.renameRole(joint.role),
                  select_group: () => this.act(() => this.selectRole(joint.role)),
                  copy_role: () => this.act(() => this.copyRole(joint.role)),
                  add_hinge: () => this.act(() => this.addHinge(c.id)),
                  delete_hinge: () => this.act(() => this.deleteHinge(c.id)),
                },
                {
                  role: joint.role,
                  bound: !!groupList().find((g) => g.uuid === draft.role_bindings[joint.role]),
                  hinges: c.links.length,
                  tail: i === c.links.length - 1,
                },
              );
            jointNode.selected = state.selectedNode === key + ":joint:" + i;
            jointNode.clickSelect = () => {
              jointNode.isOpen = !jointNode.isOpen;
              selectTreeNode(key + ":joint:" + i, joint.role, key);
            };
            return jointNode;
          });
          const tip = roleBranch(
            key + ":tip",
            "tip",
            c.effector_role,
            "my_location",
            [
              vectorField(
                "TCP offset 位置",
                c.effector_offset.position,
                (value) => {
                  c.effector_offset.position = value;
                },
                1,
                "px",
              ),
              rotationField(
                "TCP offset 旋转",
                c.effector_offset.orientation,
                (value) => {
                  c.effector_offset.orientation = value;
                },
                "°（XYZ）",
              ),
            ],
          );
          tip.showContextMenu = (event) =>
            openMenu(
              event,
              "tip",
              {
                rename: () => this.renameRole(c.effector_role),
                select_group: () => this.act(() => this.selectRole(c.effector_role)),
              },
              {
                role: c.effector_role,
                bound: !!groupList().find((g) => g.uuid === draft.role_bindings[c.effector_role]),
              },
            );
          tip.selected = state.selectedNode === key + ":tip";
          tip.clickSelect = () => {
            tip.isOpen = !tip.isOpen;
            selectTreeNode(key + ":tip", c.effector_role, key);
          };
          children.push(tip);
          const labels = {
            position_tolerance: "位置容差 / px",
            orientation_tolerance: "朝向容差 / °",
            max_rotation_step: "最大旋转步长 / °",
            total_step_budget: "总计算预算",
            iterations: "迭代次数",
            damping: "阻尼",
            max_translation_step: "最大平移步长 / px",
            characteristic_length: "特征长度 / px",
          };
          children.push(
            branch(key + ":solver", "求解器 · lattice:dls", "settings", [
              field(
                "algorithm",
                c.solver.algorithm,
                (value) => {
                  c.solver.algorithm = value;
                },
                { "lattice:dls": { name: "lattice:dls", icon: "settings" } },
              ),
              ...Object.entries(labels).map(([k, label]) =>
                field(label, c.solver[k], (value) => {
                  c.solver[k] = value;
                }),
              ),
              ...c.solver.variable_scales.map((v, i) =>
                field(
                  (c.solver.variable_scales.length === c.links.length
                    ? "关节 "
                    : "变量 ") + (i + 1) + " variable_scale",
                  v,
                  (value) => {
                    c.solver.variable_scales.splice(i, 1, value);
                  },
                ),
              ),
              field(
                "seed_strategy",
                c.solver.seed_strategy,
                (value) => {
                  c.solver.seed_strategy = value;
                },
                Object.fromEntries(
                  ["current", "bind", "previous"].map((k) => [
                    k,
                    {
                      name: k === "current" ? "current（推荐）" : k,
                      icon: "history",
                    },
                  ]),
                ),
              ),
            ]),
          );
          if (t) children.push(targetRow(key + ":target", t));
          const node = treeNode(key, c.id, "chain", children, state.open);
          node.chainId = c.id;
          node.chainIcon = chainIcon;
          const solve = this.solveStatus?.[c.id],
            configReason = ikChainConfigIssue(c),
            liveValidationError = preview?.project === project && preview.libIk ? preview.validationError : "",
            solveFailed = solve && solve.status !== "SATISFIED",
            issueStatus = solveFailed
              ? solve.status
              : (configReason || liveValidationError) ? "INVALID_INPUT" : "";
          node.statusIcon = issueStatus
            ? h(
                "i",
                {
                  class: "material-icons notranslate icon",
                  attrs: {
                    title: ikChainWarningTitle({
                      status: issueStatus,
                      message: solve?.message,
                      text: solve?.text,
                      reason: configReason,
                      validationError: liveValidationError,
                      chain: c,
                    }),
                    "aria-label": issueStatus,
                  },
                },
                issueStatus === "INVALID_INPUT" || liveValidationError ? "error" : "warning",
              )
            : null;
          node.selected = state.selectedNode === key;
          node.selectOnly = () => {
            this.changed(() => {
              state.selectedNode = key;
              state.selected = key;
              state.pendingScroll = null;
            });
            if (c.root) this.selectNodeGroup(c.root);
            updateIkArrows();
          };
          node.clickSelect = () => {
            node.isOpen = !node.isOpen;
            selectTreeNode(key, c.root, key);
          };
          node.onRename = change((value) => {
            c.id = value;
          });
          node.showContextMenu = (event) =>
            openMenu(
              event,
              "chain",
              {
                rename: () => this.focusChainName(node),
                select_base: () => this.act(() => this.selectRole(c.root)),
                add_hinge: () => this.act(() => this.addHinge(c.id)),
                add_target: () => this.act(() => this.addTarget(c.id)),
                delete: () => this.act(() => this.deleteChain(c.id)),
              },
              {
                baseRole: c.root,
                baseBound: !!groupList().find((g) => g.uuid === draft.role_bindings[c.root]),
                hinges: c.links.length,
              },
            );
          return h(TreeItem, {
            key,
            props: {
              node,
              depth: 0,
              options: { update_conditions: 1, width: configPanel?.width || 350 },
            },
          });
        });
        // Goals that no chain points at stay authorable and visible.
        const orphans = (a?.targets || []).filter(
          (t) => !a.chains.some((chain) => chain.target_id === t.id),
        );
        if (orphans.length) {
          // Open the group when it first appears or gains/loses a row; a manual
          // collapse then sticks until the target count changes again.
          if (state.unattachedCount !== orphans.length) {
            state.rows.add("unattached");
            state.unattachedCount = orphans.length;
          }
          const orphanNode = treeNode(
            "unattached",
            "未挂接的目标",
            "link_off",
            orphans.map((t) => targetRow("orphan:" + t.id, t)),
            state.rows,
          );
          rows.push(
            h(TreeItem, {
              key: "unattached",
              props: {
                node: orphanNode,
                depth: 0,
                options: { update_conditions: 1, width: configPanel?.width || 350 },
              },
            }),
          );
        }
        const list = h(
          "ul",
          {
            class: "kasuga-ik-tree",
            attrs: { "aria-label": "IK 链" },
            style: {
              "--indentation-offset": "16px",
              "--color-scope": "transparent",
            },
          },
          rows,
        );
        if (!draft)
          return h("section", { class: "kasuga-lib-ik" }, [
            h("div", { class: "kasuga-ik-toolbar" }),
            list,
          ]);
        const form = h(
          "form",
          {
            attrs: { "aria-label": "lib IK 资产编辑" },
            on: {
              submit: (event) => {
                event.preventDefault();
                this.act(() => {
                  const next = result(),
                    savedState = nextState();
                  commitLibIk(next);
                  ikTreeState.set(project, savedState);
                  refreshConfig(true);
                });
              },
            },
          },
          [
            list,
            h(
              "p",
              {
                ref: "status",
                class: "kasuga-status",
                attrs: { tabindex: -1, role: "status" },
              },
              this.status,
            ),
            h(
              "button",
              { attrs: { type: "submit", "data-action": "apply-lib-ik" } },
              "校验并应用 lib IK",
            ),
            buttonNode("放弃修改", () => refreshConfig(true), "reset-lib-ik"),
          ],
        );
        return h("section", { class: "kasuga-lib-ik" }, [
          h("div", { class: "kasuga-ik-toolbar" }),
          form,
          h("div", { class: "kasuga-row" }, [
            buttonNode("自动同步设置", configureSync),
            buttonNode("立即同步", () => syncToGame(Project)),
          ]),
        ]);
      },
    });
    libIkSelectionSync = {
      project,
      state,
      get draft() { return draft; },
      flush() {
        if (libIkVue) libIkVue.revision++;
        const pending = state.pendingScroll;
        if (!pending) return;
        state.pendingScroll = null;
        const run = () => scrollIkNodeIntoView(pending);
        if (libIkVue?.$nextTick) libIkVue.$nextTick(run);
        else run();
      },
    };
    libIkVue.$mount(container);
    const pendingScroll = state.pendingScroll;
    if (pendingScroll) {
      state.pendingScroll = null;
      const run = () => scrollIkNodeIntoView(pendingScroll);
      if (libIkVue.$nextTick) libIkVue.$nextTick(run);
      else run();
    }
    // The add toolbar drives the current draft, so it is re-pointed on every render.
    const selectedChain = a ? a.chains.find((c) => c.id === state.selected) || a.chains[0] : undefined;
    libIkAddState.handlers = {
      chain: () => libIkVue.act(() => createLibIk(draft ? result() : undefined)),
      target: () => libIkVue.act(() => {
        if (!draft) throw Error("先添加一条 IK 链");
        libIkVue.addTarget();
      }),
      hinge: () => libIkVue.act(() => {
        if (!selectedChain) throw Error("先添加一条 IK 链");
        libIkVue.addHinge(selectedChain.id);
      }),
    };
    libIkAddState.chainId = selectedChain?.id;
    libIkAddState.hinges = selectedChain?.links.length ?? 0;
    mountLibIkBar(libIkVue.$el);
    return true;
  }
  function syncLibIkPreviewRow() {
    const input = libIkPreviewInput;
    if (!input) return;
    const active = !!preview?.libIk;
    input.checked = active;
    input.disabled = !Project?.lattice_metadata?.ik;
    if (libIkVue) libIkVue.previewActive = active;
  }
  function createLibIkPreviewRow() {
    const input = element("input", {
      id: "kasuga-lib-ik-preview",
      type: "checkbox",
      className: "focusable_input toggle_switch",
    });
    input.setAttribute("aria-label", "IK 预览");
    input.onchange = () => panelGuard(() => {
      try {
        if (input.checked) { if (!preview) startPreview(); }
        else stopPreview();
      } finally { syncLibIkPreviewRow(); }
    });
    libIkPreviewInput = input;
    const row = element("div", { className: "kasuga-lib-ik-preview" });
    row.append(
      element("label", { htmlFor: "kasuga-lib-ik-preview" }, "IK 预览"),
      input,
    );
    return row;
  }
  function refreshConfig(force = false) {
    ikTargetMarkersSuppressed = false;
    if (!configPanel || !Project) { clearIkArrows(); return; }
    const bones = selectedBones(),
      key =
        Project.uuid + ":" + configMode + ":" + bones.map((b) => b.uuid).join();
    if (!force && key === selectionKey) { updateIkArrows(); return; }
    selectionKey = key;
    panelState = { bones: bones.map((b) => b.uuid), values: {}, fields: {} };
    const root = configPanel.node;
    disposeCoordinateToolbars();
    destroyLibIkUI();
    root.replaceChildren();
    const previewRow = createLibIkPreviewRow();
    root.append(previewRow);
    syncLibIkPreviewRow();
    const tabs = element("div", { className: "kasuga-row" });
    button("IK 配置", () => enterConfigMode("ik"), tabs, "ik-mode");
    button("物理配置", () => enterConfigMode("physics"), tabs, "physics-mode");
    root.append(tabs);
    if (configMode === "ik") {
      renderLibIk(root);
      rebuildEditor();
      updateIkArrows();
      return;
    }
    const status = element(
      "p",
      { className: "kasuga-status" },
      `已选择 ${bones.length} 根骨骼：${bones.map((b) => b.name).join("、") || "点击水滴骨骼或大纲中的组"}`,
    );
    root.append(status);
    const hint = element(
      "p",
      { className: "kasuga-hint" },
      bones.length > 1
        ? "修改参数会自动勾选，未修改的值保持各自设置。Ctrl / ⌘ 或 Shift 多选；Esc 取消拾取 / 拖动。"
        : "修改参数后点“应用修改”或“应用并预览”；Esc 取消拾取 / 拖动。",
    );
    root.append(hint);
    const quick = element("div", { className: "kasuga-row kasuga-quick" });
    button(
      "一键启用物理",
      () => commitConfig({
        fields: { ...panelState.fields, enabled: true },
        values: { ...panelState.values, enabled: true },
      }),
      quick,
      "enable-physics",
    ).disabled = !bones.length || bones.every((b) => b.lattice_components?.physics);
    root.append(quick);
    const focusLabel = element("label", { className: "kasuga-label" }),
      focus = element("input", { type: "checkbox", checked: focusBones });
    focus.dataset.action = "focus-bones";
    focus.onchange = () => {
      focusBones = focus.checked;
      rebuildEditor();
    };
    focusLabel.append(focus, document.createTextNode(" 只显示所选与关联骨骼"));
    root.append(focusLabel);
    const tools = element("div", { className: "kasuga-row" });
    for (const [id, label] of [
      ["translate", "移动"],
      ["rotate", "旋转"],
      ["scale", "尺寸"],
    ])
      button(
        label,
        () => {
          handleMode = id;
          rebuildEditor();
        },
        tools,
        id,
      );
    const previewButton = button(
      preview ? "停止预览" : "开始预览",
      () => {
        if (!preview && Object.values(panelState.fields).some(Boolean)) commitConfig();
        startPreview();
        refreshConfig(true);
        rebuildEditor();
      },
      tools,
      "preview",
    );
    root.append(tools);
    const advanced = element("details", { open: advancedOpen[configMode] });
    advanced.dataset.section = "advanced";
    advanced.append(element("summary", {}, "高级设置 · 枢轴、关节与精细参数"));
    const mode = configMode;
    advanced.ontoggle = () => { advancedOpen[mode] = advanced.open; };
    const basicFields = ["shape", "size", "mass", "angular_damping"];
    const updatePending = () => {
      const count = Object.values(panelState.fields).filter(Boolean).length;
      const applyButton = root.querySelector('[data-action="apply"]');
      if (applyButton) {
        applyButton.textContent = bones.length > 1
          ? `应用到 ${bones.length} 根骨骼${count ? `（${count} 项）` : ""}`
          : "应用修改";
        applyButton.disabled = !bones.length || !count;
      }
      previewButton.textContent = preview ? "停止预览" : count ? "应用并预览" : "开始预览";
    };
    for (const [key, label, type, fallback, options] of configFields.physics) {
      const values = bones.map((bone) => currentField(bone, key, fallback)),
        value = values[0] ?? fallback,
        mixed = values.some((v) => JSON.stringify(v) !== JSON.stringify(value)),
        row = element("div", { className: "kasuga-field" });
      row.dataset.field = key;
      const heading = element("label", { className: "kasuga-label" }),
        enabled = element("input", {
          type: "checkbox",
          title: "把此字段应用到所选骨骼",
          hidden: bones.length < 2,
        });
      enabled.onchange = () => {
        panelState.fields[key] = enabled.checked;
        updatePending();
      };
      heading.append(
        enabled,
        document.createTextNode(label + (mixed ? " · 多个不同值" : "")),
      );
      row.append(heading);
      panelState.values[key] = clone(value);
      const mark = (v) => {
        stopPreview();
        enabled.checked = true;
        panelState.fields[key] = true;
        panelState.values[key] = v;
        updatePending();
      };
      if (type === "bone") {
        const select = element("select");
        select.append(element("option", { value: "" }, "无 / 尚未指定"));
        for (const bone of groupList())
          select.append(element("option", { value: bone.uuid }, bone.name));
        select.value = value;
        select.onchange = () => mark(select.value);
        row.append(select);
        button("点选骨骼", () => beginBonePick(key), row, `pick-${key}`);
      } else if (type === "vector") {
        heading.replaceChildren(enabled);
        if (bones.length < 2) heading.remove();
        nativeVectorInput(row, label + (mixed ? " · 多个不同值" : ""), value, mark,
          {transaction: coordinateTransaction(() => commitConfig(panelState, panelState.bones, configMode, true))});
      } else if (type === "select") {
        const select = element("select");
        for (const [v, name] of Object.entries(options))
          select.append(element("option", { value: v }, name));
        select.value = value;
        select.onchange = () => mark(select.value);
        row.append(select);
      } else {
        const input = element(
          "input",
          type === "boolean"
            ? { type: "checkbox", checked: value }
            : { type: "number", value: String(value), step: "any" },
        );
        input.onchange = input.oninput = () =>
          mark(type === "boolean" ? input.checked : input.valueAsNumber);
        row.append(input);
      }
      (basicFields.includes(key) ? root : advanced).append(row);
    }
    root.append(advanced);
    mountPendingCoordinateToolbars(root);
    const apply = element("div", { className: "kasuga-row kasuga-apply" });
    button(
      `应用到 ${bones.length} 根骨骼`,
      () => commitConfig(),
      apply,
      "apply",
    ).disabled = !bones.length;
    button("放弃修改", () => refreshConfig(true), apply, "reset");
    root.append(apply);
    updatePending();
    const syncSection = element("details");
    syncSection.append(element("summary", {}, "保存后同步到游戏"));
    const sync = element("div", { className: "kasuga-row" });
    button("自动同步设置", configureSync, sync, "sync-config");
    button("立即同步", () => syncToGame(Project), sync, "sync-now");
    syncSection.append(sync);
    syncSection.append(
      element(
        "p",
        { className: "kasuga-hint" },
        syncConfigs.get(Project)?.enabled
          ? "保存后自动同步已开启"
          : "同步未开启 · 游戏侧 /lattice_models live start",
      ),
    );
    root.append(syncSection);
    rebuildEditor();
    updateIkArrows();
  }
  function commitConfig(
    change = panelState,
    ids = panelState.bones,
    mode = configMode,
    undoOpen = false,
  ) {
    if (!Object.values(change.fields).some(Boolean))
      throw Error("请先修改参数；修改后会自动加入应用列表");
    stopPreview();
    const before = capture(),
      data = applyComponentBatch(before, ids, mode, change),
      changed = data.bones.filter(
        (bone) =>
          JSON.stringify(bone) !==
          JSON.stringify(before.bones.find((old) => old.id === bone.id)),
      ),
      groups = changed.map((bone) =>
        groupList().find((g) => g.uuid === bone.id),
      );
    if (groups.some((group) => !group)) throw Error("骨骼已删除，请重新选择");
    if (!undoOpen) Undo.initEdit({ groups, outliner: !!change.fields.parent_group });
    for (const group of groups) {
      const bone = data.bones.find((b) => b.id === group.uuid);
      group.lattice_components = clone(bone.components || {});
      group.origin.splice(0, 3, ...bone.pivot);
      if (change.fields.parent_group && ids.includes(group.uuid))
        group.addTo(
          bone.parent == null
            ? "root"
            : groupList().find((g) => g.uuid === bone.parent),
        );
    }
    Undo.finishEdit("批量编辑 Lattice 物理");
    Project.saved = false;
    Canvas.updateAll();
    refreshConfig(true);
  }
  function beginBonePick(field) {
    if (!panelState.bones.length) throw Error("先选中要配置的骨骼");
    picking = { field, bones: panelState.bones.slice(), project: Project };
    rebuildEditor();
    configPanel.node.querySelector(".kasuga-status").textContent =
      "请点击选定的骨骼水滴、体块或骨骼树；Esc 取消";
  }
  function acceptBonePick(bone) {
    if (!picking || picking.project !== Project) return false;
    const { field, bones } = picking;
    picking = null;
    if (
      ["parent_group", "parent_body"].includes(field) &&
      bones.includes(bone.uuid)
    )
      throw Error("不能把自己设为父级");
    panelState.values[field] = bone.uuid;
    panelState.fields[field] = true;
    const row = configPanel.node.querySelector(`[data-field="${field}"]`);
    row.querySelector("select").value = bone.uuid;
    row.querySelector("input").checked = true;
    row.querySelector("select").dispatchEvent(new Event("change"));
    selectBoneSet(bones);
    selectionKey = Project.uuid + ":" + configMode + ":" + bones.join();
    configPanel.node.querySelector(".kasuga-status").textContent =
      `已拾取 ${bone.name}；点击“应用”写入 ${bones.length} 根骨骼`;
    rebuildEditor();
    return true;
  }
  function selectBoneSet(ids) {
    unselectAllElements();
    Group.multi_selected.splice(0);
    for (const g of groupList()) g.selected = false;
    for (const id of ids) {
      const g = groupList().find((bone) => bone.uuid === id);
      if (g) {
        g.selected = true;
        Group.multi_selected.push(g);
      }
    }
    updateSelection();
  }
  function enterConfigMode(mode) {
    configMode = mode;
    if (mode === "ik") focusBones = false;
    handleMode = "translate";
    Modes.options[`kasuga_${mode}_mode`].select();
    configPanel.folded = false;
    configPanel.update();
    refreshConfig(true);
  }
  function disposeEditor() {
    if (!editor) return;
    editor.overlay.parent?.remove(editor.overlay);
    editor.overlay.traverse((object) => {
      object.geometry?.dispose();
      object.material?.dispose();
    });
    editor = null;
  }
  function bodyGeometry(shape, size) {
    if (shape === "sphere") return new THREE.SphereGeometry(size[0], 20, 12);
    if (shape !== "capsule")
      return new THREE.BoxGeometry(...size.map((v) => v * 2));
    const profile = [];
    for (let i = 0; i <= 8; i++) {
      const angle = -Math.PI / 2 + (i * Math.PI) / 16;
      profile.push(
        new THREE.Vector2(
          size[0] * Math.cos(angle),
          -size[1] / 2 + size[0] * Math.sin(angle),
        ),
      );
    }
    for (let i = 0; i <= 8; i++) {
      const angle = (i * Math.PI) / 16;
      profile.push(
        new THREE.Vector2(
          size[0] * Math.cos(angle),
          size[1] / 2 + size[0] * Math.sin(angle),
        ),
      );
    }
    return new THREE.LatheGeometry(profile, 20);
  }
  function rebuildEditor() {
    if (drag) return;
    if (typeof THREE === "undefined" || typeof Canvas === "undefined") return;
    disposeEditor();
    if (!inConfigMode()) return;
    const overlay = new THREE.Group();
    overlay.name = "Lattice configuration handles";
    overlay.no_export = true;
    Canvas.scene.add(overlay);
    editor = {
      overlay,
      project: Project,
      bones: [],
      bodies: [],
      handles: [],
      handleRoot: new THREE.Group(),
    };
    const makeMesh = (geometry, color, opacity = 1, wireframe = false) => {
      const mesh = new THREE.Mesh(
        geometry,
        new THREE.MeshBasicMaterial({
          color,
          transparent: true,
          opacity,
          wireframe,
          depthTest: false,
          depthWrite: false,
        }),
      );
      mesh.renderOrder = 1000;
      return mesh;
    };
    const related = new Set(selectedBones());
    for (const selected of selectedBones()) {
      if (selected.parent instanceof Group) related.add(selected.parent);
      for (const child of selected.children)
        if (child instanceof Group) related.add(child);
      const ids = [selected.lattice_components?.physics?.parent_body];
      ids.forEach((id) => {
        const match = groupList().find((g) => g.uuid === id);
        if (match) related.add(match);
      });
    }
    for (const bone of groupList().filter(
      (g) =>
        g.visibility !== false &&
        g.export !== false &&
        (!focusBones || picking || related.has(g)),
    )) {
      const mesh = makeMesh(
        new THREE.LatheGeometry(
          boneHandleProfile().map(([radius, y]) => new THREE.Vector2(radius, y)),
          12,
        ),
        selectedBones().includes(bone) ? 0xffc857 : 0x6bd6ee,
        0.72,
      );
      mesh.userData = { kind: "bone", bone };
      overlay.add(mesh);
      editor.bones.push(mesh);
      const p = bone.lattice_components?.physics;
      if (configMode === "physics" && p) {
        const body = makeMesh(
          bodyGeometry(p.shape ?? "capsule", p.size ?? [1, 4, 1]),
          0x5ce4ac,
          0.85,
          true,
        );
        body.userData = { kind: "body", bone };
        overlay.add(body);
        editor.bodies.push(body);
      }
    }
    const selected = selectedBones(),
      first = selected[0];
    const controlled = configMode === "physics" ? first : null;
    editor.controlled = controlled;
    overlay.add(editor.handleRoot);
    if (controlled) {
      const colors = [0xf05e5e, 0x63d673, 0x60a0ff];
      for (let axis = 0; axis < 3; axis++) {
        const direction = new THREE.Vector3().setComponent(axis, 1),
          rotating = configMode === "physics" && handleMode === "rotate",
          mesh = makeMesh(
            rotating
              ? new THREE.TorusGeometry(4.2, 0.16, 8, 48)
              : new THREE.ConeGeometry(0.45, 1.2, 12),
            colors[axis],
          );
        mesh.quaternion.setFromUnitVectors(
          rotating ? new THREE.Vector3(0, 0, 1) : new THREE.Vector3(0, 1, 0),
          direction,
        );
        if (!rotating) {
          mesh.position.copy(direction).multiplyScalar(5);
          const shaft = makeMesh(
            new THREE.CylinderGeometry(0.09, 0.09, 4.5, 8),
            colors[axis],
          );
          shaft.position.copy(direction).multiplyScalar(2.25);
          shaft.quaternion.copy(mesh.quaternion);
          shaft.userData = { kind: "handle", axis };
          editor.handleRoot.add(shaft);
          editor.handles.push(shaft);
        }
        mesh.userData = { kind: "handle", axis };
        editor.handleRoot.add(mesh);
        editor.handles.push(mesh);
      }
    }
    updateEditor();
  }
  const worldPoint = (bone) => bone.mesh.getWorldPosition(new THREE.Vector3());
  function updateEditor() {
    if (!editor) return;
    if (!inConfigMode() || editor.project !== Project) {
      disposeEditor();
      return;
    }
    Canvas.scene.updateMatrixWorld(true);
    const camera = Preview.selected;
    for (const mesh of editor.bones) {
      const bone = mesh.userData.bone;
      if (!bone.mesh) continue;
      const start = worldPoint(bone),
        child = bone.children.find(
          (c) =>
            c instanceof Group &&
            c.mesh &&
            distance(c.origin, bone.origin) > 0.1,
        ),
        end = child
          ? worldPoint(child)
          : start
              .clone()
              .add(
                new THREE.Vector3(0, 1.5, 0).applyQuaternion(
                  bone.mesh.getWorldQuaternion(new THREE.Quaternion()),
                ),
              ),
        diff = end.clone().sub(start),
        len = Math.max(0.2, diff.length()),
        width = Math.max(0.35, Math.min(1.6, len * 0.13));
      mesh.position.copy(start).add(end).multiplyScalar(0.5);
      mesh.scale.set(width, len / 2, width);
      if (diff.lengthSq() > 1e-9)
        mesh.quaternion.setFromUnitVectors(
          new THREE.Vector3(0, 1, 0),
          diff.normalize(),
        );
    }
    for (const body of editor.bodies) {
      const bone = body.userData.bone,
        p = bone.lattice_components.physics;
      body.position.copy(
        bone.mesh.localToWorld(
          new THREE.Vector3().fromArray(p.position ?? [0, 4, 0]),
        ),
      );
      body.quaternion
        .copy(bone.mesh.getWorldQuaternion(new THREE.Quaternion()))
        .multiply(
          new THREE.Quaternion().setFromEuler(
            new THREE.Euler(
              ...(p.rotation ?? [0, 0, 0]).map((v) => (v * Math.PI) / 180),
              "ZYX",
            ),
          ),
        );
    }
    const controlled = editor.controlled;
    if (controlled?.mesh) {
      const p =
        configMode === "physics" ? controlled.lattice_components?.physics : null;
      editor.handleRoot.position.copy(
        p
          ? controlled.mesh.localToWorld(
              new THREE.Vector3().fromArray(p.position ?? [0, 4, 0]),
            )
          : worldPoint(controlled),
      );
      editor.handleRoot.quaternion.copy(
        configMode === "physics"
          ? controlled.mesh.getWorldQuaternion(new THREE.Quaternion())
          : new THREE.Quaternion(),
      );
      editor.handleRoot.scale.setScalar(
        camera
          ? Math.max(
              0.3,
              camera.calculateControlScale(editor.handleRoot.position) * 1.35,
            )
          : 1,
      );
    }
    editor.overlay.updateMatrixWorld(true);
  }
  function previewAtEvent(event) {
    return Object.values(Preview.all).find(
      (p) => p.canvas === event.target || p.canvas.contains(event.target),
    );
  }
  function rayForEvent(view, event) {
    const rect = view.canvas.getBoundingClientRect(),
      raycaster = new THREE.Raycaster();
    raycaster.setFromCamera(
      new THREE.Vector2(
        ((event.clientX - rect.left) / rect.width) * 2 - 1,
        (-(event.clientY - rect.top) / rect.height) * 2 + 1,
      ),
      view.camera,
    );
    if (view.isOrtho)
      raycaster.ray.origin
        .set(
          ((event.clientX - rect.left) / rect.width) * 2 - 1,
          (-(event.clientY - rect.top) / rect.height) * 2 + 1,
          -1,
        )
        .unproject(view.camera);
    return raycaster;
  }
  function pointerDown(event) {
    if (!inConfigMode() || event.button !== 0 || drag) return;
    const view = previewAtEvent(event);
    if (!view || !editor) return;
    updateEditor();
    const ray = rayForEvent(view, event),
      handles = picking ? [] : ray.intersectObjects(editor.handles, false),
      hits = ray.intersectObjects([...editor.bones, ...editor.bodies], false),
      hit = handles[0] || hits[0];
    let bone = hit?.object.userData.bone;
    if (!hit) {
      const data = view.raycast(event);
      bone = sourceGroup(data?.element);
    }
    if (!hit && !bone) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    Preview.selected = view;
    if (picking) {
      if (bone) acceptBonePick(bone);
      return;
    }
    if (!handles.length && bone) {
      const ids =
        event.ctrlKey || event.metaKey || event.shiftKey
          ? selectedBones().map((g) => g.uuid)
          : [];
      if (ids.includes(bone.uuid)) ids.splice(ids.indexOf(bone.uuid), 1);
      else ids.push(bone.uuid);
      selectBoneSet(ids);
      refreshConfig(true);
      if (
        event.ctrlKey ||
        event.metaKey ||
        event.shiftKey ||
        configMode === "physics"
      )
        return;
    }
    if (configMode !== "physics") return;
    const controlled = handles.length ? editor.controlled : bone;
    if (!controlled) return;
    beginDrag(
      controlled,
      view,
      event,
      handles.length ? hit.object.userData.axis : -1,
    );
  }
  function beginDrag(bone, view, event, axis) {
    if (configMode !== "physics") return;
    const wasPreview = !!preview;
    if (preview?.libIk) preview.restore(); else stopPreview();
    updateEditor();
    const physics = configMode === "physics";
    if (physics && !bone.lattice_components?.physics)
      throw Error("先启用该骨骼的刚体");
    const groups = physics ? selectedBones() : [bone],
      origin = physics
        ? bone.mesh.localToWorld(
            new THREE.Vector3().fromArray(
              bone.lattice_components.physics.position ?? [0, 4, 0],
            ),
          )
        : worldPoint(bone),
      normal = new THREE.Vector3(),
      worldAxis = axis < 0 ? null : new THREE.Vector3().setComponent(axis, 1);
    if (physics && groups.some((group) => !group.lattice_components?.physics))
      throw Error("批量拖动前，请为所有选中骨骼启用刚体");
    if (physics && worldAxis)
      worldAxis.applyQuaternion(
        bone.mesh.getWorldQuaternion(new THREE.Quaternion()),
      );
    view.camera.getWorldDirection(normal);
    const rotating = physics && handleMode === "rotate";
    if (worldAxis && !rotating) {
      normal.addScaledVector(worldAxis, -normal.dot(worldAxis));
      if (normal.lengthSq() < 1e-6) {
        normal.set(0, 1, 0);
        if (Math.abs(normal.dot(worldAxis)) > 0.9) normal.set(1, 0, 0);
      }
    }
    if (rotating && worldAxis) normal.copy(worldAxis);
    normal.normalize();
    const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(
        normal,
        origin,
      ),
      start = rayForEvent(view, event).ray.intersectPlane(
        plane,
        new THREE.Vector3(),
      );
    if (!start) return;
    Undo.initEdit({ groups });
    drag = {
      bone,
      view,
      axis,
      worldAxis,
      plane,
      start,
      origin,
      physics,
      rotating,
      project: Project,
      wasPreview,
      groups,
      originals: groups.map((g) => ({
        group: g,
        origin: g.origin.slice(),
        components: clone(g.lattice_components || {}),
      })),
      moved: false,
    };
  }
  function pointerMove(event) {
    if (!drag) return;
    if (Project !== drag.project) {
      endDrag(false);
      return;
    }
    const d = drag,
      point = rayForEvent(d.view, event).ray.intersectPlane(
        d.plane,
        new THREE.Vector3(),
      );
    if (!point) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    let delta = point.clone().sub(d.start);
    if (d.worldAxis && !d.rotating) {
      const amount = delta.dot(d.worldAxis);
      delta.copy(d.worldAxis).multiplyScalar(amount);
    }
    d.moved ||= delta.lengthSq() > 0.000001;
    for (const original of d.originals) {
      const bone = original.group;
      if (d.physics) {
        const p = clone(original.components.physics),
          localDelta = delta
            .clone()
            .applyQuaternion(
              bone.mesh.getWorldQuaternion(new THREE.Quaternion()).invert(),
            );
        if (d.rotating) {
          const a = d.start.clone().sub(d.origin).normalize(),
            b = point.clone().sub(d.origin).normalize(),
            angle = Math.atan2(d.worldAxis.dot(a.clone().cross(b)), a.dot(b));
          p.rotation ||= [0, 0, 0];
          p.rotation[d.axis] += (angle * 180) / Math.PI;
          d.moved ||= Math.abs(angle) > 0.00001;
        } else if (handleMode === "scale") {
          p.size ||= [1, 4, 1];
          if (d.axis >= 0)
            p.size[d.axis] = Math.max(
              0.01,
              p.size[d.axis] + localDelta.getComponent(d.axis),
            );
        } else p.position = add(p.position ?? [0, 4, 0], localDelta.toArray());
        bone.lattice_components = { ...clone(original.components), physics: p };
      }
    }
    Canvas.updateAll();
    updateEditor();
  }
  function endDrag(commit = true) {
    if (!drag) return;
    const d = drag;
    drag = null;
    let failure;
    try {
      if (commit && d.moved) validate(capture());
    } catch (error) {
      failure = error;
      commit = false;
    }
    if (!commit || !d.moved) Undo.cancelEdit(true);
    else {
      Undo.finishEdit("拖动 Lattice 配置手柄");
      Project.saved = false;
    }
    Canvas.updateAll();
    refreshConfig(true);
    rebuildEditor();
    if (d.wasPreview && commit && !preview) startPreview();
    if (failure) throw failure;
  }
  function configureSync() {
    if (!isApp) throw Error("自动同步需要 Blockbench 桌面版的本地文件权限");
    const project = Project,
      previous = syncConfigs.get(project) || {},
      directory = Blockbench.pickDirectory({
        title: "选择游戏 resourcepacks/lattice_live 目录",
        startpath: previous.directory,
      });
    if (!directory) return;
    new Dialog({
      id: "kasuga_live_sync",
      title: "保存后同步到游戏",
      form: {
        enabled: {
          type: "checkbox",
          label: "保存后自动同步",
          value: previous.enabled !== false,
        },
        resource: {
          type: "text",
          label: "游戏模型资源 ID",
          value: previous.resource || "lattice_live:models/preview.bbmodel",
        },
        format: {
          type: "select",
          label: "同步格式",
          value: previous.format || "project",
          options: {
            project: "bbmodel（推荐，纹理内嵌）",
            java_block: "Java 方块 / 物品 JSON",
            bedrock: "基岩版 .geo.json",
          },
        },
      },
      onConfirm(result) {
        guarded(() => {
          if (Project !== project) throw Error("项目已切换，请重新配置");
          const config = { ...result, directory };
          syncToGame(project, config);
          syncConfigs.set(project, config);
          persistSync(project);
          this.hide();
          refreshConfig(true);
        })();
      },
    }).show();
  }
  function syncKey(project) {
    return project?.save_path ? "lattice_live:" + project.save_path : null;
  }
  function persistSync(project) {
    const key = syncKey(project),
      config = syncConfigs.get(project);
    if (key && config) localStorage.setItem(key, JSON.stringify(config));
  }
  function restoreSync() {
    if (!Project || syncConfigs.has(Project) || !isApp) return;
    const key = syncKey(Project);
    if (!key) return;
    try {
      const config = JSON.parse(localStorage.getItem(key) || "null");
      if (config) syncConfigs.set(Project, config);
    } catch (error) {
      console.warn("[Lattice] Invalid local sync settings", error);
    }
  }
  function syncToGame(project, config = syncConfigs.get(project)) {
    if (!config) throw Error("先设置自动同步目录和游戏模型资源 ID");
    if (project !== Project) return;
    validate(capture());
    const format = config.format || "project";
    if (
      format === "project"
        ? !config.resource.endsWith(".bbmodel")
        : !config.resource.endsWith(".json")
    )
      throw Error("模型资源 ID 的扩展名与同步格式不一致");
    if (format === "java_block" && Format.id !== "java_block")
      throw Error("Java 同步需要 Java 方块 / 物品项目");
    if (format === "bedrock" && !Format.id.startsWith("bedrock"))
      throw Error("基岩同步需要基岩版项目");
    const nodeFs = require("fs"),
      nodePath = require("path"),
      model = Codecs[format].compile({ raw: true });
    const path = writeLivePack(nodeFs, nodePath, config, model);
    Blockbench.showQuickMessage(`已同步 ${config.resource}`);
    return path;
  }
  function installConfigUI() {
    const style = Blockbench.addCSS(`
      #panel_kasuga_components {padding:8px;overflow:auto;min-width:230px}
      #panel_kasuga_components .kasuga-row {display:flex;gap:5px;flex-wrap:wrap;margin:6px 0}
      #panel_kasuga_components .kasuga-row input {width:29%;min-width:0;flex:1}
      #panel_kasuga_components .kasuga-constant-toggles, #panel_kasuga_components .kasuga-mask-toggles {flex-wrap:nowrap;gap:4px;align-items:stretch}
      #panel_kasuga_components .kasuga-constant-toggles .kasuga-field, #panel_kasuga_components .kasuga-mask-toggles .kasuga-field {flex:1 1 0;min-width:0;margin:0;padding:4px 3px;border:1px solid var(--color-border);border-radius:3px;display:flex;align-items:center;gap:3px;white-space:nowrap}
      #panel_kasuga_components .kasuga-constant-toggles input, #panel_kasuga_components .kasuga-mask-toggles input {width:auto;flex:none;margin:0}
      #panel_kasuga_components .kasuga-constant-toggles .kasuga-label, #panel_kasuga_components .kasuga-mask-toggles .kasuga-label {margin:0;font-size:11px;overflow:hidden;text-overflow:ellipsis}
      #panel_kasuga_components .kasuga-ik-coordinate-disabled {opacity:.4;pointer-events:none}
      #panel_kasuga_components .kasuga-lib-ik-preview {display:flex;align-items:center;gap:8px;margin:0 0 6px;font-size:12px}
      #panel_kasuga_components .kasuga-lib-ik-preview label {margin:0;cursor:pointer}
      #panel_kasuga_components .kasuga-lib-ik-preview input {margin:0;flex:none}
      #panel_kasuga_components .kasuga-field {padding:6px 0;border-top:1px solid var(--color-border)}
      #panel_kasuga_components .kasuga-field.is-disabled {opacity:.4;pointer-events:none}
      #panel_kasuga_components .kasuga-dof-flag {display:inline-block;font-size:11px;padding:1px 6px;border:1px solid var(--color-border);opacity:.75}
      #panel_kasuga_components .kasuga-label {display:block;margin-bottom:5px;font-size:12px}
      #panel_kasuga_components .kasuga-label input {margin-right:6px}
      #panel_kasuga_components .kasuga-status {color:var(--color-accent);padding:6px 0;white-space:normal}
      #panel_kasuga_components .kasuga-hint {font-size:11px;opacity:.72;white-space:normal}
      #panel_kasuga_components details {margin:10px 0;border-top:1px solid var(--color-border);padding-top:8px}
      #panel_kasuga_components summary {cursor:pointer;font-size:12px;padding:4px 0}
      #panel_kasuga_components .kasuga-quick button {flex:1;min-height:32px;color:var(--color-accent)}
      #panel_kasuga_components select {max-width:100%;margin-right:5px}
      #panel_kasuga_components .kasuga-apply {position:sticky;bottom:0;background:var(--color-back);padding:6px 0}
      #panel_kasuga_components .kasuga-chain-icon {width:20px;height:20px;flex:0 0 20px;margin-top:2px}
      #panel_kasuga_components .kasuga-ik-fields {margin-left:calc(var(--indentation) * var(--indentation-offset));min-width:0}
      #panel_kasuga_components .kasuga-ik-fields fieldset {border:0;padding:0;margin:0;min-width:0}
      #panel_kasuga_components .kasuga-ik-fields > fieldset > legend {position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)}
      .kasuga-particle-palette .sp-palette {width:188px;overflow:visible;display:grid;grid-template-columns:repeat(6,28px);gap:2px}
      .kasuga-particle-palette .sp-palette-row {display:flex;clear:both}
      .kasuga-particle-palette .sp-thumb-el {position:relative;flex:none;float:none}
    `);
    configDisposers.push(() => style.delete());
    const outlinerStyle = Blockbench.addCSS(nativeIkOutlinerCss());
    configDisposers.push(() => outlinerStyle.delete());
    const tool = new Tool("kasuga_config_tool", {
      name: "Lattice 骨骼配置",
      icon: "account_tree",
      modes: ["kasuga_ik_mode", "kasuga_physics_mode"],
      transformerMode: "hidden",
      selectElements: false,
    });
    configDisposers.push(() => tool.delete());
    for (const mode of ["ik", "physics"])
      modes.push(
        new Mode(`kasuga_${mode}_mode`, {
          name: mode === "ik" ? "IK 配置模式" : "物理配置模式",
          icon: mode === "ik" ? "account_tree" : "sports_baseball",
          default_tool: tool.id,
          selectElements: false,
          condition: () => !!Project && !Format.image_editor,
          onSelect() {
            configMode = mode;
            refreshConfig(true);
          },
          onUnselect() {
            endDrag(false);
            picking = null;
            if (!preview?.libIk) stopPreview();
            disposeEditor();
          },
        }),
      );
    // Runtime plugin modes are added after Vue has observed the native mode list.
    if (Modes.vue)
      for (const mode of modes) {
        delete Modes.options[mode.id];
        Modes.vue.$set(Modes.options, mode.id, mode);
      }
    const outliner = Interface.Panels.outliner,
      oldCondition = outliner.condition;
    outliner.condition = () => inConfigMode() || Condition(oldCondition);
    configDisposers.push(() => {
      outliner.condition = oldCondition;
    });
    configPanel = new Panel("kasuga_components", {
      name: "Lattice 骨骼组件",
      icon: "tune",
      condition: () => !!Project && (inConfigMode() || Modes.edit),
      resizable: true,
      growable: true,
      expand_button: true,
      default_position: { slot: "left_bar", height: 600, sidebar_index: 0 },
      min_height: 240,
    });
    const addDomListener = (type, fn) => {
      document.addEventListener(type, fn, true);
      configDisposers.push(() => document.removeEventListener(type, fn, true));
    };
    addDomListener("pointerdown", (event) =>
      panelGuard(() => pointerDown(event)),
    );
    addDomListener("pointermove", (event) =>
      panelGuard(() => pointerMove(event)),
    );
    addDomListener("pointerup", (event) => {
      if (drag) {
        event.preventDefault();
        event.stopImmediatePropagation();
        panelGuard(() => endDrag(true));
      }
    });
    addDomListener("pointercancel", () => panelGuard(() => endDrag(false)));
    addDomListener("keydown", (event) => {
      if (event.key === "Escape" && (picking || drag)) {
        event.preventDefault();
        event.stopImmediatePropagation();
        picking = null;
        endDrag(false);
        refreshConfig(true);
      }
    });
    const blur = () => panelGuard(() => endDrag(false));
    window.addEventListener("blur", blur);
    configDisposers.push(() => window.removeEventListener("blur", blur));
    listen(Blockbench, "update_selection", () => {
      if (!Project || drag) return;
      ikTargetMarkersSuppressed = false;
      if (picking) {
        const candidate = selectedBones().find(
          (g) => !picking.bones.includes(g.uuid),
        );
        if (candidate) {
          acceptBonePick(candidate);
          return;
        }
      }
      if (ikSelectionSyncing) {
        // Tree -> native outliner selection: keep the mounted tree (inline rename
        // focus and panel scroll) and only refresh the arrow overlay.
        updateIkArrows();
        return;
      }
      const synced = syncLibIkSelectionFromOutliner();
      const previousKey = selectionKey;
      refreshConfig();
      if (synced && selectionKey === previousKey) libIkSelectionSync?.flush();
      updateIkArrows();
    });
    for (const event of [
      "finished_edit",
      "undo",
      "redo",
      "select_project",
      "load_project",
    ])
      listen(Blockbench, event, () => {
        if (!drag && !picking && !committingLibIk) {
          restoreSync();
          refreshConfig(true);
        }
      });
    for (const event of ["unselect_project", "close_project"])
      listen(Blockbench, event, () => {
        picking = null;
        endDrag(false);
        disposeEditor();
        selectionKey = "";
      });
    for (const codec of [
      Codecs.project,
      Codecs.java_block,
      Codecs.bedrock,
    ].filter(Boolean)) {
      const old = codec.afterSave;
      const wrapped = function (...args) {
        const result = old.apply(this, args),
          project = Project;
        restoreSync();
        persistSync(project);
        if (syncConfigs.get(project)?.enabled)
          guarded(() => syncToGame(project))();
        return result;
      };
      codec.afterSave = wrapped;
      configDisposers.push(() => {
        if (codec.afterSave === wrapped) codec.afterSave = old;
      });
    }
    refreshConfig(true);
  }
  let lightDialog;
  function editLight() {
    const node = Locator.selected?.find((entry) => entry.lattice_light?.type);
    if (!node) throw Error("请先选中 Lattice 光源定位点。");
    stopPreview();
    validate(capture());
    lightDialog?.delete();
    const light = node.lattice_light;
    const colorpicker = new ColorPicker({id: "kasuga_light_color", name: "光源颜色", private: true, palette: true, value: light.color ?? "#ffffff"});
    colorpicker.jq.spectrum("option", "showAlpha", false);
    lightDialog = new Dialog({
      id: "kasuga_light", title: `光源 · ${node.name}`,
      form: {
        enabled: {label: "启用", type: "checkbox", value: light.enabled !== false},
        type: {label: "光源类型", type: "select", options: {point: "点光源", area: "矩形面光源", volumetric: "球形体积光"}, value: light.type ?? "point"},
        color: {label: "颜色 / HEX", type: "color", colorpicker, value: light.color ?? "#ffffff"},
        use_temperature: {label: "使用色温（覆盖颜色）", type: "checkbox", value: light.temperature !== undefined},
        temperature: {label: "色温（K）", type: "number", value: light.temperature ?? 6500, min: 1000, max: 40000},
        intensity: {label: "强度", type: "number", value: light.intensity ?? 4, min: 0, max: 1e6},
        range: {label: "作用半径（像素，16 = 1 方块）", type: "number", value: light.range ?? 256, min: .001, max: 1e6},
        width: {label: "面光宽度（像素）", type: "number", value: light.width ?? 16, min: .001, max: 1e6},
        height: {label: "面光高度（像素）", type: "number", value: light.height ?? 16, min: .001, max: 1e6},
        two_sided: {label: "面光双面发光（默认局部 +Z）", type: "checkbox", value: !!light.two_sided},
        density: {label: "体积介质密度（每方块）", type: "number", value: light.density ?? .08, min: 0, max: 100},
        anisotropy: {label: "体积散射各向异性", type: "number", value: light.anisotropy ?? 0, min: -.9, max: .9},
      },
      onConfirm(result) {
        guarded(() => {
          const {use_temperature, ...values} = result;
          values.color = typeof values.color === "string" ? values.color : values.color.toHexString();
          const next = {...light, ...values};
          if (!use_temperature) delete next.temperature;
          saveNode(node, "lattice_light", next, "编辑 Lattice 光源");
          this.hide();
        })();
      },
    });
    const oldDelete = lightDialog.delete;
    lightDialog.delete = function () { colorpicker.delete(); oldDelete.call(this); };
    lightDialog.show();
  }
  function addLight() {
    stopPreview();
    validate(capture());
    const parent = Group.first_selected;
    const objects = [];
    Undo.initEdit({elements: objects, outliner: true});
    const light = new Locator({name: "light", position: parent?.origin.slice() ?? [0, 0, 0],
      lattice_light: {type: "point", enabled: true, color: "#ffffff", intensity: 4, range: 256}})
      .addTo(parent || "root").init();
    objects.push(light);
    light.select();
    Undo.finishEdit("放置 Lattice 光源");
    Project.saved = false;
    editLight();
  }
  let emitterDialog;
  function editEmitter() {
    const node = Locator.selected?.find((l) => l.lattice_emitter?.particle);
    if (!node) throw Error("请先选中 Lattice 粒子源定位点。");
    stopPreview();
    validate(capture());
    const e = node.lattice_emitter,
      p = e.particle || {};
    emitterDialog?.hide();
    emitterDialog?.delete();
    const colorpicker = new ColorPicker({
      id: "kasuga_particle_color",
      name: "粒子颜色",
      private: true,
      palette: true,
      value: p.color ?? "#ff8844",
    });
    colorpicker.jq.spectrum("option", "showAlpha", false);
    colorpicker.jq.spectrum(
      "option",
      "containerClassName",
      "kasuga-particle-palette",
    );
    colorpicker.jq.spectrum("option", "palette", [
      ["#ffffff", "#aaaaaa", "#333333", "#ff8844", "#ff4444", "#ffdd55"],
      ["#55dd88", "#22aaff", "#6666ff", "#aa55ff", "#ff55cc", "#88eeee"],
    ]);
    const paletteNode = colorpicker.jq
      .spectrum("container")[0]
      .querySelector(".sp-palette");
    const flattenPalette = () => {
      const swatches = [...paletteNode.querySelectorAll(".sp-thumb-el")];
      if (swatches.every((swatch) => swatch.parentNode === paletteNode)) return;
      // Some host Spectrum builds parse their self-closing span template as nested swatches.
      // Normalize only our picker, using actual DOM nodes so every preset remains clickable.
      paletteNode.replaceChildren(
        ...swatches.map((swatch) => {
          const node = element("span", {
            className: swatch.className,
            title: swatch.title,
          });
          node.dataset.color = swatch.dataset.color;
          node.dataset.index = swatch.dataset.index;
          const inner = element("span", { className: "sp-thumb-inner" });
          inner.style.backgroundColor = swatch.dataset.color;
          node.append(inner);
          return node;
        }),
      );
    };
    const paletteObserver = new MutationObserver(flattenPalette);
    paletteObserver.observe(paletteNode, { childList: true });
    flattenPalette();
    emitterDialog = new Dialog({
      id: "kasuga_emitter",
      title: `粒子源 · ${node.name}`,
      form: {
        enabled: {
          label: "启用",
          type: "checkbox",
          value: e.enabled !== false,
        },
        rate: {
          label: "每秒发射数量",
          type: "number",
          value: e.rate ?? 20,
          min: 0,
          max: 10000,
        },
        max_particles: {
          label: "最大存活数",
          type: "number",
          value: e.max_particles ?? 256,
          min: 1,
          max: 4096,
        },
        space: {
          label: "粒子运动空间",
          type: "select",
          options: { world: "发射后独立运动", local: "跟随粒子源" },
          value: e.space ?? "world",
        },
        texture: {
          label: "游戏粒子纹理资源 ID",
          type: "text",
          value: p.texture ?? "",
        },
        lifetime: {
          label: "寿命（秒）",
          type: "number",
          value: p.lifetime ?? 1,
          min: 0.01,
          max: 60,
        },
        speed: {
          label: "速度（像素/秒）",
          type: "number",
          value: p.speed ?? 8,
          min: 0,
          max: 10000,
        },
        spread: {
          label: "喷射锥半角（度，+Y 方向）",
          type: "number",
          value: p.spread ?? 15,
          min: 0,
          max: 180,
        },
        size: {
          label: "粒子尺寸（像素）",
          type: "number",
          value: p.size ?? 1,
          min: 0.01,
          max: 256,
        },
        color: {
          label: "颜色 / 调色板（也可输入 HEX）",
          type: "color",
          colorpicker,
          value: p.color ?? "#ff8844",
        },
        gravity: {
          label: "加速度（像素/秒²）",
          type: "vector",
          dimensions: 3,
          value: p.gravity ?? [0, 0, 0],
        },
      },
      onConfirm(result) {
        guarded(() => {
          const { enabled, rate, max_particles, space, ...particle } = result;
          particle.color =
            typeof particle.color === "string"
              ? particle.color
              : particle.color.toHexString();
          saveNode(
            node,
            "lattice_emitter",
            {
              ...e,
              enabled,
              rate,
              max_particles,
              space,
              particle: { ...p, ...particle },
            },
            "编辑 Lattice 粒子源",
          );
          this.hide();
        })();
      },
    });
    const oldDelete = emitterDialog.delete;
    emitterDialog.delete = function () {
      paletteObserver.disconnect();
      colorpicker.delete();
      oldDelete.call(this);
    };
    emitterDialog.show();
  }
  function addEmitter() {
    stopPreview();
    validate(capture());
    const parent = Group.first_selected,
      objects = [];
    Undo.initEdit({ elements: objects, outliner: true });
    const l = new Locator({
      name: "particle_emitter",
      position: parent?.origin.slice() ?? [0, 0, 0],
      lattice_emitter: {
        enabled: true,
        rate: 20,
        max_particles: 256,
        space: "world",
        particle: {
          lifetime: 1,
          speed: 8,
          spread: 15,
          size: 1,
          color: "#ff8844",
          gravity: [0, 0, 0],
        },
      },
    })
      .addTo(parent || "root")
      .init();
    l.select();
    objects.push(l);
    Undo.finishEdit("新增 Lattice 粒子源");
    editEmitter();
  }
  function editJson() {
    stopPreview();
    const node = Group.first_selected || Locator.selected?.[0];
    if (!node) throw Error("请先选择骨骼或粒子源。");
    const property =
      node instanceof Group ? "lattice_components" : node.lattice_light?.type ? "lattice_light" : "lattice_emitter";
    new Dialog({
      id: "kasuga_json",
      title: "组件 JSON",
      form: {
        json: {
          type: "textarea",
          label: "高级参数（保留未知字段）",
          value: JSON.stringify(node[property] || {}, null, 2),
        },
      },
      onConfirm(result) {
        guarded(() => {
          saveNode(
            node,
            property,
            JSON.parse(result.json),
            "编辑 Lattice 组件 JSON",
          );
          this.hide();
        })();
      },
    }).show();
  }
  function stopPreview() {
    if (!preview) return;
    const old = preview;
    preview = null;
    ikTargetMarkersSuppressed = true;
    syncLibIkPreviewRow();
    old.restore();
    old.restoreHierarchy();
    old.overlay.removeFromParent
      ? old.overlay.removeFromParent()
      : old.overlay.parent?.remove(old.overlay);
    old.overlay.traverse((obj) => {
      obj.geometry?.dispose();
      if (obj.material) obj.material.dispose();
    });
    old.texture.dispose();
    updateIkArrows();
  }
  function startPreview() {
    if (preview) {
      stopPreview();
      return;
    }
    ikTargetMarkersSuppressed = false;
    const data = validate(capture()),
      project = Project,
      groups = new Map(groupList().map((g) => [g.uuid, g]));
    if (data.ik) {
      const reason = ikPreviewRejectReason(data.ik.asset);
      if (reason) throw Error(reason);
    }
    const libIk = !!data.ik;
    const hierarchy = [];
    // Java's editor keeps groups flat. Temporarily parent preview objects as a rig,
    // preserving their original scene parents and transforms for stop/export/Undo.
    if (!Format.bone_rig) {
      for (const node of [...groupList(), ...Outliner.elements])
        if (node.mesh) {
          const obj = node.mesh;
          hierarchy.push({
            node, origin: node.origin?.slice(), rotation: node.rotation?.slice(),
            obj,
            parent: obj.parent,
            position: obj.position.clone(),
            quaternion: obj.quaternion.clone(),
            scale: obj.scale.clone(),
          });
        }
      for (const node of [...groupList(), ...Outliner.elements])
        if (node.mesh) {
          const parent = sourceGroup(node);
          (parent?.mesh ?? Project.model_3d).add(node.mesh);
          if (node instanceof Group) node.mesh.position.fromArray(node.origin);
          if (parent)
            node.mesh.position.sub(
              new THREE.Vector3().fromArray(parent.origin),
            );
        }
    }
    const restoreHierarchy = () => {
      for (const item of hierarchy) {
        item.parent?.add(item.obj);
        item.obj.position.copy(item.position);
        item.obj.quaternion.copy(item.quaternion);
        item.obj.scale.copy(item.scale);
        item.obj.updateMatrixWorld(true);
      }
      // Native target/authoring edits made while previewing survive temporary rig teardown.
      for (const item of hierarchy) if ((item.origin && !item.origin.every((v, i) => v === item.node.origin[i])) ||
          (item.rotation && !item.rotation.every((v, i) => v === item.node.rotation[i]))) item.node.preview_controller?.updateTransform(item.node);
    };
    const overlay = new THREE.Group();
    overlay.name = "Lattice component preview";
    overlay.no_export = true;
    Canvas.scene.add(overlay);
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 32;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "white";
    ctx.beginPath();
    ctx.arc(16, 16, 15, 0, Math.PI * 2);
    ctx.fill();
    const texture = new THREE.CanvasTexture(canvas);
    const particles = new Map(),
      bodies = new Map(),
      poses = new Map();
    const lastPoses = new Map();
    const lightPreviews = [];
    for (const light of data.lights || []) {
      const node = locatorList().find((entry) => entry.uuid === light.id);
      const color = lightTint(light);
      const object = new THREE.Group();
      const geometry = light.type === "area" ? new THREE.PlaneGeometry(light.width ?? 16, light.height ?? 16)
        : new THREE.SphereGeometry(light.type === "volumetric" ? light.range ?? 256 : 2, 16, 10);
      object.add(new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({color, wireframe: true, transparent: true, opacity: .6, depthWrite: false})));
      object.add(new THREE.PointLight(color, light.intensity ?? 4, light.range ?? 256, 2));
      object.visible = light.enabled !== false;
      object.name = "Lattice light: " + light.id;
      overlay.add(object);
      lightPreviews.push({node, object});
    }
    for (const e of data.emitters) {
      const positions = new Float32Array((e.max_particles ?? 256) * 3),
        geometry = new THREE.BufferGeometry();
      geometry.setAttribute(
        "position",
        new THREE.BufferAttribute(positions, 3),
      );
      geometry.setDrawRange(0, 0);
      const material = new THREE.PointsMaterial({
        color: e.particle.color ?? "#ff8844",
        size: e.particle.size ?? 1,
        map: texture,
        transparent: true,
        alphaTest: 0.1,
        depthWrite: false,
        sizeAttenuation: true,
      });
      const points = new THREE.Points(geometry, material);
      points.frustumCulled = false;
      const viewport = new THREE.Vector2();
      points.onBeforeRender = (renderer, scene, camera) => {
        // THREE.Points omits the projection's focal scale; keep size in the
        // same model units as the game's billboard diameter, also in ortho views.
        const focal = Math.abs(camera.projectionMatrix.elements[5]);
        material.size = (e.particle.size ?? 1) * focal *
          (camera.isOrthographicCamera ? renderer.getSize(viewport).y * 0.5 : 1);
      };
      overlay.add(points);
      particles.set(e.id, {
        state: particleState(),
        points,
        locator: locatorList().find((l) => l.uuid === e.id),
      });
    }
    for (const b of data.bones) {
      const p = b.components?.physics;
      if (!p) continue;
      const size = p.size ?? [1, 4, 1];
      const geo =
        p.shape === "sphere"
          ? new THREE.SphereGeometry(size[0], 12, 8)
          : new THREE.BoxGeometry(
              size[0] * 2,
              p.shape === "capsule" ? size[1] + size[0] * 2 : size[1] * 2,
              size[2] * 2,
            );
      const mesh = new THREE.Mesh(
        geo,
        new THREE.MeshBasicMaterial({
          color: 0x51ccee,
          wireframe: true,
          transparent: true,
          opacity: 0.55,
        }),
      );
      overlay.add(mesh);
      bodies.set(b.id, { state: null, mesh });
    }
    const restore = () => {
      for (const [obj, pose] of poses) {
        if (libIk) {
          // Native tools may update position without replacing the preview rotation.
          if (obj.quaternion.equals(pose.appliedQ)) obj.quaternion.copy(pose.baseQ);
          if (obj.position.equals(pose.appliedP)) obj.position.copy(pose.baseP);
          obj.updateMatrixWorld(true);
        } else if (
          obj.quaternion.equals(pose.appliedQ) &&
          obj.position.equals(pose.appliedP)
        ) {
          obj.quaternion.copy(pose.baseQ);
          obj.position.copy(pose.baseP);
          obj.updateMatrixWorld(true);
        }
      }
      poses.clear();
    };
    const worldPosition = (obj) => obj.getWorldPosition(new THREE.Vector3());
    const runtimes = new Map(), diagnostics = new Map(), bindRotations = new Map();
    for (const g of groups.values()) if (g.mesh) bindRotations.set(g.uuid, g.mesh.quaternion.toArray());
    const targetIds = new Set(data.ik ? data.ik.asset.targets.map(t => data.ik.role_bindings[t.source_role]) : []);
    const worldPose = (obj) => ({position: obj.getWorldPosition(new THREE.Vector3()).multiplyScalar(1 / IK_PIXELS_PER_BLOCK).toArray(),
      orientation: obj.getWorldQuaternion(new THREE.Quaternion()).toArray(), scale: obj.getWorldScale(new THREE.Vector3()).x});
    const syncHierarchy = () => {
      if (Format.bone_rig) return;
      for (const {node, obj} of hierarchy) {
        const parent = sourceGroup(node), expected = parent?.mesh ?? Project.model_3d;
        if (obj.parent !== expected) expected.add(obj);
        if (node instanceof Group) { obj.position.fromArray(node.origin); if (parent) obj.position.sub(new THREE.Vector3().fromArray(parent.origin)); }
      }
    };
    const reapply = () => {
      syncHierarchy();
      for (const [obj, pose] of lastPoses) {
        if (!obj.quaternion.equals(pose.appliedQ)) {
          pose.baseQ.copy(obj.quaternion);
          obj.quaternion.multiply(pose.correctionQ);
          pose.appliedQ.copy(obj.quaternion);
        }
        if (!obj.position.equals(pose.appliedP)) {
          pose.baseP.copy(obj.position);
          if (pose.correctionP) obj.position.add(pose.correctionP);
          pose.appliedP.copy(obj.position);
        }
        poses.set(obj, pose);
        obj.updateMatrixWorld(true);
      }
      Canvas.scene.updateMatrixWorld(true);
    };
    function solveLibIk() {
      const ik = Project.lattice_metadata?.ik;
      if (!ik) { stopPreview(); return; }
      const start = performance.now();
      targetIds.clear(); ik.asset.targets.forEach(t => targetIds.add(ik.role_bindings[t.source_role]));
      for (const chain of ik.asset.chains) {
        const reject = ikPreviewRejectReason({ chains: [chain] });
        if (reject) {
          preview.validationError = reject;
          diagnostics.set(chain.id, { status: "INVALID_INPUT", message: reject });
          continue;
        }
        const effective = ikPreviewChain(chain);
        const links = effective.links.map(j => groups.get(ik.role_bindings[j.role])),
          tip = groups.get(ik.role_bindings[effective.effector_role])?.mesh,
          target = ik.asset.targets.find(t => t.id === effective.target_id), goalObject = groups.get(ik.role_bindings[target.source_role])?.mesh;
        if (!tip || !goalObject || links.some(g => !g?.mesh)) {
          preview.validationError = "IK role 绑定的 Group 已不存在";
          diagnostics.set(chain.id, { status: "INVALID_INPUT", message: preview.validationError });
          continue;
        }
        const key = links.map(g => g.uuid).join(":") + ":" + ik.role_bindings[effective.effector_role] +
          ":" + effective.links.map(j => ikJointVariables(j).map(v => v.kind[0] + v.axis).join(",")).join(":");
        let entry = runtimes.get(effective.id);
        if (!entry || entry.key !== key) {
          const locals = links.map(g => ({position: g.mesh.position.toArray().map(v => v / IK_PIXELS_PER_BLOCK), orientation: bindRotations.get(g.uuid).slice(), scale: g.mesh.scale.x}));
          const relative = links.at(-1).mesh.matrixWorld.clone().invert().multiply(tip.matrixWorld), p = new THREE.Vector3(), q = new THREE.Quaternion(), scale = new THREE.Vector3();
          relative.decompose(p, q, scale);
          entry = {key, runtime: createDlsRuntime(effective, locals, worldPose(links[0].mesh.parent), {position: p.multiplyScalar(1 / IK_PIXELS_PER_BLOCK).toArray(), orientation: q.toArray(), scale: scale.x}), corrections: null};
          runtimes.set(effective.id, entry);
        }
        const runtime = entry.runtime; runtime.configure(effective);
        Object.assign(runtime.rootParent, worldPose(links[0].mesh.parent));
        const relative = links.at(-1).mesh.matrixWorld.clone().invert().multiply(tip.matrixWorld), relativeP = new THREE.Vector3(),
          relativeQ = new THREE.Quaternion(), relativeScale = new THREE.Vector3();
        relative.decompose(relativeP, relativeQ, relativeScale);
        Object.assign(runtime.effectorRelative, {position: relativeP.multiplyScalar(1 / IK_PIXELS_PER_BLOCK).toArray(), orientation: relativeQ.toArray(), scale: relativeScale.x});
        const inputs = links.map((g, i) => {
          const obj = g.mesh, local = runtime.locals[i];
          local.position = obj.position.toArray().map(v => v / IK_PIXELS_PER_BLOCK); local.orientation = obj.quaternion.toArray(); local.scale = obj.scale.x;
          const input = obj.quaternion.clone(); if (entry.corrections) input.multiply(entry.corrections[i].quaternion);
          return input.toArray();
        });
        // Keep single-axis zero-seed extraction unchanged; spherical seeds retain their Euler branch.
        const reference = effective.links.some(j => ikRotationDofCount(j) > 1) ? runtime.lastValid ?? undefined : undefined;
        const seeds = runtime.extractSeed(inputs, reference);
        const constantActive = !!target.constant_channels && IK_MASK.some(key => target.constant_channels[key]),
          goalParentFrame = goalObject.parent ?? Project.model_3d,
          goalParentFrameWorld = constantActive && goalParentFrame ? worldPose(goalParentFrame) : identityPose(),
          goal = ikComputedTargetPoseWorld(worldPose(goalObject), target, goalParentFrameWorld);
        const geometryError = links.some(g => ![g.mesh.scale.x, g.mesh.scale.y, g.mesh.scale.z].every(v => Number.isFinite(v) && v > 0) ||
          Math.abs(g.mesh.scale.x - g.mesh.scale.y) > 1e-4 || Math.abs(g.mesh.scale.x - g.mesh.scale.z) > 1e-4)
          ? "IK local 必须使用有限正统一 scale" : "";
        let result;
        try {
          if (geometryError) result = {...diagnostics.get(effective.id), status: "INVALID_INPUT", angles: runtime.lastValid, message: geometryError};
          else result = runtime.solve(goal, target, seeds);
        } catch (error) {
          result = {...diagnostics.get(effective.id), status: "INVALID_INPUT", angles: runtime.lastValid, message: error.message};
        }
        if (result.angles) {
          // COMPOSE: base * inverse(base) * desired. Store only committed corrections.
          const corrections = links.map((g, i) => {
            const pose = poses.get(g.mesh);
            const desired = new THREE.Quaternion().fromArray(runtime.localRotation(i, result.angles));
            const correction = g.mesh.quaternion.clone().invert().multiply(desired);
            g.mesh.quaternion.multiply(correction);
            // The local slide is authored in block units; mesh position is pixel.
            const offset = new THREE.Vector3().fromArray(runtime.localTranslation(i, result.angles)).multiplyScalar(IK_PIXELS_PER_BLOCK);
            if (pose) { g.mesh.position.copy(pose.baseP).add(offset); pose.correctionP = offset; }
            g.mesh.updateMatrixWorld(true); return {quaternion: correction, offset};
          });
          if (result.status === "SATISFIED") entry.corrections = corrections;
          else if (entry.corrections) {
            // Failure replays the last committed correction; changed axes/limits cannot reinterpret it.
            links.forEach((g, i) => {
              const pose = poses.get(g.mesh);
              g.mesh.quaternion.copy(pose.baseQ).multiply(entry.corrections[i].quaternion);
              g.mesh.position.copy(pose.baseP).add(entry.corrections[i].offset);
              pose.correctionP = entry.corrections[i].offset;
              g.mesh.updateMatrixWorld(true);
            });
          }
        }
        if (result.status !== "SATISFIED") {
          // Runtime residuals describe the pose actually retained by KEEP_LAST_VALID.
          const actual = worldPose(tip), orientation = new THREE.Quaternion().fromArray(actual.orientation),
            tcp = new THREE.Vector3().fromArray(effective.effector_offset.position).multiplyScalar(actual.scale / IK_PIXELS_PER_BLOCK).applyQuaternion(orientation)
              .add(new THREE.Vector3().fromArray(actual.position));
          orientation.multiply(new THREE.Quaternion().fromArray(effective.effector_offset.orientation));
          const relative = new THREE.Quaternion().fromArray(goal.orientation).multiply(orientation.clone().invert()).normalize();
          if (relative.w < 0) relative.set(-relative.x, -relative.y, -relative.z, -relative.w);
          const sn = Math.hypot(relative.x, relative.y, relative.z), factor = sn < 1e-12 ? 0 : 2 * Math.atan2(sn, Math.abs(relative.w)) / sn,
            error = [goal.position[0] - tcp.x, goal.position[1] - tcp.y, goal.position[2] - tcp.z, relative.x * factor, relative.y * factor, relative.z * factor];
          let ep = 0, er = 0;
          error.forEach((v, i) => { if (target.mask[IK_MASK[i]] && target.weights[i < 3 ? "position" : "orientation"] > 0) { if (i < 3) ep += v * v; else er += v * v; } });
          result = {...result, candidatePositionResidual: result.positionResidual, candidateOrientationResidual: result.orientationResidual,
            positionResidual: Math.sqrt(ep), orientationResidual: Math.sqrt(er), position: tcp.toArray(), orientation: orientation.toArray()};
        }
        diagnostics.set(chain.id, result);
      }
      for (const id of runtimes.keys()) if (!ik.asset.chains.some(c => c.id === id)) runtimes.delete(id);
      for (const id of diagnostics.keys()) if (!ik.asset.chains.some(c => c.id === id)) diagnostics.delete(id);
      preview.solveMilliseconds = performance.now() - start;
      if (libIkVue && performance.now() - (preview.statusTime || 0) > 250) {
        // Successful chains stay silent; failures show a native icon on the row.
        const solveStatus = Object.fromEntries([...diagnostics].map(([id, r]) => [id, {
          status: r.status,
          message: r.message || "",
          text: r.message || `${r.status} · p=${r.positionResidual?.toFixed(6) ?? "—"} block · R=${r.orientationResidual?.toFixed(6) ?? "—"} rad`,
        }]));
        // Assigning on every tick would re-render the tree at 4 Hz.
        if (JSON.stringify(solveStatus) !== JSON.stringify(libIkVue.solveStatus)) libIkVue.solveStatus = solveStatus;
        preview.statusTime = performance.now();
      }
    }
    const applyWorldRotation = (obj, q) => {
      const parentQ =
        obj.parent?.getWorldQuaternion(new THREE.Quaternion()) ??
        new THREE.Quaternion();
      obj.quaternion.premultiply(
        parentQ.clone().invert().multiply(q).multiply(parentQ),
      );
      obj.updateMatrixWorld(true);
    };
    let last = performance.now(),
      accumulator = 0;
    const tick = (fixedDelta) => {
      if (Project !== project) {
        stopPreview();
        return;
      }
      const now = performance.now(),
        dt = Math.max(0, Math.min(fixedDelta ?? (now - last) / 1000, 0.1));
      last = now;
      accumulator = Math.min(accumulator + dt, 0.1);
      restore();
      if (libIk) syncHierarchy();
      for (const g of groups.values()) {
        const obj = g.mesh;
        if (obj && !targetIds.has(g.uuid))
          poses.set(obj, {
            baseQ: obj.quaternion.clone(),
            baseP: obj.position.clone(),
            appliedQ: obj.quaternion.clone(),
            appliedP: obj.position.clone(),
          });
      }
      Canvas.scene.updateMatrixWorld(true);
      if (libIk) solveLibIk();
      if (!preview) return;
      const solveIk = (b, goal) => {
        const ik = b.components?.ik;
        if (!ik) return;
        const end = groups.get(b.id)?.mesh,
          target = groups.get(ik.target)?.mesh;
        if (!end || !target) return;
        const destination = goal || worldPosition(target);
        let previousResidual = Infinity;
        for (let n = 0; n < (ik.iterations ?? 32); n++) {
          const residual = worldPosition(end).distanceTo(destination);
          if (residual < (ik.tolerance ?? 0.01) ||
              Math.abs(previousResidual - residual) < (ik.tolerance ?? 0.01) * 0.01) break;
          previousResidual = residual;
          for (const link of [...ik.links].reverse()) {
            if (link.min?.every((v, i) => v === 0 && link.max?.[i] === 0)) continue;
            const obj = groups.get(link.bone)?.mesh;
            if (!obj) continue;
            const origin = worldPosition(obj),
              a = worldPosition(end).sub(origin),
              t = destination.clone().sub(origin);
            if (a.lengthSq() < 1e-12 || t.lengthSq() < 1e-12) continue;
            a.normalize();
            t.normalize();
            let q = new THREE.Quaternion().setFromUnitVectors(a, t),
              angle = 2 * Math.acos(Math.min(1, Math.abs(q.w))),
              max = ((ik.max_step ?? 45) * Math.PI) / 180;
            if (angle > max) q = new THREE.Quaternion().slerp(q, max / angle);
            applyWorldRotation(obj, q);
            if (link.min) {
              const base = poses.get(obj).baseQ,
                relative = base.clone().invert().multiply(obj.quaternion),
                euler = new THREE.Euler().setFromQuaternion(relative, "XYZ");
              ["x", "y", "z"].forEach(
                (axis, i) =>
                  (euler[axis] = Math.max(
                    (link.min[i] * Math.PI) / 180,
                    Math.min((link.max[i] * Math.PI) / 180, euler[axis]),
                  )),
              );
              obj.quaternion
                .copy(base)
                .multiply(new THREE.Quaternion().setFromEuler(euler));
              obj.updateMatrixWorld(true);
            }
          }
        }
      };
      const closed = new Set((data.diamonds || []).flatMap((d) => [d.first, d.second]));
      for (const bone of data.bones) if (!closed.has(bone.id)) solveIk(bone);
      for (const diamond of data.diamonds || []) {
        const first = data.bones.find((b) => b.id === diamond.first),
          second = data.bones.find((b) => b.id === diamond.second),
          a = groups.get(first.id).mesh, b = groups.get(second.id).mesh,
          goal = worldPosition(groups.get(first.components.ik.target).mesh)
            .add(worldPosition(groups.get(second.components.ik.target).mesh)).multiplyScalar(0.5);
        for (let i = 0; i < (diamond.iterations ?? 64); i++) {
          solveIk(first, goal);
          solveIk(second, goal);
          const p = worldPosition(a), q = worldPosition(b);
          if (p.distanceTo(q) <= (diamond.tolerance ?? 0.01)) break;
          goal.copy(p).add(q).multiplyScalar(0.5);
        }
      }
      const steps = Math.min(12, Math.floor((accumulator + 1e-9) * 120));
      accumulator -= steps / 120;
      for (const b of data.bones) {
        const p = b.components?.physics,
          body = bodies.get(b.id),
          obj = groups.get(b.id)?.mesh;
        if (!p || !obj) continue;
        const offset = new THREE.Vector3().fromArray(p.position ?? [0, 4, 0]);
        if (offset.lengthSq() < 1e-9) offset.set(0, 4, 0);
        const origin = worldPosition(obj),
          target = obj.localToWorld(offset.clone());
        if (!body.state)
          body.state = { position: target.toArray(), velocity: [0, 0, 0] };
        if (p.mode !== "kinematic") {
          for (let n = 0; n < steps; n++)
            springStep(body.state, target.toArray(), p, 1 / 120);
          const dir = new THREE.Vector3()
            .fromArray(body.state.position)
            .sub(origin);
          if (dir.lengthSq() > 1e-12)
            applyWorldRotation(
              obj,
              new THREE.Quaternion().setFromUnitVectors(
                target.sub(origin).normalize(),
                dir.normalize(),
              ),
            );
        } else {
          body.state.position = target.toArray();
          body.state.velocity = [0, 0, 0];
        }
        body.mesh.position.copy(
          obj.localToWorld(
            new THREE.Vector3().fromArray(p.position ?? [0, 0, 0]),
          ),
        );
        body.mesh.quaternion
          .copy(obj.getWorldQuaternion(new THREE.Quaternion()))
          .multiply(
            new THREE.Quaternion().setFromEuler(
              new THREE.Euler(
                ...(p.rotation ?? [0, 0, 0]).map((v) => (v * Math.PI) / 180),
                "ZYX",
              ),
            ),
          );
      }
      Canvas.scene.updateMatrixWorld(true);
      for (const {node, object} of lightPreviews) {
        if (!node?.mesh) { object.visible = false; continue; }
        object.position.copy(node.mesh.getWorldPosition(new THREE.Vector3()));
        object.quaternion.copy(node.mesh.getWorldQuaternion(new THREE.Quaternion()));
      }
      for (const e of data.emitters) {
        const entry = particles.get(e.id),
          locator = entry.locator;
        if (!locator?.mesh) continue;
        const matrix = locator.mesh.matrixWorld,
          rotation = locator.mesh.getWorldQuaternion(new THREE.Quaternion());
        for (let n = 0; n < steps; n++)
          stepParticles(entry.state, e, 1 / 120, Math.random, (p) => {
            if (e.space !== "local") {
              p.position = new THREE.Vector3()
                .fromArray(p.position)
                .applyMatrix4(matrix)
                .toArray();
              p.velocity = new THREE.Vector3()
                .fromArray(p.velocity)
                .applyQuaternion(rotation)
                .toArray();
            }
            return p;
          });
        const positions = entry.points.geometry.attributes.position;
        entry.state.particles.forEach((p, i) => {
          const point = new THREE.Vector3().fromArray(p.position);
          if (e.space === "local") point.applyMatrix4(matrix);
          positions.setXYZ(i, point.x, point.y, point.z);
        });
        positions.needsUpdate = true;
        entry.points.geometry.setDrawRange(0, entry.state.particles.length);
      }
      for (const [obj, pose] of poses) {
        pose.appliedQ.copy(obj.quaternion);
        pose.appliedP.copy(obj.position);
        if (libIk) pose.correctionQ = pose.baseQ.clone().invert().multiply(pose.appliedQ);
      }
      if (libIk) {
        lastPoses.clear();
        for (const [obj, pose] of poses) lastPoses.set(obj, pose);
      }
    };
    let solvedFrame = -1;
    const prepareRender = () => {
      if (solvedFrame !== previewFrame) {
        tick();
        solvedFrame = previewFrame;
      } else reapply();
    };
    preview = {
      project,
      overlay,
      texture,
      restore,
      restoreHierarchy,
      tick,
      data,
      libIk, runtimes, diagnostics, poses, syncHierarchy, reapply, prepareRender, validationError: "", solveMilliseconds: 0,
    };
    if (libIkVue) libIkVue.previewActive = libIk;
    syncLibIkPreviewRow();
    if (libIk) prepareRender(); else tick();
  }
  function listen(target, event, callback) {
    target.on(event, callback);
    listeners.push(() => target.removeListener(event, callback));
  }
  Plugin.register("kasuga_model_components", {
    title: "Lattice Model Components",
    author: "Lattice contributors",
    description:
      "Lattice：骨骼 IK、物理、粒子源、可调色光源与 Blockbench 预览；三种 Minecraft JSON 格式内嵌组件。",
    icon: "account_tree",
    version: "0.5.0",
    min_version: "4.12.0",
    variant: "both",
    tags: [
      "Minecraft: Java Edition",
      "Minecraft: Bedrock Edition",
      "Animation",
    ],
    onload() {
      if (actions.length) return;
      originalJavaLocators = Formats.java_block.locators;
      Formats.java_block.locators = true;
      properties.push(
        new Property(Group, "object", "lattice_components", {
          default: () => ({}),
        }),
        // ik_role lives inside this registered object: native merge/copy/Undo preserves it.
        new Property(Group, "object", "lattice_bone", { default: () => ({}) }),
        new Property(Locator, "object", "lattice_emitter", {
          default: () => ({}),
        }),
        new Property(Locator, "object", "lattice_light", {default: () => ({})}),
      );
      installConfigUI();
      listen(Blockbench, "create_undo_save", ({save,aspects}) => {
        if (aspects.lattice_metadata) {
          save.lattice_metadata = clone(Project.lattice_metadata || {});
          save.lattice_ik_hydration_error = Project.lattice_ik_hydration_error;
        }
      });
      listen(Blockbench, "load_undo_save", ({save}) => {
        if (save.lattice_metadata) {
          Project.lattice_metadata = clone(save.lattice_metadata);
          Project.lattice_ik_hydration_error = save.lattice_ik_hydration_error;
        }
      });
      for (const [id, name, icon, fn] of [
        ["kasuga_ik", "Lattice：编辑 IK", "account_tree", editIk],
        [
          "kasuga_physics",
          "Lattice：编辑物理骨骼",
          "sports_baseball",
          editPhysics,
        ],
        ["kasuga_add_emitter", "Lattice：新增粒子源", "flare", addEmitter],
        ["kasuga_edit_emitter", "Lattice：编辑粒子源", "tune", editEmitter],
        ["kasuga_add_light", "Lattice：放置光源", "lightbulb", addLight],
        ["kasuga_edit_light", "Lattice：编辑光源", "tune", editLight],
        ["kasuga_component_json", "Lattice：组件 JSON", "code", editJson],
        [
          "kasuga_preview",
          "Lattice：开始 / 停止预览",
          "play_arrow",
          startPreview,
        ],
      ]) {
        const action = new Action(id, {
          name,
          icon,
          condition: () => !!Project,
          click: guarded(fn),
        });
        actions.push(action);
        MenuBar.addAction(action, "tools");
      }
      for (const [id, kind] of [
        ["project", "bbmodel"],
        ["java_block", "java"],
        ["bedrock", "bedrock"],
      ])
        if (Codecs[id]) {
          const codec = Codecs[id], compile = codec.compile;
          const compileWithoutPreview = function (...args) {
            const running = preview?.libIk && preview.project === Project ? preview : null;
            if (running) { running.restore(); running.restoreHierarchy(); }
            try { return compile.apply(this, args); }
            finally { if (running && preview === running) running.reapply(); }
          };
          codec.compile = compileWithoutPreview;
          listeners.push(() => { if (codec.compile === compileWithoutPreview) codec.compile = compile; });
          // Compile errors deliberately propagate: silently exporting broken references loses authored data.
          listen(Codecs[id], "compile", (event) => exportModel(kind, event));
          listen(
            Codecs[id],
            "parsed",
            guarded((event) => {
              const data = readExtension(event.model, kind);
              if (data) hydrate(data, kind);
            }),
          );
        }
      // Preview.render always precedes renderer.render, including direct tool renders.
      // Hook the draw boundary so a native transform reset can never reach the screen.
      const render = Preview.prototype.render;
      const renderWithLibIk = function (...args) {
        if (preview?.libIk) {
          if (preview.project !== Project) stopPreview();
          else if (preview.manual) preview.reapply();
          else preview.prepareRender();
          updateEditor();
        }
        updateIkArrows();
        return render.apply(this, args);
      };
      Preview.prototype.render = renderWithLibIk;
      listeners.push(() => { if (Preview.prototype.render === renderWithLibIk) Preview.prototype.render = render; });
      listen(
        Blockbench,
        "render_frame",
        guarded(() => {
          previewFrame++;
          if (preview && !preview.libIk && !preview.manual && !(Animator.open && Timeline.playing)) preview.tick();
          if (!preview?.libIk) updateEditor();
          updateIkArrows();
        }),
      );
      listen(
        Blockbench,
        "display_animation_frame",
        guarded(() => {
          if (preview && !preview.libIk && !preview.manual) preview.tick();
        }),
      );
      for (const event of [
        "unselect_project",
        "close_project",
        "select_project",
        "convert_format",
      ])
        listen(Blockbench, event, stopPreview);
      for (const event of ["undo", "redo", "init_edit"]) listen(Blockbench, event, () => {
        // Group Undo stores authored fields, never mesh quaternions. Keep the correction
        // until the next draw boundary instead of exposing a bare pose during interaction.
        if (!preview?.libIk) stopPreview();
      });
      // Available for console diagnostics and repeatable real-host smoke tests; not persisted.
      window.KasugaModelComponents = {
        ...api,
        capture,
        startPreview,
        stopPreview,
        hydrate,
        exportModel,
        addLight,
        editLight,
        enterConfigMode,
        refreshConfig,
        createLibIk, commitLibIk, renderLibIk,
        updateIkArrows, clearIkArrows,
        beginBonePick,
        commitConfig,
        syncToGame,
        get configPanel() {
          return configPanel;
        },
        get editor() {
          return editor;
        },
        get panelState() {
          return panelState;
        },
        get preview() {
          return preview;
        },
      };
    },
    onunload() {
      disposeCoordinateToolbars();
      destroyLibIkUI();
      disposeLibIkBar();
      lightDialog?.hide();
      lightDialog?.delete();
      lightDialog = null;
      emitterDialog?.hide();
      emitterDialog?.delete();
      emitterDialog = null;
      endDrag(false);
      picking = null;
      modes.splice(0).forEach((mode) => {
        mode.delete();
        KeybindItem.prototype.delete.call(mode);
        if (Keybinds.extra[mode.id] === mode) delete Keybinds.extra[mode.id];
      });
      disposeEditor();
      configPanel?.delete();
      configPanel = null;
      libIkPreviewInput = null;
      configDisposers
        .splice(0)
        .reverse()
        .forEach((dispose) => dispose());
      stopPreview();
      listeners.splice(0).forEach((dispose) => dispose());
      clearIkArrows();
      Formats.java_block.locators = originalJavaLocators;
      actions.splice(0).forEach((action) => action.delete());
      properties.splice(0).forEach((property) => property.delete());
      delete window.KasugaModelComponents;
    },
  });
})();
