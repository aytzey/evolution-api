import assert from 'node:assert/strict';
import { createCipheriv, createHmac } from 'node:crypto';
import test from 'node:test';
import { downloadContentFromMessage, downloadMediaMessage, getMediaKeys } from 'baileys';

test('expired audio is reuploaded, decrypted and bounded on download', async (t) => {
  const mediaKey = Buffer.alloc(32, 4);
  const audio = { mediaKey, url: 'https://mmg.whatsapp.net/v/fixture', directPath: '/v/fixture' };
  const { cipherKey, iv, macKey } = await getMediaKeys(mediaKey, 'audio');
  const plain = Buffer.alloc(1024, 3);
  const cipher = createCipheriv('aes-256-cbc', cipherKey, iv);
  const encrypted = Buffer.concat([cipher.update(plain), cipher.final()]);
  const mac = createHmac('sha256', macKey).update(iv).update(encrypted).digest().subarray(0, 10);
  let attempts = 0;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, audio.url);
    assert.ok(options.signal);
    if (++attempts === 1) return new Response(null, { status: 403 });
    return new Response(Buffer.concat([encrypted, mac]));
  });
  let reuploads = 0;
  const event = { key: { id: 'fixture' }, message: { audioMessage: audio } };
  const downloaded = await downloadMediaMessage(event, 'buffer', {}, {
    logger: { info() {} }, reuploadRequest: async () => { reuploads++; return event; },
  });
  assert.deepEqual(downloaded, plain);
  assert.equal(reuploads, 1);
  const previous = process.env.MEDIA_DOWNLOAD_MAX_MB;
  try {
    process.env.MEDIA_DOWNLOAD_MAX_MB = '0.0001';
    await assert.rejects(async () => {
      for await (const chunk of await downloadContentFromMessage(audio, 'audio')) void chunk;
    }, err => err.output?.statusCode === 413);
  } finally {
    if (previous === undefined) delete process.env.MEDIA_DOWNLOAD_MAX_MB;
    else process.env.MEDIA_DOWNLOAD_MAX_MB = previous;
  }
});
