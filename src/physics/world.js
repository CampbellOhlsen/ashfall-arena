// Rigid body physics for crates, barrels, dropped weapons, and player push bodies.
// Uses cannon-es, with a heightfield for the uneven ground and cylinders for pillars/dais.
import * as CANNON from 'cannon-es';
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { PILLARS, ARENA, baseGround, groundHeight } from '../shared/config.js';
import { createLitMaterial } from '../gfx/materials.js';
import { buildWeaponLOD } from '../gfx/weapons.js';

const GROUP_WORLD = 1;
const GROUP_PLAYER = 2;
const GROUP_PROP = 4;
const GROUP_RAGDOLL = 8;

const CRATE_HALF = 0.375;
const CRATE_SIZE = 0.75;
const BARREL_R = 0.36;
const BARREL_H = 0.88;

const _q = new THREE.Quaternion();
const _m4 = new THREE.Matrix4();
const _oneScale = new THREE.Vector3(1, 1, 1);
const _zeroScale = new THREE.Vector3(0, 0, 0);
// Fixed simulation step shared by every display refresh rate.
const STEP = 1 / 30;

function mergeAll(list) {
  const g = mergeGeometries(list, false);
  return g || list[0];
}

export class PhysicsWorld {
  constructor({ scene, arena, lib, csm, weaponMats }) {
    this.scene = scene;
    this.arena = arena;
    this.lib = lib;
    this.csm = csm;
    this.weaponMats = weaponMats;
    this.lite = arena?.tier === 'low';

    const world = new CANNON.World({ gravity: new CANNON.Vec3(0, -19.5, 0) });
    world.broadphase = new CANNON.SAPBroadphase(world);
    world.allowSleep = true;
    world.solver.iterations = 7;
    world.solver.tolerance = 0.002;
    this.world = world;

    this.matWorld = new CANNON.Material('world');
    this.matProp = new CANNON.Material('prop');
    this.matPlayer = new CANNON.Material('player');
    this.matRagdoll = new CANNON.Material('ragdoll');
    world.addContactMaterial(new CANNON.ContactMaterial(this.matWorld, this.matProp, { friction: 0.58, restitution: 0.12 }));
    world.addContactMaterial(new CANNON.ContactMaterial(this.matProp, this.matProp, { friction: 0.45, restitution: 0.18 }));
    world.addContactMaterial(new CANNON.ContactMaterial(this.matPlayer, this.matProp, { friction: 0.1, restitution: 0.02 }));
    world.addContactMaterial(new CANNON.ContactMaterial(this.matWorld, this.matRagdoll, { friction: 0.72, restitution: 0.02 }));
    world.addContactMaterial(new CANNON.ContactMaterial(this.matProp, this.matRagdoll, { friction: 0.5, restitution: 0.06 }));

    this._buildStatic();
    this._buildMaterials();
    this.props = [];
    this.propMeshes = {};
    this._buildProps();
    this._buildPropMeshes();
    this.drops = [];
    this.playerBodies = new Map();
    this.ragdolls = new Map();
    this.maxDrops = 10;
    this.dropLife = 22;
    this.accum = 0;
  }

