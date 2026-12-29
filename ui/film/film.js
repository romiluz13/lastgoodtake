// Runs inside Last Good Take's own Chrome: draws the film frame by frame and encodes it as H.264.
// The picture is a lit table with one strip of black film on it. Only the strip moves.
const film = (() => {
  const CODEC = 'avc1.640028'
  const BITRATE = 6_000_000
  const INK = '#1C2B33'
  const BASE = '#191512'
  const PENCIL = '#DE2A1B'
  const PRINT = '#FFC72E'
  const LIT = '#E6EFF2'

  const STRIP_TOP = 56
  const BAND = 100
  const HIGH = 680
  const PICTURE_TOP = STRIP_TOP + BAND
  const STRIP_HEIGHT = HIGH + 2 * BAND
  const GAP = 34
  const HOLE = 58
  const DEVELOP = 0.35 // seconds
  // Faster than this, in pages a second, and light and dark pages would flash. They are dimmed instead.
  const CALM = 6
  const CAPTION = STRIP_TOP + STRIP_HEIGHT + 106

  let job, canvas, pen, encoder, total, table, layer, layerPen
  let wide, pitch, left, loop
  let positives, negatives, developed
  let drawn = 0
  let last = 0
  let reached = 0
  let chunks = []
  let config = null
  let failure = null

  const bytes = (base64) => Uint8Array.from(atob(base64), (letter) => letter.charCodeAt(0))
  const base64 = (data) => {
    let out = ''
    for (let at = 0; at < data.length; at += 32768) out += String.fromCharCode(...data.subarray(at, at + 32768))
    return btoa(out)
  }
  const surface = (width, height) => Object.assign(document.createElement('canvas'), { width, height })

  function type(context, size, weight, stretch = 'normal') {
    context.font = `${weight} ${size}px Archivo`
    context.fontStretch = stretch
  }

  // The table is lit from the middle, and the strip lies on it, so neither needs drawing twice.
  function laid() {
    const still = surface(job.width, job.height)
    const ink = still.getContext('2d', { alpha: false })
    const light = ink.createRadialGradient(job.width / 2, PICTURE_TOP + HIGH / 2, 100, job.width / 2, PICTURE_TOP + HIGH / 2, job.width * 0.68)
    light.addColorStop(0, '#F7FBFC')
    light.addColorStop(0.55, '#E6EFF2')
    light.addColorStop(1, '#D3E0E5')
    ink.fillStyle = light
    ink.fillRect(0, 0, job.width, job.height)
    ink.shadowColor = 'rgba(28, 43, 51, .34)'
    ink.shadowBlur = 46
    ink.shadowOffsetY = 20
    ink.fillStyle = BASE
    ink.fillRect(-60, STRIP_TOP, job.width + 120, STRIP_HEIGHT)
    return still
  }

  // A colour negative: inverted, on the orange mask of real film.
  function negative(picture) {
    const sheet = surface(Math.round(wide / 2), HIGH / 2)
    const ink = sheet.getContext('2d')
    ink.filter = 'invert(1) brightness(1.3) contrast(.82)'
    ink.drawImage(picture, 0, 0, sheet.width, sheet.height)
    ink.filter = 'none'
    ink.globalCompositeOperation = 'multiply'
    ink.fillStyle = '#F7B77A'
    ink.fillRect(0, 0, sheet.width, sheet.height)
    return sheet
  }

  // Fills the gate without stretching: a longer page is cut at the bottom, a wider one at both sides.
  function cover(picture) {
    const sheet = surface(wide, HIGH)
    const ink = sheet.getContext('2d')
    ink.imageSmoothingQuality = 'high'
    const scale = Math.max(wide / picture.width, HIGH / picture.height)
    ink.drawImage(picture, (wide - picture.width * scale) / 2, 0, picture.width * scale, picture.height * scale)
    return sheet
  }

  function holes(ink, offset, y) {
    ink.fillStyle = LIT
    for (let x = -(((offset % HOLE) + HOLE) % HOLE); x < job.width; x += HOLE) {
      ink.beginPath()
      ink.roundRect(x + 14, y, 28, 40, 7)
      ink.fill()
    }
  }

  // The strip with the gate over film position `at`, drawn on a canvas as tall as the strip.
  function strip(ink, at, kept, veil) {
    ink.fillStyle = BASE
    ink.fillRect(0, 0, job.width, STRIP_HEIGHT)
    const offset = at * pitch
    holes(ink, offset, 14)
    holes(ink, offset, STRIP_HEIGHT - 54)
    const first = Math.floor(at - job.width / pitch)
    const beyond = Math.ceil(at + job.width / pitch)
    for (let index = first; index <= beyond; index++) {
      const x = left + index * pitch - offset
      if (x > job.width || x + pitch < 0) continue
      const card = job.roll[index]
      if (!card) {
        // Film not yet used.
        ink.fillStyle = '#2A231D'
        ink.beginPath()
        ink.roundRect(x, BAND, wide, HIGH, 6)
        ink.fill()
        continue
      }
      ink.save()
      ink.beginPath()
      ink.roundRect(x, BAND, wide, HIGH, 6)
      ink.clip()
      if (developed[index] < 1) ink.drawImage(negatives[index], x, BAND, wide, HIGH)
      ink.globalAlpha = developed[index]
      if (developed[index] > 0) ink.drawImage(positives[index], x, BAND)
      // Everything but the keeper steps back, so the eye and the pencil have one place to go.
      const dim = index === kept ? 0 : veil
      ink.globalAlpha = dim
      ink.fillStyle = BASE
      if (dim) ink.fillRect(x, BAND, wide, HIGH)
      ink.restore()
      ink.fillStyle = PRINT
      type(ink, 24, 600, 'expanded')
      ink.fillText(`▸ ${card.id}`, x + 4, 86)
      if (card.prompt) write(ink, card.prompt, x + 4, BAND + HIGH + 34, wide - 20)
    }
  }

  // One line from `x`, cut with an ellipsis when too long, read the way its first letter reads.
  function write(ink, text, x, y, room) {
    ink.direction = /^[^\p{L}]*[\u0590-\u08FF\uFB1D-\uFEFC]/u.test(text) ? 'rtl' : 'ltr'
    ink.textAlign = 'left'
    let words = text
    if (ink.measureText(words).width > room) {
      const letters = Array.from(text)
      while (letters.length && ink.measureText(`${letters.join('')}…`).width > room) letters.pop()
      words = `${letters.join('').trimEnd()}…`
    }
    ink.fillText(words, x, y)
    ink.direction = 'ltr'
  }

  const smooth = (part) => (part < 0.5 ? 4 * part ** 3 : 1 - (-2 * part + 2) ** 3 / 2)
  // A wind back has a lower top speed than a single advance.
  const wind = (part) => (1 - Math.cos(Math.PI * part)) / 2
  // A film advance lands a hair past the frame and settles back.
  const advance = (part) => {
    const soft = smooth(part)
    return soft + 0.012 * Math.sin(Math.PI * Math.max(0, (part - 0.6) / 0.4))
  }

  function stepAt(number) {
    let start = 0
    for (const step of job.steps) {
      if (number < start + step.videoFrames) return { step, part: step.videoFrames > 1 ? (number - start) / (step.videoFrames - 1) : 1 }
      start += step.videoFrames
    }
    return { step: job.steps.at(-1), part: 1 }
  }

  function caption(step, at) {
    const card = job.roll[Math.max(0, Math.min(job.roll.length - 1, Math.round(at)))]
    let size = 96
    let words = card.prompt ?? card.label
    if (step.kind === 'pause') words = step.line
    else if (step.kind === 'back' || (step.went && step.kind !== 'end')) words = 'Go back.'
    else if (step.went) words = 'There it is.'
    pen.fillStyle = INK
    pen.textBaseline = 'alphabetic'
    // At the end the name says what it is, for whoever has never heard of it.
    const about = step.kind === 'end' ? ' photographs your app at every prompt.' : ''
    const right = job.width - 72
    type(pen, 42, 500, 'condensed')
    const aboutWidth = pen.measureText(about).width
    pen.fillText(about, right - aboutWidth, CAPTION - 2)
    type(pen, 54, 800, 'extra-condensed')
    const mark = 'Last Good Take'
    const markWidth = pen.measureText(mark).width + aboutWidth
    pen.fillText(mark, right - markWidth, CAPTION - 2)
    const x = Math.max(72, left)
    const room = right - markWidth - 60 - x
    do {
      type(pen, size, 800, 'extra-condensed')
      size -= 4
    } while (size > 54 && pen.measureText(words).width > room)
    write(pen, words, x, CAPTION, room)
  }

  function draw(number) {
    const { step, part } = stepAt(number)
    const ease = step.kind === 'forward' ? advance(part) : step.kind === 'back' ? wind(part) : smooth(part)
    const at = step.from + (step.to - step.from) * ease
    for (let index = 0; index < job.roll.length; index++) {
      if (index <= reached || Math.abs(index - at) < 0.4) developed[index] = Math.min(1, developed[index] + 1 / (DEVELOP * job.fps))
    }
    reached = Math.max(reached, Math.floor(at + 0.05))

    pen.drawImage(table, 0, 0)
    // A shutter held open for part of the movement: several strips, averaged.
    const travel = (at - last) * pitch
    const samples = Math.abs(travel) > 20 ? Math.min(24, Math.ceil(Math.abs(travel) / 12)) : 1
    const marked = step.kind === 'circle' || step.kind === 'end'
    const speed = step.kind === 'back' ? Math.abs(at - last) * job.fps : 0
    const veil = marked ? 0.62 * (step.kind === 'end' ? 1 : smooth(part)) : Math.min(0.85, Math.max(0, speed - CALM) / CALM)
    for (let sample = 0; sample < samples; sample++) {
      strip(layerPen, at - (travel / pitch) * 0.7 * (sample / samples), marked ? step.to : null, veil)
      pen.globalAlpha = 1 / (sample + 1)
      pen.drawImage(layer, 0, STRIP_TOP)
    }
    pen.globalAlpha = 1
    last = at

    if (marked) {
      pen.fillStyle = PENCIL
      pen.fill(pencilPath(loop, step.kind === 'end' ? 1 : smooth(part)))
    }
    caption(step, at)
  }

  return {
    async open(given) {
      job = given
      const settings = { codec: CODEC, width: job.width, height: job.height, bitrate: BITRATE, framerate: job.fps, avc: { format: 'avc' }, latencyMode: 'quality' }
      if (!window.VideoEncoder || !(await VideoEncoder.isConfigSupported(settings)).supported) {
        return { error: 'This browser cannot make H.264 video, so no film was made. Google Chrome can.' }
      }
      const font = new FontFace('Archivo', bytes(job.font), { weight: '100 900', stretch: '62% 125%' })
      document.fonts.add(await font.load())
      const pictures = await Promise.all(job.roll.map((card) => createImageBitmap(new Blob([bytes(card.picture)]))))
      // Every picture of a project is normally the same shape, and the gate takes that of the newest.
      const newest = pictures.at(-1)
      wide = Math.round(Math.max(520, Math.min(1360, (HIGH * newest.width) / newest.height)) / 2) * 2
      pitch = wide + GAP
      left = (job.width - wide) / 2
      positives = pictures.map(cover)
      negatives = positives.map(negative)
      developed = job.roll.map((card, index) => (index === 0 ? 1 : 0))
      loop = pencilLoop({ cx: job.width / 2, cy: PICTURE_TOP + HIGH / 2, rx: Math.min(wide * 0.56, job.width / 2 - 40), ry: HIGH * 0.598, width: 17 })
      table = laid()
      layer = surface(job.width, STRIP_HEIGHT)
      layerPen = layer.getContext('2d', { alpha: false })
      canvas = surface(job.width, job.height)
      pen = canvas.getContext('2d', { alpha: false })
      encoder = new VideoEncoder({
        output(chunk, extra) {
          const data = new Uint8Array(chunk.byteLength)
          chunk.copyTo(data)
          chunks.push([base64(data), chunk.type === 'key', chunk.timestamp])
          const found = extra?.decoderConfig
          if (found?.description) {
            const colour = found.colorSpace
            config = {
              codec: found.codec,
              description: base64(new Uint8Array(found.description.buffer ?? found.description)),
              colour: colour && { primaries: colour.primaries, transfer: colour.transfer, matrix: colour.matrix, fullRange: colour.fullRange },
            }
          }
        },
        error(error) { failure = error },
      })
      encoder.configure(settings)
      total = job.steps.reduce((sum, step) => sum + step.videoFrames, 0)
      return { videoFrames: total }
    },
    async render(count) {
      const until = Math.min(total, drawn + count)
      for (; drawn < until && !failure; drawn++) {
        draw(drawn)
        const frame = new VideoFrame(canvas, { timestamp: Math.round((drawn * 1e6) / job.fps), duration: Math.round(1e6 / job.fps) })
        encoder.encode(frame, { keyFrame: drawn % (job.fps * 2) === 0 })
        frame.close()
        while (encoder.encodeQueueSize > 8) await new Promise((done) => encoder.addEventListener('dequeue', done, { once: true }))
      }
      if (drawn >= total && !failure) await encoder.flush()
      if (failure) throw failure
      // The MP4 writer keeps samples in the order given, so they must already be in showing order.
      if (chunks.some((chunk, index) => index && chunk[2] <= chunks[index - 1][2])) throw new Error('The encoder reordered the frames.')
      const out = { chunks, config, done: drawn >= total }
      chunks = []
      return out
    },
  }
})()
