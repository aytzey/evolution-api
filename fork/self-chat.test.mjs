import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { registerHooks } from 'node:module';
import test from 'node:test';
import pino from 'pino';

// Run Baileys' send and receipt handlers with a local transport and synthetic identities.
const hook = registerHooks({ resolve(name, context, next) {
  if (name === './newsletter.js' && context.parentURL?.endsWith('/Socket/messages-send.js')) {
    return { url: 'data:text/javascript,export const makeNewsletterSocket = config => config.transport', shortCircuit: true };
  }
  return next(name, context);
} });
const { makeMessagesRecvSocket } = await import('baileys/lib/Socket/messages-recv.js');
hook.deregister();
const { proto } = await import('baileys/WAProto/index.js');

const account = { id: '10001:5@s.whatsapp.net', lid: '20001:5@lid' };
const self = '20001@lid';
const linked = '20001:3@lid';
const text = { conversation: 'test message' };

function fixture() {
  const sent = [];
  const requests = [];
  const ev = Object.assign(new EventEmitter(), { buffer() {}, flush() {} });
  const ws = new EventEmitter();
  const socket = makeMessagesRecvSocket({
    logger: pino({ level: 'silent' }), enableRecentMessageCache: true, maxMsgRetryCount: 5,
    shouldIgnoreJid: () => false, patchMessageBeforeSending: msg => msg,
    getMessage: async () => undefined,
    transport: {
      ev, ws, serverProps: {}, receiptMutex: { mutex: (_jid, fn) => fn() },
      registerSocketEndHandler() {}, registerConnectionEndHandler() {},
      authState: { creds: { me: account, account: {} }, keys: {
        transaction: fn => fn(), get: async () => ({}), set: async () => {},
      } },
      executeUSyncQuery: async query => {
        requests.push(query.users.map(user => user.id));
        return { list: query.users.map(({ id }) => ({
          id, devices: { deviceList: [0, 3, 5].map(id => ({ id, keyIndex: 1 })) },
        })) };
      },
      signalRepository: {
        jidToSignalProtocolAddress: jid => jid, validateSession: async () => ({ exists: true }),
        getSessionInfo: async () => null,
        lidMapping: { getLIDForPN: async () => null, getPNForLID: async () => null, getLIDsForPNs: async () => [] },
        encryptMessage: async ({ data }) => ({ type: 'msg', ciphertext: data }),
      },
      query: async () => ({ tag: 'iq', attrs: {}, content: [] }),
      sendNode: async node => { sent.push(node); },
      onUnexpectedError: err => { throw err; },
    },
  });
  return { socket, sent, requests, async retry(from, id, recipient) {
    await ws.listeners('CB:receipt')[0]({ tag: 'receipt',
      attrs: { from, id, type: 'retry', ...(recipient && { recipient }) },
      content: [{ tag: 'retry', attrs: { count: '1' } }],
    });
  } };
}

function decode(enc) {
  const data = enc.content;
  return proto.Message.decode(data.subarray(0, data.length - data.at(-1)));
}

for (const [address, device] of [[self, linked], ['10001@s.whatsapp.net', '10001:3@s.whatsapp.net']]) {
  test(`self-chat at ${address} sends one copy per device with a cold or warm cache`, async () => {
    const { socket, sent, requests } = fixture();
    for (const messageId of ['cold', 'warm']) {
      await socket.relayMessage(address, text, { messageId });
      const devices = sent.at(-1).content.find(n => n.tag === 'participants').content;
      assert.deepEqual(devices.map(n => n.attrs.jid), [address, device]);
      assert.ok(devices.every(n => decode(n.content[0]).deviceSentMessage?.message?.conversation === text.conversation));
    }
    assert.deepEqual(requests, [[address]]);
  });
}

test('primary phone can recover a cached self-chat message without a recipient attribute', async () => {
  const { socket, sent, retry, requests } = fixture();
  await socket.relayMessage(self, text, { messageId: 'primary' });
  sent.length = 0;
  await retry(self, 'primary');
  const msg = sent.find(n => n.tag === 'message');
  assert.equal(msg?.attrs.to, self);
  assert.equal(msg.attrs.id, 'primary');
  assert.deepEqual(requests, [[self], [self]]);
});

test('retry to an own LID device carries one encrypted copy and the self-chat destination', async () => {
  const { socket, sent } = fixture();
  await socket.relayMessage(self, text, { messageId: 'linked', participant: { jid: linked, count: 1 } });
  const msg = sent.at(-1);
  assert.equal(msg.attrs.to, linked);
  assert.equal(msg.attrs.recipient, self);
  assert.equal(msg.content.some(n => n.tag === 'participants'), false);
  const copy = decode(msg.content.find(n => n.tag === 'enc')).deviceSentMessage;
  assert.equal(copy.destinationJid, self);
  assert.equal(copy.message.conversation, text.conversation);
});

test('another direct chat keeps both accounts and its ordinary message body', async () => {
  const { socket, sent, requests } = fixture();
  const other = '30001@lid';
  await socket.relayMessage(other, text, { messageId: 'other' });
  assert.deepEqual(requests, [[self, other]]);
  const devices = sent.at(-1).content.find(n => n.tag === 'participants').content;
  assert.equal(decode(devices.find(n => n.attrs.jid === other).content[0]).conversation, text.conversation);
  assert.equal(decode(devices.find(n => n.attrs.jid === self).content[0]).deviceSentMessage.destinationJid, other);
  await socket.relayMessage(other, text, { messageId: 'other', participant: { jid: '30001:3@lid', count: 1 } });
  const retry = sent.at(-1);
  assert.equal(retry.attrs.to, '30001:3@lid');
  assert.equal(retry.attrs.recipient, undefined);
  assert.equal(retry.content.some(n => n.tag === 'participants'), false);
  assert.equal(decode(retry.content.find(n => n.tag === 'enc')).conversation, text.conversation);
});
