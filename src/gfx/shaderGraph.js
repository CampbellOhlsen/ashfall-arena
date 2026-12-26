// A tiny shader graph. Nodes compile to GLSL expressions and uniform declarations.
// It builds two effects in this game: the glowing rune material and the armor damage flash.
import * as THREE from 'three';

export const constNode = (v) => ({ kind: 'const', v });
export const varNode = (name) => ({ kind: 'var', name });
export const uniformNode = (name, value) => ({ kind: 'uniform', name, value });
export const opNode = (op, a, b) => ({ kind: 'op', op, a, b });
export const fnNode = (name, ...args) => ({ kind: 'fn', name, args });
export const swizzleNode = (a, swizzle) => ({ kind: 'swizzle', a, swizzle });

/** Binary helpers */
export const add = (a, b) => opNode('+', a, b);
export const sub = (a, b) => opNode('-', a, b);
export const mul = (a, b) => opNode('*', a, b);
export const div = (a, b) => opNode('/', a, b);
export const mix = (a, b, t) => fnNode('mix', a, b, t);
export const sinNode = (a) => fnNode('sin', a);
export const cosNode = (a) => fnNode('cos', a);
export const powNode = (a, b) => fnNode('pow', a, b);
export const clampNode = (a, lo, hi) => fnNode('clamp', a, lo, hi);
export const saturate = (a) => fnNode('saturate', a);
export const maxNode = (a, b) => fnNode('max', a, b);
export const absNode = (a) => fnNode('abs', a);

function lit(node) {
  if (node === null || node === undefined) return '0.0';
  if (typeof node === 'number') return Number.isInteger(node) ? `${node}.0` : `${node}`;
  if (typeof node === 'string') return node;
  return compileExpr(node).expr;
}

function compileExpr(node) {
  // Primitive literals are allowed anywhere a node is expected.
  if (typeof node === 'number' || typeof node === 'string') return { expr: lit(node), uniforms: new Map() };
  if (node === null || node === undefined) return { expr: '0.0', uniforms: new Map() };
  switch (node.kind) {
    case 'const':
      return { expr: lit(node.v), uniforms: new Map() };
    case 'var':
      return { expr: node.name, uniforms: new Map() };
    case 'uniform':
      return { expr: node.name, uniforms: new Map([[node.name, node.value]]) };
    case 'op': {
      const a = compileExpr(node.a);
      const b = compileExpr(node.b);
      return { expr: `(${a.expr} ${node.op} ${b.expr})`, uniforms: mergeUniforms(a.uniforms, b.uniforms) };
    }
    case 'fn': {
      const args = node.args.map((arg) => compileExpr(arg));
      const uniforms = new Map();
      for (const a of args) for (const [k, v] of a.uniforms) uniforms.set(k, v);
      return { expr: `${node.name}(${args.map((a) => a.expr).join(', ')})`, uniforms };
    }
    case 'swizzle': {
      const a = compileExpr(node.a);
      return { expr: `(${a.expr}).${node.swizzle}`, uniforms: a.uniforms };
    }
    default:
      throw new Error('Unknown shader graph node: ' + node.kind);
  }
}

function mergeUniforms(a, b) {
  const m = new Map(a);
  for (const [k, v] of b) m.set(k, v);
  return m;
}

function uniformDeclarations(uniforms) {
  let decls = '';
  for (const [name, value] of uniforms) {
    let type = 'float';
    if (value && value.isColor) type = 'vec3';
    else if (value && value.isVector2) type = 'vec2';
    else if (value && value.isTexture) type = 'sampler2D';
    decls += `uniform ${type} ${name};\n`;
  }
  return decls;
}

function glslValue(value) {
  if (value && value.isColor) return new THREE.Vector3(value.r, value.g, value.b);
  return value;
}

function makeUniformMap(uniforms) {
  const out = {};
  for (const [name, value] of uniforms) out[name] = { value: glslValue(value) };
  return out;
}

