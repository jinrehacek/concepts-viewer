import { gl, canvas } from './boot.js';
import { MAX_PAL, STRIDE } from './document.js';
import { used, data } from './geometry.js';

// ---- GL
const shader = (type: number, src: string) => {
  const s = gl.createShader(type)!;
  gl.shaderSource(s, src);
  gl.compileShader(s);
  return s;
};
const program = (vs: string, fs: string) => {
  const p = gl.createProgram()!;
  gl.attachShader(p, shader(gl.VERTEX_SHADER, vs));
  gl.attachShader(p, shader(gl.FRAGMENT_SHADER, fs));
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS))
    throw new Error(gl.getProgramInfoLog(p)! + gl.getShaderInfoLog(gl.getAttachedShaders(p)![0]));
  return p;
};
const inkProg = program(
  `#version 300 es
precision highp float;
layout(location=0) in vec2 corner;
layout(location=1) in vec4 seg;
layout(location=2) in float rad;
layout(location=3) in vec4 col;
layout(location=4) in float ord;
layout(location=5) in vec2 meta;
uniform vec2 uC, uV, uB; uniform vec3 uPaper; uniform float uZ, uTime, uS, uDark, uWash; uniform mat2 uA; uniform float uVis[${MAX_PAL}];
out vec2 vP; flat out vec2 vA, vB; flat out float vR; flat out vec4 vCol;
void main() {
  float vis = uVis[int(meta.x)];
  vP = vec2(0); vA = vec2(0); vB = vec2(0); vR = 0.; vCol = vec4(0);
  if (meta.y > 1.5 || ord > uTime || vis <= 0.) { gl_Position = vec4(2, 2, 2, 1); return; }
  bool sel = meta.y > .5;
  vec2 p0 = sel ? uA * seg.xy + uB : seg.xy, p1 = sel ? uA * seg.zw + uB : seg.zw;
  float w = sel ? rad * uS : rad;
  // A line thinner than a pixel covers only part of it, so it fades instead of staying a full pixel wide.
  float r = max(w, .5 / uZ), R = r + 1. / uZ, fade = clamp(w * uZ * 2., 0., 1.);
  vec2 a = p0 - uC, b = p1 - uC, d = b - a; float L = length(d);
  vec2 t = L > 1e-4 ? d / L : vec2(1, 0), n = vec2(-t.y, t.x);
  vec2 p = (corner.x < 0. ? a : b) + t * corner.x * R + n * corner.y * R;
  vec3 c = col.rgb;
  if (uDark > .5) {
    float l = dot(c, vec3(.3, .59, .11));
    if (uWash < .5) c = l < .3 ? vec3(.91, .92, .93) : mix(c, vec3(1), .18);
    // A bright wash would swallow the light writing on it, so it sinks towards the paper as a deep, saturated tone.
    else { c = mix(uPaper, l < .3 ? vec3(.91, .92, .93) : c, .3); c = clamp(mix(vec3(dot(c, vec3(.3, .59, .11))), c, 1.6), 0., 1.); }
  }
  // Fade towards the paper rather than with alpha, because overlapping segments would show through.
  c = mix(uPaper, c, vis * (sel ? .6 : 1.));
  vP = p; vA = a; vB = b; vR = r; vCol = vec4(c, col.a * fade);
  gl_Position = vec4(p * uZ * 2. / uV * vec2(1, -1), 0, 1);
}`,
  `#version 300 es
precision highp float;
in vec2 vP; flat in vec2 vA, vB; flat in float vR; flat in vec4 vCol;
uniform float uZ; out vec4 o;
void main() {
  vec2 pa = vP - vA, ba = vB - vA;
  float h = clamp(dot(pa, ba) / max(dot(ba, ba), 1e-8), 0., 1.);
  float cov = clamp(.5 + (vR - length(pa - ba * h)) * uZ, 0., 1.);
  if (cov <= 0. || vCol.a <= 0.) discard;
  o = vec4(vCol.rgb * vCol.a, vCol.a) * cov;
}`,
);
const imgProg = program(
  `#version 300 es
precision highp float;
uniform vec2 uQ[4], uC, uV; uniform float uZ; uniform vec4 uUV; out vec2 vT;
void main() {
  int i = gl_VertexID;
  vT = mix(uUV.xy, uUV.zw, vec2(i == 1 || i == 2 ? 1 : 0, i >= 2 ? 1 : 0));
  gl_Position = vec4((uQ[i] - uC) * uZ * 2. / uV * vec2(1, -1), 0, 1);
}`,
  `#version 300 es
precision highp float;
in vec2 vT; uniform sampler2D uT; uniform float uDark, uAlpha; out vec4 o;
void main() {
  vec4 t = texture(uT, vT);
  if (uDark > .5 && t.a > 0.) {
    // Flip brightness but keep hues, so white slides go dark and colours stay recognisable.
    vec3 c = 1. - t.rgb / t.a; float l = dot(c, vec3(.3, .59, .11));
    t = vec4(clamp(2. * l - c, 0., 1.) * .92 + .03, 1) * t.a;
  }
  o = t * uAlpha;
}`,
);
const blitProg = program(
  `#version 300 es
void main() { gl_Position = vec4(vec2(gl_VertexID == 1 ? 3 : -1, gl_VertexID == 2 ? 3 : -1), 0, 1); }`,
  `#version 300 es
precision highp float;
uniform sampler2D uT; out vec4 o;
void main() { o = texelFetch(uT, ivec2(gl_FragCoord.xy), 0); }`,
);
const U: Record<string, Record<string, WebGLUniformLocation | null>> = {},
  names: Record<string, [WebGLProgram, string]> = {
    i: [inkProg, 'uC uV uB uPaper uZ uTime uS uDark uWash uA uVis'],
    m: [imgProg, 'uQ uC uV uZ uUV uDark uAlpha'],
  };
