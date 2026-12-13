/**
 * Pure-TypeScript RFC 1321 incremental MD5 implementation.
 * Supports streaming arbitrarily large files in chunks so multi-GB files
 * can be compared against Google Drive's md5Checksum without high RAM usage.
 */

const SHIFT_AMOUNTS = [
  7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
  5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
  4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
  6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
];

const K_TABLE = new Uint32Array(64);
for (let i = 0; i < 64; i++) {
  K_TABLE[i] = Math.floor(Math.abs(Math.sin(i + 1)) * 0x100000000) >>> 0;
}

function rotateLeft(value: number, shift: number): number {
  return ((value << shift) | (value >>> (32 - shift))) >>> 0;
}

export class StreamingMD5 {
  private a = 0x67452301;
  private b = 0xefcdab89;
  private c = 0x98badcfe;
  private d = 0x10325476;
  private buffer = new Uint8Array(64);
  private bufferLength = 0;
  private totalBytes = 0;

  update(chunk: Uint8Array): this {
    this.totalBytes += chunk.length;
    let offset = 0;

    if (this.bufferLength > 0) {
      const needed = 64 - this.bufferLength;
      if (chunk.length < needed) {
        this.buffer.set(chunk, this.bufferLength);
        this.bufferLength += chunk.length;
        return this;
      }
      this.buffer.set(chunk.subarray(0, needed), this.bufferLength);
      this.compressBlock(this.buffer, 0);
      this.bufferLength = 0;
      offset = needed;
    }

    while (offset + 64 <= chunk.length) {
      this.compressBlock(chunk, offset);
      offset += 64;
    }

    if (offset < chunk.length) {
      const remaining = chunk.subarray(offset);
      this.buffer.set(remaining, 0);
      this.bufferLength = remaining.length;
    }

    return this;
  }

  digestHex(): string {
    const padBlock = new Uint8Array(this.bufferLength < 56 ? 64 : 128);
    padBlock.set(this.buffer.subarray(0, this.bufferLength), 0);
    padBlock[this.bufferLength] = 0x80;

    // Bit length as 64-bit little-endian integer (supports files up to 2^53 bytes)
    const totalBitsLow = (this.totalBytes * 8) >>> 0;
    const totalBitsHigh = Math.floor((this.totalBytes * 8) / 0x100000000) >>> 0;
    const view = new DataView(padBlock.buffer);
    view.setUint32(padBlock.length - 8, totalBitsLow, true);
    view.setUint32(padBlock.length - 4, totalBitsHigh, true);

    for (let i = 0; i < padBlock.length; i += 64) {
      this.compressBlock(padBlock, i);
    }

    const out = new Uint8Array(16);
    const outView = new DataView(out.buffer);
    outView.setUint32(0, this.a, true);
    outView.setUint32(4, this.b, true);
    outView.setUint32(8, this.c, true);
    outView.setUint32(12, this.d, true);

    let hex = '';
    for (let i = 0; i < 16; i++) {
      hex += out[i].toString(16).padStart(2, '0');
    }
    return hex;
  }

  private compressBlock(data: Uint8Array, offset: number): void {
    const m = new Uint32Array(16);
    for (let i = 0; i < 16; i++) {
      const j = offset + i * 4;
      m[i] =
        (data[j] |
          (data[j + 1] << 8) |
          (data[j + 2] << 16) |
          (data[j + 3] << 24)) >>>
        0;
    }

    let a = this.a;
    let b = this.b;
    let c = this.c;
    let d = this.d;

    for (let i = 0; i < 64; i++) {
      let f = 0;
      let g = 0;
      if (i < 16) {
        f = ((b & c) | (~b & d)) >>> 0;
        g = i;
      } else if (i < 32) {
        f = ((d & b) | (~d & c)) >>> 0;
        g = (5 * i + 1) % 16;
      } else if (i < 48) {
        f = (b ^ c ^ d) >>> 0;
        g = (3 * i + 5) % 16;
      } else {
        f = (c ^ (b | ~d)) >>> 0;
        g = (7 * i) % 16;
      }

      const temp = d;
      d = c;
      c = b;
      const sum = (a + f + K_TABLE[i] + m[g]) >>> 0;
      b = (b + rotateLeft(sum, SHIFT_AMOUNTS[i])) >>> 0;
      a = temp;
    }

    this.a = (this.a + a) >>> 0;
    this.b = (this.b + b) >>> 0;
    this.c = (this.c + c) >>> 0;
    this.d = (this.d + d) >>> 0;
  }
}

export function md5Bytes(bytes: Uint8Array): string {
  return new StreamingMD5().update(bytes).digestHex();
}

export function md5String(input: string): string {
  return md5Bytes(new TextEncoder().encode(input));
}

export async function computeBlobMD5(
  blob: Blob,
  chunkSize = 4 * 1024 * 1024,
  onProgress?: (hashedBytes: number, totalBytes: number) => void
): Promise<string> {
  const hasher = new StreamingMD5();
  let offset = 0;
  while (offset < blob.size) {
    const end = Math.min(offset + chunkSize, blob.size);
    const slice = blob.slice(offset, end);
    const buf = await slice.arrayBuffer();
    hasher.update(new Uint8Array(buf));
    offset = end;
    onProgress?.(offset, blob.size);
  }
  return hasher.digestHex();
}
