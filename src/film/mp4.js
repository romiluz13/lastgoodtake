// The smallest MP4 (ISO base media file) that holds one H.264 track at an exact frame rate.
// The browser's encoder gives length-prefixed samples and the avcC record, which go in unchanged.
const TICKS = 1000

const u16 = (...values) => {
  const out = Buffer.alloc(values.length * 2)
  values.forEach((value, index) => out.writeUInt16BE(value, index * 2))
  return out
}
const u32 = (...values) => {
  const out = Buffer.alloc(values.length * 4)
  values.forEach((value, index) => out.writeUInt32BE(value, index * 4))
  return out
}
const text = (value) => Buffer.from(value, 'latin1')
const zeros = (length) => Buffer.alloc(length)

const box = (type, ...parts) => {
  const body = Buffer.concat(parts)
  return Buffer.concat([u32(body.length + 8), text(type), body])
}
const full = (type, flags, ...parts) => box(type, u32(flags), ...parts)

const MATRIX = u32(0x10000, 0, 0, 0, 0x10000, 0, 0, 0, 0x40000000)

// The numbers ISO 23001-8 gives to the colour names WebCodecs uses, so players show the pencil red.
const PRIMARIES = { bt709: 1, bt470bg: 5, smpte170m: 6 }
const TRANSFER = { bt709: 1, smpte170m: 6, 'iec61966-2-1': 13 }
const MATRICES = { rgb: 0, bt709: 1, bt470bg: 5, smpte170m: 6 }

function colourBox(colour) {
  const codes = [PRIMARIES[colour?.primaries], TRANSFER[colour?.transfer], MATRICES[colour?.matrix]]
  if (codes.some((code) => code === undefined)) return Buffer.alloc(0)
  return box('colr', text('nclx'), u16(...codes), Buffer.from([colour.fullRange ? 0x80 : 0]))
}

export function writeMp4({ samples, description, colour, width, height, fps }) {
  const count = samples.length
  const timescale = fps * TICKS
  const duration = count * TICKS
  const keys = samples.flatMap((sample, index) => (sample.key ? [index + 1] : []))
  const entry = box(
    'avc1',
    zeros(6), u16(1), zeros(16), u16(width, height), u32(0x480000, 0x480000, 0), u16(1), zeros(32), u16(24, 0xffff),
    box('avcC', description),
    colourBox(colour),
  )
  const movie = (offset) =>
    box(
      'moov',
      full('mvhd', 0, u32(0, 0, timescale, duration, 0x10000), u16(0x100), zeros(10), MATRIX, zeros(24), u32(2)),
      box(
        'trak',
        full('tkhd', 7, u32(0, 0, 1, 0, duration), zeros(8), u16(0, 0, 0, 0), MATRIX, u32(width * 0x10000, height * 0x10000)),
        box(
          'mdia',
          full('mdhd', 0, u32(0, 0, timescale, duration), u16(0x55c4, 0)),
          full('hdlr', 0, u32(0), text('vide'), zeros(12), text('Last Good Take\0')),
          box(
            'minf',
            full('vmhd', 1, zeros(8)),
            box('dinf', full('dref', 0, u32(1), full('url ', 1))),
            box(
              'stbl',
              full('stsd', 0, u32(1), entry),
              full('stts', 0, u32(1, count, TICKS)),
              full('stss', 0, u32(keys.length, ...keys)),
              full('stsc', 0, u32(1, 1, count, 1)),
              full('stsz', 0, u32(0, count, ...samples.map((sample) => sample.data.length))),
              full('stco', 0, u32(1, offset)),
            ),
          ),
        ),
      ),
    )
  const type = box('ftyp', text('isom'), u32(0x200), text('isomiso2avc1mp41'))
  // The index goes first, so a film starts playing before it has all arrived.
  const offset = type.length + movie(0).length + 8
  return Buffer.concat([type, movie(offset), box('mdat', ...samples.map((sample) => sample.data))])
}
