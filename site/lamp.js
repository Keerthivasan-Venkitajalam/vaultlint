// Shows a note on paper: a bent sheet with ink you can almost feel, and an ultraviolet lamp over it.
const VERT = `#version 300 es
in vec2 at;                         // 0..1 across the sheet
uniform mat4 view;
uniform vec4 bend;                  // curl amount, curl direction, flutter, time
uniform float aspect;
out vec2 uv; out vec3 pos; out vec3 nor;
float rise(vec2 p) {
  float d = (p.x - .5) * cos(bend.y) + (p.y - .5) * sin(bend.y);
  return bend.x * (d * d - .08) + bend.z * sin(p.x * 5.2 + bend.w) * sin(p.y * 2.6 + bend.w * .7);
}
void main() {
  uv = at;
  vec3 p = vec3((at.x - .5) * aspect, .5 - at.y, rise(at));
  float e = .01;
  vec3 tx = vec3(e * aspect, 0., rise(at + vec2(e, 0.)) - rise(at));
  vec3 ty = vec3(0., -e, rise(at + vec2(0., e)) - rise(at));
  nor = normalize(cross(ty, tx));
  pos = p;
  gl_Position = view * vec4(p, 1.);
}`;
const FRAG = `#version 300 es
precision highp float;
in vec2 uv; in vec3 pos; in vec3 nor;
uniform sampler2D ink, glow;
uniform vec2 size;                  // of the ink texture
uniform float aspect;
uniform vec3 lamp;                  // x, y in sheet space, radius
uniform float lit;                  // 0 lamp off, 1 on
uniform float dark;                 // how far the room has been darkened
uniform vec3 sun;                   // direction of daylight
uniform float reveal;               // printing: 0 bare paper, 1 all of the ink
uniform float grain;
out vec4 color;
float hash(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p); f = f * f * (3. - 2. * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
}
float fbm(vec2 p) { float a = .5, v = 0.; for (int i = 0; i < 4; i++) { v += a * noise(p); p = p * 2.03 + 7.1; a *= .5; } return v; }
void main() {
  vec2 px = 1. / size;
  vec2 q = vec2(uv.x * aspect, uv.y);
  vec4 k = texture(ink, uv);
  float wet = 1.;
  if (reveal < 1.) { float edge = uv.x * .82 + .18 * fbm(q * 9.); wet = smoothstep(edge - .02, edge + .015, reveal * 1.06); }
  float a = k.a * wet;
  // Paper: cotton, slightly uneven.
  float cloud = fbm(q * 5.5), fine = noise(q * 420.) * .6 + noise(q * 900.) * .4;
  vec3 paper = vec3(.972, .957, .902) * (1. + (cloud - .5) * .05 + (fine - .5) * .05 * grain);
  // Intaglio ink stands up from the sheet, so it has a lit side.
  float hx = texture(ink, uv + vec2(px.x * 1.5, 0.)).a - texture(ink, uv - vec2(px.x * 1.5, 0.)).a;
  float hy = texture(ink, uv + vec2(0., px.y * 1.5)).a - texture(ink, uv - vec2(0., px.y * 1.5)).a;
  vec3 n = normalize(nor + vec3(-hx, hy, 0.) * .32 * wet + vec3(noise(q * 260.) - .5, noise(q * 260. + 9.) - .5, 0.) * .05 * grain);
  float day = clamp(dot(n, normalize(sun)), 0., 1.);
  float shade = .56 + .52 * day;
  vec3 inkc = k.a > 0. ? k.rgb / max(k.a, .001) : vec3(0.);
  vec3 c = mix(paper, inkc, a * .96) * shade;
  float gloss = pow(clamp(dot(reflect(-normalize(sun), n), vec3(0., 0., 1.)), 0., 1.), 24.);
  c += gloss * (.05 + .11 * a);
  // The lamp.
  vec2 d2 = q - vec2(lamp.x * aspect, lamp.y);
  float d = length(d2) / max(lamp.z, .0001);
  float beam = lit * (1. - smoothstep(.84, 1.02, d + (cloud - .5) * .05));
  float spill = lit * exp(-max(d - .9, 0.) * 2.6);
  float hot = exp(-d * d * 1.7);
  vec3 night = mix(vec3(.045, .02, .15), vec3(.2, .11, .6), .22 + .6 * hot) * (.86 + .28 * cloud);
  night *= mix(1., .42, a);
  vec4 g0 = texture(glow, uv);
  vec4 g1 = textureLod(glow, uv, 2.6), g2 = textureLod(glow, uv, 4.6), g3 = textureLod(glow, uv, 6.2);
  float energy = .5 + .75 * hot;
  vec3 fl = g0.rgb * 1.25 + g1.rgb * .55 + g2.rgb * .6 + g3.rgb * .55;
  vec3 under = night + fl * energy;
  vec3 room = c * mix(vec3(1.), vec3(.13, .13, .2), dark);
  room = mix(room, room * vec3(.72, .66, 1.12) + vec3(.03, .015, .12) * spill, spill * .55);
  c = mix(room, under, beam);
  // The rim, where the glass ends.
  c += vec3(.42, .3, 1.) * lit * exp(-pow((d - .96) / .028, 2.)) * .38;
  color = vec4(c, 1.);
}`;

