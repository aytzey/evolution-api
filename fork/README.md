# stable branch

Evolution API release tags with fixes on top (currently `2.3.7`):

- `fork/patch-baileys.mjs` (run by the Dockerfile): Baileys acks WhatsApp's `<status>` stanzas, so the socket no longer
  drops every 50 minutes and turns deaf; a failing offline node no longer stalls the offline queue.
  It also asks the phone to upload media again when WhatsApp's CDN answers 403/404/410 (Baileys read the wrong error field and skipped 403, which expired media gets).
- Self-chat replies reach each device once. The primary phone can request a missing reply without a recipient attribute.
  A linked device retry carries one encrypted copy addressed to that device. After applying the patch, run
  `node --test fork/self-chat.test.mjs` on Node 24 to check delivery with a simulated phone.
- `WEBHOOK_KEEP_LID=true` keeps `@lid` in `key.remoteJid` of `messages.upsert` (default: replaced by `remoteJidAlt`, as
  upstream), for consumers that resolve `remoteJidAlt` themselves.
- `messages.upsert` and `messages.update` no longer print every message and cache lookup to stdout (use `LOG_LEVEL`).
- Profile pictures are looked up once per contact every few hours instead of once per incoming message and contact update.
- `POST /chat/fetchHistory/{instance}` `{ remoteJid, count?, anchor?: { id, fromMe, timestamp } }` asks the phone once for up
  to 50 messages of that chat before the anchor (default: now) and returns them as `{ id, remoteJid, fromMe, timestamp, text, media? }` (`media.message` goes straight into
  `getBase64FromMediaMessage` with the key)
  (`status`: `answered`; `timeout` with no messages after `wait` seconds, default 60, at most 300, when the phone has not
  answered yet, which is not an empty chat). A sleeping phone answers minutes or hours late: every on-demand answer is kept in
  memory for 24 h, and the next call for that chat returns it at once as `status: late` without asking the phone again (a
  restart clears them). An answer is matched to its request by `peerDataRequestSessionId`, else by chat (phone or LID id).
  On-demand history no longer prints the messages to stdout.
- `POST /chat/resolveLid/{instance}` `{ lids: ["<digits>@lid", …] }` (1–50) maps LIDs to phone JIDs from the session's own LID
  mapping (Baileys learns it when we message a number or receive a message carrying both ids) and answers
  `[{ lid, jid }]`, `jid: null` when unknown. Store only, no network lookup. For a first reply that arrives with only `@lid`
  and no `remoteJidAlt` (used by KATAY CRM).
- `whatsappNumbers` adds `lidJid` to an existing number when the session already knows its LID (store only; Baileys'
  `getLIDForPN` would ask WhatsApp on a miss, one more lookup per number).

## Security fixes (in `stable` since 25.11.2026; from the KATAY CRM review WA-SECURITY S1, S2, S7, S9, S13, N2)

Baileys changes live in `fork/patch-baileys.mjs`: each edit names the exact code it replaces, and the Docker build stops
with `Baileys <name> patch: expected code not found` when a Baileys upgrade moves it. Re-check each one on upgrade.

