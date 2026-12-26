// Byte-mode QR encoder, ECC M, versions 1-10.
const EXP = new Uint8Array(512)
const LOG = new Uint8Array(256)
for (let i = 0, x = 1; i < 255; i++) {
  EXP[i] = x
  LOG[x] = i
  x <<= 1
  if (x & 0x100) x ^= 0x11d
}
for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255]
const mul = (a, b) => a && b ? EXP[LOG[a] + LOG[b]] : 0

function generator(degree) {
  let poly = [1]
  for (let i = 0; i < degree; i++) {
    const next = Array(poly.length + 1).fill(0)
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j]
      next[j + 1] ^= mul(poly[j], EXP[i])
    }
    poly = next
  }
  return poly
}

function remainder(data, degree) {
  const gen = generator(degree)
  const ecc = Array(degree).fill(0)
  for (const value of data) {
    const factor = value ^ ecc[0]
    ecc.shift()
    ecc.push(0)
    if (!factor) continue
    for (let i = 0; i < degree; i++) ecc[i] ^= mul(gen[i + 1], factor)
  }
  return ecc
}

// [size, eccPerBlock, group1Blocks, group1Data, group2Blocks, group2Data, align...]
const VERSIONS = {
  1: [21, 10, 1, 16, 0, 0],
  2: [25, 16, 1, 28, 0, 0, 6, 18],
  3: [29, 26, 1, 44, 0, 0, 6, 22],
  4: [33, 18, 2, 32, 0, 0, 6, 26],
  5: [37, 24, 2, 43, 0, 0, 6, 30],
  6: [41, 16, 4, 27, 0, 0, 6, 34],
  7: [45, 18, 4, 31, 0, 0, 6, 22, 38],
  8: [49, 22, 2, 38, 2, 39, 6, 24, 42],
  9: [53, 22, 3, 36, 2, 37, 6, 26, 46],
  10: [57, 26, 4, 43, 1, 44, 6, 28, 50]
}

function dataCodewords(version) {
  const [, , g1, d1, g2, d2] = VERSIONS[version]
  return g1 * d1 + g2 * d2
}

function chooseVersion(length) {
  for (let version = 1; version <= 10; version++) {
    if (length + 2 <= dataCodewords(version)) return version
  }
  throw new Error('QR payload is too long')
}

function encodeData(text, version) {
  const bytes = Buffer.from(text, 'utf8')
  const bits = []
  const push = (value, length) => { for (let i = length - 1; i >= 0; i--) bits.push((value >> i) & 1) }
  push(0b0100, 4)
  push(bytes.length, version < 10 ? 8 : 16)
  for (const byte of bytes) push(byte, 8)
  const capacity = dataCodewords(version) * 8
  push(0, Math.min(4, capacity - bits.length))
  while (bits.length % 8) bits.push(0)
  const data = []
  for (let i = 0; i < bits.length; i += 8) data.push(bits.slice(i, i + 8).reduce((n, bit) => (n << 1) | bit, 0))
  for (let pad = 0xec; data.length < dataCodewords(version); pad ^= 0xec ^ 0x11) data.push(pad)
  return data
}

function interleave(data, version) {
  const [, eccLen, g1, d1, g2, d2] = VERSIONS[version]
  const blocks = []
  let offset = 0
  for (let i = 0; i < g1; i++) {
    const block = data.slice(offset, offset + d1)
    offset += d1
    blocks.push({ data: block, ecc: remainder(block, eccLen) })
  }
  for (let i = 0; i < g2; i++) {
    const block = data.slice(offset, offset + d2)
    offset += d2
    blocks.push({ data: block, ecc: remainder(block, eccLen) })
  }
  const out = []
  const maxData = Math.max(d1, d2)
  for (let i = 0; i < maxData; i++) for (const block of blocks) if (i < block.data.length) out.push(block.data[i])
  for (let i = 0; i < eccLen; i++) for (const block of blocks) out.push(block.ecc[i])
  return out
}

function blank(size) {
  return {
    modules: Array.from({ length: size }, () => Array(size).fill(false)),
    reserved: Array.from({ length: size }, () => Array(size).fill(false))
  }
}

function set(grid, row, col, value, reserve = true) {
  if (row < 0 || col < 0 || row >= grid.modules.length || col >= grid.modules.length) return
  grid.modules[row][col] = !!value
  if (reserve) grid.reserved[row][col] = true
}

function finder(grid, row, col) {
  for (let r = -1; r <= 7; r++) for (let c = -1; c <= 7; c++) {
    const on = r >= 0 && r <= 6 && c >= 0 && c <= 6 &&
      (r === 0 || r === 6 || c === 0 || c === 6 || (r >= 2 && r <= 4 && c >= 2 && c <= 4))
    set(grid, row + r, col + c, on)
  }
}

function alignment(grid, row, col) {
  if (grid.reserved[row][col]) return
  for (let r = -2; r <= 2; r++) for (let c = -2; c <= 2; c++) {
    set(grid, row + r, col + c, Math.max(Math.abs(r), Math.abs(c)) !== 1)
  }
}

function maskBit(mask, row, col) {
  switch (mask) {
    case 0: return (row + col) % 2 === 0
    case 1: return row % 2 === 0
    case 2: return col % 3 === 0
    case 3: return (row + col) % 3 === 0
    case 4: return (Math.floor(row / 2) + Math.floor(col / 3)) % 2 === 0
    case 5: return (row * col) % 2 + (row * col) % 3 === 0
    case 6: return ((row * col) % 2 + (row * col) % 3) % 2 === 0
    default: return ((row + col) % 2 + (row * col) % 3) % 2 === 0
  }
}

