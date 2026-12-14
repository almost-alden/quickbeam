// Couchbeam Cryptographic Known-Contact Trust & Approval Engine (UMD, zero dependencies).
//
// Solves "approve videos from a known contact" WITHOUT accounts, servers, or cloud PII:
//   - Sender browser generates an ECDSA P-256 keypair once in localStorage and derives a
//     stable keyId + human-friendly Family Safety Code (e.g. "4821 · BLUE PINE").
//   - When creating a magic link, the sender signs the canonical link payload
//     (linkId | appId | contentId | mediaType | serviceName | videoTitle | originalUrl)
//     and packs { v, n, k, s } into the URL fragment (#v=...).
//   - Browsers NEVER send URL fragments over HTTP, so zero sender identity or PII ever
//     touches Firestore or server logs.
//   - Recipient browser verifies the ECDSA signature against the exact fetched Firestore doc
//     and compares the verified public key against her local Trusted & Blocked sender lists:
//       * 'trusted'     -> Verified known contact (1-tap play)
//       * 'new_contact' -> Valid signature from a new sender (approval gate + Safety Code)
//       * 'imposter'    -> Valid signature claiming an existing trusted name with a DIFFERENT key!
//       * 'blocked'     -> Sender key is on recipient's blocklist (playback locked)
//       * 'tampered'    -> Signature present but invalid for this payload (playback locked)
//       * 'unsigned'    -> Legacy/unsigned link (explicit warning & confirm required)

