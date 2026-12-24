// The programs of the scene. Everything that shines goes to a picture of its own (`shine`: the colour in rgb, how
// much in a), so the last step can add it over a dark ground or soak it into a light one like ink.
const HEAD = `#version 300 es
precision highp float;
precision highp int;
`

// The lights of the moment: where (xyz) and how strong (w); its age and its colour.
export const LIGHTS = 10
const WAVES = `
uniform vec4 uLight[${LIGHTS}];
uniform vec2 uLightInfo[${LIGHTS}];
uniform vec3 uHot;
uniform vec3 uCool;
uniform vec2 uPointer;
uniform float uPointerOn;
uniform float uAspect;
uniform int uLook;
// What the waves give to a point of the surface: a glow at the hub and a ring that runs out from it.
vec4 waves(vec3 p, vec3 n) {
  vec4 sum = vec4(0.0);
  for (int i = 0; i < ${LIGHTS}; i++) {
    float power = uLight[i].w;
    if (power <= 0.0) continue;
    vec3 to = uLight[i].xyz - p;
    float d = length(to);
    float age = uLightInfo[i].x;
    float ring = age * 30.0;
    float front = exp(-pow((d - ring) / 3.4, 2.0)) * exp(-d / 21.0) * 0.8;
    float core = exp(-d * d / 34.0) * 1.35 + exp(-d * d / 230.0) * 0.34 + exp(-d * d / 1300.0) * 0.09;
    float facing = 0.45 + 0.55 * max(0.0, dot(n, normalize(to + n * 7.0)));
    // The ring that leaves the hub is paler than the hub.
    float tint = uLightInfo[i].y;
    vec3 c = mix(uHot, uCool, tint) * core + mix(mix(uHot, uCool, tint), vec3(1.0), 0.22) * front;
    // On paper a wave is a wash of one ink, fading outwards; its points and lines are drawn on it, deeper.
    if (uLook != 0) {
      front *= 0.45;
      core = exp(-d * d / 26.0) * 0.75 + exp(-d * d / 150.0) * 0.42 + exp(-d * d / 800.0) * 0.12;
      c = mix(uHot, uCool, tint) * (core + front);
    }
    sum += vec4(c, core + front) * power * facing;
  }
  return sum;
}
// The ink of the points and the lines: on paper, an ember; on a dark ground, the light itself.
vec4 ember(vec4 w) {
  return uLook == 1 ? vec4(w.rgb * mix(vec3(0.9), vec3(0.86, 0.45, 0.4), step(w.b, w.r)), w.a) : w;
}
float near(vec4 clip) {
  vec2 at = clip.xy / clip.w - uPointer;
  at.x *= uAspect;
  return uPointerOn * exp(-dot(at, at) / 0.035);
}
`

export const BODY_VERTEX = `${HEAD}
layout(location=0) in vec3 aPosition;
layout(location=1) in vec3 aNormal;
layout(location=2) in vec2 aFold;
uniform mat4 uView;
uniform mat4 uProjection;
out vec3 vPosition;
out vec3 vNormal;
out vec3 vEyeNormal;
out vec3 vEye;
out vec2 vFold;
out vec4 vClip;
void main() {
  vec4 eye = uView * vec4(aPosition, 1.0);
  vPosition = aPosition;
  vNormal = aNormal;
  vEyeNormal = mat3(uView) * aNormal;
  vEye = eye.xyz;
  vFold = aFold;
  gl_Position = uProjection * eye;
  vClip = gl_Position;
}`

