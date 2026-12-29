export const vertex = `
attribute vec2 film;
uniform float uShake, uTime;
varying vec2 vFilm;
varying vec3 vNormal2, vPlace;
void main() {
  vFilm = film;
  float wave = sin(film.x * 2.6 - uTime * 23.) * .55 + sin(film.x * 5.1 + uTime * 31.) * .2;
  float loose = smoothstep(.35, 2.2, abs(film.x));
  vec3 place = position + normal * wave * uShake * .09 * (.18 + loose);
  float slope = cos(film.x * 2.6 - uTime * 23.) * uShake * .16 * (.18 + loose);
  vNormal2 = normalize(normal + vec3(slope, 0., 0.));
  vPlace = place;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(place, 1.);
}`

export const fragment = `
precision highp float;
uniform sampler2D uPictures, uPrint, uPencil;
uniform float uAt, uSmear, uDrawn;
uniform float uShot[7], uDeveloped[7], uFlash[7];
varying vec2 vFilm;
varying vec3 vNormal2, vPlace;

const vec3 BASE = vec3(.098, .082, .071);
const vec2 PICTURE = vec2(.4737, .3158);

float hash(vec2 p) { return fract(sin(dot(p, vec2(41.7, 289.3))) * 43758.5453); }
float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3. - 2. * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + 1.), f.x), f.y);
}
float box(vec2 p, vec2 size, float round) {
  vec2 q = abs(p) - size + round;
  return length(max(q, 0.)) + min(max(q.x, q.y), 0.) - round;
}

vec3 developed(int take, vec2 p, vec2 dx, vec2 dy) {
  vec2 cell = vec2(float(take % 3), float(take / 3));
  vec2 uv = clamp(p, .003, .997);
  vec3 seen = textureGrad(uPictures, (cell + uv) / 3., dx / 3., dy / 3.).rgb;
  vec3 mask = vec3(.98, .60, .33) * (1. - seen * .93) + vec3(.03, .012, .004);
  float blotch = noise(p * vec2(6., 4.) + float(take) * 7.) * .6 + noise(p * vec2(19., 13.)) * .25;
  float light = dot(seen, vec3(.3, .6, .1));
  float progress = smoothstep(0., .42, uDeveloped[take] * 1.55 - blotch - (1. - light) * .28);
  vec3 grey = mix(mask, vec3(light), smoothstep(0., .5, progress));
  return mix(grey, seen, progress);
}

vec4 stock(float u, float v, vec2 du) {
  float cell = floor(u);
  vec2 at = vec2(fract(u), v) - .5;
  float fine = max(length(du), 1e-4);

  vec2 hole = vec2((fract(u * 8.) - .5) / 8., abs(v - .5) - .379);
  float holes = box(hole, vec2(.0265, .037), .011);
  float solid = smoothstep(-fine * .6, fine * .6, holes);

  vec3 colour = BASE;
  float picture = 1. - smoothstep(-fine * .6, fine * .6, box(at, PICTURE, .012));
  int take = int(cell);
  if (take >= 0 && take < 7 && cell >= 0.) {
    vec2 p = at / PICTURE * .5 + .5;
    if (picture > 0.) {
      vec3 seen = developed(take, p, vec2(du.x, dFdx(v) * 1.5) / .947, vec2(du.y, dFdy(v) * 1.5) / .947);
      seen = mix(seen, vec3(1., .985, .95), uFlash[take]);
      colour = mix(colour, seen, picture * uShot[take]);
    }
    float band = v < .5 ? 0. : 1.;
    float edge = band < .5 ? v / .084 : (v - .916) / .084;
    if (edge > 0. && edge < 1. && uShot[take] > 0.) {
      vec2 uv = vec2(fract(u), (float(take) * 2. + band + edge) / 14.);
      float ink = textureGrad(uPrint, uv, vec2(du.x, dFdx(v) / 1.176), vec2(du.y, dFdy(v) / 1.176)).a;
      colour = mix(colour, vec3(1., .78, .18), ink * .94);
    }
  }
  return vec4(colour, solid);
}

void main() {
  float u = vFilm.x + uAt, v = vFilm.y;
  vec2 du = vec2(dFdx(vFilm.x), dFdy(vFilm.x));
  float dv = fwidth(v);

  vec4 film = stock(u, v, du);
  if (abs(uSmear) > .004) {
    vec4 sum = vec4(0.);
    float jitter = hash(gl_FragCoord.xy) - .5;
    for (int tap = 0; tap < 10; tap++) sum += stock(u + uSmear * ((float(tap) + jitter) / 9. - .5) * 1.4, v, du);
    film = sum / 10.;
  }

  vec3 normal = normalize(vNormal2) * (gl_FrontFacing ? 1. : -1.);
  vec3 eye = normalize(cameraPosition - vPlace);
  vec3 bounce = reflect(-eye, normal);
  float facing = clamp(dot(eye, normal), 0., 1.);
  float rim = pow(1. - facing, 3.);
  float window = smoothstep(.50, .62, bounce.y) * smoothstep(.96, .80, bounce.y) * smoothstep(-.7, .1, bounce.x) * .22;
  float strip = smoothstep(.10, .16, bounce.y - bounce.x * .22) * smoothstep(.27, .21, bounce.y - bounce.x * .22) * .07;
  vec3 shine = vec3(.86, .95, 1.) * (rim * .55 + window + strip);
  vec3 colour = film.rgb * mix(.90, 1., facing) + shine * (1. - film.rgb * .75);

  if (uDrawn > 0. && u > -.18 && u < 1.18) {
    vec2 mark = texture2D(uPencil, (vec2(u, v) - .5) / 1.36 + .5).rg;
    float grain = noise(vec2(u, v) * 210.) * .55 + noise(vec2(u, v) * 90.) * .45;
    float wax = smoothstep(-.12, .12, mark.x - .1 + (grain - .5) * .75) * step(mark.y, uDrawn) * smoothstep(.12, .34, grain + .12);
    colour = mix(colour, vec3(.871, .165, .106), wax * .96);
  }

  float side = smoothstep(0., dv * 1.4, v) * smoothstep(0., dv * 1.4, 1. - v);
  float alpha = film.a * side;
  gl_FragColor = vec4(colour * alpha, alpha);
  if (alpha < .003) discard;
}`

