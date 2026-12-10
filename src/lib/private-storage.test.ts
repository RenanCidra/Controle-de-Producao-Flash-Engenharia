import assert from 'node:assert/strict';
import test from 'node:test';
import {
  MediaValidationError,
  buildOccurrenceMediaPath,
  detectImageMimeFromMagicBytes,
  extractBucketName,
  toPrivateStorageUrl,
  validateAudioUpload,
  validateDrawingData,
  validateImageUpload,
} from './private-storage.ts';

test('detectImageMimeFromMagicBytes detects PNG, JPEG, and WebP and rejects SVG/text', () => {
  const pngHeader = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);
  assert.deepEqual(detectImageMimeFromMagicBytes(pngHeader), { mimeType: 'image/png', extension: 'png' });

  const jpgHeader = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01]);
  assert.deepEqual(detectImageMimeFromMagicBytes(jpgHeader), { mimeType: 'image/jpeg', extension: 'jpg' });

  const webpHeader = Buffer.from('RIFF1234WEBP', 'ascii');
  assert.deepEqual(detectImageMimeFromMagicBytes(webpHeader), { mimeType: 'image/webp', extension: 'webp' });

  const svgPayload = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
  assert.equal(detectImageMimeFromMagicBytes(svgPayload), null);
  assert.throws(() => validateImageUpload(svgPayload, 'image/svg+xml'), MediaValidationError);
});

test('validateImageUpload rejects files over 5 MB', () => {
  const bigPng = Buffer.alloc(5 * 1024 * 1024 + 1);
  bigPng[0] = 0x89;
  bigPng[1] = 0x50;
  bigPng[2] = 0x4e;
  bigPng[3] = 0x47;
  bigPng[4] = 0x0d;
  bigPng[5] = 0x0a;
  bigPng[6] = 0x1a;
  bigPng[7] = 0x0a;
  assert.throws(() => validateImageUpload(bigPng, 'image/png'), MediaValidationError);
});

test('validateDrawingData sanitizes pen, arrow, circle, and text strokes and rejects invalid data', () => {
  const valid = validateDrawingData({
    version: 1,
    strokes: [
      { id: 's1', tool: 'pen', color: '#ffaa00', width: 0.005, points: [{ x: 0.1, y: 0.2 }, { x: 0.4, y: 0.5 }] },
      { id: 's2', tool: 'arrow', color: '#ef4444', width: 0.006, start: { x: 0.2, y: 0.2 }, end: { x: 0.8, y: 0.7 } },
      { id: 's3', tool: 'circle', color: '#0ea5e9', width: 0.005, start: { x: 0.3, y: 0.3 }, end: { x: 0.5, y: 0.5 } },
      { id: 's4', tool: 'text', color: '#ef4444', width: 0.005, start: { x: 0.25, y: 0.75 }, text: 'Falta saldo aqui' },
    ],
  });

  assert.equal(valid.version, 1);
  assert.equal(valid.strokes.length, 4);
  assert.equal(valid.strokes[0].color, '#FFAA00');
  assert.equal(valid.strokes[3].text, 'Falta saldo aqui');

  assert.throws(
    () => validateDrawingData({ version: 1, strokes: [{ tool: 'text', start: { x: 0.5, y: 0.5 }, text: '' }] }),
    MediaValidationError,
  );
  assert.throws(
    () => validateDrawingData({ version: 1, strokes: [{ tool: 'script', start: { x: 0.5, y: 0.5 } }] }),
    MediaValidationError,
  );
});

test('buildOccurrenceMediaPath, toPrivateStorageUrl, and extractBucketName follow private bucket conventions', () => {
  const objectPath = buildOccurrenceMediaPath(42, 108, 'JPEG');
  assert.equal(objectPath, 'nexuspcp-media/42/108.jpeg');

  assert.equal(
    toPrivateStorageUrl('gcs:nexuspcp-media-hot:nexuspcp-media/42/108.jpg'),
    'gs://nexuspcp-media-hot/nexuspcp-media/42/108.jpg',
  );
  assert.equal(
    toPrivateStorageUrl('local:nexuspcp-media/42/108.jpg'),
    'local://nexuspcp-media/42/108.jpg',
  );
  assert.equal(
    extractBucketName('gcs:nexuspcp-media-cold:nexuspcp-media/42/108.jpg'),
    'nexuspcp-media-cold',
  );
  assert.equal(
    extractBucketName('local:cold/nexuspcp-media/42/108.jpg'),
    'nexuspcp-media-cold',
  );
});

test('validateAudioUpload accepts valid Opus containers and rejects >5MB or spoofed payloads', () => {
  const webmHeader = Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81, 0x01, 0x42, 0xf7, 0x81, 0x01, 0x42, 0xf2, 0x81]);
  const validWebm = validateAudioUpload(webmHeader, 'audio/webm;codecs=opus', 12_400);
  assert.equal(validWebm.mimeType, 'audio/webm');
  assert.equal(validWebm.extension, 'webm');
  assert.equal(validWebm.durationMs, 12_400);

  const oggHeader = Buffer.concat([Buffer.from('OggS', 'ascii'), Buffer.alloc(16)]);
  const validOgg = validateAudioUpload(oggHeader, 'audio/ogg;codecs=opus', 4_500);
  assert.equal(validOgg.extension, 'ogg');

  const spoofedWebm = Buffer.from('not-really-webm-bytes-here', 'ascii');
  assert.throws(() => validateAudioUpload(spoofedWebm, 'audio/webm', 1000), MediaValidationError);

  const oversizedWebm = Buffer.alloc(5 * 1024 * 1024 + 1);
  oversizedWebm[0] = 0x1a;
  oversizedWebm[1] = 0x45;
  oversizedWebm[2] = 0xdf;
  oversizedWebm[3] = 0xa3;
  assert.throws(() => validateAudioUpload(oversizedWebm, 'audio/webm', 1000), MediaValidationError);
});
