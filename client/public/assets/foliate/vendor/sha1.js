/*!
 * SHA-1 export bundled from @noble/hashes 2.4.0 (legacy.js).
 * https://github.com/paulmillr/noble-hashes
 *
 * The MIT License (MIT)
 *
 * Copyright (c) 2022 Paul Miller (https://paulmillr.com)
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the “Software”), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in
 * all copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED “AS IS”, WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
 * THE SOFTWARE.
 */

// @noble/hashes/_u64.js
var fromNumH = (n) => (n / 2 ** 32) | 0
var fromNumL = (n) => n >>> 0
function setU64FromNum(view, byteOffset, n, isLE) {
  const h = fromNumH(n)
  const l = fromNumL(n)
  view.setUint32(byteOffset, isLE ? l : h, isLE)
  view.setUint32(byteOffset + 4, isLE ? h : l, isLE)
}

// @noble/hashes/utils.js
function isBytes(a) {
  return (
    a instanceof Uint8Array || (ArrayBuffer.isView(a) && a.constructor.name === 'Uint8Array' && 'BYTES_PER_ELEMENT' in a && a.BYTES_PER_ELEMENT === 1)
  )
}
var atitle = (title) => (title ? `"${title}" ` : '')
function anumber(n, title = '') {
  if (typeof n !== 'number') throw new TypeError(atitle(title) + 'expected number, got ' + typeof n)
  if (!Number.isSafeInteger(n) || n < 0) throw new RangeError(atitle(title) + 'expected integer >= 0, got ' + n)
  return n
}
function abytes(value, length, title = '') {
  if (isBytes(value) && (length === void 0 || value.length === length)) return value
  if (length !== void 0) anumber(length, 'length')
  const bytes = isBytes(value)
  const ofLen = length !== void 0 ? ` of length ${length}` : ''
  const got = bytes ? `length=${value.length}` : `type=${typeof value}`
  const message = atitle(title) + 'expected Uint8Array' + ofLen + ', got ' + got
  if (!bytes) throw new TypeError(message)
  throw new RangeError(message)
}
var aobject = (value, label) => {
  if (value === null || typeof value !== 'object' || Array.isArray(value))
    throw new TypeError((label === 'object' ? '' : `"${label}" `) + 'expected object, got type=' + typeof value)
}
var aopts = (value, label) => {
  aobject(value, label)
  const proto = Object.getPrototypeOf(value)
  if (proto !== Object.prototype && proto !== null) throw new TypeError(`"${label}" expected plain object`)
  if (Object.hasOwn(value, '__proto__')) throw new TypeError(`"${label}.__proto__" is not allowed`)
}
function aexists(instance, checkFinished = true) {
  if (instance.destroyed) throw new Error('hash was destroyed')
  if (checkFinished && instance.finished) throw new Error('digest() was already called')
}
function aoutput(out, instance) {
  abytes(out, void 0, 'output')
  const min = instance.outputLen
  if (!(out.length >= min)) {
    throw new RangeError('"output" expected length >= ' + min)
  }
}
function clean(...arrays) {
  for (let i = 0; i < arrays.length; i++) {
    arrays[i].fill(0)
  }
}
function createView(arr) {
  return new DataView(arr.buffer, arr.byteOffset, arr.byteLength)
}
function rotl(word, shift) {
  return (word << shift) | ((word >>> (32 - shift)) >>> 0)
}
function checkOpts(defaults, opts, title = 'opts') {
  aopts(defaults, 'defaults')
  if (opts !== void 0) aopts(opts, title)
  const merged = Object.assign(/* @__PURE__ */ Object.create(null), defaults, opts)
  return merged
}
function createHasher(hashCons, info = {}) {
  if (typeof hashCons !== 'function') throw new TypeError('"hashCons" expected function, got type=' + typeof hashCons)
  info = checkOpts({}, info, 'info')
  const hashC = (msg, opts) => hashCons(opts).update(msg).digest()
  const tmp = hashCons(void 0)
  hashC.outputLen = tmp.outputLen
  hashC.blockLen = tmp.blockLen
  hashC.canXOF = tmp.canXOF
  hashC.create = (opts) => hashCons(opts)
  Object.assign(hashC, info)
  return Object.freeze(hashC)
}