export const shadowVertex = `
attribute vec2 film;
uniform vec4 uTable;
varying vec2 vFilm;
varying float vHigh;
void main() {
  vFilm = film;
  vec3 up = normalize(uTable.xyz);
  float level = -uTable.w * up.z - .30;
  float high = max(0., dot(position, up) - level);
  vec3 fall = normalize(vec3(.12, -1., -.55));
  vec3 place = position + fall * high / max(.2, -dot(fall, up)) * .30;
  vHigh = high;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(place, 1.);
}`

export const shadowFragment = `
precision highp float;
uniform sampler2D uPictures;
uniform float uAt;
uniform float uShot[7], uDeveloped[7];
varying vec2 vFilm;
varying float vHigh;
void main() {
  float u = vFilm.x + uAt, v = vFilm.y;
  float soft = mix(.12, .30, clamp(vHigh / 2., 0., 1.));
  float cover = smoothstep(-.25, soft, v) * smoothstep(-.25, soft, 1. - v);
  cover *= cover;
  int take = int(floor(u));
  vec3 tint = vec3(.36, .50, .58);
  if (take >= 0 && take < 7 && u >= 0.) {
    vec2 p = clamp(vec2(fract(u), (v - .184) / .632), .1, .9);
    vec3 seen = textureLod(uPictures, (vec2(float(take % 3), float(take / 3)) + p) / 3., 7.).rgb;
    seen = mix(vec3(.9, .55, .3) * (1. - seen), seen, uDeveloped[take]);
    float middle = smoothstep(.0, .3, fract(u)) * smoothstep(1., .7, fract(u));
    tint = mix(tint, seen, .75 * uShot[take] * middle);
  }
  float alpha = cover * .25;
  gl_FragColor = vec4(tint * alpha, alpha);
}`