function formatBits(mask) {
  const data = mask // ECC M is 00
  let bits = data << 10
  for (let i = 14; i >= 10; i--) if ((bits >> i) & 1) bits ^= 0x537 << (i - 10)
  return ((data << 10) | (bits & 0x3ff)) ^ 0x5412
}

function versionBits(version) {
  let bits = version << 12
  for (let i = 17; i >= 12; i--) if ((bits >> i) & 1) bits ^= 0x1f25 << (i - 12)
  return (version << 12) | (bits & 0xfff)
}

function placeFormat(modules, mask) {
  const bits = formatBits(mask)
  const size = modules.length
  const bit = i => (bits >> i) & 1
  for (let i = 0; i < 15; i++) {
    const value = !!bit(i)
    if (i < 6) modules[i][8] = value
    else if (i < 8) modules[i + 1][8] = value
    else modules[size - 15 + i][8] = value
    if (i < 8) modules[8][size - i - 1] = value
    else if (i < 9) modules[8][7] = value
    else modules[8][15 - i - 1] = value
  }
  modules[size - 8][8] = true
}

function placeVersion(modules, version) {
  if (version < 7) return
  const bits = versionBits(version)
  const size = modules.length
  for (let i = 0; i < 18; i++) {
    const bit = (bits >> i) & 1
    const a = Math.floor(i / 3)
    const b = i % 3
    modules[a][size - 11 + b] = !!bit
    modules[size - 11 + b][a] = !!bit
  }
}

function penalty(modules) {
  const size = modules.length
  let score = 0
  const run = line => {
    let n = 1
    for (let i = 1; i < line.length; i++) {
      if (line[i] === line[i - 1]) n++
      else { if (n >= 5) score += n - 2; n = 1 }
    }
    if (n >= 5) score += n - 2
  }
  for (let i = 0; i < size; i++) {
    run(modules[i])
    run(modules.map(row => row[i]))
  }
  for (let r = 0; r < size - 1; r++) for (let c = 0; c < size - 1; c++) {
    const v = modules[r][c]
    if (v === modules[r][c + 1] && v === modules[r + 1][c] && v === modules[r + 1][c + 1]) score += 3
  }
  const pattern = [true, false, true, true, true, false, true, false, false, false, false]
  const match = line => {
    for (let i = 0; i <= line.length - 11; i++) {
      const slice = line.slice(i, i + 11)
      if (slice.every((bit, j) => bit === pattern[j]) || slice.every((bit, j) => bit === pattern[10 - j])) score += 40
    }
  }
  for (let i = 0; i < size; i++) {
    match(modules[i])
    match(modules.map(row => row[i]))
  }
  let dark = 0
  for (const row of modules) for (const cell of row) if (cell) dark++
  score += Math.floor(Math.abs(dark * 20 - size * size * 10) / (size * size)) * 10
  return score
}

function encode(text) {
  const bytes = Buffer.from(String(text), 'utf8')
  const version = chooseVersion(bytes.length)
  const size = VERSIONS[version][0]
  const grid = blank(size)
  finder(grid, 0, 0)
  finder(grid, 0, size - 7)
  finder(grid, size - 7, 0)
  const aligns = VERSIONS[version].slice(6)
  for (const row of aligns) for (const col of aligns) alignment(grid, row, col)
  for (let i = 8; i < size - 8; i++) {
    set(grid, 6, i, i % 2 === 0)
    set(grid, i, 6, i % 2 === 0)
  }
  set(grid, size - 8, 8, true)
  for (let i = 0; i < 9; i++) grid.reserved[8][i] = grid.reserved[i][8] = true
  for (let i = 0; i < 8; i++) {
    grid.reserved[8][size - 1 - i] = true
    grid.reserved[size - 1 - i][8] = true
  }
  if (version >= 7) {
    for (let i = 0; i < 6; i++) for (let j = 0; j < 3; j++) {
      grid.reserved[i][size - 11 + j] = grid.reserved[size - 11 + j][i] = true
    }
  }
  const codewords = interleave(encodeData(text, version), version)
  const bits = []
  for (const byte of codewords) for (let i = 7; i >= 0; i--) bits.push((byte >> i) & 1)
  let index = 0, upward = true
  for (let col = size - 1; col > 0; col -= 2) {
    if (col === 6) col--
    for (let i = 0; i < size; i++) {
      const row = upward ? size - 1 - i : i
      for (const c of [col, col - 1]) {
        if (grid.reserved[row][c]) continue
        grid.modules[row][c] = !!bits[index++]
      }
    }
    upward = !upward
  }
  let best = null, bestMask = 0, bestScore = Infinity
  for (let mask = 0; mask < 8; mask++) {
    const modules = grid.modules.map(row => row.slice())
    for (let r = 0; r < size; r++) for (let c = 0; c < size; c++) {
      if (!grid.reserved[r][c] && maskBit(mask, r, c)) modules[r][c] = !modules[r][c]
    }
    placeFormat(modules, mask)
    placeVersion(modules, version)
    const score = penalty(modules)
    if (score < bestScore) {
      best = modules
      bestMask = mask
      bestScore = score
    }
  }
  return { version, mask: bestMask, size, modules: best }
}

function svg(text, scale = 6) {
  const { size, modules } = encode(text)
  const dim = (size + 8) * scale
  let path = ''
  for (let r = 0; r < size; r++) for (let c = 0; c < size; c++) {
    if (modules[r][c]) path += `M${(c + 4) * scale} ${(r + 4) * scale}h${scale}v${scale}h-${scale}z`
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${dim} ${dim}" width="${dim}" height="${dim}" role="img"><rect width="${dim}" height="${dim}" fill="#fff"/><path fill="#111" d="${path}"/></svg>`
}

module.exports = { encode, svg }