/** Compile a graph node into a GLSL expression plus uniforms. */
export function compileExpression(root) {
  const { expr, uniforms } = compileExpr(root);
  return { expr, uniforms: makeUniformMap(uniforms), declarations: uniformDeclarations(uniforms) };
}

/**
 * Build a full additive ShaderMaterial (used for the rune circle).
 * The graph handles: texture sample * pulse * two-colour gradient.
 */
export function buildRuneMaterial({
  map,
  colorA = 0x63dcff,
  colorB = 0xff9b45,
  intensity = 2.4,
  speed = 1.0,
}) {
  const uv = varNode('vUv');
  const time = uniformNode('uTime', 0);
  const runeMap = uniformNode('uRuneMap', map);
  const cA = uniformNode('uColorA', new THREE.Color(colorA));
  const cB = uniformNode('uColorB', new THREE.Color(colorB));
  const strength = uniformNode('uIntensity', intensity);

  const sampleMask = swizzleNode(fnNode('texture2D', runeMap, uv), 'a');
  const sampleRgb = swizzleNode(fnNode('texture2D', runeMap, uv), 'rgb');

  // A wave of light runs around the ring and makes runes flicker alphabetically.
  const pulse = add(0.72, mul(0.28, sinNode(add(mul(time, speed * 1.9), mul(swizzleNode(uv, 'y'), 7.0)))));
  const breath = add(0.8, mul(0.2, sinNode(mul(time, speed * 0.8))));
  const shimmer = clampNode(
    add(0.55, mul(0.45, sinNode(add(mul(time, speed * 2.6), mul(add(swizzleNode(uv, 'x'), swizzleNode(uv, 'y')), 10.0))))),
    0.35,
    1.0,
  );
  const blend = add(0.5, mul(0.5, sinNode(add(mul(time, speed * 0.7), mul(swizzleNode(uv, 'x'), 3.0)))));
  const color = mix(cA, cB, blend);
  // mix mostly-generated white glyphs toward the animated colour, keep some hot white cores.
  const tinted = add(mul(color, sampleMask), mul(sampleRgb, mul(sampleMask, 0.35)));
  const outColor = mul(mul(tinted, pulse), mul(mul(breath, shimmer), strength));
  const outAlpha = mul(sampleMask, pulse);

  const compiled = compileExpression(outColor);
  const alpha = compileExpression(outAlpha);

  const uniforms = { ...compiled.uniforms };
  for (const [k, v] of Object.entries(alpha.uniforms)) if (!uniforms[k]) uniforms[k] = v;
  uniforms.uRuneMap.value = map;
  for (const [k, v] of Object.entries(uniforms)) {
    if (v.value && v.value.isVector3) v.value = new THREE.Color(v.value.x, v.value.y, v.value.z);
  }

  const material = new THREE.ShaderMaterial({
    name: 'RuneGraphMaterial',
    uniforms,
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      varying vec2 vUv;
      ${compiled.declarations}
      void main() {
        vec3 col = ${compiled.expr};
        float a = ${alpha.expr};
        gl_FragColor = vec4(col, clamp(a, 0.0, 1.0));
      }
    `,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    toneMapped: false,
  });
  material.userData.graph = { outColor, outAlpha };
  return material;
}

/**
 * Build the GLSL snippet injected into standard materials for a damage flash.
 * Uses fresnel and a uniform so the armor itself flashes on hits.
 */
export function buildDamageFlashGraph({ color = 0xff5a24 } = {}) {
  const normal = varNode('normal');
  const view = varNode('vViewPosition');
  const flash = uniformNode('uFlash', 0);
  const flashColor = uniformNode('uFlashColor', new THREE.Color(color));
  const facing = clampNode(fnNode('dot', fnNode('normalize', view), normal), 0.0, 1.0);
  const fresnel = fnNode('pow', maxNode(0.0, sub(1.0, facing)), 2.0);
  const rim = add(mul(fresnel, 0.75), 0.35);
  const node = mul(mul(flashColor, flash), rim);
  const compiled = compileExpression(node);
  return { node, expr: compiled.expr, uniforms: compiled.uniforms, declarations: compiled.declarations };
}
