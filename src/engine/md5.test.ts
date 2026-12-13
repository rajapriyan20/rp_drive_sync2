import test from 'node:test';
import assert from 'node:assert/strict';
import { md5String, StreamingMD5 } from './md5';

test('md5String matches standard RFC 1321 test vectors', () => {
  assert.equal(md5String(''), 'd41d8cd98f00b204e9800998ecf8427e');
  assert.equal(md5String('a'), '0cc175b9c0f1b6a831c399e269772661');
  assert.equal(md5String('abc'), '900150983cd24fb0d6963f7d28e17f72');
  assert.equal(md5String('message digest'), 'f96b697d7cb7938d525a2f31aaf161d0');
  assert.equal(
    md5String('abcdefghijklmnopqrstuvwxyz'),
    'c3fcd3d76192e4007dfb496cca67e13b'
  );
  assert.equal(
    md5String('ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'),
    'd174ab98d277d9f5a5611c2c9f419d9f'
  );
});

test('StreamingMD5 produces identical hash when fed arbitrary chunk boundaries', () => {
  const payload = 'RP Drive Sync multi-gigabyte streaming chunk verification payload! '.repeat(50);
  const bytes = new TextEncoder().encode(payload);
  const wholeHash = md5String(payload);

  const streamer = new StreamingMD5();
  const splits = [1, 7, 13, 64, 127, 256, 513];
  let pos = 0;
  let splitIdx = 0;
  while (pos < bytes.length) {
    const step = splits[splitIdx % splits.length];
    streamer.update(bytes.subarray(pos, Math.min(pos + step, bytes.length)));
    pos += step;
    splitIdx++;
  }
  assert.equal(streamer.digestHex(), wholeHash);
});