export const BODY_FRAGMENT = `${HEAD}
in vec3 vPosition;
in vec3 vNormal;
in vec3 vEyeNormal;
in vec3 vEye;
in vec2 vFold;
in vec4 vClip;
layout(location=0) out vec4 body;
layout(location=1) out vec4 shine;
uniform vec3 uGround;
uniform vec3 uAccent;
uniform vec3 uInk;
${WAVES}
// The stem is cut nowhere: its end melts into the ground.
float stays() {
  return vFold.y > 1.5 ? smoothstep(-80.0, -50.0, vPosition.y) : 1.0;
}
void main() {
  vec3 n = normalize(vEyeNormal);
  vec3 eye = normalize(-vEye);
  float fold = vFold.x;
  float facing = clamp(dot(n, eye), 0.0, 1.0);
  float rim = pow(1.0 - facing, 2.6);
  // A soft light from above and behind the shoulder, a faint one from below, and the sky.
  float key = max(0.0, dot(n, normalize(vec3(-0.45, 0.78, 0.52))));
  float back = max(0.0, dot(n, normalize(vec3(0.75, 0.1, -0.55))));
  float hollow = smoothstep(0.02, 0.85, fold);
  // Farther parts sink into the ground a little: the eye reads depth.
  float depth = clamp((-vEye.z - 330.0) / 210.0, 0.0, 1.0);
  vec4 w = waves(vPosition, normalize(vNormal));
  float hand = near(vClip);
  vec3 c;
  if (uLook == 0) {
    vec3 deep = mix(uGround, uAccent, 0.05);
    vec3 crown = mix(uGround, uAccent, 0.34);
    c = mix(deep, crown, hollow * (0.16 + 0.84 * key));
    c += uAccent * back * hollow * 0.22;
    c += uAccent * rim * (0.2 + 0.5 * hollow);
    vec3 h = normalize(normalize(vec3(-0.45, 0.78, 0.52)) + eye);
    c += mix(uAccent, vec3(1.0), 0.6) * pow(max(0.0, dot(n, h)), 34.0) * 0.16 * hollow;
    c += uAccent * hand * hollow * 0.34;
    c = mix(c, uGround, depth * 0.42);
    shine = w * (0.08 + 0.92 * hollow) * (0.35 + 0.65 * key + 0.5 * rim) * 0.8;
  } else if (uLook == 1) {
    vec3 paper = mix(uGround, vec3(1.0), 0.7);
    vec3 shade = mix(uGround, uAccent, 0.5);
    float lit = 0.5 + 0.5 * dot(n, normalize(vec3(-0.45, 0.78, 0.52)));
    c = mix(shade, paper, clamp(0.12 + 0.95 * lit * lit, 0.0, 1.0));
    // The furrows go from the shade of a slope to a deep blue green at the bottom, never to a flat patch.
    vec3 bottom = mix(mix(uInk, uAccent, 0.8), c, 0.16 + 0.3 * lit);
    c = mix(bottom, c, smoothstep(0.0, 0.95, fold));
    c = mix(c, mix(uGround, uAccent, 0.62), rim * 0.62);
    c = mix(c, uAccent, hand * 0.22 * hollow);
    c = mix(c, uGround, depth * 0.3);
    shine = w * (0.35 + 0.65 * hollow) * 1.05;
  } else {
    float line = smoothstep(0.16, 0.5, fold) * smoothstep(0.16, 0.42, facing);
    c = mix(uInk, uGround, line);
    shine = vec4(w.rgb, w.a) * line * 0.9;
  }
  float here = stays();
  body = vec4(c, 1.0) * here;
  shine *= here;
}`

export const DOT_VERTEX = `${HEAD}
layout(location=0) in vec3 aPosition;
layout(location=1) in vec3 aNormal;
layout(location=2) in vec4 aLook;
uniform mat4 uView;
uniform mat4 uProjection;
uniform float uScale;
uniform float uTime;
uniform vec3 uAccent;
uniform vec3 uInk;
out vec4 vShine;
${WAVES}
void main() {
  vec3 p = aPosition + aNormal * 0.45;
  vec4 eye = uView * vec4(p, 1.0);
  gl_Position = uProjection * eye;
  vec3 n = normalize(mat3(uView) * aNormal);
  float facing = clamp(dot(n, normalize(-eye.xyz)), 0.0, 1.0);
  vec4 w = waves(aPosition, aNormal);
  float hand = near(gl_Position);
  float breath = 0.78 + 0.22 * sin(uTime * (0.5 + aLook.z) + aLook.z * 40.0);
  float rest = aLook.y * breath * (0.25 + 0.75 * aLook.w);
  vec3 cold = uLook == 0 ? mix(uAccent, vec3(1.0), 0.38) : mix(uAccent, uInk, uLook == 1 ? 0.0 : 1.0);
  float edge = uLook == 0 ? mix(0.75, 0.42, facing) : 0.7;
  float quiet = rest * edge * (uLook == 0 ? 0.8 : uLook == 1 ? 0.5 : 0.5) * (1.0 + 2.2 * hand) * smoothstep(-80.0, -54.0, aPosition.y);
  vShine = vec4(cold * quiet, quiet) + ember(w) * aLook.y * (uLook == 0 ? 2.0 : 3.6);
  float size = aLook.x * (1.0 + 0.9 * min(1.0, w.a) + 0.5 * hand);
  gl_PointSize = max(1.0, size * uScale / -eye.z);
}`

