// The grease-pencil stroke of brand/pencil.js, tuned for a moving picture and drawn on a canvas.
// A copy, because the package ships ui/ and not brand/.
function wobble(shift) {
  const phases = [1, 2, 3, 5].map((rate, index) => ({ rate, phase: (shift * (index + 1) * 2.399) % (Math.PI * 2), size: 1 / (index + 1.4) }))
  return (at) => phases.reduce((sum, { rate, phase, size }) => sum + Math.sin(at * rate + phase) * size, 0) / 1.6
}

function pencilLoop({ cx, cy, rx, ry, width, spread = 0.09 }) {
  const radius = wobble(4)
  const pressure = wobble(15)
  const steps = 220
  return Array.from({ length: steps + 1 }, (_, step) => {
    const along = step / steps
    const angle = -2.35 + along * 1.13 * Math.PI * 2
    const drift = 1 - spread / 2 + spread * along + 0.022 * radius(angle * 0.9)
    const x = Math.cos(angle) * rx * drift
    const y = Math.sin(angle) * ry * drift
    const taper = Math.min(1, along * 14 + 0.35, (1 - along) * 9 + 0.15)
    return {
      x: cx + x * Math.cos(-0.03) - y * Math.sin(-0.03),
      y: cy + x * Math.sin(-0.03) + y * Math.cos(-0.03),
      width: width * taper * (1 + 0.28 * pressure(angle * 1.7)),
    }
  })
}

const grain = (index) => {
  const value = Math.sin(index * 127.1 + 31.7) * 43758.5453
  return value - Math.floor(value) - 0.5
}

// The outline of the first `drawn` part of the stroke, with chipped edges like wax on glass.
function pencilPath(points, drawn, rough = 0.62) {
  const reached = points.slice(0, Math.max(2, Math.round(points.length * drawn)))
  const sides = [[], []]
  reached.forEach((point, index) => {
    const before = points[Math.max(0, index - 1)]
    const after = points[Math.min(points.length - 1, index + 1)]
    const length = Math.hypot(after.x - before.x, after.y - before.y)
    const [nx, ny] = [-(after.y - before.y) / length, (after.x - before.x) / length]
    for (const side of [0, 1]) {
      const reach = (side ? -1 : 1) * point.width * 0.5 * (1 + rough * grain(index * 2 + side))
      sides[side].push([point.x + nx * reach, point.y + ny * reach])
    }
  })
  const path = new Path2D()
  for (const [x, y] of [...sides[0], ...sides[1].reverse()]) path.lineTo(x, y)
  path.closePath()
  return path
}
