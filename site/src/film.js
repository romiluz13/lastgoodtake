import {
  BufferAttribute, BufferGeometry, CanvasTexture, DataTexture, DoubleSide, LinearFilter, LinearMipmapLinearFilter, MathUtils, Mesh,
  NoColorSpace, PerspectiveCamera, Raycaster, RGFormat, HalfFloatType, DataUtils, Scene, ShaderMaterial, Vector2, Vector3, Vector4, WebGLRenderer,
} from 'three'
import { pencilLoop } from '../../brand/pencil.js'
import { fragment, shadowFragment, shadowVertex, vertex } from './shaders.js'

const TAKES = 7
const COLUMNS = 3
const ACROSS = 10
const FIELD = 26
const DEVELOP = 0.42

/* `tall` is how high the film looks at that point, in pixels of `screen`, which fixes its distance. `gate` is the point people look at; after going back, `pan` slides the view so the frames to its right are seen, because nothing lies to its left. */
const LAYOUTS = {
  wide: {
    screen: [1440, 900],
    gate: 3,
    pan: 230,
    points: [
      { x: -420, y: 118, tall: 250, up: [0.05, 0.85, -0.6] },
      { x: 24, y: 224, tall: 298, up: [-0.04, 0.92, -0.42] },
      { x: 466, y: 304, tall: 402, up: [-0.09, 0.99, -0.2] },
      { x: 985, y: 328, tall: 510, up: [-0.04, 1, -0.02] },
      { x: 1500, y: 300, tall: 452, up: [0.08, 1, -0.2] },
      { x: 1960, y: 224, tall: 340, up: [0.2, 0.9, -0.5] },
    ],
  },
  tall: {
    screen: [390, 844],
    gate: 2,
    pan: 0,
    points: [
      { x: -330, y: 48, tall: 200, up: [0, 0.85, -0.6] },
      { x: -150, y: 164, tall: 256, up: [-0.08, 0.97, -0.22] },
      { x: 192, y: 220, tall: 298, up: [-0.04, 1, -0.02] },
      { x: 500, y: 206, tall: 284, up: [0.06, 1, -0.12] },
      { x: 790, y: 130, tall: 224, up: [0.15, 0.95, -0.4] },
    ],
  },
}

const wait = (image) => image.decode().then(() => image)
const picture = (take) => wait(Object.assign(new Image(), { src: `take-${take}.webp` }))

function sharp(canvas, gl) {
  return Object.assign(new CanvasTexture(canvas), { colorSpace: NoColorSpace, flipY: false, minFilter: LinearMipmapLinearFilter, anisotropy: Math.min(8, gl.capabilities.getMaxAnisotropy()) })
}

function pictures(images, cellWidth, gl) {
  const cellHeight = Math.round(cellWidth / 1.5)
  const canvas = Object.assign(document.createElement('canvas'), { width: cellWidth * COLUMNS, height: cellHeight * COLUMNS })
  const context = canvas.getContext('2d')
  images.forEach((image, index) => context.drawImage(image, (index % COLUMNS) * cellWidth, Math.floor(index / COLUMNS) * cellHeight, cellWidth, cellHeight))
  return sharp(canvas, gl)
}

function edgePrint(prompts, gl) {
  const [width, height] = [1024, 88]
  const canvas = Object.assign(document.createElement('canvas'), { width, height: height * 2 * TAKES })
  const context = canvas.getContext('2d')
  context.fillStyle = '#FFC72E'
  context.textBaseline = 'middle'
  const draw = (text, x, y, size) => {
    context.font = `600 expanded ${size}px Archivo`
    context.fillText(text, x, y)
  }
  prompts.forEach((prompt, index) => {
    const top = index * height * 2 + height / 2
    draw(String(index + 1), 30, top, 58)
    draw(String(index + 1), 30, top + height, 58)
    draw(prompt, 100, top + height, 48)
  })
  return sharp(canvas, gl)
}