export const DOT_FRAGMENT = `${HEAD}
in vec4 vShine;
layout(location=0) out vec4 body;
layout(location=1) out vec4 shine;
void main() {
  vec2 q = gl_PointCoord * 2.0 - 1.0;
  float r = dot(q, q);
  if (r > 1.0) discard;
  float soft = 1.0 - r;
  body = vec4(0.0);
  shine = vShine * soft * soft * 1.5;
}`

// The threads on the surface.
export const THREAD_VERTEX = `${HEAD}
layout(location=0) in vec3 aPosition;
layout(location=1) in vec3 aNormal;
uniform mat4 uView;
uniform mat4 uProjection;
uniform vec3 uAccent;
uniform vec3 uInk;
out vec4 vShine;
${WAVES}
void main() {
  vec4 eye = uView * vec4(aPosition + aNormal * 0.4, 1.0);
  gl_Position = uProjection * eye;
  vec4 w = waves(aPosition, aNormal);
  float quiet = (uLook == 0 ? 0.105 : uLook == 1 ? 0.12 : 0.1) * (1.0 + 4.0 * near(gl_Position));
  vec3 cold = uLook == 2 ? uInk : uAccent;
  vShine = (vec4(cold * quiet, quiet) + ember(w) * (uLook == 0 ? 0.62 : 1.5)) * smoothstep(-72.0, -50.0, aPosition.y);
}`

export const LINE_FRAGMENT = `${HEAD}
in vec4 vShine;
layout(location=0) out vec4 body;
layout(location=1) out vec4 shine;
void main() {
  body = vec4(0.0);
  shine = vShine;
}`

// The long fibres, inside: each looks up its run (when it starts, when it arrives, which way, how strong).
export const FIBRE_VERTEX = `${HEAD}
layout(location=0) in vec3 aPosition;
layout(location=1) in vec3 aAlong;
uniform mat4 uView;
uniform mat4 uProjection;
uniform float uTime;
uniform int uLook;
uniform vec3 uAccent;
uniform vec3 uInk;
uniform vec3 uHot;
uniform vec3 uCool;
uniform highp sampler2D uRuns;
out vec4 vShine;
void main() {
  vec4 eye = uView * vec4(aPosition, 1.0);
  gl_Position = uProjection * eye;
  // What is on the far side is seen through the brain, dimmer.
  float depth = clamp((-eye.z - 340.0) / 150.0, 0.0, 1.0);
  float through = mix(1.0, 0.22, depth);
  vec4 run = texelFetch(uRuns, ivec2(int(aAlong.y), 0), 0);
  vec4 more = texelFetch(uRuns, ivec2(int(aAlong.y), 1), 0);
  float s = run.z > 0.5 ? aAlong.x : 1.0 - aAlong.x;
  float head = (uTime - run.x) / max(0.001, run.y - run.x);
  float behind = head - s;
  float tail = behind >= 0.0 ? exp(-behind * 2.4) : exp(behind * 60.0);
  float gone = exp(-max(0.0, uTime - run.y) * 1.5);
  float pulse = run.x < 0.0 || uTime < run.x ? 0.0 : run.w * tail * gone;
  float spark = run.x < 0.0 || uTime < run.x ? 0.0 : run.w * exp(-pow(behind * 26.0, 2.0)) * step(head, 1.05);
  float quiet = (uLook == 0 ? 0.03 : uLook == 1 ? 0.045 : 0.03) * aAlong.z;
  vec3 warm = mix(uHot, uCool, more.x);
  if (uLook == 1) warm *= mix(vec3(0.9, 0.52, 0.4), vec3(1.0), more.x);
  pulse *= uLook == 0 ? 1.0 : 1.7;
  vec3 cold = uLook == 2 ? uInk : uAccent;
  vShine = (vec4(cold * quiet, quiet) + vec4(warm, 1.0) * pulse * 1.5 + vec4(mix(warm, vec3(1.0), uLook == 0 ? 0.65 : 0.0), 1.0) * spark * 3.4) * through;
}`

