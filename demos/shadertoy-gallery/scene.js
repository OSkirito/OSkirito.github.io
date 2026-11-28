// 009 的 CPU 场景生成与离屏三维绘制。几何公式、材质编号和固定随机种子来自原生 scene.cpp。
// 只依赖 WebGL2；调用方先绘制 Buffer A 天空，再调用 render()，最后执行 Image 色调映射。
const TAU = 6.2831853;
const UP = [0, 1, 0];
const EYE = [0, 4.9, 11];
const FOCUS = [0, 3.95, -15];
const GROUND = 0, BARK = 1, FOLIAGE = 2, BLADE = 3, PETAL = 4;
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const scale = (a, b) => [a[0] * b, a[1] * b, a[2] * b];
const product = (a, b) => [a[0] * b[0], a[1] * b[1], a[2] * b[2]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const normalize = a => scale(a, 1 / (Math.hypot(...a) || 1));
const mix = (a, b, t) => a * (1 - t) + b * t;
const mix3 = (a, b, t) => [mix(a[0], b[0], t), mix(a[1], b[1], t), mix(a[2], b[2], t)];
const smoothstep = (a, b, x) => { const t = Math.max(0, Math.min(1, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
const radial = angle => [Math.cos(angle), 0, Math.sin(angle)];
const SUN = normalize([-0.11, 0.64, -0.76]);

// 与 std::mt19937 使用相同的 32 位状态更新和种子，重新打开页面时保持林木与花带分布稳定。
class Random {
  constructor(seed = 9015) {
    this.state = new Uint32Array(624);
    this.state[0] = seed;
    for (let i = 1; i < 624; i++) this.state[i] = (Math.imul(1812433253, this.state[i - 1] ^ (this.state[i - 1] >>> 30)) + i) >>> 0;
    this.index = 624;
  }
  uint() {
    if (this.index === 624) {
      for (let i = 0; i < 624; i++) {
        const y = (this.state[i] & 0x80000000) | (this.state[(i + 1) % 624] & 0x7fffffff);
        this.state[i] = this.state[(i + 397) % 624] ^ (y >>> 1) ^ ((y & 1) ? 0x9908b0df : 0);
      }
      this.index = 0;
    }
    let y = this.state[this.index++];
    y ^= y >>> 11; y ^= (y << 7) & 0x9d2c5680; y ^= (y << 15) & 0xefc60000; y ^= y >>> 18;
    return y >>> 0;
  }
  unit() { return (this.uint() >>> 8) / 16777216; }
  range(low, high) { return mix(low, high, this.unit()); }
}

// 分页存储浮点数据，避免大森林先生成数百万个常驻 JS 顶点对象或反复扩容大数组。
class PackedMesh {
  constructor() { this.pages = []; this.length = 0; this.page = null; this.used = 65530; }
  vertex(v) {
    if (this.used + 10 > 65530) { this.page = new Float32Array(65530); this.pages.push(this.page); this.used = 0; }
    this.page.set(v, this.used); this.used += 10; this.length += 10;
  }
  finish() {
    const result = new Float32Array(this.length);
    let offset = 0;
    for (let i = 0; i < this.pages.length; i++) { const page = i === this.pages.length - 1 ? this.pages[i].subarray(0, this.used) : this.pages[i]; result.set(page, offset); offset += page.length; }
    this.pages.length = 0; this.page = null;
    return result;
  }
}
const vertex = (position, normal, color, material) => [...position, ...normal, ...color, material];
function triangle(mesh, a, b, c) { mesh.vertex(a); mesh.vertex(b); mesh.vertex(c); }
function quad(mesh, a, b, c, d) { triangle(mesh, a, b, c); triangle(mesh, a, c, d); }

function height(x, depth) {
  return .150 * (x + 5) + .095 * Math.sqrt((x + 6) ** 2 + 8)
    + 1.12 * Math.sin(.17 * depth + .09 * x) + .055 * depth - .45
    + .67 * Math.sin(.11 * x - .135 * depth)
    + .15 * Math.sin(.63 * x + .49 * depth) * Math.cos(.55 * depth);
}
const onGround = (x, depth) => [x, height(x, depth), -depth];
const woodlandEdge = x => Math.max(11, 29.5 - .28 * Math.max(x, 0) - .98 * Math.max(-x - 11, 0) + 3.1 * Math.sin(x * .19));
function blossomCover(x, depth) {
  const center = -14 + .102 * depth + 2.7 * Math.sin(.097 * depth) - 8 * (1 - smoothstep(0, 15, depth));
  return (.08 + .92 * smoothstep(3.2, 8, Math.abs(x - center))) * (.80 + .13 * Math.sin(.71 * x + .44 * depth) * Math.sin(.58 * depth - .29 * x));
}
function groundVertex(x, depth) {
  return vertex(onGround(x, depth), normalize([height(x - .08, depth) - height(x + .08, depth), .16, height(x, depth + .08) - height(x, depth - .08)]), [1, 1, 1], GROUND);
}
function buildTerrain() {
  const mesh = new PackedMesh(), step = Math.fround(.55);
  // 原生循环变量为 float；保留其累加舍入，避免 JS double 在边界多生成一列地形。
  for (let depth = -12; depth < 93; depth = Math.fround(depth + step)) for (let x = -80; x < 85; x = Math.fround(x + step)) {
    const nextX = Math.fround(x + step), nextDepth = Math.fround(depth + step);
    quad(mesh, groundVertex(x, depth), groundVertex(nextX, depth), groundVertex(nextX, nextDepth), groundVertex(x, nextDepth));
  }
  return mesh.finish();
}

function branch(mesh, start, end, base, tip, color, sides = 6) {
  const axis = normalize(sub(end, start)), side = normalize(cross(axis, Math.abs(axis[1]) > .92 ? [1, 0, 0] : UP)), other = cross(axis, side);
  for (let i = 0; i < sides; i++) {
    const a = TAU * i / sides, b = TAU * (i + 1) / sides;
    const na = add(scale(side, Math.cos(a)), scale(other, Math.sin(a))), nb = add(scale(side, Math.cos(b)), scale(other, Math.sin(b)));
    const ca = scale(color, .88 + .17 * Math.sin(a * 3 + .8)), cb = scale(color, .88 + .17 * Math.sin(b * 3 + .8));
    quad(mesh, vertex(add(start, scale(na, base)), na, ca, BARK), vertex(add(start, scale(nb, base)), nb, cb, BARK), vertex(add(end, scale(nb, tip)), nb, cb, BARK), vertex(add(end, scale(na, tip)), na, ca, BARK));
  }
}
function leaf(mesh, center, along, side, color) {
  const normal = normalize(cross(along, side));
  quad(mesh, vertex(sub(center, along), normal, scale(color, .83), FOLIAGE), vertex(add(center, side), normal, color, FOLIAGE), vertex(add(center, along), normal, scale(color, 1.16), FOLIAGE), vertex(sub(center, side), normal, color, FOLIAGE));
}
function crownCluster(mesh, random, center, size, color, detailed) {
  const rings = 6, sides = 9, vertices = [], phase = random.range(0, TAU);
  for (let row = 0; row <= rings; row++) {
    const polar = .5 * TAU * row / rings;
    vertices[row] = [];
    for (let col = 0; col < sides; col++) {
      const angle = TAU * (col + .45 * (row % 2)) / sides;
      const dir = add(scale(radial(angle), Math.sin(polar)), scale(UP, Math.cos(polar)));
      const shape = row === 0 || row === rings ? 1 : 1 + .20 * Math.sin(3 * angle + phase + 2.5 * polar) + random.range(-.18, .18);
      const shade = (.93 + .18 * dir[1]) * random.range(.76, 1.20);
      vertices[row][col] = vertex(add(center, scale(product(size, dir), shape)), normalize([dir[0] / size[0], dir[1] / size[1], dir[2] / size[2]]), scale(color, shade), FOLIAGE);
    }
  }
  for (let row = 0; row < rings; row++) for (let col = 0; col < sides; col++) {
    const next = (col + 1) % sides;
    if (row > 0) triangle(mesh, vertices[row][col], vertices[row][next], vertices[row + 1][next]);
    if (row < rings - 1) triangle(mesh, vertices[row][col], vertices[row + 1][next], vertices[row + 1][col]);
  }
  for (let i = 0; i < (detailed ? 69 : 17); i++) {
    const dir = normalize(add(radial(random.range(0, TAU)), scale(UP, random.range(-1.2, 1.7))));
    const point = add(center, scale(product(size, dir), random.range(.90, 1.31)));
    const width = Math.min(size[0], size[2]) * random.range(.048, .17);
    const axis = add(radial(random.range(0, TAU)), scale(UP, random.range(-.8, .8)));
    leaf(mesh, point, scale(axis, width), scale(cross(axis, UP), width * .55), scale(color, random.range(.80, 1.65)));
  }
}
function spreadingTree(mesh, random, root, tall, spread, color, hero) {
  const wood = [.095, .049, .023], lean = scale(radial(random.range(0, TAU)), tall * .078), kink = scale(radial(random.range(0, TAU)), tall * .026);
  const trunk = t => add(add(add(root, scale(UP, tall * t)), scale(lean, t * t)), scale(kink, Math.sin(7 * t)));
  for (let i = 0; i < 8; i++) { const t = i / 8; branch(mesh, trunk(t), trunk(t + .125), tall * (.025 * (1 - t) + .002), tall * (.025 * (.875 - t) + .002), wood, 8); }
  const limbs = hero ? 17 : 12, phase = random.range(0, TAU);
  for (let i = 0; i < limbs; i++) {
    const level = (i + random.range(.05, .85)) / limbs, t = mix(.24, .96, level), angle = phase + 2.39996 * i + .23 * Math.sin(57.8 * i + phase);
    const reach = spread * (1 - .73 * level * level) * random.range(.68, 1.22), lift = tall * random.range(.01, .09), start = trunk(t);
    const fork = add(add(start, scale(radial(angle), reach * .57)), scale(UP, lift * .32));
    const outer = add(add(start, scale(radial(angle + random.range(-.20, .20)), reach)), scale(UP, lift));
    const thickness = tall * mix(.013, .003, level);
    branch(mesh, start, fork, thickness, thickness * .58, wood); branch(mesh, fork, outer, thickness * .58, thickness * .13, wood);
    const sprays = hero ? 6 : 4;
    for (let j = 0; j < sprays; j++) {
      const along = .45 + .60 * (j + 1) / sprays, origin = mix3(start, outer, along), forkAngle = angle + (j % 2 === 0 ? 1 : -1) * random.range(.65, 1.35);
      const end = add(add(origin, scale(radial(forkAngle), reach * random.range(.12, .34))), scale(UP, tall * random.range(.02, .09)));
      branch(mesh, origin, end, thickness * .32, thickness * .08, wood, 4);
      const size = spread * (hero ? random.range(.135, .255) : random.range(.16, .29)) * mix(1, .73, level), tint = scale(color, random.range(.66, 1.24));
      crownCluster(mesh, random, end, scale([1.2, .59 + .29 * level, .94], size), tint, hero);
      if (hero || (i + j) % 3 === 0) crownCluster(mesh, random, add(add(end, scale(radial(forkAngle), size * .85)), scale(UP, size * .35)), scale([.65, .54, .63], size), scale(tint, 1.10), hero);
    }
  }
}
function bareFork(mesh, random, origin, heading, length, radius, level) {
  const end = add(origin, scale(heading, length));
  branch(mesh, origin, end, radius, radius * .54, [.115, .081, .060], level > 2 ? 5 : 3);
  if (level === 0) return;
  const side = radial(random.range(0, TAU));
  bareFork(mesh, random, end, normalize(add(add(heading, scale(side, .28)), scale(UP, .18))), length * random.range(.65, .84), radius * .54, level - 1);
  bareFork(mesh, random, mix3(origin, end, .77), normalize(add(sub(heading, scale(side, .84)), scale(UP, .15))), length * random.range(.53, .77), radius * .35, level - 1);
}
function undergrowth(mesh, random, root, size, color) {
  for (let i = 0; i < 13; i++) {
    const distance = random.range(.08, .65), center = add(add(root, scale(radial(2.39996 * i), size * distance)), scale(UP, size * (.57 - .51 * distance) * random.range(.74, 1.30)));
    const radius = size * random.range(.19, .36);
    crownCluster(mesh, random, center, scale([1, .81, .89], radius), scale(color, random.range(.70, 1.30)), false);
  }
}
function buildTrees(random) {
  const mesh = new PackedMesh();
  spreadingTree(mesh, random, onGround(-7.35, 13.4), 9.2, 3.65, [.132, .152, .024], true);
  spreadingTree(mesh, random, onGround(-19, 13), 13.8, 5.8, [.105, .130, .023], true);
  spreadingTree(mesh, random, onGround(-16.6, 16), 4.8, 2.35, [.115, .157, .033], true);
  for (let depth = 19.5; depth < 80; depth += 5.55) for (let column = -47; column < 65; column += 5.95) {
    const x = column + random.range(-2.4, 2.4), z = depth + random.range(-2.4, 2.4), edge = woodlandEdge(x);
    if (z < edge || Math.abs(x) > (z + 11) * .89 + 5) continue;
    const root = onGround(x, z), h = random.range(6.8, 14.8), spread = h * random.range(.30, .50), color = scale(mix3([.092, .123, .027], [.032, .090, .026], random.unit()), random.range(.63, 1.10));
    if (z > 41 && x < -4 && random.unit() < .42) bareFork(mesh, random, root, normalize(add(UP, scale(radial(random.range(0, TAU)), .13))), h * .38, h * .020, 6);
    else {
      spreadingTree(mesh, random, root, h, spread, color, false);
      if (z < edge + 10) {
        const bx = x + random.range(-3.4, 3.4), bz = z - random.range(1.1, 3.5), bush = random.range(2.6, 6);
        spreadingTree(mesh, random, onGround(bx, bz), bush, bush * random.range(.54, .76), scale(color, .81), false);
      }
    }
  }
  for (let x = -30; x < 2; x += 5.8) {
    const z = 32 + random.range(-2.5, 7);
    bareFork(mesh, random, onGround(x, z), normalize(add(UP, scale(radial(random.range(0, TAU)), .15))), random.range(4.3, 6.3), random.range(.18, .27), 6);
  }
  for (let x = -6; x < 40; x += 2.6) {
    const z = woodlandEdge(x) + random.range(.2, 4.8), size = random.range(1.9, 4.9);
    undergrowth(mesh, random, onGround(x, z), size, [.045, .098, .027]);
  }
  for (let i = 0; i < 13; i++) {
    const x = random.range(-32, 1), z = random.range(36, 51);
    bareFork(mesh, random, onGround(x, z), normalize(add(UP, scale(radial(random.range(0, TAU)), .20))), random.range(4.6, 7), random.range(.12, .24), 6);
  }
  return mesh.finish();
}

function ribbon(mesh, root, direction, tall, reach, width, color) {
  const side = cross(direction, UP);
  const sample = (t, edge) => {
    const center = add(add(root, scale(direction, reach * t * t)), scale(UP, tall * (t + .28 * Math.sin(t * 3.14))));
    const narrow = (1 - t) * (.60 + 1.1 * t), normal = normalize(add(sub(scale(UP, .28 + t), direction), scale(side, edge * .28)));
    return vertex(sub(add(center, scale(side, edge * width * narrow)), scale(UP, Math.abs(edge) * width * .17 * narrow)), normal, scale(color, .53 + .64 * t + .11 * edge), BLADE);
  };
  for (let i = 0; i < 3; i++) { const t = i / 3, next = (i + 1) / 3; quad(mesh, sample(t, -1), sample(t, 0), sample(next, 0), sample(next, -1)); quad(mesh, sample(t, 0), sample(t, 1), sample(next, 1), sample(next, 0)); }
}
function bell(mesh, start, axis, length, width) {
  const side = normalize(cross(axis, UP)), other = cross(axis, side), violet = [.118, .074, .72];
  const sample = (ring, petalIndex) => {
    const angle = TAU * petalIndex / 10, direction = add(scale(side, Math.cos(angle)), scale(other, Math.sin(angle))), lobe = petalIndex % 2 === 0 ? 1 : 0;
    const radii = [.37, .81, 1 + .36 * lobe, .64], lengths = [0, .63, 1 + .14 * lobe, .95], tones = [.63, .95, 1.32 + .29 * lobe, .35];
    return vertex(add(add(start, scale(axis, length * lengths[ring])), scale(direction, width * radii[ring])), normalize(sub(direction, scale(axis, .30))), scale(violet, tones[ring]), PETAL);
  };
  for (let i = 0; i < 10; i++) for (let ring = 0; ring < 3; ring++) quad(mesh, sample(ring, i), sample(ring, i + 1), sample(ring + 1, i + 1), sample(ring + 1, i));
}
function buildFlower(detailed) {
  const mesh = new PackedMesh(), green = [.081, .179, .023], stem = [[0, 0, 0], [.011, .18, 0], [.039, .34, 0], [.087, .46, 0], [.148, .483, 0]];
  for (let i = 1; i < stem.length; i++) {
    if (detailed) branch(mesh, stem[i - 1], stem[i], .0054, .0040, green, 4);
    else quad(mesh, vertex(stem[i - 1], UP, green, BLADE), vertex(add(stem[i - 1], [.010, 0, 0]), UP, green, BLADE), vertex(add(stem[i], [.010, 0, 0]), UP, green, BLADE), vertex(stem[i], UP, green, BLADE));
  }
  if (detailed) { ribbon(mesh, [0, 0, 0], radial(.4), .22, .19, .024, green); ribbon(mesh, [0, 0, 0], radial(3), .25, .16, .021, green); }
  const violet = [.128, .086, .76];
  for (let i = 0; i < 4; i++) {
    const top = add(mix3(stem[2], stem[3], i / 3), [.015 * i, .009 * i, 0]), outward = radial(-.90 + (i % 2) * 1.65 + i * .17);
    const start = sub(add(top, scale(outward, .065 - .008 * i)), scale(UP, .018)), axis = normalize(sub(scale(outward, .54), UP));
    if (detailed) { branch(mesh, top, start, .0030, .0020, green, 4); bell(mesh, start, axis, .090 - .009 * i, .033 - .002 * i); }
    else {
      const tip = add(start, scale(axis, .077)), side = scale(cross(outward, UP), .035);
      triangle(mesh, vertex(top, UP, scale(violet, .65), PETAL), vertex(add(tip, side), UP, scale(violet, 1.20), PETAL), vertex(sub(tip, side), UP, violet, PETAL));
      triangle(mesh, vertex(top, UP, scale(violet, .70), PETAL), vertex(add(tip, scale(outward, .034)), UP, scale(violet, 1.16), PETAL), vertex(sub(tip, scale(outward, .034)), UP, violet, PETAL));
    }
  }
  return mesh.finish();
}
function scatterPlants(random) {
  const near = [], far = [], grass = [];
  for (let depth = -6; depth < 44; depth += .235) {
    const halfWidth = (depth + 11) * .94 + 3;
    for (let x = -halfWidth; x < halfWidth; x += .235) {
      const px = x + random.range(-.118, .118), pz = depth + random.range(-.118, .118);
      if (pz > woodlandEdge(px) + random.range(-1, 4)) continue;
      const root = sub(onGround(px, pz), scale(UP, .016)), cover = blossomCover(px, pz), distance = Math.hypot(px, pz + 11), detail = 1 - smoothstep(13, 25, distance);
      if (random.unit() < cover * mix(.54, .95, detail)) {
        const flowers = random.unit() < detail ? near : far, size = random.range(.44, 1.25) * (1 + .23 * detail);
        flowers.push(...root, size, random.range(0, TAU), random.unit());
      }
      if (random.unit() < mix(.66, .55, cover) * mix(.38, 1, detail)) grass.push(...root, random.range(.35, 1.12), random.range(0, TAU), random.unit());
    }
  }
  return { near: new Float32Array(near), far: new Float32Array(far), grass: new Float32Array(grass) };
}

function multiply4(a, b) {
  const out = new Float32Array(16);
  for (let column = 0; column < 4; column++) for (let row = 0; row < 4; row++)
    out[column * 4 + row] = a[row] * b[column * 4] + a[4 + row] * b[column * 4 + 1] + a[8 + row] * b[column * 4 + 2] + a[12 + row] * b[column * 4 + 3];
  return out;
}
function lookAt(eye, focus) {
  const z = normalize(sub(eye, focus)), x = normalize(cross(UP, z)), y = cross(z, x);
  return new Float32Array([x[0], y[0], z[0], 0, x[1], y[1], z[1], 0, x[2], y[2], z[2], 0, -dot(x, eye), -dot(y, eye), -dot(z, eye), 1]);
}
function perspective(aspect) {
  const f = 1 / Math.tan(41 * Math.PI / 360), near = .2, far = 190;
  return new Float32Array([f / aspect, 0, 0, 0, 0, f, 0, 0, 0, 0, (far + near) / (near - far), -1, 0, 0, 2 * far * near / (near - far), 0]);
}
function orthographic() {
  const left = -54, right = 54, bottom = -44, top = 44, near = .5, far = 140;
  return new Float32Array([2 / (right - left), 0, 0, 0, 0, 2 / (top - bottom), 0, 0, 0, 0, -2 / (far - near), 0, -(right + left) / (right - left), -(top + bottom) / (top - bottom), -(far + near) / (far - near), 1]);
}

// 核心接口接受原文或已转换的 ES 300 源码；补充 shadow sampler 精度并适配 WebGL 没有边框采样的限制。
function sceneShader(source, name) {
  if (typeof source !== 'string' || !source.trim()) throw new Error(`009 缺少 ${name} 着色器。`);
  let text = source.replace(/^\uFEFF/, '').replace(/^\s*#version[^\r\n]*(?:\r?\n)?/m, '');
  text = text.replace(/uniform\s+sampler2DShadow\s+/g, 'uniform highp sampler2DShadow ');
  if (name === 'fragment') text = text.replace('vec2 texel = 1.25 / vec2(textureSize(uShadow, 0));', 'if (any(lessThan(uv, vec3(0.0))) || any(greaterThan(uv, vec3(1.0)))) return 1.0;\n    vec2 texel = 1.25 / vec2(textureSize(uShadow, 0));');
  return '#version 300 es\nprecision highp float;\nprecision highp int;\n' + text;
}
function makeProgram(gl, vertexSource, fragmentSource, label) {
  const shaders = [], program = gl.createProgram();
  if (!program) throw new Error('无法创建 009 WebGL 程序。');
  try {
    for (const [type, source] of [[gl.VERTEX_SHADER, vertexSource], [gl.FRAGMENT_SHADER, fragmentSource]]) {
      const shader = gl.createShader(type);
      if (!shader) throw new Error('无法创建 009 着色器。');
      shaders.push(shader); gl.shaderSource(shader, source); gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(`${label}: ${gl.getShaderInfoLog(shader)}`);
      gl.attachShader(program, shader);
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(`${label}: ${gl.getProgramInfoLog(program)}`);
    return program;
  } catch (error) { gl.deleteProgram(program); throw error; }
  finally { shaders.forEach(shader => gl.deleteShader(shader)); }
}

// 保存当前绘制上下文，确保 009 的深度测试、实例属性和阴影纹理不会影响其它分页示例。
function saveState(gl) {
  const activeTexture = gl.getParameter(gl.ACTIVE_TEXTURE);
  gl.activeTexture(gl.TEXTURE0);
  const texture0 = gl.getParameter(gl.TEXTURE_BINDING_2D);
  const sampler0 = gl.getParameter(gl.SAMPLER_BINDING);
  gl.activeTexture(activeTexture);
  return {
    activeTexture, texture0, sampler0, program: gl.getParameter(gl.CURRENT_PROGRAM), vao: gl.getParameter(gl.VERTEX_ARRAY_BINDING),
    arrayBuffer: gl.getParameter(gl.ARRAY_BUFFER_BINDING), drawFramebuffer: gl.getParameter(gl.DRAW_FRAMEBUFFER_BINDING), readFramebuffer: gl.getParameter(gl.READ_FRAMEBUFFER_BINDING),
    viewport: gl.getParameter(gl.VIEWPORT), depth: gl.isEnabled(gl.DEPTH_TEST), blend: gl.isEnabled(gl.BLEND), cull: gl.isEnabled(gl.CULL_FACE), scissor: gl.isEnabled(gl.SCISSOR_TEST),
    depthFunc: gl.getParameter(gl.DEPTH_FUNC), depthMask: gl.getParameter(gl.DEPTH_WRITEMASK), clearDepth: gl.getParameter(gl.DEPTH_CLEAR_VALUE), colorMask: gl.getParameter(gl.COLOR_WRITEMASK),
  };
}
function restoreState(gl, state) {
  gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, state.drawFramebuffer); gl.bindFramebuffer(gl.READ_FRAMEBUFFER, state.readFramebuffer);
  gl.viewport(...state.viewport); gl.useProgram(state.program); gl.bindVertexArray(state.vao); gl.bindBuffer(gl.ARRAY_BUFFER, state.arrayBuffer);
  gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, state.texture0); gl.bindSampler(0, state.sampler0); gl.activeTexture(state.activeTexture);
  for (const [flag, value] of [[gl.DEPTH_TEST, state.depth], [gl.BLEND, state.blend], [gl.CULL_FACE, state.cull], [gl.SCISSOR_TEST, state.scissor]]) value ? gl.enable(flag) : gl.disable(flag);
  gl.depthFunc(state.depthFunc); gl.depthMask(state.depthMask); gl.clearDepth(state.clearDepth); gl.colorMask(...state.colorMask);
}

/**
 * 创建 009 三维子通道。sources 包含 vertex、fragment、depth 的 GLSL 字符串。
 * render({width,height,time,sunlight,haze,flowers,wind}) 只清深度、保留已绘制的天空颜色。
 * 调用方当前绑定的 framebuffer 必须有深度附件；线性 HDR 颜色由外部 Image 通道显示。
 */
export function createScene009(gl, sources) {
  if (!gl || typeof gl.createVertexArray !== 'function') throw new Error('009 需要 WebGL 2。');
  const previous = saveState(gl), owned = { programs: [], buffers: [], vaos: [], textures: [], framebuffers: [] };
  let disposed = false;
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    owned.programs.forEach(value => gl.deleteProgram(value)); owned.buffers.forEach(value => gl.deleteBuffer(value));
    owned.vaos.forEach(value => gl.deleteVertexArray(value)); owned.textures.forEach(value => gl.deleteTexture(value)); owned.framebuffers.forEach(value => gl.deleteFramebuffer(value));
  };
  try {
    const vertexSource = sceneShader(sources?.vertex, 'vertex'), fragmentSource = sceneShader(sources?.fragment, 'fragment'), depthSource = sceneShader(sources?.depth, 'depth');
    const surface = makeProgram(gl, vertexSource, fragmentSource, '009 Scene'); owned.programs.push(surface);
    const depth = makeProgram(gl, vertexSource, depthSource, '009 Depth'); owned.programs.push(depth);
    const uniforms = program => new Map(['uViewProjection', 'uInstanced', 'iTime', 'uWind', 'uDensity', 'uEye', 'uSunDirection', 'uSunlight', 'uHaze', 'uFlowers', 'uLightProjection', 'uShadow'].map(name => [name, gl.getUniformLocation(program, name)]));
    const u = uniforms(surface), ud = uniforms(depth);
    const upload = (vertices, instances) => {
      const vao = gl.createVertexArray(), buffer = gl.createBuffer();
      if (!vao || !buffer) { if (vao) gl.deleteVertexArray(vao); if (buffer) gl.deleteBuffer(buffer); throw new Error('009 场景几何无法分配 GPU 缓冲。'); }
      owned.vaos.push(vao); owned.buffers.push(buffer); gl.bindVertexArray(vao); gl.bindBuffer(gl.ARRAY_BUFFER, buffer); gl.bufferData(gl.ARRAY_BUFFER, vertices, gl.STATIC_DRAW);
      for (const [location, count, offset] of [[0, 3, 0], [1, 3, 12], [2, 3, 24], [3, 1, 36]]) { gl.enableVertexAttribArray(location); gl.vertexAttribPointer(location, count, gl.FLOAT, false, 40, offset); }
      if (instances) {
        const instanceBuffer = gl.createBuffer(); if (!instanceBuffer) throw new Error('009 实例缓冲无法分配。'); owned.buffers.push(instanceBuffer);
        gl.bindBuffer(gl.ARRAY_BUFFER, instanceBuffer); gl.bufferData(gl.ARRAY_BUFFER, instances, gl.STATIC_DRAW);
        for (const [location, count, offset] of [[4, 3, 0], [5, 1, 12], [6, 2, 16]]) { gl.enableVertexAttribArray(location); gl.vertexAttribPointer(location, count, gl.FLOAT, false, 24, offset); gl.vertexAttribDivisor(location, 1); }
      }
      return { vao, count: vertices.length / 10, instances: instances ? instances.length / 6 : 0, instanced: Boolean(instances) };
    };
    const draw = mesh => { gl.bindVertexArray(mesh.vao); if (mesh.instanced) gl.drawArraysInstanced(gl.TRIANGLES, 0, mesh.count, mesh.instances); else gl.drawArrays(gl.TRIANGLES, 0, mesh.count); };

    // 原生完整几何逐一生成、立即上传，CPU 不同时保留整片森林及地形的副本。
    const random = new Random(), terrain = upload(buildTerrain()), trees = upload(buildTrees(random));
    const instances = scatterPlants(random), nearFlowers = upload(buildFlower(true), instances.near), farFlowers = upload(buildFlower(false), instances.far);
    const grassMesh = new PackedMesh(), green = [.088, .190, .026];
    ribbon(grassMesh, [0, 0, 0], radial(.02), .37, .21, .029, green); ribbon(grassMesh, [0, 0, 0], radial(2.50), .29, .19, .022, scale(green, .88)); ribbon(grassMesh, [0, 0, 0], radial(4.81), .42, .16, .021, scale(green, 1.06));
    const grass = upload(grassMesh.finish(), instances.grass);
    const view = lookAt(EYE, FOCUS), lightFocus = [1, 4, -24], lightProjection = multiply4(orthographic(), lookAt(add(lightFocus, scale(SUN, 74)), lightFocus));

    // 树影是静态的，只在创建场景时绘制一次。WebGL2 用 clamp-to-edge，并在 shader 中显式处理阴影域外区域。
    const shadow = gl.createTexture(), shadowFramebuffer = gl.createFramebuffer();
    if (!shadow || !shadowFramebuffer) { if (shadow) gl.deleteTexture(shadow); if (shadowFramebuffer) gl.deleteFramebuffer(shadowFramebuffer); throw new Error('009 阴影目标无法分配。'); }
    owned.textures.push(shadow); owned.framebuffers.push(shadowFramebuffer);
    const shadowSize = Math.min(2048, gl.getParameter(gl.MAX_TEXTURE_SIZE));
    gl.activeTexture(gl.TEXTURE0); gl.bindSampler(0, null); gl.bindTexture(gl.TEXTURE_2D, shadow);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.DEPTH_COMPONENT24, shadowSize, shadowSize, 0, gl.DEPTH_COMPONENT, gl.UNSIGNED_INT, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_FUNC, gl.LEQUAL);
    gl.bindFramebuffer(gl.FRAMEBUFFER, shadowFramebuffer); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, shadow, 0); gl.drawBuffers([gl.NONE]); gl.readBuffer(gl.NONE);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw new Error('009 阴影帧缓冲不完整。');
    gl.viewport(0, 0, shadowSize, shadowSize); gl.disable(gl.SCISSOR_TEST); gl.disable(gl.CULL_FACE); gl.disable(gl.BLEND); gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LESS); gl.depthMask(true); gl.clearDepth(1); gl.clear(gl.DEPTH_BUFFER_BIT);
    gl.useProgram(depth); gl.uniformMatrix4fv(ud.get('uViewProjection'), false, lightProjection); gl.uniform1i(ud.get('uInstanced'), 0); draw(trees);
    const stats = Object.freeze({ terrainVertices: terrain.count, treeVertices: trees.count, nearFlowers: nearFlowers.instances, farFlowers: farFlowers.instances, grass: grass.instances, shadowSize });

    return {
      stats,
      render({ width = gl.drawingBufferWidth, height = gl.drawingBufferHeight, time = 0, sunlight = .92, haze = .88, flowers = 1, wind = .36 } = {}) {
        if (disposed) return;
        width = Math.max(1, Math.floor(width)); height = Math.max(1, Math.floor(height));
        const state = saveState(gl);
        try {
          gl.viewport(0, 0, width, height); gl.disable(gl.SCISSOR_TEST); gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LESS); gl.depthMask(true); gl.clearDepth(1); gl.clear(gl.DEPTH_BUFFER_BIT);
          gl.disable(gl.CULL_FACE); gl.disable(gl.BLEND); gl.colorMask(true, true, true, true); gl.useProgram(surface);
          gl.uniformMatrix4fv(u.get('uViewProjection'), false, multiply4(perspective(width / height), view)); gl.uniformMatrix4fv(u.get('uLightProjection'), false, lightProjection);
          gl.uniform3fv(u.get('uEye'), EYE); gl.uniform3fv(u.get('uSunDirection'), SUN); gl.uniform1f(u.get('uSunlight'), sunlight); gl.uniform1f(u.get('uHaze'), haze); gl.uniform1f(u.get('uFlowers'), flowers);
          gl.uniform1f(u.get('iTime'), time); gl.uniform1f(u.get('uWind'), wind); gl.uniform1i(u.get('uShadow'), 0); gl.activeTexture(gl.TEXTURE0); gl.bindSampler(0, null); gl.bindTexture(gl.TEXTURE_2D, shadow);
          gl.uniform1i(u.get('uInstanced'), 0); draw(terrain); draw(trees);
          gl.uniform1i(u.get('uInstanced'), 1); gl.uniform1f(u.get('uDensity'), 1); draw(grass);
          if (flowers > 0) { gl.uniform1f(u.get('uDensity'), flowers); draw(farFlowers); draw(nearFlowers); }
        } finally { restoreState(gl, state); }
      },
      dispose,
    };
  } catch (error) { dispose(); throw error; }
  finally { restoreState(gl, previous); }
}