  _buildStatic() {
    const w = this.world;

    // Heightfield for baseGround: local x -> world x, local y -> world -z, height -> world y.
    const N = 48;
    const ES = ARENA.groundSize / N;
    const half = ARENA.groundSize / 2;
    const data = [];
    for (let i = 0; i <= N; i++) {
      const col = [];
      for (let j = 0; j <= N; j++) {
        const x = -half + i * ES;
        const z = half - j * ES;
        col.push(baseGround(x, z));
      }
      data.push(col);
    }
    const hf = new CANNON.Heightfield(data, { elementSize: ES });
    const groundBody = new CANNON.Body({ mass: 0, material: this.matWorld, collisionFilterGroup: GROUP_WORLD, collisionFilterMask: -1 });
    groundBody.addShape(hf);
    groundBody.position.set(-half, 0, half);
    groundBody.quaternion.setFromEuler(-Math.PI / 2, 0, 0);
    w.addBody(groundBody);
    this.groundBody = groundBody;

    // Dais steps as solid cylinders.
    const d = ARENA.dais;
    const top = new CANNON.Body({ mass: 0, material: this.matWorld, collisionFilterGroup: GROUP_WORLD, collisionFilterMask: -1 });
    top.addShape(new CANNON.Cylinder(d.topRadius, d.topRadius, d.topHeight, 24));
    top.position.set(0, d.topHeight / 2, 0);
    w.addBody(top);
    const step = new CANNON.Body({ mass: 0, material: this.matWorld, collisionFilterGroup: GROUP_WORLD, collisionFilterMask: -1 });
    step.addShape(new CANNON.Cylinder(d.stepRadius, d.stepRadius, d.stepHeight, 24));
    step.position.set(0, d.stepHeight / 2, 0);
    w.addBody(step);

    // Pillars.
    for (const p of PILLARS) {
      const body = new CANNON.Body({ mass: 0, material: this.matWorld, collisionFilterGroup: GROUP_WORLD, collisionFilterMask: -1 });
      body.addShape(new CANNON.Cylinder(p.r, p.r + 0.06, 8, 12));
      body.position.set(p.x, baseGround(p.x, p.z) + 4, p.z);
      w.addBody(body);
    }

    // Invisible outer rim keeps props inside the ruins.
    const SEG = 16;
    for (let i = 0; i < SEG; i++) {
      const a0 = (i / SEG) * Math.PI * 2;
      const a1 = ((i + 1) / SEG) * Math.PI * 2;
      const ax = Math.sin(a0) * 21.2;
      const az = Math.cos(a0) * 21.2;
      const bx = Math.sin(a1) * 21.2;
      const bz = Math.cos(a1) * 21.2;
      const len = Math.hypot(bx - ax, bz - az) + 0.25;
      const body = new CANNON.Body({ mass: 0, material: this.matWorld, collisionFilterGroup: GROUP_WORLD, collisionFilterMask: -1 });
      body.addShape(new CANNON.Box(new CANNON.Vec3(0.25, 1.4, len / 2)));
      body.position.set((ax + bx) / 2, 1.4, (az + bz) / 2);
      body.quaternion.setFromAxisAngle(new CANNON.Vec3(0, 1, 0), Math.atan2(bx - ax, bz - az));
      w.addBody(body);
    }
  }

  _buildMaterials() {
    const lib = this.lib;
    const csm = this.csm;
    const wood = lib.wood;
    // One vertex-coloured material covers crates and barrels, so every prop is a single draw.
    this.materials = {
      prop: createLitMaterial(
        {
          map: wood.map,
          normalMap: wood.normalMap,
          roughnessMap: wood.roughnessMap,
          normalScale: new THREE.Vector2(1.1, 1.1),
          roughness: 1.0,
          metalness: 0.22,
          vertexColors: true,
          envMapIntensity: 0.35,
        },
        csm,
        { lite: this.lite },
      ),
    };
    this.propGeos = {
      crate: this._buildCrateGeometry(),
      barrel: this._buildBarrelGeometry(),
    };
  }