function pencilTexture() {
  const size = 512
  const loop = pencilLoop({ cx: 0.5, cy: 0.5, rx: 0.4, ry: 0.3, width: 0.0185 })
  const data = new Uint16Array(size * size * 2).fill(DataUtils.toHalfFloat(-1))
  const nearest = new Float32Array(size * size).fill(-1)
  const reach = 0.026
  for (let index = 0; index < loop.length - 1; index++) {
    for (const part of [0, 0.5]) {
      const [a, b] = [loop[index], loop[index + 1]]
      const [x, y, wide, along] = ['x', 'y', 'width', 'along'].map((key) => a[key] + (b[key] - a[key]) * part)
      for (let row = Math.floor((y - reach) * size); row <= (y + reach) * size; row++) {
        for (let column = Math.floor((x - reach) * size); column <= (x + reach) * size; column++) {
          if (row < 0 || column < 0 || row >= size || column >= size) continue
          const inside = wide / 2 - Math.hypot((column + 0.5) / size - x, (row + 0.5) / size - y)
          const cell = row * size + column
          if (inside <= nearest[cell]) continue
          nearest[cell] = inside
          data[cell * 2] = DataUtils.toHalfFloat(inside * 130)
          data[cell * 2 + 1] = DataUtils.toHalfFloat(along)
        }
      }
    }
  }
  const texture = new DataTexture(data, size, size, RGFormat, HalfFloatType)
  Object.assign(texture, { minFilter: LinearFilter, magFilter: LinearFilter, needsUpdate: true })
  return texture
}

function curve(points, at) {
  const index = Math.min(points.length - 2, Math.max(0, Math.floor(at)))
  const t = at - index
  const pick = (offset) => points[Math.min(points.length - 1, Math.max(0, index + offset))]
  const [a, b, c, d] = [-1, 0, 1, 2].map(pick)
  const blend = (p, q, r, s) => 0.5 * (2 * q + (r - p) * t + (2 * p - 5 * q + 4 * r - s) * t * t + (3 * q - p - 3 * r + s) * t * t * t)
  return new Vector3(blend(a.x, b.x, c.x, d.x), blend(a.y, b.y, c.y, d.y), blend(a.z, b.z, c.z, d.z))
}

/* Samples the path at even distances, so frames never stretch. `s` is film length measured from the gate, in frames. */
function ribbon(layout, width, height, focal) {
  const [baseWidth, baseHeight] = layout.screen
  const zoom = layout === LAYOUTS.wide ? Math.min(width / baseWidth, height / baseHeight) : width / baseWidth
  const drop = layout === LAYOUTS.wide ? 84 * Math.max(0, 1 - zoom) : 0
  const place = ({ x, y, tall }) => {
    const depth = focal / (tall * zoom)
    return new Vector3(((x - baseWidth / 2) * zoom) * depth / focal, (height / 2 - y * zoom - drop) * depth / focal, -depth)
  }
  const centres = layout.points.map(place)
  const ups = layout.points.map(({ up }) => new Vector3(...up))
  const fine = Array.from({ length: 1200 }, (_, index) => (index / 1199) * (centres.length - 1))
  const path = fine.map((at) => curve(centres, at))
  const lengths = [0]
  for (let index = 1; index < path.length; index++) lengths.push(lengths[index - 1] + path[index].distanceTo(path[index - 1]))
  const gate = lengths[Math.round((layout.gate / (centres.length - 1)) * 1199)]
  const total = lengths.at(-1)
  const count = Math.round(total * 40)
  const rows = []
  let cursor = 0
  for (let index = 0; index <= count; index++) {
    const goal = (index / count) * total
    while (cursor < lengths.length - 2 && lengths[cursor + 1] < goal) cursor++
    const part = (goal - lengths[cursor]) / (lengths[cursor + 1] - lengths[cursor])
    rows.push({ s: goal - gate, centre: path[cursor].clone().lerp(path[cursor + 1], part), up: curve(ups, fine[cursor] + (fine[cursor + 1] - fine[cursor]) * part) })
  }
  rows.forEach((row, index) => {
    const along = rows[Math.min(count, index + 1)].centre.clone().sub(rows[Math.max(0, index - 1)].centre).normalize()
    row.up.addScaledVector(along, -row.up.dot(along)).normalize()
    row.normal = along.cross(row.up).normalize()
  })
  return rows
}