- **Own-account protocol messages** (patches `own-account protocol messages`, `own-account history state`,
  `placeholder request`). Baileys rc.9 acted on history-sync notifications, app-state key shares, LID migration mappings
  and placeholder-resend answers from *any* sender: a stranger could inject a "message" in any customer's name (the
  answer's inner `WebMessageInfo` became `messages.upsert`), plant LID <-> number mappings (what `resolveLid`/`lidJid`
  return), push app-state keys, start the initial-sync state machine or make us download a "history" blob from his host.
  These four types are now honoured only from our own account: `fromMe`, or a peer stanza whose server-set `from` is our
  own JID/LID (rc.9 leaves `fromMe` false for those, so a plain `fromMe` check would also drop the phone's real history).
  A placeholder answer is used only for a message id this session asked the phone for (`requestPlaceholderResend` records
  it for an hour). Upstream master has the same four-type guard and sets `fromMe` on self peer stanzas
  (`src/Utils/process-message.ts` `SELF_ONLY_TYPES`, `src/Utils/decode-wa-message.ts`); drop this patch when upgrading to it,
  but keep the "asked for" check, which upstream does not have. All other writers of the LID store use server-set stanza
  attributes or USync answers.
- **Media downloads** (patch `media download`). Baileys used the sender's `url` when it started with the media host and
  otherwise `https://mmg.whatsapp.net` + `directPath`, so `directPath: "@evil.host/x"` or `".evil.host/x"` fetched another
  host (and Evolution's retry built the same string itself); `fetch` had no time limit and the buffer no size limit. Now a
  download goes only to `https://mmg.whatsapp.net` (parsed: no userinfo, port, IP literal or other host; a foreign `url` is
  ignored in favour of a `directPath` starting with `/`), else `400 Media location is not a WhatsApp media path` before any
  request. Message media is capped at `MEDIA_DOWNLOAD_MAX_MB` (default 20) with the HTTP body cancelled at the cap (`413`)
  and limited to 60 s (`408`); history and app-state blobs (own phone / WhatsApp's server) are not capped. An error on the
  HTTP body now reaches the reader (before, an aborted body left the reader waiting forever). This covers
  `getBase64FromMediaMessage`, the re-upload path (the phone's new `directPath` is checked again), S3/webhook-base64 and the
  chatbots. `getBase64FromMediaMessage` no longer waits 5 s to retry a 400/413. Upstream has no such check (later
  versions even take the host from the sender's `url`; WhiskeySockets/Baileys#2778, #2900).
- **Edits and deletes** (`MESSAGES_EDITED`, `MESSAGES_DELETE`). The target id comes from the sender, so the event must be
  checked against the carrier, which WhatsApp's server sets:
  - `MESSAGES_EDITED` is sent only for `MESSAGE_EDIT` and `REVOKE` and now carries `sender: { remoteJid, remoteJidAlt,
    participant, participantAlt, fromMe, id }` = the chat the edit arrived in and whether we sent it. `key` stays the
    target as the sender wrote it (his perspective): use only `key.id`.
  - `MESSAGES_DELETE` already carried the carrier: `{ remoteJid, remoteJidAlt, fromMe, participant, id: <target>,
    status: 'DELETED' }`.
  - A consumer applies an edit/delete only when the target is a message of the same chat (`remoteJid` or `remoteJidAlt`)
    whose direction matches `fromMe` (ours when `fromMe`, the contact's otherwise). Evolution does this itself when it has
    the target stored (database or Chatwoot): otherwise the event is dropped. Group admins' deletions of other members'
    messages are therefore not applied by Evolution.
  - Other protocol messages (history notifications, app-state key shares with key material, placeholder answers, LID
    mappings, disappearing-message settings) are no longer posted as `MESSAGES_EDITED`.
- **Logs** (`LOG_LEVEL=ERROR,WARN` keeps none of these): call packets (`CB:call`, `CB:ack,class:call`) and placeholder
  answers are no longer printed to stdout; an undecryptable message logs `Message ignored: <reason>` instead of its envelope;
  "original message not found", chat-name and group-cache lines are `VERBOSE`; the group participant error no longer names
  the group. Baileys' own logger redacts `key`, `sender`, `author`, `node`, `attrs`, `content`, `ids`, `jid`, `err.data`,
  `error.data`: its error lines (e.g. `failed to decrypt message`, `error in handling message`) keep the event, not the
  JIDs, numbers or push names.
- **Text-triggered device actions**: the debugging texts `requestPlaceholder` and `onDemandHistSync` act only when typed on
  our own device (`fromMe`), not when anyone sends them.
- **API keys** are compared in constant time (`src/utils/sameKey.ts`: SHA-256 of both, `timingSafeEqual`): the global key
  and the instance token in the auth guard, the global key on the websocket. `/instance/fetchInstances` and the websocket
  still look an instance token up in the database.
- Not changed: with a pairing code Evolution still creates the socket without `CONFIG_SESSION_PHONE_CLIENT` (Linked Devices
  shows Baileys' default). Upstream did that on purpose in d0eee796 ("fix: Resolve generation of pairing code").

Build an image:

```sh
git pull && docker build -t aytzey/evolution-api:$(git rev-parse --short HEAD) .
```

Upstream changes come from release tags (`git fetch upstream --tags && git merge 2.3.x`), not `develop`: 2.4.0 requires
licence activation.
