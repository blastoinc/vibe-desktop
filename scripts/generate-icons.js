const fs = require('node:fs')
const path = require('node:path')
const { deflateSync } = require('node:zlib')

function word(value) {
  const result = Buffer.alloc(4)
  result.writeUInt32BE(value >>> 0)
  return result
}

function chunk(type, data) {
  const bytes = Buffer.concat([Buffer.from(type), data])
  let crc = -1
  for (const byte of bytes) {
    crc ^= byte
    for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0)
  }
  return Buffer.concat([word(data.length), bytes, word(~crc)])
}

// Round strokes use the distance to the closest point on each segment.
const points = [[85, 255], [151, 255], [198, 142], [283, 370], [348, 207], [427, 207]]
const segments = points.slice(1).map(([x, y], i) => {
  const [a, b] = points[i]
  const dx = x - a, dy = y - b
  return (u, v) => {
    const t = Math.max(0, Math.min(1, ((u-a)*dx + (v-b)*dy) / (dx*dx + dy*dy)))
    return (u-a-t*dx)**2 + (v-b-t*dy)**2 <= 22**2
  }
})

function sample(x, y) {
  const corner = n => Math.max(0, Math.abs(n - 256) - 140)
  if (corner(x)**2 + corner(y)**2 > 116**2) return null
  if (segments.some(hit => hit(x, y))) return [255, 254, 250]
  if ((x-382)**2 + (y-122)**2 <= 26**2) return [255, 202, 131]
  return [231-67*y/512, 106-53*y/512, 57-27*y/512]
}

function generate(size, file) {
  const data = Buffer.alloc(size * (1 + size * 4))
  let offset = 0
  for (let y = 0; y < size; y++) {
    offset++
    for (let x = 0; x < size; x++) {
      const rgb = [0, 0, 0]
      let count = 0
      for (let i = 0; i < 16; i++) {
        const color = sample((x + (i%4 + .5)/4)*512/size, (y + (Math.floor(i/4)+.5)/4)*512/size)
        if (!color) continue
        count++
        for (let c = 0; c < 3; c++) rgb[c] += color[c]
      }
      for (const channel of rgb) data[offset++] = Math.round(channel / (count || 1))
      data[offset++] = Math.round(count * 255 / 16)
    }
  }
  const header = Buffer.concat([word(size), word(size), Buffer.from([8, 6, 0, 0, 0])])
  fs.writeFileSync(path.resolve(__dirname, '..', file), Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header),
    chunk('IDAT', deflateSync(data)), chunk('IEND', Buffer.alloc(0))
  ]))
}
generate(512, 'build/icon.png')
generate(256, 'assets/icon-256.png')
generate(32, 'assets/tray-icon.png')
