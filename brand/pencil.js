function wobble(shift) {
  const phases = [1, 2, 3, 5].map((rate, index) => ({ rate, phase: (shift * (index + 1) * 2.399) % (Math.PI * 2), size: 1 / (index + 1.4) }))
  return (at) => phases.reduce((sum, { rate, phase, size }) => sum + Math.sin(at * rate + phase) * size, 0) / 1.6
}

const START = -2.35
const TURNS = 1.13
const TILT = -0.05

export function pencilLoop({ cx, cy, rx, ry, width, spread = 0.13 }) {
  const radius = wobble(4)
  const pressure = wobble(15)
  const steps = 170
  return Array.from({ length: steps + 1 }, (_, step) => {
    const along = step / steps
    const angle = START + along * TURNS * Math.PI * 2
    const drift = 1 - spread / 2 + spread * along + 0.035 * radius(angle * 0.9)
    const x = Math.cos(angle) * rx * drift
    const y = Math.sin(angle) * ry * drift
    const taper = Math.min(1, along * 14 + 0.35, (1 - along) * 9 + 0.15)
    return {
      x: cx + x * Math.cos(TILT) - y * Math.sin(TILT),
      y: cy + x * Math.sin(TILT) + y * Math.cos(TILT),
      width: width * taper * (1 + 0.28 * pressure(angle * 1.7)),
      along,
    }
  })
}

const round = (value) => Number(value.toFixed(2))

const grain = (index) => {
  const value = Math.sin(index * 127.1 + 31.7) * 43758.5453
  return value - Math.floor(value) - 0.5
}

export const centreLine = (points) => points.map(({ x, y }, index) => `${index ? 'L' : 'M'}${round(x)} ${round(y)}`).join('')

export function outline(points, rough = 0.3) {
  const sides = [[], []]
  points.forEach((point, index) => {
    const before = points[Math.max(0, index - 1)]
    const after = points[Math.min(points.length - 1, index + 1)]
    const length = Math.hypot(after.x - before.x, after.y - before.y)
    const [nx, ny] = [-(after.y - before.y) / length, (after.x - before.x) / length]
    for (const side of [0, 1]) {
      const chip = 1 + rough * grain(index * 2 + side)
      const reach = (side ? -1 : 1) * point.width * 0.5 * chip
      sides[side].push([point.x + nx * reach, point.y + ny * reach])
    }
  })
  return [...sides[0], ...sides[1].reverse()].map(([x, y], index) => `${index ? 'L' : 'M'}${round(x)} ${round(y)}`).join('') + 'Z'
}