const mul = (a, b) => {
  const o = new Float32Array(16);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) for (let k = 0; k < 4; k++) o[c * 4 + r] += a[k * 4 + r] * b[c * 4 + k];
  return o;
};
const rotX = (a) => new Float32Array([1, 0, 0, 0, 0, Math.cos(a), Math.sin(a), 0, 0, -Math.sin(a), Math.cos(a), 0, 0, 0, 0, 1]);
const rotY = (a) => new Float32Array([Math.cos(a), 0, -Math.sin(a), 0, 0, 1, 0, 0, Math.sin(a), 0, Math.cos(a), 0, 0, 0, 0, 1]);
const rotZ = (a) => new Float32Array([Math.cos(a), Math.sin(a), 0, 0, -Math.sin(a), Math.cos(a), 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
const move = (x, y, z) => new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1]);
function lens(fov, ratio, near, far) {
  const f = 1 / Math.tan(fov / 2);
  return new Float32Array([f / ratio, 0, 0, 0, 0, f, 0, 0, 0, 0, (far + near) / (near - far), -1, 0, 0, (2 * far * near) / (near - far), 0]);
}

/** A sheet on a canvas. Set fields on `state` and call draw(). */
export function sheet(canvas) {
  const gl = canvas.getContext('webgl2', { antialias: true, alpha: true, premultipliedAlpha: true, preserveDrawingBuffer: true });
  if (!gl) return undefined;
  const compile = (type, src) => {
    const s = gl.createShader(type);
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
    return s;
  };
  const prog = gl.createProgram();
  gl.attachShader(prog, compile(gl.VERTEX_SHADER, VERT));
  gl.attachShader(prog, compile(gl.FRAGMENT_SHADER, FRAG));
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog));
  gl.useProgram(prog);
  const at = {};
  for (let i = 0; i < gl.getProgramParameter(prog, gl.ACTIVE_UNIFORMS); i++) {
    const { name } = gl.getActiveUniform(prog, i);
    at[name] = gl.getUniformLocation(prog, name);
  }
  const NX = 48;
  const NY = 24;
  const pts = [];
  for (let y = 0; y < NY; y++)
    for (let x = 0; x < NX; x++)
      for (const [i, j] of [
        [0, 0],
        [1, 0],
        [0, 1],
        [1, 0],
        [1, 1],
        [0, 1],
      ])
        pts.push((x + i) / NX, (y + j) / NY);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(pts), gl.STATIC_DRAW);
  const loc = gl.getAttribLocation(prog, 'at');
  gl.enableVertexAttribArray(loc);
  gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
  gl.enable(gl.DEPTH_TEST);
  const aniso = gl.getExtension('EXT_texture_filter_anisotropic');
  const texture = (unit) => {
    const t = gl.createTexture();
    return (source) => {
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
      gl.generateMipmap(gl.TEXTURE_2D);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      if (aniso) gl.texParameterf(gl.TEXTURE_2D, aniso.TEXTURE_MAX_ANISOTROPY_EXT, 8);
    };
  };
  const setInk = texture(0);
  const setGlow = texture(1);
  gl.uniform1i(at.ink, 0);
  gl.uniform1i(at.glow, 1);
  const state = {
    rx: 0,
    ry: 0,
    rz: 0,
    x: 0,
    y: 0,
    zoom: 1,
    curl: 0.12,
    curlAt: 0.4,
    flutter: 0,
    t: 0,
    lamp: [0.5, 0.5, 0.3],
    lit: 0,
    dark: 0,
    sun: [-0.5, 0.62, 0.9],
    reveal: 1,
    grain: 1,
    aspect: 2,
  };
  let size = [1, 1];
  const FOV = 0.5;
  let view;
  const camera = () => {
    const ratio = canvas.width / canvas.height;
    // Far enough away that the sheet fills the canvas at zoom 1.
    const fit = Math.max(1, state.aspect / ratio);
    const z = (fit / 2 / Math.tan(FOV / 2)) * 1.06;
    view = mul(lens(FOV, ratio, 0.05, 30), mul(move(state.x, state.y, -z / state.zoom), mul(rotZ(state.rz), mul(rotX(state.rx), rotY(state.ry)))));
    return view;
  };
  return {
    state,
    print({ ink, uv }) {
      size = [ink.width, ink.height];
      state.aspect = ink.width / ink.height;
      setInk(ink);
      setGlow(uv);
    },
    resize(w, h, dpr = Math.min(devicePixelRatio || 1, 2)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    },
    /** Where a point on the canvas (0..1) lands on the sheet, ignoring the curl. */
    under(px, py) {
      const m = camera();
      // Invert the plane homography z=0 of the view matrix.
      const X = px * 2 - 1;
      const Y = 1 - py * 2;
      const a = m[0] - X * m[3];
      const b = m[4] - X * m[7];
      const c = X * m[15] - m[12];
      const d = m[1] - Y * m[3];
      const e = m[5] - Y * m[7];
      const f = Y * m[15] - m[13];
      const det = a * e - b * d;
      return [(c * e - b * f) / det / state.aspect + 0.5, 0.5 - (a * f - c * d) / det];
    },
    /** Where a point on the sheet lands on the canvas (0..1), ignoring the curl. */
    over(u, v) {
      const m = camera();
      const x = (u - 0.5) * state.aspect;
      const y = 0.5 - v;
      const w = m[3] * x + m[7] * y + m[15];
      return [((m[0] * x + m[4] * y + m[12]) / w + 1) / 2, (1 - (m[1] * x + m[5] * y + m[13]) / w) / 2];
    },
    /** Puts a point of the sheet somewhere on the canvas (-1..1), with `wide` of the sheet's width in view. */
    aim([u, v], wide, [sx, sy] = [0, 0]) {
      const ratio = canvas.width / canvas.height;
      const near = (wide * state.aspect) / (2 * Math.tan(FOV / 2) * ratio);
      state.zoom = ((Math.max(1, state.aspect / ratio) / 2 / Math.tan(FOV / 2)) * 1.06) / near;
      state.x = -(u - 0.5) * state.aspect + sx * Math.tan(FOV / 2) * ratio * near;
      state.y = v - 0.5 + sy * Math.tan(FOV / 2) * near;
    },
    draw() {
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      gl.uniformMatrix4fv(at.view, false, camera());
      gl.uniform4f(at.bend, state.curl, state.curlAt, state.flutter, state.t);
      gl.uniform1f(at.aspect, state.aspect);
      gl.uniform2f(at.size, size[0], size[1]);
      gl.uniform3f(at.lamp, ...state.lamp);
      gl.uniform1f(at.lit, state.lit);
      gl.uniform1f(at.dark, state.dark);
      gl.uniform3f(at.sun, ...state.sun);
      gl.uniform1f(at.reveal, state.reveal);
      gl.uniform1f(at.grain, state.grain);
      gl.drawArrays(gl.TRIANGLES, 0, NX * NY * 6);
    },
  };
}