function sheet(rows, from, to) {
  const wide = ACROSS + 1
  const position = new Float32Array(rows.length * wide * 3)
  const normal = new Float32Array(rows.length * wide * 3)
  const film = new Float32Array(rows.length * wide * 2)
  const index = []
  rows.forEach(({ s, centre, up, normal: face }, row) => {
    for (let column = 0; column < wide; column++) {
      const v = from + (to - from) * (column / ACROSS)
      const cell = row * wide + column
      const bow = 0.05 * (1 - (2 * v - 1) ** 2)
      const point = centre.clone().addScaledVector(up, 0.5 - v).addScaledVector(face, bow)
      const bent = face.clone().addScaledVector(up, 0.4 * (0.5 - v)).normalize()
      point.toArray(position, cell * 3)
      bent.toArray(normal, cell * 3)
      film.set([s, v], cell * 2)
      if (row && column) index.push(cell, cell - 1, cell - wide, cell - 1, cell - wide - 1, cell - wide)
    }
  })
  const geometry = new BufferGeometry()
  geometry.setAttribute('position', new BufferAttribute(position, 3))
  geometry.setAttribute('normal', new BufferAttribute(normal, 3))
  geometry.setAttribute('film', new BufferAttribute(film, 2))
  geometry.setIndex(index)
  return geometry
}