(function () {
    'use strict';

    var SENDER_IDENTITY_KEY = 'couchbeam_sender_identity_v1';
    var TRUSTED_SENDERS_KEY = 'couchbeam_trusted_senders_v1';
    var BLOCKED_SENDERS_KEY = 'couchbeam_blocked_senders_v1';

    var WORDS_A = [
        'AMBER', 'BLUE', 'CEDAR', 'CORAL', 'GOLD', 'GREEN', 'IVORY', 'JADE',
        'MAPLE', 'MINT', 'OLIVE', 'PEARL', 'ROSE', 'RUBY', 'SAGE', 'SUNNY'
    ];
    var WORDS_B = [
        'BROOK', 'CLOUD', 'CREEK', 'DOVE', 'FERN', 'FINCH', 'HILL', 'LAKE',
        'LARK', 'MEADOW', 'OAK', 'PINE', 'POND', 'RIVER', 'STAR', 'WREN'
    ];

    function getSubtle() {
        var c = (typeof globalThis !== 'undefined' && globalThis.crypto) ||
            (typeof window !== 'undefined' && window.crypto) || null;
        if (c && c.subtle) return c.subtle;
        if (typeof require === 'function') {
            try {
                var nodeCrypto = require('crypto');
                if (nodeCrypto && nodeCrypto.webcrypto && nodeCrypto.webcrypto.subtle) {
                    return nodeCrypto.webcrypto.subtle;
                }
            } catch (e) {}
        }
        return null;
    }

    function utf8Encode(str) {
        if (typeof TextEncoder !== 'undefined') {
            return new TextEncoder().encode(String(str));
        }
        return Uint8Array.from(Buffer.from(String(str), 'utf8'));
    }

    function utf8Decode(bytes) {
        if (typeof TextDecoder !== 'undefined') {
            return new TextDecoder().decode(bytes);
        }
        return Buffer.from(bytes).toString('utf8');
    }

    function toBase64Url(bytes) {
        var u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
        if (typeof Buffer !== 'undefined' && typeof btoa !== 'function') {
            return Buffer.from(u8).toString('base64')
                .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
        }
        var bin = '';
        for (var i = 0; i < u8.length; i++) bin += String.fromCharCode(u8[i]);
        return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    }

    function fromBase64Url(str) {
        var s = String(str || '').replace(/-/g, '+').replace(/_/g, '/');
        while (s.length % 4) s += '=';
        if (typeof Buffer !== 'undefined' && typeof atob !== 'function') {
            return new Uint8Array(Buffer.from(s, 'base64'));
        }
        var bin = atob(s);
        var out = new Uint8Array(bin.length);
        for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
        return out;
    }

    function getStorage(customStorage) {
        if (customStorage) return customStorage;
        try {
            if (typeof localStorage !== 'undefined' && localStorage) return localStorage;
        } catch (e) {}
        return null;
    }

    function readJson(storage, key, fallback) {
        var st = getStorage(storage);
        if (!st) return fallback;
        try {
            var raw = st.getItem(key);
            if (!raw) return fallback;
            var parsed = JSON.parse(raw);
            return parsed == null ? fallback : parsed;
        } catch (e) {
            return fallback;
        }
    }

    function writeJson(storage, key, val) {
        var st = getStorage(storage);
        if (!st) return false;
        try {
            st.setItem(key, JSON.stringify(val));
            return true;
        } catch (e) {
            return false;
        }
    }

    function compactPublicJwk(jwk) {
        if (!jwk || jwk.kty !== 'EC' || jwk.crv !== 'P-256' || !jwk.x || !jwk.y) {
            throw new Error('Invalid ECDSA P-256 public JWK.');
        }
        return { kty: 'EC', crv: 'P-256', x: String(jwk.x), y: String(jwk.y) };
    }

    function deriveKeyFingerprint(pubJwk) {
        var subtle = getSubtle();
        if (!subtle) return Promise.reject(new Error('Web Crypto is unavailable in this browser context.'));
        var norm = compactPublicJwk(pubJwk);
        var canon = norm.kty + ':' + norm.crv + ':' + norm.x + ':' + norm.y;
        return subtle.digest('SHA-256', utf8Encode(canon)).then(function (buf) {
            var bytes = new Uint8Array(buf);
            var keyId = toBase64Url(bytes.slice(0, 12));
            var digits = ((bytes[0] << 8) | bytes[1]) % 10000;
            var pin = String(digits);
            while (pin.length < 4) pin = '0' + pin;
            var w1 = WORDS_A[bytes[2] % WORDS_A.length];
            var w2 = WORDS_B[bytes[3] % WORDS_B.length];
            return {
                keyId: keyId,
                safetyCode: pin + ' · ' + w1 + ' ' + w2,
                pin: pin
            };
        });
    }

    function canonicalSigningMessage(linkId, payload) {
        var p = payload || {};
        return [
            'couchbeam-v1',
            String(linkId || '').trim(),
            String(p.appId || '').trim(),
            String(p.contentId || '').trim(),
            String(p.mediaType || '').trim(),
            String(p.serviceName || '').trim(),
            String(p.videoTitle || '').trim(),
            String(p.originalUrl || '').trim()
        ].join('|');
    }

    function getOrCreateSenderIdentity(storage) {
        var subtle = getSubtle();
        if (!subtle) return Promise.reject(new Error('Web Crypto is unavailable in this browser context.'));
        var existing = readJson(storage, SENDER_IDENTITY_KEY, null);
        if (existing && existing.pubJwk && existing.privJwk && existing.keyId && existing.safetyCode) {
            return Promise.resolve(existing);
        }
        return subtle.generateKey(
            { name: 'ECDSA', namedCurve: 'P-256' },
            true,
            ['sign', 'verify']
        ).then(function (pair) {
            return Promise.all([
                subtle.exportKey('jwk', pair.publicKey),
                subtle.exportKey('jwk', pair.privateKey)
            ]);
        }).then(function (jwks) {
            var pubJwk = compactPublicJwk(jwks[0]);
            var privJwk = jwks[1];
            return deriveKeyFingerprint(pubJwk).then(function (fp) {
                var ident = {
                    keyId: fp.keyId,
                    safetyCode: fp.safetyCode,
                    pubJwk: pubJwk,
                    privJwk: privJwk,
                    createdAt: new Date().toISOString()
                };
                writeJson(storage, SENDER_IDENTITY_KEY, ident);
                return ident;
            });
        });
    }

    function signMagicLink(linkId, payload, senderName, storage) {
        var subtle = getSubtle();
        if (!subtle) return Promise.reject(new Error('Web Crypto is unavailable.'));
        var cleanName = String(senderName || '').trim().slice(0, 40) || 'Family';
        return getOrCreateSenderIdentity(storage).then(function (ident) {
            return subtle.importKey(
                'jwk',
                ident.privJwk,
                { name: 'ECDSA', namedCurve: 'P-256' },
                false,
                ['sign']
            ).then(function (privKey) {
                var msg = canonicalSigningMessage(linkId, payload);
                return subtle.sign(
                    { name: 'ECDSA', hash: { name: 'SHA-256' } },
                    privKey,
                    utf8Encode(msg)
                ).then(function (sigBuf) {
                    var envelope = {
                        v: 1,
                        n: cleanName,
                        k: { x: ident.pubJwk.x, y: ident.pubJwk.y },
                        s: toBase64Url(new Uint8Array(sigBuf))
                    };
                    var token = toBase64Url(utf8Encode(JSON.stringify(envelope)));
                    return {
                        fragment: 'v=' + token,
                        token: token,
                        senderName: cleanName,
                        keyId: ident.keyId,
                        safetyCode: ident.safetyCode
                    };
                });
            });
        });
    }

    function appendTrustFragment(magicUrl, fragment) {
        var base = String(magicUrl || '').split('#')[0];
        if (!fragment) return base;
        return base + '#' + String(fragment).replace(/^#/, '');
    }

    function parseTrustFragment(hashStr) {
        var raw = String(hashStr || '').replace(/^#/, '').trim();
        if (!raw) return null;
        var match = raw.match(/(?:^|&)v=([A-Za-z0-9_-]+)/);
        if (!match) return null;
        try {
            var jsonStr = utf8Decode(fromBase64Url(match[1]));
            var env = JSON.parse(jsonStr);
            if (!env || env.v !== 1 || !env.k || !env.k.x || !env.k.y || !env.s) {
                return { malformed: true };
            }
            return {
                v: 1,
                senderName: String(env.n || 'Family').trim().slice(0, 40) || 'Family',
                pubJwk: compactPublicJwk({ kty: 'EC', crv: 'P-256', x: env.k.x, y: env.k.y }),
                sig: String(env.s)
            };
        } catch (e) {
            return { malformed: true };
        }
    }

    function listTrustedSenders(storage) {
        var list = readJson(storage, TRUSTED_SENDERS_KEY, []);
        return Array.isArray(list) ? list : [];
    }

    function listBlockedSenders(storage) {
        var list = readJson(storage, BLOCKED_SENDERS_KEY, []);
        return Array.isArray(list) ? list : [];
    }

    function trustSender(entry, storage) {
        if (!entry || !entry.keyId || !entry.pubJwk) {
            throw new Error('Cannot trust sender without keyId and pubJwk.');
        }
        var trusted = listTrustedSenders(storage).filter(function (x) { return x.keyId !== entry.keyId; });
        var blocked = listBlockedSenders(storage).filter(function (x) { return x.keyId !== entry.keyId; });
        var record = {
            keyId: String(entry.keyId),
            label: String(entry.label || entry.senderName || 'Trusted Contact').trim().slice(0, 40),
            safetyCode: String(entry.safetyCode || ''),
            pubJwk: compactPublicJwk(entry.pubJwk),
            trustedAt: new Date().toISOString()
        };
        trusted.unshift(record);
        writeJson(storage, TRUSTED_SENDERS_KEY, trusted);
        writeJson(storage, BLOCKED_SENDERS_KEY, blocked);
        return record;
    }

    function removeTrustedSender(keyId, storage) {
        var trusted = listTrustedSenders(storage).filter(function (x) { return x.keyId !== keyId; });
        writeJson(storage, TRUSTED_SENDERS_KEY, trusted);
        return trusted;
    }

    function blockSender(entry, storage) {
        if (!entry || !entry.keyId) throw new Error('Cannot block sender without keyId.');
        var trusted = listTrustedSenders(storage).filter(function (x) { return x.keyId !== entry.keyId; });
        var blocked = listBlockedSenders(storage).filter(function (x) { return x.keyId !== entry.keyId; });
        var record = {
            keyId: String(entry.keyId),
            label: String(entry.label || entry.senderName || 'Blocked Sender').trim().slice(0, 40),
            safetyCode: String(entry.safetyCode || ''),
            blockedAt: new Date().toISOString()
        };
        blocked.unshift(record);
        writeJson(storage, TRUSTED_SENDERS_KEY, trusted);
        writeJson(storage, BLOCKED_SENDERS_KEY, blocked);
        return record;
    }

    function unblockSender(keyId, storage) {
        var blocked = listBlockedSenders(storage).filter(function (x) { return x.keyId !== keyId; });
        writeJson(storage, BLOCKED_SENDERS_KEY, blocked);
        return blocked;
    }

    function verifyMagicLinkFragment(hashStr, linkId, payload, storage) {
        var parsed = parseTrustFragment(hashStr);
        if (!parsed) {
            return Promise.resolve({
                status: 'unsigned',
                verified: false,
                senderName: null,
                keyId: null,
                safetyCode: null,
                pubJwk: null
            });
        }
        if (parsed.malformed) {
            return Promise.resolve({
                status: 'tampered',
                verified: false,
                reason: 'malformed-signature',
                senderName: null,
                keyId: null,
                safetyCode: null,
                pubJwk: null
            });
        }
        var subtle = getSubtle();
        if (!subtle) {
            return Promise.resolve({
                status: 'unsigned',
                verified: false,
                reason: 'webcrypto-unavailable',
                senderName: parsed.senderName,
                keyId: null,
                safetyCode: null,
                pubJwk: null
            });
        }
        return Promise.all([
            deriveKeyFingerprint(parsed.pubJwk),
            subtle.importKey(
                'jwk',
                parsed.pubJwk,
                { name: 'ECDSA', namedCurve: 'P-256' },
                false,
                ['verify']
            )
        ]).then(function (res) {
            var fp = res[0];
            var pubKey = res[1];
            var msg = canonicalSigningMessage(linkId, payload);
            var sigBytes = fromBase64Url(parsed.sig);
            return subtle.verify(
                { name: 'ECDSA', hash: { name: 'SHA-256' } },
                pubKey,
                sigBytes,
                utf8Encode(msg)
            ).then(function (ok) {
                if (!ok) {
                    return {
                        status: 'tampered',
                        verified: false,
                        reason: 'signature-mismatch',
                        senderName: parsed.senderName,
                        keyId: fp.keyId,
                        safetyCode: fp.safetyCode,
                        pubJwk: parsed.pubJwk
                    };
                }
                var blocked = listBlockedSenders(storage).find(function (b) { return b.keyId === fp.keyId; });
                if (blocked) {
                    return {
                        status: 'blocked',
                        verified: true,
                        senderName: blocked.label || parsed.senderName,
                        keyId: fp.keyId,
                        safetyCode: fp.safetyCode,
                        pubJwk: parsed.pubJwk
                    };
                }
                var trustedList = listTrustedSenders(storage);
                var match = trustedList.find(function (t) { return t.keyId === fp.keyId; });
                if (match) {
                    return {
                        status: 'trusted',
                        verified: true,
                        senderName: match.label || parsed.senderName,
                        claimedName: parsed.senderName,
                        keyId: fp.keyId,
                        safetyCode: fp.safetyCode,
                        pubJwk: parsed.pubJwk
                    };
                }
                // Check if this unknown key is claiming the same name as an existing trusted contact!
                var lowerClaim = parsed.senderName.toLowerCase();
                var nameClash = trustedList.find(function (t) {
                    return String(t.label || '').trim().toLowerCase() === lowerClaim;
                });
                if (nameClash) {
                    return {
                        status: 'imposter',
                        verified: true,
                        senderName: parsed.senderName,
                        clashingContact: nameClash.label,
                        expectedSafetyCode: nameClash.safetyCode,
                        keyId: fp.keyId,
                        safetyCode: fp.safetyCode,
                        pubJwk: parsed.pubJwk
                    };
                }
                return {
                    status: 'new_contact',
                    verified: true,
                    senderName: parsed.senderName,
                    keyId: fp.keyId,
                    safetyCode: fp.safetyCode,
                    pubJwk: parsed.pubJwk
                };
            });
        }).catch(function () {
            return {
                status: 'tampered',
                verified: false,
                reason: 'verify-error',
                senderName: parsed.senderName,
                keyId: null,
                safetyCode: null,
                pubJwk: null
            };
        });
    }

    // Strict Roku launch payload validator (closes ECP path traversal & SSRF)
    function validateLaunchParams(ip, appId, contentId, mediaType) {
        var ipStr = String(ip || '').trim();
        var m = ipStr.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
        if (!m) return { ok: false, error: 'TV address must be a private home-network IPv4 address.' };
        var a = +m[1], b = +m[2], c = +m[3], d = +m[4];
        if ([a, b, c, d].some(function (n) { return n < 0 || n > 255; })) {
            return { ok: false, error: 'TV address contains invalid IPv4 octets.' };
        }
        var isPrivate = a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31);
        if (!isPrivate) {
            return { ok: false, error: 'Refused to contact non-home-network IP address.' };
        }
        var appStr = String(appId || '').trim();
        if (!/^[0-9]{1,16}$/.test(appStr)) {
            return { ok: false, error: 'Invalid Roku channel ID (digits only).' };
        }
        var cidStr = String(contentId || '').trim();
        if (!cidStr || cidStr.length > 256 || /[\s#?]/.test(cidStr)) {
            return { ok: false, error: 'Invalid content ID.' };
        }
        var allowedTypes = ['movie', 'series', 'episode', 'live', 'shortFormVideo', 'music'];
        var mtStr = String(mediaType || '').trim();
        if (allowedTypes.indexOf(mtStr) === -1) {
            return { ok: false, error: 'Invalid mediaType.' };
        }
        return { ok: true, ip: ipStr, appId: appStr, contentId: cidStr, mediaType: mtStr };
    }

    // Method C: Build an iOS Shortcuts URL that runs a native LAN HTTP POST outside Safari
    // (bypasses Safari HTTPS->HTTP mixed content, PNA, and browser Origin header blocks).
    function buildIosShortcutUrl(ip, appId, contentId, mediaType, shortcutName) {
        var v = validateLaunchParams(ip, appId, contentId, mediaType);
        if (!v.ok) throw new Error(v.error);
        var ecpUrl = 'http://' + v.ip + ':8060/launch/' + encodeURIComponent(v.appId) +
            '?contentId=' + encodeURIComponent(v.contentId) +
            '&mediaType=' + encodeURIComponent(v.mediaType);
        var name = String(shortcutName || 'Couchbeam Play').trim();
        return 'shortcuts://run-shortcut?name=' + encodeURIComponent(name) +
            '&input=text&text=' + encodeURIComponent(ecpUrl);
    }

    function safeDisplayHost(originalUrl) {
        try {
            var u = new URL(String(originalUrl || ''));
            if (u.protocol !== 'https:' && u.protocol !== 'http:') return '';
            return u.hostname;
        } catch (e) {
            return '';
        }
    }

    var api = {
        SENDER_IDENTITY_KEY: SENDER_IDENTITY_KEY,
        TRUSTED_SENDERS_KEY: TRUSTED_SENDERS_KEY,
        BLOCKED_SENDERS_KEY: BLOCKED_SENDERS_KEY,
        canonicalSigningMessage: canonicalSigningMessage,
        deriveKeyFingerprint: deriveKeyFingerprint,
        getOrCreateSenderIdentity: getOrCreateSenderIdentity,
        signMagicLink: signMagicLink,
        appendTrustFragment: appendTrustFragment,
        parseTrustFragment: parseTrustFragment,
        verifyMagicLinkFragment: verifyMagicLinkFragment,
        listTrustedSenders: listTrustedSenders,
        listBlockedSenders: listBlockedSenders,
        trustSender: trustSender,
        removeTrustedSender: removeTrustedSender,
        blockSender: blockSender,
        unblockSender: unblockSender,
        validateLaunchParams: validateLaunchParams,
        buildIosShortcutUrl: buildIosShortcutUrl,
        safeDisplayHost: safeDisplayHost
    };

    if (typeof module !== 'undefined' && module.exports) {
        module.exports = api;
    } else if (typeof window !== 'undefined') {
        window.QuickbeamTrust = api;
    }
})();
