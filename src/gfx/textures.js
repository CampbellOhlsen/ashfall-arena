// Procedural PBR textures. Everything is generated at load time, so the game needs no image files.
import * as THREE from 'three';

function makeCanvas(w, h = w) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}

function smooth(t) {
  return t * t * (3 - 2 * t);
}

function smoothstep(a, b, x) {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

function hash2(ix, iy, seed) {
  let h = Math.imul(ix | 0, 374761393) ^ Math.imul(iy | 0, 668265263) ^ Math.imul(seed | 0, 1442695041);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h = h ^ (h >>> 16);
  return (h >>> 0) / 4294967296;
}

function mod(n, m) {
  return ((n % m) + m) % m;
}

// Tileable value noise; cu and cv are integer lattice counts per tile.
function noiseAt(u, v, cu, cv, seed) {
  const x = u * cu;
  const y = v * cv;
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = smooth(x - ix);
  const fy = smooth(y - iy);
  const x0 = mod(ix, cu);
  const x1 = mod(ix + 1, cu);
  const y0 = mod(iy, cv);
  const y1 = mod(iy + 1, cv);
  const a = hash2(x0, y0, seed);
  const b = hash2(x1, y0, seed);
  const c = hash2(x0, y1, seed);
  const d = hash2(x1, y1, seed);
  return a + (b - a) * fx + (c - a) * fy + (a - b - c + d) * fx * fy;
}

function fbmAt(u, v, cu, cv, seed, octaves = 4, gain = 0.5) {
  let sum = 0;
  let amp = 0.5;
  let norm = 0;
  let fu = cu;
  let fv = cv;
  for (let o = 0; o < octaves; o++) {
    sum += noiseAt(u, v, Math.max(1, Math.round(fu)), Math.max(1, Math.round(fv)), seed + o * 79) * amp;
    norm += amp;
    amp *= gain;
    fu *= 2;
    fv *= 2;
  }
  return sum / norm;
}

function rgb(r, g, b, a = 1) {
  return `rgba(${Math.round(Math.max(0, Math.min(1, r)) * 255)},${Math.round(Math.max(0, Math.min(1, g)) * 255)},${Math.round(Math.max(0, Math.min(1, b)) * 255)},${a})`;
}

function mixc(a, b, t) {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

function heightToNormalTexture(height, size, strength, aniso) {
  const c = makeCanvas(size);
  const ctx = c.getContext('2d');
  const img = ctx.createImageData(size, size);
  const d = img.data;
  for (let y = 0; y < size; y++) {
    const ym = (y - 1 + size) % size;
    const yp = (y + 1) % size;
    for (let x = 0; x < size; x++) {
      const xm = (x - 1 + size) % size;
      const xp = (x + 1) % size;
      const dx = height[y * size + xp] - height[y * size + xm];
      const dy = height[yp * size + x] - height[ym * size + x];
      let nx = -dx * strength;
      let ny = dy * strength;
      let nz = 1;
      const l = Math.hypot(nx, ny, nz) || 1;
      nx /= l;
      ny /= l;
      nz /= l;
      const i = (y * size + x) * 4;
      d[i] = Math.round((nx * 0.5 + 0.5) * 255);
      d[i + 1] = Math.round((ny * 0.5 + 0.5) * 255);
      d[i + 2] = Math.round((nz * 0.5 + 0.5) * 255);
      d[i + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = aniso;
  tex.colorSpace = THREE.NoColorSpace;
  return tex;
}

function finishTexture(canvas, { srgb = true, wrap = true, aniso = 4 } = {}) {
  const tex = new THREE.CanvasTexture(canvas);
  if (wrap) tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = aniso;
  tex.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  return tex;
}

function buildPbrSet(size, pixelFn, normalStrength, aniso) {
  const albedoC = makeCanvas(size);
  const roughC = makeCanvas(size);
  const aCtx = albedoC.getContext('2d');
  const rCtx = roughC.getContext('2d');
  const aImg = aCtx.createImageData(size, size);
  const rImg = rCtx.createImageData(size, size);
  const height = new Float32Array(size * size);
  for (let y = 0; y < size; y++) {
    const v = 1 - (y + 0.5) / size;
    for (let x = 0; x < size; x++) {
      const u = (x + 0.5) / size;
      const p = pixelFn(u, v, x, y);
      const i = (y * size + x) * 4;
      aImg.data[i] = Math.round(Math.max(0, Math.min(1, p.color[0])) * 255);
      aImg.data[i + 1] = Math.round(Math.max(0, Math.min(1, p.color[1])) * 255);
      aImg.data[i + 2] = Math.round(Math.max(0, Math.min(1, p.color[2])) * 255);
      aImg.data[i + 3] = 255;
      const r = Math.round(Math.max(0, Math.min(1, p.rough)) * 255);
      rImg.data[i] = r;
      rImg.data[i + 1] = r;
      rImg.data[i + 2] = r;
      rImg.data[i + 3] = 255;
      height[y * size + x] = p.height;
    }
  }
  aCtx.putImageData(aImg, 0, 0);
  rCtx.putImageData(rImg, 0, 0);
  return {
    map: finishTexture(albedoC, { srgb: true, aniso }),
    normalMap: heightToNormalTexture(height, size, normalStrength, aniso),
    roughnessMap: finishTexture(roughC, { srgb: false, aniso }),
  };
}

// ---------------------------------------------------------------------------
// Flagstone floor
// ---------------------------------------------------------------------------
function makeFlagstone(aniso) {
  const CELLS = 6;
  const cellPoints = [];
  for (let j = 0; j < CELLS; j++) {
    for (let i = 0; i < CELLS; i++) {
      cellPoints.push({
        x: i + 0.18 + hash2(i, j, 11) * 0.64,
        y: j + 0.18 + hash2(i, j, 17) * 0.64,
        shade: 0.78 + hash2(i, j, 23) * 0.36,
        id: hash2(i, j, 29),
      });
    }
  }
  const worley = (u, v) => {
    const x = u * CELLS;
    const y = v * CELLS;
    const ci = Math.floor(x);
    const cj = Math.floor(y);
    let f1 = 9;
    let f2 = 9;
    let cell = null;
    for (let oj = -1; oj <= 1; oj++) {
      for (let oi = -1; oi <= 1; oi++) {
        const ii = ci + oi;
        const jj = cj + oj;
        const wrapI = mod(ii, CELLS);
        const wrapJ = mod(jj, CELLS);
        const p = cellPoints[wrapJ * CELLS + wrapI];
        const px = p.x + (ii - wrapI);
        const py = p.y + (jj - wrapJ);
        const dx = x - px;
        const dy = y - py;
        const d = Math.sqrt(dx * dx + dy * dy);
        if (d < f1) {
          f2 = f1;
          f1 = d;
          cell = p;
        } else if (d < f2) {
          f2 = d;
        }
      }
    }
    return { f1, f2, cell };
  };
  return buildPbrSet(
    384,
    (u, v) => {
      const { f1, f2, cell } = worley(u, v);
      const edge = smoothstep(0.015, 0.09, f2 - f1);
      const grain = fbmAt(u, v, 10, 10, 310, 4);
      const fine = fbmAt(u, v, 44, 44, 333, 2);
      const crackNoise = fbmAt(u + 0.13, v, 5, 5, 392, 3);
      const crack = smoothstep(0.022, 0.0, Math.abs(crackNoise - 0.5)) * 0.55;
      const mortar = Math.max(1 - edge, crack * 0.8);
      const stone = mixc([0.25, 0.255, 0.26], [0.48, 0.47, 0.45], grain * 0.7 + fine * 0.3);
      const shadedStone = stone.map((c) => c * cell.shade);
      const color = mixc(shadedStone, [0.075, 0.078, 0.085], Math.min(1, mortar));
      // Moss gathers in the joints.
      const mossMask = (1 - edge) * smoothstep(0.45, 0.75, fbmAt(u, v, 14, 14, 555, 3)) * 0.65;
      const finalColor = mixc(color, [0.11, 0.17, 0.09], mossMask);
      const height = edge * (0.6 + grain * 0.25 + fine * 0.08) - crack * 0.35 + (cell.id - 0.5) * 0.08;
      return { color: finalColor, rough: 0.74 + fine * 0.16 + mortar * 0.12, height };
    },
    7.5,
    aniso,
  );
}

// ---------------------------------------------------------------------------
// Brick / block wall
// ---------------------------------------------------------------------------
function makeStoneBrick(aniso) {
  const ROWS = 11;
  const COLS = 5;
  return buildPbrSet(
    384,
    (u, v) => {
      const warp = (fbmAt(u, v, 7, 7, 91, 3) - 0.5) * 0.012;
      const row = Math.floor(v * ROWS);
      const off = row % 2 === 0 ? 0 : 0.5;
      const cu = u * COLS + off + warp * COLS;
      const cv = v * ROWS + warp * 3;
      const col = Math.floor(cu);
      const fy = cv - row;
      const fx = cu - col;
      const gapX = Math.min(fx, 1 - fx);
      const gapY = Math.min(fy, 1 - fy);
      const edgeX = smoothstep(0.018, 0.075, gapX);
      const edgeY = smoothstep(0.03, 0.11, gapY);
      const brick = Math.min(edgeX, edgeY);
      const round = smoothstep(0.0, 0.16, Math.min(gapX, gapY));
      const brickShade = 0.78 + hash2(mod(col, COLS), row, 47) * 0.34;
      const tone = hash2(mod(col, COLS), row, 63);
      const grain = fbmAt(u, v, 12, 12, 140, 4);
      const pores = fbmAt(u, v, 64, 64, 177, 2);
      const base = mixc([0.27, 0.275, 0.285], [0.45, 0.425, 0.39], tone * 0.65 + grain * 0.35);
      const lit = base.map((c) => c * brickShade * (0.86 + grain * 0.2 + pores * 0.08));
      const mortarCol = [0.085, 0.085, 0.09];
      let color = mixc(mortarCol, lit, brick);
      // Dark weathering streaks.
      const streak = smoothstep(0.55, 0.8, fbmAt(u * 0.5, v, 8, 3, 444, 3)) * 0.35;
      color = color.map((c) => c * (1 - streak));
      const height = brick * (0.62 + round * 0.22 + grain * 0.16) + pores * 0.04;
      return { color, rough: 0.8 + pores * 0.12 - brick * 0.05, height };
    },
    9.0,
    aniso,
  );
}

// ---------------------------------------------------------------------------
// Wood planks
// ---------------------------------------------------------------------------
function makeWood(aniso) {
  const PLANKS = 5;
  return buildPbrSet(
    256,
    (u, v) => {
      const pu = u * PLANKS;
      const id = Math.floor(pu);
      const fx = pu - id;
      const seam = smoothstep(0.0, 0.035, Math.min(fx, 1 - fx));
      const endJoint = smoothstep(0.0, 0.006, Math.abs(((v + hash2(id, 3, 8) * 0.6) % 0.5) - 0.25) + 0.0);
      const grain = fbmAt(u + id * 0.17, v * 0.9, 3, 32, 600 + id * 13, 4);
      const rings = 0.5 + 0.5 * Math.sin((grain * 10 + fx * 7 + id) * Math.PI);
      const fine = fbmAt(u + id * 0.23, v, 14, 70, 640 + id, 2);
      const plankShade = 0.8 + hash2(id, 5, 99) * 0.3;
      const base = mixc([0.22, 0.125, 0.065], [0.5, 0.32, 0.17], grain * 0.55 + rings * 0.25 + fine * 0.2);
      let color = base.map((c) => c * plankShade * (0.24 + 0.76 * seam));
      const knot = Math.pow(Math.max(0, 1 - Math.abs(fx - 0.5) * 4), 3) * Math.pow(Math.max(0, 1 - Math.abs(v - 0.5) * 2), 3);
      color = color.map((c) => c * (1 - knot * 0.35));
      const height = seam * (0.45 + grain * 0.3 + rings * 0.15) + fine * 0.08 - knot * 0.15;
      return { color, rough: 0.62 + grain * 0.2 + (1 - seam) * 0.15, height };
    },
    6.0,
    aniso,
  );
}

// ---------------------------------------------------------------------------
// Brushed / scratched metal
// ---------------------------------------------------------------------------
function makeMetal(aniso) {
  return buildPbrSet(
    256,
    (u, v) => {
      const dents = fbmAt(u, v, 6, 6, 710, 3);
      const brushed = fbmAt(u, v, 48, 5, 722, 3);
      const streak = Math.pow(fbmAt(u + 0.2, v, 22, 3, 741, 2), 5) * 4.2;
      const scratches = fbmAt(u, v * 0.25, 90, 18, 771, 2);
      const scratchLine = smoothstep(0.7, 0.82, scratches) * 0.55;
      const stain = smoothstep(0.55, 0.85, fbmAt(u, v, 5, 5, 788, 3));
      let color = [
        0.48 + dents * 0.14 - stain * 0.1,
        0.5 + dents * 0.14 - stain * 0.1,
        0.53 + dents * 0.15 - stain * 0.09,
      ];
      color = color.map((c) => Math.min(1, c + streak * 0.12 + scratchLine * 0.22));
      const height = dents * 0.2 - scratchLine * 0.45 - streak * 0.12 + brushed * 0.12;
      return { color, rough: 0.3 + brushed * 0.12 + stain * 0.22 + scratchLine * 0.18, height };
    },
    3.6,
    aniso,
  );
}

// ---------------------------------------------------------------------------
// Woven cloth and leather
// ---------------------------------------------------------------------------
function makeCloth(aniso) {
  const W = 44;
  return buildPbrSet(
    256,
    (u, v) => {
      const weaveU = Math.sin(u * Math.PI * 2 * W);
      const weaveV = Math.sin(v * Math.PI * 2 * W);
      const thread = Math.abs((Math.floor(u * W) + Math.floor(v * W)) % 2 === 0 ? weaveU : weaveV);
      const fuzz = fbmAt(u, v, 28, 28, 820, 3);
      const slack = fbmAt(u, v, 4, 4, 833, 3);
      const shade = 0.82 + thread * 0.1 + fuzz * 0.1 + slack * 0.08;
      const color = [shade, shade, shade];
      const height = thread * 0.35 + fuzz * 0.35 + slack * 0.3;
      return { color, rough: 0.88 + fuzz * 0.08, height };
    },
    2.5,
    aniso,
  );
}

function makeLeather(aniso) {
  return buildPbrSet(
    256,
    (u, v) => {
      const grain = fbmAt(u, v, 36, 36, 900, 3);
      const crease = smoothstep(0.03, 0.0, Math.abs(fbmAt(u, v, 8, 8, 911, 3) - 0.5));
      const big = fbmAt(u, v, 5, 5, 933, 3);
      const shade = 0.68 + grain * 0.25 + big * 0.18 - crease * 0.25;
      const color = [shade, shade, shade];
      const height = grain * 0.45 + big * 0.25 - crease * 0.5;
      return { color, rough: 0.58 + grain * 0.2 + crease * 0.12, height };
    },
    3.6,
    aniso,
  );
}

// Fine mottled skin: warm albedo variation, pores in the normal map and soft roughness.
function makeSkin(aniso) {
  return buildPbrSet(
    128,
    (u, v) => {
      const mott = fbmAt(u, v, 6, 6, 1201, 3);
      const fine = fbmAt(u, v, 24, 24, 1217, 2);
      const shade = 0.87 + (mott - 0.5) * 0.17 + (fine - 0.5) * 0.1;
      return {
        color: [shade, shade * 0.975, shade * 0.955],
        rough: 0.56 + mott * 0.18,
        height: fine * 0.55 + mott * 0.45,
      };
    },
    0.7,
    aniso,
  );
}

// ---------------------------------------------------------------------------
// Rune ring, decals, face
// ---------------------------------------------------------------------------

export function makeRuneTexture() {
  const size = 1024;
  const c = makeCanvas(size);
  const ctx = c.getContext('2d');
  ctx.clearRect(0, 0, size, size);
  const cx = size / 2;
  const cy = size / 2;
  let seed = 1234567;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  ctx.strokeStyle = '#ffffff';
  ctx.fillStyle = '#ffffff';
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  const circle = (r, w, alpha = 1) => {
    ctx.globalAlpha = alpha;
    ctx.lineWidth = w;
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.stroke();
  };

  circle(size * 0.485, 7, 0.95);
  circle(size * 0.47, 3, 0.7);
  circle(size * 0.36, 5, 0.9);
  circle(size * 0.345, 2.2, 0.55);
  circle(size * 0.13, 5, 0.9);
  circle(size * 0.1, 2.2, 0.65);

  // Tick marks on the outer band.
  for (let i = 0; i < 72; i++) {
    const a = (i / 72) * Math.PI * 2;
    const r0 = size * (i % 6 === 0 ? 0.452 : 0.462);
    const r1 = size * 0.47;
    ctx.globalAlpha = i % 6 === 0 ? 0.9 : 0.45;
    ctx.lineWidth = i % 6 === 0 ? 4 : 2;
    ctx.beginPath();
    ctx.moveTo(cx + Math.cos(a) * r0, cy + Math.sin(a) * r0);
    ctx.lineTo(cx + Math.cos(a) * r1, cy + Math.sin(a) * r1);
    ctx.stroke();
  }

  // Angular runes (Elder Futhark flavoured strokes), laid out around a ring.
  const drawRune = (px, py, s, rot) => {
    ctx.save();
    ctx.translate(px, py);
    ctx.rotate(rot);
    ctx.globalAlpha = 1;
    ctx.lineWidth = Math.max(5, size * 0.007);
    ctx.beginPath();
    // A vertical stave plus 2-4 random branches.
    ctx.moveTo(0, -s);
    ctx.lineTo(0, s);
    ctx.stroke();
    ctx.beginPath();
    const branches = 2 + Math.floor(rand() * 3);
    for (let b = 0; b < branches; b++) {
      const y = -s + rand() * s * 1.8;
      const dir = rand() > 0.5 ? 1 : -1;
      const up = rand() > 0.45 ? -1 : 1;
      ctx.moveTo(0, y);
      ctx.lineTo(dir * s * (0.55 + rand() * 0.4), y + up * s * (0.35 + rand() * 0.55));
    }
    ctx.stroke();
    ctx.restore();
  };

  const outerCount = 26;
  for (let i = 0; i < outerCount; i++) {
    const a = (i / outerCount) * Math.PI * 2 - Math.PI / 2;
    const r = size * 0.414;
    drawRune(cx + Math.cos(a) * r, cy + Math.sin(a) * r, size * 0.027, a + Math.PI / 2);
  }
  const innerCount = 12;
  for (let i = 0; i < innerCount; i++) {
    const a = (i / innerCount) * Math.PI * 2 + 0.2;
    const r = size * 0.268;
    drawRune(cx + Math.cos(a) * r, cy + Math.sin(a) * r, size * 0.034, a + Math.PI / 2);
  }
  // Cross strokes in the inner band.
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * Math.PI * 2;
    ctx.globalAlpha = 0.55;
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(cx + Math.cos(a) * size * 0.36, cy + Math.sin(a) * size * 0.36);
    ctx.lineTo(cx + Math.cos(a) * size * 0.345, cy + Math.sin(a) * size * 0.345);
    ctx.stroke();
  }
  // Central sigil: triangle inside rings.
  ctx.globalAlpha = 0.9;
  ctx.lineWidth = 6;
  for (let pass = 0; pass < 2; pass++) {
    ctx.beginPath();
    for (let i = 0; i < 3; i++) {
      const a = -Math.PI / 2 + (pass === 0 ? 0 : Math.PI) + (i / 3) * Math.PI * 2;
      const r = size * 0.08;
      const x = cx + Math.cos(a) * r;
      const y = cy + Math.sin(a) * r;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.closePath();
    ctx.stroke();
  }
  return finishTexture(c, { srgb: true, wrap: false, aniso: 8 });
}

function makeSplatTexture() {
  const size = 256;
  const c = makeCanvas(size);
  const ctx = c.getContext('2d');
  let seed = 4242;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  const cx = size / 2;
  const cy = size / 2;
  // Main irregular pool.
  for (let layer = 0; layer < 4; layer++) {
    ctx.beginPath();
    const points = 30;
    for (let i = 0; i < points; i++) {
      const a = (i / points) * Math.PI * 2;
      const r = size * (0.17 + layer * 0.055) * (0.72 + rand() * 0.55) * (layer === 3 ? 0.55 : 1);
      const x = cx + Math.cos(a) * r;
      const y = cy + Math.sin(a) * r;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.closePath();
    ctx.fillStyle = `rgba(${70 + Math.floor(rand() * 30)},${4 + Math.floor(rand() * 8)},${5 + Math.floor(rand() * 8)},${layer === 3 ? 0.7 : 0.46})`;
    ctx.fill();
  }
  // Droplets and streaks.
  for (let i = 0; i < 34; i++) {
    const a = rand() * Math.PI * 2;
    const d = size * (0.16 + rand() * 0.3);
    const x = cx + Math.cos(a) * d;
    const y = cy + Math.sin(a) * d;
    const r = 2 + rand() * 9;
    ctx.fillStyle = `rgba(${55 + Math.floor(rand() * 35)},${3 + Math.floor(rand() * 7)},${4 + Math.floor(rand() * 6)},${0.5 + rand() * 0.35})`;
    ctx.beginPath();
    ctx.ellipse(x, y, r * (1 + rand() * 0.7), r, a, 0, Math.PI * 2);
    ctx.fill();
  }
  for (let i = 0; i < 8; i++) {
    const a = rand() * Math.PI * 2;
    const inner = size * 0.19;
    const outer = size * (0.3 + rand() * 0.16);
    ctx.strokeStyle = `rgba(75,5,8,${0.3 + rand() * 0.3})`;
    ctx.lineWidth = 2 + rand() * 5;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(cx + Math.cos(a) * inner, cy + Math.sin(a) * inner);
    const midA = a + (rand() - 0.5) * 0.25;
    ctx.quadraticCurveTo(cx + Math.cos(midA) * (inner + outer) * 0.5, cy + Math.sin(midA) * (inner + outer) * 0.5, cx + Math.cos(a) * outer, cy + Math.sin(a) * outer);
    ctx.stroke();
  }
  return finishTexture(c, { srgb: true, wrap: false, aniso: 4 });
}

function makeScratchTexture() {
  const size = 256;
  const c = makeCanvas(size);
  const ctx = c.getContext('2d');
  let seed = 8821;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  ctx.lineCap = 'round';
  // Three long weapon gouges running across the decal.
  for (let i = 0; i < 4; i++) {
    const y0 = size * (0.3 + i * 0.12 + (rand() - 0.5) * 0.06);
    const x0 = size * (0.06 + rand() * 0.12);
    const x1 = size * (0.78 + rand() * 0.16);
    const y1 = y0 + (rand() - 0.5) * size * 0.16;
    const grad = ctx.createLinearGradient(x0, 0, x1, 0);
    grad.addColorStop(0, 'rgba(235,240,250,0)');
    grad.addColorStop(0.12, 'rgba(235,240,250,0.85)');
    grad.addColorStop(0.7, 'rgba(255,245,225,0.7)');
    grad.addColorStop(1, 'rgba(255,240,220,0)');
    ctx.strokeStyle = grad;
    ctx.lineWidth = 1.4 + rand() * 3.2;
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.quadraticCurveTo((x0 + x1) / 2, y0 + (rand() - 0.5) * size * 0.2, x1, y1);
    ctx.stroke();
    // hot-white core
    ctx.strokeStyle = 'rgba(255,255,255,0.5)';
    ctx.lineWidth = 0.8;
    ctx.beginPath();
    ctx.moveTo(x0 + 14, y0);
    ctx.lineTo(x1 - 18, y1);
    ctx.stroke();
  }
  // Chips and sparks.
  for (let i = 0; i < 26; i++) {
    ctx.fillStyle = `rgba(255,${200 + Math.floor(rand() * 40)},${140 + Math.floor(rand() * 60)},${0.35 + rand() * 0.5})`;
    const x = size * (0.15 + rand() * 0.72);
    const y = size * (0.28 + rand() * 0.44);
    ctx.beginPath();
    ctx.arc(x, y, 0.7 + rand() * 2.2, 0, Math.PI * 2);
    ctx.fill();
  }
  return finishTexture(c, { srgb: true, wrap: false, aniso: 4 });
}

function makeImpactTexture() {
  const size = 256;
  const c = makeCanvas(size);
  const ctx = c.getContext('2d');
  let seed = 1917;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  const cx = size / 2;
  const cy = size / 2;
  // Sooty core.
  const grad = ctx.createRadialGradient(cx, cy, 0, cx, cy, size * 0.16);
  grad.addColorStop(0, 'rgba(18,16,14,0.85)');
  grad.addColorStop(0.5, 'rgba(30,26,22,0.5)');
  grad.addColorStop(1, 'rgba(30,26,22,0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);
  // Radial cracks.
  for (let i = 0; i < 15; i++) {
    const a = (i / 15) * Math.PI * 2 + (rand() - 0.5) * 0.35;
    let x = cx + Math.cos(a) * 6;
    let y = cy + Math.sin(a) * 6;
    ctx.strokeStyle = `rgba(20,18,16,${0.45 + rand() * 0.35})`;
    ctx.lineWidth = 2.8 * (0.5 + rand() * 0.8);
    ctx.beginPath();
    ctx.moveTo(x, y);
    const steps = 3 + Math.floor(rand() * 3);
    for (let s = 0; s < steps; s++) {
      const len = size * (0.035 + rand() * 0.045) * (1 - s * 0.12);
      const na = a + (rand() - 0.5) * 0.6;
      x += Math.cos(na) * len;
      y += Math.sin(na) * len;
      ctx.lineTo(x, y);
    }
    ctx.stroke();
  }
  // Small chips around the rim.
  for (let i = 0; i < 18; i++) {
    const a = rand() * Math.PI * 2;
    const d = size * (0.1 + rand() * 0.26);
    ctx.fillStyle = `rgba(35,30,25,${0.3 + rand() * 0.3})`;
    ctx.beginPath();
    ctx.arc(cx + Math.cos(a) * d, cy + Math.sin(a) * d, 1 + rand() * 3.5, 0, Math.PI * 2);
    ctx.fill();
  }
  return finishTexture(c, { srgb: true, wrap: false, aniso: 4 });
}

export function makeDecalTextures() {
  return { blood: makeSplatTexture(), scratch: makeScratchTexture(), impact: makeImpactTexture() };
}

// Stylized face plane texture. Eyes, brows and mouth are moved by morph targets.
export function makeFaceTexture() {
  const size = 128;
  const c = makeCanvas(size);
  const ctx = c.getContext('2d');
  const skin = ctx.createLinearGradient(0, 0, 0, size);
  skin.addColorStop(0, '#c79a74');
  skin.addColorStop(1, '#9a6c4e');
  ctx.fillStyle = skin;
  ctx.fillRect(0, 0, size, size);
  // Cheeks and nose shadow.
  ctx.fillStyle = 'rgba(80,35,25,0.18)';
  ctx.beginPath();
  ctx.ellipse(32, 80, 17, 12, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.beginPath();
  ctx.ellipse(96, 80, 17, 12, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = 'rgba(60,35,25,0.28)';
  ctx.beginPath();
  ctx.moveTo(64, 42);
  ctx.lineTo(58, 76);
  ctx.lineTo(70, 76);
  ctx.closePath();
  ctx.fill();
  // Eyes.
  for (const ex of [40, 88]) {
    ctx.fillStyle = '#f1e8dc';
    ctx.beginPath();
    ctx.ellipse(ex, 52, 11, 6, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#2b2019';
    ctx.beginPath();
    ctx.arc(ex, 52, 4.2, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#fff';
    ctx.beginPath();
    ctx.arc(ex - 1.4, 50.6, 1.2, 0, Math.PI * 2);
    ctx.fill();
  }
  // Brows and mouth.
  ctx.strokeStyle = '#3a2518';
  ctx.lineWidth = 5;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(27, 38);
  ctx.lineTo(52, 39);
  ctx.moveTo(76, 39);
  ctx.lineTo(101, 38);
  ctx.stroke();
  ctx.strokeStyle = '#4a231c';
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.moveTo(48, 100);
  ctx.lineTo(80, 100);
  ctx.stroke();
  // Helmet shadow at the top edge.
  const sh = ctx.createLinearGradient(0, 0, 0, 30);
  sh.addColorStop(0, 'rgba(0,0,0,0.65)');
  sh.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = sh;
  ctx.fillRect(0, 0, size, 30);
  return finishTexture(c, { srgb: true, wrap: false, aniso: 4 });
}

export async function buildTextureLibrary(renderer) {
  const aniso = Math.min(8, renderer.capabilities.getMaxAnisotropy());
  const lib = {};
  // Yield between generators so the loading screen can paint.
  const tick = () => new Promise((r) => setTimeout(r, 0));
  lib.floor = makeFlagstone(aniso);
  await tick();
  lib.wall = makeStoneBrick(aniso);
  await tick();
  lib.wood = makeWood(aniso);
  await tick();
  lib.metal = makeMetal(aniso);
  lib.cloth = makeCloth(aniso);
  lib.leather = makeLeather(aniso);
  lib.skin = makeSkin(aniso);
  await tick();
  lib.rune = makeRuneTexture();
  lib.decals = makeDecalTextures();
  return lib;
}

/** Clone a texture set and apply a UV repeat. */
export function repeatSet(set, rx, ry) {
  const out = {};
  for (const key of Object.keys(set)) {
    const t = set[key].clone();
    t.needsUpdate = true;
    t.repeat.set(rx, ry);
    out[key] = t;
  }
  return out;
}

/** Clone a single texture with a repeat. */
export function repeatTex(tex, rx = 1, ry = 1) {
  const t = tex.clone();
  t.needsUpdate = true;
  t.repeat.set(rx, ry);
  return t;
}