export async function openFilm({ holder, gate, prompts, onPick, onDrag, onLost }) {
  const canvas = document.createElement('canvas')
  canvas.ariaHidden = 'true'
  const renderer = new WebGLRenderer({ canvas, alpha: true, antialias: true, powerPreference: 'high-performance' })
  const small = Math.min(innerWidth, innerHeight) < 600
  const [images] = await Promise.all([
    Promise.all(Array.from({ length: TAKES }, (_, index) => picture(index + 1))),
    document.fonts.load('600 expanded 46px Archivo', 'Make'),
  ])

  const uniforms = {
    uPictures: { value: pictures(images, small ? 900 : 1200, renderer) },
    uPrint: { value: edgePrint(prompts, renderer) },
    uPencil: { value: pencilTexture() },
    uAt: { value: 0 },
    uSmear: { value: 0 },
    uShake: { value: 0 },
    uTime: { value: 0 },
    uShot: { value: new Array(TAKES).fill(0) },
    uDeveloped: { value: new Array(TAKES).fill(1) },
    uFlash: { value: new Array(TAKES).fill(0) },
    uDrawn: { value: 0 },
    uTable: { value: new Vector4(0, 0.62, 0.78, 0) },
  }
  const scene = new Scene()
  const camera = new PerspectiveCamera(FIELD, 1, 0.1, 60)
  const film = new Mesh(new BufferGeometry(), new ShaderMaterial({ vertexShader: vertex, fragmentShader: fragment, uniforms, transparent: true, premultipliedAlpha: true, side: DoubleSide }))
  const shadow = new Mesh(new BufferGeometry(), new ShaderMaterial({ vertexShader: shadowVertex, fragmentShader: shadowFragment, uniforms, transparent: true, premultipliedAlpha: true, side: DoubleSide, depthWrite: false, depthTest: false }))
  shadow.renderOrder = -1
  film.frustumCulled = shadow.frustumCulled = false
  scene.add(shadow, film)

  const state = { at: 0, speed: 0, held: false, shot: 3, target: 0, keeper: false, away: false, hover: -1, look: -1, pan: 0, home: 0, lean: new Vector2(), leaning: new Vector2(), arrive: null }
  const touch = matchMedia('(hover: none)').matches
  let last = 0
  let queued = 0

  function layOut() {
    const { width, height } = holder.getBoundingClientRect()
    const layout = width <= 640 ? LAYOUTS.tall : LAYOUTS.wide
    renderer.setPixelRatio(Math.min(devicePixelRatio, 2))
    renderer.setSize(width, height, false)
    camera.aspect = width / height
    camera.updateProjectionMatrix()
    camera.position.set(0, 0, 0)
    camera.rotation.set(0, 0, 0)
    camera.updateMatrixWorld()
    const focal = height / 2 / Math.tan((FIELD * Math.PI) / 360)
    const rows = ribbon(layout, width, height, focal)
    film.geometry.dispose()
    shadow.geometry.dispose()
    film.geometry = sheet(rows, 0, 1)
    shadow.geometry = sheet(rows, -0.25, 1.25)
    const centre = rows.reduce((best, row) => (Math.abs(row.s) < Math.abs(best.s) ? row : best))
    uniforms.uTable.value.w = -centre.centre.z + 1.1
    const corner = (x, y) => centre.centre.clone().addScaledVector(centre.up, y).add(new Vector3(x, 0, 0)).project(camera)
    const [a, b] = [corner(-0.47, 0.316), corner(0.47, -0.316)]
    const box = { left: (a.x + 1) * width / 2, top: (1 - a.y) * height / 2, width: (b.x - a.x) * width / 2, height: (a.y - b.y) * height / 2 }
    for (const [side, length] of Object.entries(box)) gate.style.setProperty(`--film-${side}`, `${length}px`)
    state.pixels = (b.x - a.x) * width / 2 / 0.94
    state.pan = layout.pan * Math.min(width / layout.screen[0], height / layout.screen[1])
    state.reach = -centre.centre.z / focal
    slide()
    wake()
  }

  const panned = () => state.pan * state.home * (1 - MathUtils.smoothstep(state.at, 0, 2))

  function slide() {
    gate.style.setProperty('--film-pan', `${-panned()}px`)
  }

  /* Speed is limited by the braking distance left, so a run can be interrupted anywhere without a jump. */
  function transport(step) {
    if (state.held) {
      state.speed *= Math.exp(-14 * step)
      return
    }
    const gap = state.target - state.at
    const top = 4.4
    const pull = 17
    const wanted = Math.sign(gap) * Math.min(top, Math.sqrt(2 * pull * 0.62 * Math.abs(gap)), Math.abs(gap) * 13)
    const change = wanted - state.speed
    state.speed += Math.sign(change) * Math.min(Math.abs(change), pull * 1.7 * step)
    state.at += state.speed * step
    if (Math.abs(gap) < 0.0015 && Math.abs(state.speed) < 0.02) {
      state.at = state.target
      state.speed = 0
    }
  }

  const approach = (value, goal, step) => value + Math.sign(goal - value) * Math.min(Math.abs(goal - value), step)

  function draw(now) {
    queued = 0
    const step = Math.min(0.033, (now - last) / 1000 || 0.016)
    last = now
    transport(step)
    const still = state.speed === 0 && !state.held
    if (state.keeper) state.home = approach(state.home, 1, step / 0.7)
    else if (state.at >= 2) state.home = 0
    const near = !state.held && Math.abs(state.target - state.at) < 0.03
    if (near && state.arrive && !state.arrive.landed) {
      state.arrive.landed = true
      if (state.shot < state.target + 1) {
        state.shot = state.target + 1
        uniforms.uFlash.value[state.target] = 1
      }
    }
    let busy = !still || (state.keeper && state.home < 1)
    for (let take = 0; take < TAKES; take++) {
      uniforms.uShot.value[take] = take < state.shot ? 1 : 0
      const wanted = state.rewinding && !still ? 0 : touch || !state.away || take <= state.target || take === state.hover || take === state.look ? 1 : 0
      const developed = uniforms.uDeveloped.value
      developed[take] = approach(developed[take], wanted, step / (wanted ? DEVELOP : 0.16))
      if (developed[take] !== wanted) busy = true
      const flash = uniforms.uFlash.value
      flash[take] = approach(flash[take], 0, step / 0.3)
      if (flash[take]) busy = true
    }
    if (still) state.rewinding = false
    const circled = state.keeper && still && uniforms.uDeveloped.value[0] === 1
    const drawn = approach(uniforms.uDrawn.value, circled ? 1 : 0, step / (circled ? 0.6 : 0.12))
    if (drawn !== uniforms.uDrawn.value) busy = true
    uniforms.uDrawn.value = drawn
    uniforms.uAt.value = state.at + 0.5
    uniforms.uSmear.value = state.speed * 0.016
    uniforms.uShake.value += (Math.min(1, Math.abs(state.speed) / 5) - uniforms.uShake.value) * Math.min(1, step * 9)
    if (uniforms.uShake.value > 0.004) busy = true
    else uniforms.uShake.value = 0
    uniforms.uTime.value += step
    state.leaning.lerp(state.lean, Math.min(1, step * 5))
    if (state.leaning.distanceTo(state.lean) > 0.002) busy = true
    camera.position.set(panned() * state.reach + state.leaning.x * 0.09, state.leaning.y * -0.06, 0)
    camera.rotation.set(state.leaning.y * 0.012, state.leaning.x * 0.02, 0)
    slide()
    renderer.render(scene, camera)
    if (still && state.arrive?.landed && uniforms.uDeveloped.value[state.target] === 1 && uniforms.uFlash.value[state.target] === 0 && uniforms.uShake.value === 0) {
      state.arrive.done()
      state.arrive = null
    }
    if (busy || state.arrive) wake()
  }

  function wake() {
    if (!queued) queued = requestAnimationFrame(draw)
  }

  const ray = new Raycaster()
  function under({ clientX, clientY }) {
    const box = canvas.getBoundingClientRect()
    ray.setFromCamera(new Vector2(((clientX - box.x) / box.width) * 2 - 1, 1 - ((clientY - box.y) / box.height) * 2), camera)
    const [hit] = ray.intersectObject(film)
    if (!hit) return -1
    const s = film.geometry.attributes.film.getX(hit.face.a)
    const take = Math.floor(s + state.at + 0.5)
    return take >= 0 && take < state.shot ? take : -1
  }

  let grip = null
  canvas.addEventListener('pointerdown', (event) => {
    if (event.button) return
    const take = under(event)
    if (take < 0) return
    canvas.setPointerCapture(event.pointerId)
    grip = { x: event.clientX, from: state.at, take, moved: false, last: event.clientX, time: event.timeStamp, speed: 0 }
  })
  canvas.addEventListener('pointermove', (event) => {
    if (!grip) {
      if (event.pointerType !== 'mouse') return
      state.hover = state.speed === 0 ? under(event) : -1
      canvas.style.cursor = state.hover >= 0 ? (state.hover === state.target ? 'grab' : 'pointer') : ''
      state.lean.set((event.clientX / innerWidth) * 2 - 1, (event.clientY / innerHeight) * 2 - 1)
      wake()
      return
    }
    const pulled = event.clientX - grip.x
    if (!grip.moved) {
      if (Math.abs(pulled) < 6) return
      grip.moved = true
      canvas.style.cursor = 'grabbing'
      state.held = true
      state.rewinding = false
      state.keeper = false
      onDrag()
    }
    const wide = state.pixels
    const goal = Math.min(state.shot - 1 + 0.3, Math.max(-0.3, grip.from - pulled / wide))
    const time = Math.max(1, event.timeStamp - grip.time)
    grip.speed = ((grip.last - event.clientX) / wide / time) * 1000
    grip.last = event.clientX
    grip.time = event.timeStamp
    state.speed = goal === state.at ? 0 : grip.speed
    state.at = goal
    wake()
  })
  const drop = (event) => {
    if (!grip) return
    const { moved, take } = grip
    grip = null
    canvas.style.cursor = ''
    if (moved) {
      state.held = false
      onPick(Math.min(state.shot, Math.max(1, Math.round(state.at + state.speed * 0.12) + 1)))
    } else if (event.type === 'pointerup') onPick(take + 1)
  }
  window.addEventListener('pointerup', drop)
  window.addEventListener('pointercancel', drop)
  canvas.addEventListener('pointerleave', () => {
    state.hover = -1
    state.lean.set(0, 0)
    wake()
  })
  canvas.addEventListener('webglcontextlost', (event) => {
    event.preventDefault()
    onLost()
  })

  const watcher = new ResizeObserver(layOut)
  watcher.observe(holder)
  layOut()
  await renderer.compileAsync(scene, camera)
  holder.prepend(canvas)

  return {
    show(take, { back = false, shot }) {
      state.shot = Math.max(state.shot, shot === take ? shot - 1 : shot)
      if (take - 1 < state.target) state.away = true
      state.target = take - 1
      state.rewinding = back
      state.keeper = back || take === 1
      state.arrive?.done()
      const landed = new Promise((done) => { state.arrive = { done, landed: false } })
      last = performance.now()
      wake()
      return landed
    },
    look(take) {
      state.look = take - 1
      wake()
    },
    close() {
      cancelAnimationFrame(queued)
      watcher.disconnect()
      window.removeEventListener('pointerup', drop)
      window.removeEventListener('pointercancel', drop)
      renderer.dispose()
      canvas.remove()
    },
  }
}