// @noble/hashes/_md.js
function Chi(a, b, c) {
  return (a & b) ^ (~a & c)
}
function Maj(a, b, c) {
  return (a & b) ^ (a & c) ^ (b & c)
}
var HashMD = class {
  blockLen
  outputLen
  canXOF = false
  padOffset
  isLE
  // For partial updates less than block size
  buffer
  view
  finished = false
  length = 0
  pos = 0
  destroyed = false
  constructor(blockLen, outputLen, padOffset, isLE) {
    this.blockLen = blockLen
    this.outputLen = outputLen
    this.padOffset = padOffset
    this.isLE = isLE
    this.buffer = new Uint8Array(blockLen)
    this.view = createView(this.buffer)
  }
  update(data) {
    aexists(this)
    abytes(data)
    const { view, buffer, blockLen } = this
    const len = data.length
    let processed = false
    for (let pos = 0; pos < len;) {
      const take = Math.min(blockLen - this.pos, len - pos)
      if (take === blockLen) {
        const dataView = createView(data)
        for (; blockLen <= len - pos; pos += blockLen) this.process(dataView, pos)
        processed = true
        continue
      }
      buffer.set(pos === 0 && take === len ? data : data.subarray(pos, pos + take), this.pos)
      this.pos += take
      pos += take
      if (this.pos === blockLen) {
        this.process(view, 0)
        this.pos = 0
        processed = true
      }
    }
    this.length += data.length
    if (processed) this.roundClean()
    return this
  }
  digestInto(out) {
    aexists(this)
    aoutput(out, this)
    this.finished = true
    const { buffer, view, blockLen, isLE } = this
    let { pos } = this
    buffer[pos++] = 128
    buffer.fill(0, pos)
    if (this.padOffset > blockLen - pos) {
      this.process(view, 0)
      buffer.fill(0)
    }
    setU64FromNum(view, blockLen - 8, this.length * 8, isLE)
    this.process(view, 0)
    this.roundClean()
    const oview = out === buffer ? view : createView(out)
    const len = this.outputLen
    const outLen = len / 4
    const state = this.get()
    if (len % 4 || outLen > state.length) throw new Error('invalid outputLen')
    for (let i = 0; i < outLen; i++) oview.setUint32(4 * i, state[i], isLE)
  }
  digest() {
    const { buffer, outputLen } = this
    this.digestInto(buffer)
    const res = buffer.slice(0, outputLen)
    this.destroy()
    return res
  }
  _cloneIntoMeta(to) {
    const { buffer, length, finished, destroyed, pos } = this
    to.destroyed = destroyed
    to.finished = finished
    to.length = length
    to.pos = pos
    if (pos) to.buffer.set(buffer)
    return to
  }
  clone() {
    return this._cloneInto()
  }
}

// @noble/hashes/legacy.js
var SHA1_IV = /* @__PURE__ */ Uint32Array.from([1732584193, 4023233417, 2562383102, 271733878, 3285377520])
var SHA1_W = /* @__PURE__ */ new Uint32Array(80)
var _SHA1 = class extends HashMD {
  A = SHA1_IV[0] | 0
  B = SHA1_IV[1] | 0
  C = SHA1_IV[2] | 0
  D = SHA1_IV[3] | 0
  E = SHA1_IV[4] | 0
  constructor() {
    super(64, 20, 8, false)
  }
  get() {
    const { A, B, C, D, E } = this
    return [A, B, C, D, E]
  }
  set(A, B, C, D, E) {
    this.A = A | 0
    this.B = B | 0
    this.C = C | 0
    this.D = D | 0
    this.E = E | 0
  }
  _cloneInto(to) {
    ;(to ||= new this.constructor()).set(...this.get())
    return this._cloneIntoMeta(to)
  }
  process(view, offset) {
    for (let i = 0; i < 16; i++, offset += 4) SHA1_W[i] = view.getUint32(offset, false)
    for (let i = 16; i < 80; i++) SHA1_W[i] = rotl(SHA1_W[i - 3] ^ SHA1_W[i - 8] ^ SHA1_W[i - 14] ^ SHA1_W[i - 16], 1)
    let { A, B, C, D, E } = this
    for (let i = 0; i < 80; i++) {
      let F, K
      if (i < 20) {
        F = Chi(B, C, D)
        K = 1518500249
      } else if (i < 40) {
        F = B ^ C ^ D
        K = 1859775393
      } else if (i < 60) {
        F = Maj(B, C, D)
        K = 2400959708
      } else {
        F = B ^ C ^ D
        K = 3395469782
      }
      const T = (rotl(A, 5) + F + E + K + SHA1_W[i]) | 0
      E = D
      D = C
      C = rotl(B, 30)
      B = A
      A = T
    }
    A = (A + this.A) | 0
    B = (B + this.B) | 0
    C = (C + this.C) | 0
    D = (D + this.D) | 0
    E = (E + this.E) | 0
    this.set(A, B, C, D, E)
  }
  roundClean() {
    clean(SHA1_W)
  }
  destroy() {
    this.destroyed = true
    this.set(0, 0, 0, 0, 0)
    clean(this.buffer)
  }
}
var sha1 = /* @__PURE__ */ createHasher(() => new _SHA1())
export { sha1 }