export const SCREEN_VERTEX = `${HEAD}
out vec2 vAt;
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  vAt = p;
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`

export const DOWN_FRAGMENT = `${HEAD}
in vec2 vAt;
uniform sampler2D uFrom;
uniform vec2 uStep;
out vec4 colour;
void main() {
  vec4 s = texture(uFrom, vAt) * 4.0;
  s += texture(uFrom, vAt + uStep * vec2(1.0, 1.0));
  s += texture(uFrom, vAt + uStep * vec2(-1.0, 1.0));
  s += texture(uFrom, vAt + uStep * vec2(1.0, -1.0));
  s += texture(uFrom, vAt + uStep * vec2(-1.0, -1.0));
  colour = s / 8.0;
}`

export const UP_FRAGMENT = `${HEAD}
in vec2 vAt;
uniform sampler2D uFrom;
uniform vec2 uStep;
uniform float uGain;
out vec4 colour;
void main() {
  vec4 s = vec4(0.0);
  s += texture(uFrom, vAt + uStep * vec2(-2.0, 0.0)) + texture(uFrom, vAt + uStep * vec2(2.0, 0.0));
  s += texture(uFrom, vAt + uStep * vec2(0.0, 2.0)) + texture(uFrom, vAt + uStep * vec2(0.0, -2.0));
  s += 2.0 * (texture(uFrom, vAt + uStep * vec2(-1.0, 1.0)) + texture(uFrom, vAt + uStep * vec2(1.0, 1.0)));
  s += 2.0 * (texture(uFrom, vAt + uStep * vec2(-1.0, -1.0)) + texture(uFrom, vAt + uStep * vec2(1.0, -1.0)));
  colour = s / 12.0 * uGain;
}`

export const LAST_FRAGMENT = `${HEAD}
in vec2 vAt;
uniform sampler2D uBody;
uniform sampler2D uShine;
uniform sampler2D uBloom;
uniform int uLook;
uniform vec3 uGround;
uniform vec3 uAccent;
uniform float uAspect;
uniform vec2 uMiddle;
uniform float uBloomGain;
out vec4 colour;
float grain(vec2 p) {
  return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715))));
}
void main() {
  vec2 q = vAt - uMiddle;
  q.x *= uAspect;
  float halo = exp(-dot(q, q) * 3.4);
  vec3 ground = uGround;
  if (uLook == 0) ground += uAccent * (halo * 0.13 + 0.012);
  else if (uLook == 1) ground = mix(mix(uGround, uAccent, 0.17), vec3(1.0), halo * 0.82);
  vec4 b = texture(uBody, vAt);
  vec4 s = texture(uShine, vAt);
  vec4 g = texture(uBloom, vAt) * uBloomGain;
  // The body is laid over the ground by how much of the pixel it fills.
  vec3 c = b.rgb + ground * (1.0 - b.a);
  if (uLook == 0) {
    vec3 light = s.rgb + g.rgb;
    c += light;
    // Too bright a colour turns to white softly instead of being cut.
    float top = max(c.r, max(c.g, c.b));
    if (top > 0.8) {
      float held = 0.8 + 0.2 * (1.0 - exp(-(top - 0.8) / 0.55));
      c = mix(c * held / top, vec3(held), 1.0 - exp(-(top - 0.8) * 0.42));
    }
  } else {
    // On paper what shines cannot add light: it tints, the more the stronger, like a wash of bright ink.
    vec4 ink = s + g * (uLook == 1 ? 0.7 : 0.2);
    c = mix(c, ink.rgb / max(ink.a, 0.0001), 1.0 - exp(-ink.a * (uLook == 1 ? 1.25 : 1.8)));
  }
  c += (grain(gl_FragCoord.xy) - 0.5) / 255.0;
  colour = vec4(c, 1.0);
}`
