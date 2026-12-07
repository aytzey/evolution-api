// Patches for the pinned Baileys release. npm postinstall on the gateway and the Evolution Docker build both use this file.
import { readFileSync, writeFileSync } from "node:fs";

const patch = (path, mark, edits, name) => {
  const file = new URL(path, import.meta.resolve("baileys"));
  let code = readFileSync(file, "utf8");
  if (code.includes(mark)) return;
  const missing = edits.filter(([from]) => code.split(from).length !== 2).map(([from]) => from.trim());
  if (missing.length) throw new Error("Baileys " + name + " patch: expected code not found: " + missing.join(" | "));
  for (const [from, to] of edits) code = code.replace(from, () => to);
  writeFileSync(file, code);
  console.log("Baileys " + name + " patch applied.");
};

const SELF_CHAT = "/* fork: self-chat delivery */";
patch("Socket/messages-send.js", SELF_CHAT, [
  ["const sessionDevices = await getUSyncDevices([senderIdentity, jid], true, false);",
    SELF_CHAT + "\n                        const accounts = senderIdentity === jid ? [jid] : [senderIdentity, jid];\n" +
    "                        const sessionDevices = await getUSyncDevices(accounts, useUserDevicesCache, false);"],
  ["            else {\n                // ADDRESSING CONSISTENCY:",
    "            else if (isRetryResend) {\n" +
    "                // The targeted enc node below already carries this device's copy.\n" +
    "                await assertSessions([participant.jid]);\n" +
    "            }\n            else {\n                // ADDRESSING CONSISTENCY:"],
  ["else if (areJidsSameUser(participant.jid, meId)) {",
    "else if (areJidsSameUser(participant.jid, isLidUser(participant.jid) ? meLid : meId)) {"],
], "self-chat delivery");

patch("Socket/messages-recv.js", SELF_CHAT, [
  ["const remoteJid = !isNodeFromMe || isJidGroup(attrs.from) ? attrs.from : attrs.recipient;",
    SELF_CHAT + "\n        const selfRetry = attrs.type === 'retry' && !attrs.participant && isNodeFromMe && (isLidUser(attrs.from) || isPnUser(attrs.from));\n" +
    "        const remoteJid = !isNodeFromMe || isJidGroup(attrs.from) ? attrs.from : (attrs.recipient || (selfRetry ? jidNormalizedUser(attrs.from) : undefined));"],
], "self-chat retry receipt");

const REUPLOAD = "/* fork: reupload on 403/404/410 */";
patch("Utils/messages.js", REUPLOAD, [
  ["            typeof error?.status === 'number' && // treat errors with status as HTTP failures requiring reupload\n            REUPLOAD_REQUIRED_STATUS.includes(error.status)) {",
    "            " + REUPLOAD + " [403, ...REUPLOAD_REQUIRED_STATUS].includes(error?.status ?? error?.output?.statusCode)) {"],
], "media reupload");

// Upstream checks the protocol sender. Apply the same check before chat sync changes state.
const OWN = "/* fork: own-account history state */";
patch("Socket/chats.js", OWN, [
  ["const historyMsg = getHistoryMsg(msg.message);",
    OWN + "\n        const historyMsg = msg.key.fromMe ? getHistoryMsg(msg.message) : undefined;"],
  ["if (msg.message?.protocolMessage?.appStateSyncKeyShare && syncState === SyncState.Syncing)",
    "if (msg.key.fromMe && msg.message?.protocolMessage?.appStateSyncKeyShare && syncState === SyncState.Syncing)"],
], "own-account history state");

const ASKED = "/* fork: remember placeholder requests */";
patch("Socket/messages-recv.js", ASKED, [
  ["        const pdoMessage = {\n            placeholderMessageResendRequest: [",
    "        " + ASKED + "\n        await placeholderResendCache.set(`fork-asked:${resendId}`, true);\n" +
    "        const pdoMessage = {\n            placeholderMessageResendRequest: ["],
], "placeholder request");

patch("Utils/process-message.js", ASKED, [
  ["                                const msgId = webMessageInfo.key?.id;",
    "                                const msgId = webMessageInfo.key?.id;\n" +
    "                                " + ASKED + "\n" +
    "                                if (!msgId || !(await placeholderResendCache?.get(`fork-asked:${msgId}`))) continue;"],
], "placeholder response");

const MEDIA = "/* fork: bounded media download */";
patch("Utils/messages-media.js", MEDIA, [
  ["    const trustedUrl = parseTrustedMediaUrl(url, opts.host);",
    "    const trustedUrl = parseTrustedMediaUrl(url);"],
  ["        downloadUrl = getUrlFromDirectPath(directPath, opts.host ?? trustedUrl?.host);",
    "        downloadUrl = getUrlFromDirectPath(directPath, DEF_MEDIA_HOST);"],
  ["        if (!trustedUrl) {", "        if (trustedUrl?.host !== DEF_MEDIA_HOST) {"],
  ["    return downloadEncryptedContent(downloadUrl, keys, opts);",
    "    " + MEDIA + "\n" +
    "    if (type === 'md-msg-hist' || type === 'md-app-state') return downloadEncryptedContent(downloadUrl, keys, opts);\n" +
    "    const maxMb = Number(process.env.MEDIA_DOWNLOAD_MAX_MB);\n" +
    "    const timeout = AbortSignal.timeout(60000);\n" +
    "    const signal = opts.options?.signal ? AbortSignal.any([opts.options.signal, timeout]) : timeout;\n" +
    "    return downloadEncryptedContent(downloadUrl, keys, { ...opts, forkMaxBytes: (maxMb > 0 ? maxMb : 20) * 1024 * 1024, options: { ...opts.options, signal } });"],
  ["{ startByte, endByte, options } = {}) => {", "{ startByte, endByte, options, forkMaxBytes } = {}) => {"],
  ["        isAllowedRedirect: next => next.protocol === 'https:' &&",
    "        isAllowedRedirect: next => next.host === DEF_MEDIA_HOST && next.protocol === 'https:' &&"],
  ["    const output = new Transform({\n        transform(chunk, _, callback) {\n            let data = remainingBytes.length",
    "    let forkBytes = 0;\n    const output = new Transform({\n        transform(chunk, _, callback) {\n" +
    "            forkBytes += chunk.length;\n" +
    "            if (forkMaxBytes && forkBytes > forkMaxBytes) return callback(new Boom('Media exceeds download limit', { statusCode: 413 }));\n" +
    "            let data = remainingBytes.length"],
], "media download");