  _tintPart(geo, r, g, b) {
    const count = geo.attributes.position.count;
    const colors = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) {
      colors[i * 3] = r;
      colors[i * 3 + 1] = g;
      colors[i * 3 + 2] = b;
    }
    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    return geo;
  }

  _mergePropParts(parts) {
    const geos = parts.map((g) => {
      const n = g.index ? g.toNonIndexed() : g;
      for (const name of Object.keys(n.attributes)) {
        if (!['position', 'normal', 'uv', 'color'].includes(name)) n.deleteAttribute(name);
      }
      if (!n.attributes.normal) n.computeVertexNormals();
      if (!n.attributes.color) this._tintPart(n, 1, 1, 1);
      return n;
    });
    const merged = mergeAll(geos);
    for (const g of geos) if (g !== merged) g.dispose();
    return merged;
  }

  _buildCrateGeometry() {
    const parts = [];
    const t = 0.065;
    const h = CRATE_SIZE / 2;
    const wood = [1.0, 0.96, 0.9];
    const frame = [0.42, 0.33, 0.25];
    const iron = [0.3, 0.32, 0.36];
    parts.push(this._tintPart(new THREE.BoxGeometry(CRATE_SIZE, CRATE_SIZE, CRATE_SIZE), ...wood));
    // Corner posts.
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        const g = new THREE.BoxGeometry(t, CRATE_SIZE + 0.01, t);
        g.translate(sx * (h - t / 2 + 0.012), 0, sz * (h - t / 2 + 0.012));
        parts.push(this._tintPart(g, ...frame));
      }
    }
    // Horizontal rails.
    for (const sy of [-1, 1]) {
      for (const sz of [-1, 1]) {
        const g = new THREE.BoxGeometry(CRATE_SIZE + 0.01, t, t);
        g.translate(0, sy * (h - t / 2 + 0.012), sz * (h - t / 2 + 0.012));
        parts.push(this._tintPart(g, ...frame));
      }
      for (const sx of [-1, 1]) {
        const g = new THREE.BoxGeometry(t, t, CRATE_SIZE + 0.01);
        g.translate(sx * (h - t / 2 + 0.012), sy * (h - t / 2 + 0.012), 0);
        parts.push(this._tintPart(g, ...frame));
      }
    }
    // Diagonal braces on the four side faces.
    for (const sz of [-1, 1]) {
      const g = new THREE.BoxGeometry(0.055, 0.86, 0.035);
      g.rotateZ(sz * 0.78);
      g.translate(0, 0, sz * (h + 0.009));
      parts.push(this._tintPart(g, ...frame));
    }
    for (const sx of [-1, 1]) {
      const g = new THREE.BoxGeometry(0.035, 0.86, 0.055);
      g.rotateX(sx * 0.78);
      g.translate(sx * (h + 0.009), 0, 0);
      parts.push(this._tintPart(g, ...frame));
    }
    // Iron straps.
    for (const sy of [-0.21, 0.21]) {
      for (const sz of [-1, 1]) {
        const g = new THREE.BoxGeometry(CRATE_SIZE + 0.026, 0.055, 0.022);
        g.translate(0, sy, sz * (h + 0.022));
        parts.push(this._tintPart(g, ...iron));
      }
      for (const sx of [-1, 1]) {
        const g = new THREE.BoxGeometry(0.022, 0.055, CRATE_SIZE + 0.026);
        g.translate(sx * (h + 0.022), sy, 0);
        parts.push(this._tintPart(g, ...iron));
      }
    }
    return this._mergePropParts(parts);
  }

  _buildBarrelGeometry() {
    const parts = [];
    parts.push(this._tintPart(new THREE.CylinderGeometry(BARREL_R, BARREL_R * 0.9, BARREL_H, 14, 1, false), 0.98, 0.93, 0.88));
    for (const y of [-0.31, 0.0, 0.31]) {
      const g = new THREE.TorusGeometry(BARREL_R * 0.975, 0.028, 5, 14);
      g.rotateX(Math.PI / 2);
      g.translate(0, y, 0);
      parts.push(this._tintPart(g, 0.3, 0.32, 0.36));
    }
    for (const y of [-BARREL_H / 2 + 0.01, BARREL_H / 2 - 0.01]) {
      const g = new THREE.CylinderGeometry(BARREL_R * 0.86, BARREL_R * 0.86, 0.04, 14);
      g.translate(0, y, 0);
      parts.push(this._tintPart(g, 0.5, 0.4, 0.32));
    }
    return this._mergePropParts(parts);
  }

  _addProp(kind, x, z, stack = 0, rot = 0) {
    const isCrate = kind === 'crate';
    const half = CRATE_HALF;
    const y = groundHeight(x, z) + (isCrate ? CRATE_HALF : BARREL_H / 2) + 0.02 + stack * (CRATE_SIZE + 0.015);
    const body = new CANNON.Body({
      mass: isCrate ? 8.5 : 13,
      material: this.matProp,
      position: new CANNON.Vec3(x, y, z),
      collisionFilterGroup: GROUP_PROP,
      collisionFilterMask: GROUP_WORLD | GROUP_PROP | GROUP_PLAYER | GROUP_RAGDOLL,
      linearDamping: 0.12,
      angularDamping: 0.28,
      allowSleep: true,
      // Settle quickly: a resting prop costs nothing, while a jittering one keeps
      // the solver working on every step.
      sleepSpeedLimit: 0.45,
      sleepTimeLimit: 0.35,
    });
    if (isCrate) {
      body.addShape(new CANNON.Box(new CANNON.Vec3(half, half, half)));
    } else {
      body.addShape(new CANNON.Cylinder(BARREL_R, BARREL_R * 0.9, BARREL_H, 12));
    }
    body.quaternion.setFromAxisAngle(new CANNON.Vec3(0, 1, 0), rot);
    this.world.addBody(body);
    // The visual is an instance in a shared InstancedMesh (one per prop kind).
    const prop = {
      kind,
      body,
      mesh: null,
      index: 0,
      hidden: false,
      home: { x, y, z, qx: body.quaternion.x, qy: body.quaternion.y, qz: body.quaternion.z, qw: body.quaternion.w },
    };
    this.props.push(prop);
    return prop;
  }

  _buildPropMeshes() {
    const counts = { crate: 0, barrel: 0 };
    for (const prop of this.props) counts[prop.kind] += 1;
    for (const kind of Object.keys(counts)) {
      const mesh = new THREE.InstancedMesh(this.propGeos[kind], this.materials.prop, counts[kind]);
      mesh.name = `prop-${kind}-instances`;
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      // The bodies move, so do not cull the whole batch with a stale sphere.
      mesh.frustumCulled = false;
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      this.scene.add(mesh);
      this.propMeshes[kind] = { mesh, next: 0 };
    }
    for (const prop of this.props) {
      const slot = this.propMeshes[prop.kind];
      prop.index = slot.next++;
      prop.mesh = slot.mesh;
      this._writePropMatrix(prop);
    }
    for (const kind of Object.keys(this.propMeshes)) this.propMeshes[kind].mesh.instanceMatrix.needsUpdate = true;
  }

  /** Copy one prop body transform into its instance slot (zero scale hides it). */
  _writePropMatrix(prop) {
    // Matrix4.compose reads THREE.Quaternion's private fields, so copy the cannon
    // quaternion into a THREE one first.
    const bq = prop.body.quaternion;
    _q.set(bq.x, bq.y, bq.z, bq.w);
    _m4.compose(prop.body.position, _q, prop.hidden ? _zeroScale : _oneScale);
    prop.mesh.setMatrixAt(prop.index, _m4);
  }

  setPropHidden(prop, hidden) {
    if (prop.hidden === hidden) return;
    prop.hidden = hidden;
    this._writePropMatrix(prop);
    prop.mesh.instanceMatrix.needsUpdate = true;
  }

  _buildProps() {
    const crates = [
      [6.0, 3.5, 0, 0.2], [6.78, 3.65, 0, -0.15], [6.0, 3.5, 1, 0.05],
      [-6.2, 4.0, 0, -0.3], [-6.95, 4.3, 0, 0.25], [-6.2, 4.0, 1, -0.05],
      [4.7, -6.6, 0, 0.4], [5.45, -6.9, 0, -0.2], [4.7, -6.6, 1, 0.65],
      [-5.4, -6.0, 0, -0.5], [-6.15, -5.6, 0, 0.15], [-5.2, -6.7, 0, 0.9],
      [11.6, 3.0, 0, 0.2], [11.75, 3.78, 0, -0.1],
      [-11.4, -2.8, 0, 0.3], [-12.1, -3.1, 0, -0.35],
      [1.9, 11.6, 0, 0.5], [2.65, 11.8, 0, 0.05],
    ];
    for (const [x, z, stack, rot] of crates) this._addProp('crate', x, z, stack, rot);
    const barrels = [
      [-5.8, 3.1, 0.1], [-6.55, 2.55, 0.8], [-5.95, 4.0, 1.6],
      [8.0, -2.2, 0.3], [8.75, -2.9, 1.1], [0.9, -9.9, 0.5],
      [-9.2, -7.0, 2.0], [10.6, 6.3, 0.2], [-11.0, 5.2, 1.3],
      [2.5, -6.9, 0.9],
    ];
    for (const [x, z, rot] of barrels) this._addProp('barrel', x, z, 0, rot);
  }

  resetProps() {
    for (const prop of this.props) {
      const b = prop.body;
      b.position.set(prop.home.x, prop.home.y, prop.home.z);
      b.quaternion.set(prop.home.qx, prop.home.qy, prop.home.qz, prop.home.qw);
      b.velocity.setZero();
      b.angularVelocity.setZero();
      b.wakeUp();
      b.aabbNeedsUpdate = true;
      this._writePropMatrix(prop);
    }
    for (const kind of Object.keys(this.propMeshes)) this.propMeshes[kind].mesh.instanceMatrix.needsUpdate = true;
    // Remove dropped weapons and any ragdoll still on the field.
    for (const d of [...this.drops]) this._removeDrop(d);
    for (const id of [...this.ragdolls.keys()]) this.removeRagdoll(id);
  }

  // ---- Players as kinematic push bodies --------------------------------

  ensurePlayer(id) {
    if (this.playerBodies.has(id)) return this.playerBodies.get(id);
    const body = new CANNON.Body({
      mass: 0,
      type: CANNON.Body.KINEMATIC,
      material: this.matPlayer,
      collisionFilterGroup: GROUP_PLAYER,
      collisionFilterMask: GROUP_PROP,
    });
    body.addShape(new CANNON.Sphere(0.46));
    body.position.set(0, -10, 0);
    body.velocity.setZero();
    this.world.addBody(body);
    const rec = { body, lx: 0, ly: -10, lz: 0 };
    this.playerBodies.set(id, rec);
    return rec;
  }

  removePlayer(id) {
    const rec = this.playerBodies.get(id);
    if (!rec) return;
    this.world.removeBody(rec.body);
    this.playerBodies.delete(id);
  }

  updatePlayer(id, x, z, dt, active = true) {
    const rec = this.ensurePlayer(id);
    const gy = active ? groundHeight(x, z) + 0.95 : -10;
    const px = active ? x : rec.lx;
    const pz = active ? z : rec.lz;
    const inv = dt > 0 ? 1 / dt : 0;
    rec.body.velocity.set((px - rec.lx) * inv, 0, (pz - rec.lz) * inv);
    rec.body.position.set(px, gy, pz);
    rec.lx = px;
    rec.lz = pz;
    rec.ly = gy;
    rec.body.aabbNeedsUpdate = true;
  }

  // ---- Ragdolls --------------------------------------------------------

  /**
   * Build a limp body from the dead fighter's bone transforms. Every body part collides
   * with the world and props only, never with living players or other parts, so a body
   * never blocks movement and never jitters on itself.
   */
  createRagdoll(id, spec) {
    this.removeRagdoll(id);
    const world = this.world;
    const bodies = [];
    const vx = spec.velocity ? spec.velocity[0] : 0;
    const vy = spec.velocity ? spec.velocity[1] : 0;
    const vz = spec.velocity ? spec.velocity[2] : 0;
    for (const part of spec.bodies) {
      const body = new CANNON.Body({
        mass: part.mass,
        material: this.matRagdoll,
        position: new CANNON.Vec3(part.pos[0], part.pos[1], part.pos[2]),
        quaternion: new CANNON.Quaternion(part.quat[0], part.quat[1], part.quat[2], part.quat[3]),
        linearDamping: spec.damping?.linear ?? 0.34,
        angularDamping: spec.damping?.angular ?? 0.8,
        allowSleep: true,
        sleepSpeedLimit: 0.22,
        sleepTimeLimit: 0.6,
        collisionFilterGroup: GROUP_RAGDOLL,
        collisionFilterMask: GROUP_WORLD | GROUP_PROP,
      });
      const inv = body.quaternion.inverse();
      for (const sh of part.shapes || []) {
        const offsetWorld = new CANNON.Vec3(sh.offset?.[0] || 0, sh.offset?.[1] || 0, sh.offset?.[2] || 0);
        const local = inv.vmult(offsetWorld);
        if (sh.type === 'box') {
          body.addShape(new CANNON.Box(new CANNON.Vec3(sh.half[0], sh.half[1], sh.half[2])), local);
        } else {
          body.addShape(new CANNON.Sphere(sh.radius), local);
        }
      }
      body.velocity.set(vx + (part.velSpread?.[0] || 0), vy + (part.velSpread?.[1] || 0), vz + (part.velSpread?.[2] || 0));
      if (part.spin) body.angularVelocity.set(part.spin[0], part.spin[1], part.spin[2]);
      world.addBody(body);
      bodies.push({ key: part.key, body });
    }
    const byKey = new Map(bodies.map((b) => [b.key, b.body]));
    const constraints = [];
    for (const j of spec.joints || []) {
      const pa = byKey.get(j.parent);
      const pb = byKey.get(j.child);
      if (!pa || !pb) continue;
      const pivotWorld = new CANNON.Vec3(j.pivot[0], j.pivot[1], j.pivot[2]);
      const pivotA = pa.pointToLocalFrame(pivotWorld, new CANNON.Vec3());
      const pivotB = pb.pointToLocalFrame(pivotWorld, new CANNON.Vec3());
      const c = new CANNON.PointToPointConstraint(pa, pivotA, pb, pivotB, j.maxForce || 1e6);
      world.addConstraint(c);
      constraints.push(c);
    }
    const rec = {
      id,
      bodies,
      byKey,
      constraints,
      born: performance.now(),
      settleTimer: 0,
      settled: false,
    };
    this.ragdolls.set(id, rec);
    return rec;
  }

  removeRagdoll(id) {
    const rec = this.ragdolls.get(id);
    if (!rec) return;
    for (const c of rec.constraints) this.world.removeConstraint(c);
    for (const { body } of rec.bodies) this.world.removeBody(body);
    this.ragdolls.delete(id);
  }

  /** Current ragdoll pose as [x, y, z, qx, qy, qz, qw] per part, in part order. */
  ragdollPose(id) {
    const rec = this.ragdolls.get(id);
    if (!rec) return null;
    return rec.bodies.map(({ body }) => [
      body.position.x,
      body.position.y,
      body.position.z,
      body.quaternion.x,
      body.quaternion.y,
      body.quaternion.z,
      body.quaternion.w,
    ]);
  }

  // ---- Dropped weapons --------------------------------------------------

  dropWeapon(weaponId, x, z, vx = 0, vz = 0) {
    if (!weaponId) return;
    const y = groundHeight(x, z) + 1.05;
    const body = new CANNON.Body({
      mass: 1.3,
      material: this.matProp,
      position: new CANNON.Vec3(x, y, z),
      collisionFilterGroup: GROUP_PROP,
      collisionFilterMask: GROUP_WORLD | GROUP_PROP,
      linearDamping: 0.05,
      angularDamping: 0.22,
      allowSleep: true,
      sleepSpeedLimit: 0.4,
      sleepTimeLimit: 0.5,
    });
    // Shape runs along the weapon's +Y blade/haft with the grip near the body origin.
    body.addShape(new CANNON.Box(new CANNON.Vec3(0.085, 0.7, 0.085)), new CANNON.Vec3(0, 0.72, 0));
    body.quaternion.setFromEuler(0.95 + Math.random() * 0.6, Math.random() * Math.PI * 2, 0.7 + Math.random() * 0.9);
    body.velocity.set(vx * 0.6 + (Math.random() - 0.5) * 1.6, 2.4 + Math.random() * 1.2, vz * 0.6 + (Math.random() - 0.5) * 1.6);
    body.angularVelocity.set((Math.random() - 0.5) * 7, (Math.random() - 0.5) * 5, (Math.random() - 0.5) * 7);
    this.world.addBody(body);

    const lod = buildWeaponLOD(weaponId, this.weaponMats);
    lod.position.copy(body.position);
    lod.quaternion.copy(body.quaternion);
    this.scene.add(lod);
    const entry = { weaponId, body, lod, born: performance.now() / 1000 };
    this.drops.push(entry);
    while (this.drops.length > this.maxDrops) this._removeDrop(this.drops[0]);
    return entry;
  }

  _removeDrop(entry) {
    const i = this.drops.indexOf(entry);
    if (i >= 0) this.drops.splice(i, 1);
    this.world.removeBody(entry.body);
    this.scene.remove(entry.lod);
    entry.lod.traverse((o) => {
      if (!o.isMesh) return;
      // Geometry is built per drop; materials are shared except the owned glow inlay.
      if (o.geometry) o.geometry.dispose();
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      for (const m of mats) if (m && m.userData && m.userData.owned) m.dispose();
    });
  }

  // ---- Simulation step ---------------------------------------------------

  step(dt, players) {
    // players: [{ id, x, z, active }]
    for (const p of players) {
      this.updatePlayer(p.id, p.x, p.z, dt, p.active !== false);
    }
    // Physics runs at a fixed 30 Hz, in 1/60 s cannon-es substeps, instead of every
    // render frame. Time left over stays in this.accum for the next frame, so the
    // simulation keeps real time at any refresh rate (60, 75, 120, 144 Hz and more).
    this.accum = Math.min(this.accum + dt, 0.1);
    let stepped = false;
    while (this.accum >= STEP) {
      this.world.step(1 / 60, STEP, 2);
      this.accum -= STEP;
      stepped = true;
    }
    if (!stepped) return;

    for (const kind of Object.keys(this.propMeshes)) {
      for (const prop of this.props) {
        if (prop.kind === kind && !prop.hidden) this._writePropMatrix(prop);
      }
      this.propMeshes[kind].mesh.instanceMatrix.needsUpdate = true;
    }
    const now = performance.now() / 1000;
    for (let i = this.drops.length - 1; i >= 0; i--) {
      const d = this.drops[i];
      d.lod.position.copy(d.body.position);
      d.lod.quaternion.copy(d.body.quaternion);
      if (now - d.born > this.dropLife) this._removeDrop(d);
    }
          // Freeze a ragdoll once it has come to rest, so settled bodies cost no simulation.
      // A small wobble is allowed (limbs resting on the ground still creep a little);
      // the age cap guarantees a limp body is at rest well before the respawn timer.
      for (const rec of this.ragdolls.values()) {
        if (rec.settled) continue;
        let moving = false;
        for (const { body } of rec.bodies) {
          if (body.velocity.lengthSquared() > 0.09 || body.angularVelocity.lengthSquared() > 1.2) {
            moving = true;
            break;
          }
        }
        rec.settleTimer = moving ? 0 : rec.settleTimer + STEP;
        if (rec.settleTimer >= 0.32 || performance.now() - rec.born > 2000) {
        rec.settled = true;
        for (const { body } of rec.bodies) {
          body.velocity.setZero();
          body.angularVelocity.setZero();
          body.sleep();
        }
      }
    }
  }

}