for (const [k, [p, list]] of Object.entries(names)) {
  U[k] = {};
  for (const n of list.split(' ')) U[k][n] = gl.getUniformLocation(p, n);
}

const vao = gl.createVertexArray();
gl.bindVertexArray(vao);
gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
gl.enableVertexAttribArray(0);
gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
const inst = gl.createBuffer();
let glCap = used + 400000 * STRIDE;
const allocate = () => {
  gl.bindBuffer(gl.ARRAY_BUFFER, inst);
  gl.bufferData(gl.ARRAY_BUFFER, glCap * 4, gl.DYNAMIC_DRAW);
  gl.bufferSubData(gl.ARRAY_BUFFER, 0, data.subarray(0, used));
};
allocate();
for (const i of [1, 2, 3, 4, 5]) {
  gl.enableVertexAttribArray(i);
  gl.vertexAttribDivisor(i, 1);
}
const bindChunk = (start: number) => {
  const b = start * STRIDE * 4,
    stride = STRIDE * 4;
  gl.vertexAttribPointer(1, 4, gl.FLOAT, false, stride, b);
  gl.vertexAttribPointer(2, 1, gl.FLOAT, false, stride, b + 16);
  gl.vertexAttribPointer(3, 4, gl.UNSIGNED_BYTE, true, stride, b + 20);
  gl.vertexAttribPointer(4, 1, gl.FLOAT, false, stride, b + 24);
  gl.vertexAttribPointer(5, 2, gl.UNSIGNED_BYTE, false, stride, b + 28);
};
const uploadSpan = (lo: number, hi: number) => {
  if (used > glCap) {
    glCap = used * 2;
    return allocate();
  }
  gl.bindBuffer(gl.ARRAY_BUFFER, inst);
  gl.bufferSubData(gl.ARRAY_BUFFER, lo * STRIDE * 4, data.subarray(lo * STRIDE, hi * STRIDE));
};

const emptyVao = gl.createVertexArray(),
  glassTex = gl.createTexture(),
  glassFbo = gl.createFramebuffer();
const sizeGlass = () => {
  gl.bindTexture(gl.TEXTURE_2D, glassTex);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, canvas.width, canvas.height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  gl.bindFramebuffer(gl.FRAMEBUFFER, glassFbo);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, glassTex, 0);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
};
gl.enable(gl.BLEND);
gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

export {
  program,
  sizeGlass,
  imgProg,
  emptyVao,
  U,
  inkProg,
  vao,
  inst,
  bindChunk,
  glassFbo,
  blitProg,
  glassTex,
  uploadSpan,
};
