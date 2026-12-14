const fs = require('fs');
const path = require('path');
const Trust = require('../public/js/contact-trust');
const { parseUrl } = require('../deeplink');

function makeMemoryStorage() {
    const map = new Map();
    return {
        getItem: (k) => (map.has(k) ? map.get(k) : null),
        setItem: (k, v) => map.set(k, String(v)),
        removeItem: (k) => map.delete(k)
    };
}

describe('contact-trust cryptographic known-contact engine', () => {
    const sampleLinkId = 'AbCdEfGhIjKlMnOpQrStUv';
    const samplePayload = {
        appId: '837',
        contentId: 'dQw4w9WgXcQ',
        mediaType: 'shortFormVideo',
        serviceName: 'YouTube',
        videoTitle: 'Sunday Choir Concert',
        originalUrl: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ'
    };

    test('signs a magic link into URL fragment and verifies as new_contact then trusted', async () => {
        const senderStore = makeMemoryStorage();
        const momStore = makeMemoryStorage();

        const signed = await Trust.signMagicLink(sampleLinkId, samplePayload, 'Johnny', senderStore);
        expect(signed.fragment).toMatch(/^v=[A-Za-z0-9_-]+$/);
        expect(signed.safetyCode).toMatch(/^\d{4} · [A-Z]+ [A-Z]+$/);

        const fullUrl = Trust.appendTrustFragment('https://quickbeam-prod.web.app/magic/' + sampleLinkId, signed.fragment);
        const hash = '#' + fullUrl.split('#')[1];

        // First open on Mom's phone -> new_contact approval gate
        const firstCheck = await Trust.verifyMagicLinkFragment(hash, sampleLinkId, samplePayload, momStore);
        expect(firstCheck.status).toBe('new_contact');
        expect(firstCheck.verified).toBe(true);
        expect(firstCheck.senderName).toBe('Johnny');
        expect(firstCheck.safetyCode).toBe(signed.safetyCode);

        // Mom clicks "Yes, I know Johnny — Trust"
        Trust.trustSender(firstCheck, momStore);
        expect(Trust.listTrustedSenders(momStore).length).toBe(1);

        // Next link from Johnny -> immediately verified as trusted!
        const secondCheck = await Trust.verifyMagicLinkFragment(hash, sampleLinkId, samplePayload, momStore);
        expect(secondCheck.status).toBe('trusted');
        expect(secondCheck.verified).toBe(true);
        expect(secondCheck.senderName).toBe('Johnny');
    });

    test('detects imposter claiming a trusted contact name with a different key', async () => {
        const johnnyStore = makeMemoryStorage();
        const attackerStore = makeMemoryStorage();
        const momStore = makeMemoryStorage();

        const realSigned = await Trust.signMagicLink(sampleLinkId, samplePayload, 'Johnny', johnnyStore);
        const realCheck = await Trust.verifyMagicLinkFragment('#' + realSigned.fragment, sampleLinkId, samplePayload, momStore);
        Trust.trustSender(realCheck, momStore);

        // Attacker generates their own key and signs a link claiming to be "Johnny"
        const spoofSigned = await Trust.signMagicLink(sampleLinkId, samplePayload, 'Johnny', attackerStore);
        const spoofCheck = await Trust.verifyMagicLinkFragment('#' + spoofSigned.fragment, sampleLinkId, samplePayload, momStore);
        expect(spoofCheck.status).toBe('imposter');
        expect(spoofCheck.clashingContact).toBe('Johnny');
        expect(spoofCheck.expectedSafetyCode).toBe(realSigned.safetyCode);
        expect(spoofCheck.safetyCode).not.toBe(realSigned.safetyCode);
    });

    test('detects tampered payload (title, appId, linkId, or corrupted fragment)', async () => {
        const senderStore = makeMemoryStorage();
        const momStore = makeMemoryStorage();
        const signed = await Trust.signMagicLink(sampleLinkId, samplePayload, 'Johnny', senderStore);

        const alteredTitle = await Trust.verifyMagicLinkFragment(
            '#' + signed.fragment,
            sampleLinkId,
            { ...samplePayload, videoTitle: 'Phishing Bait' },
            momStore
        );
        expect(alteredTitle.status).toBe('tampered');

        const alteredApp = await Trust.verifyMagicLinkFragment(
            '#' + signed.fragment,
            sampleLinkId,
            { ...samplePayload, appId: '12' },
            momStore
        );
        expect(alteredApp.status).toBe('tampered');

        const alteredId = await Trust.verifyMagicLinkFragment(
            '#' + signed.fragment,
            'DifferentLinkId1234567',
            samplePayload,
            momStore
        );
        expect(alteredId.status).toBe('tampered');

        const corrupt = await Trust.verifyMagicLinkFragment('#v=not-valid-json', sampleLinkId, samplePayload, momStore);
        expect(corrupt.status).toBe('tampered');
    });

    test('enforces blocklist and unsigned fallback cleanly', async () => {
        const senderStore = makeMemoryStorage();
        const momStore = makeMemoryStorage();
        const signed = await Trust.signMagicLink(sampleLinkId, samplePayload, 'Spammer', senderStore);
        const first = await Trust.verifyMagicLinkFragment('#' + signed.fragment, sampleLinkId, samplePayload, momStore);
        Trust.blockSender(first, momStore);

        const blocked = await Trust.verifyMagicLinkFragment('#' + signed.fragment, sampleLinkId, samplePayload, momStore);
        expect(blocked.status).toBe('blocked');

        Trust.unblockSender(first.keyId, momStore);
        const afterUnblock = await Trust.verifyMagicLinkFragment('#' + signed.fragment, sampleLinkId, samplePayload, momStore);
        expect(afterUnblock.status).toBe('new_contact');

        const unsigned = await Trust.verifyMagicLinkFragment('', sampleLinkId, samplePayload, momStore);
        expect(unsigned.status).toBe('unsigned');
        expect(unsigned.verified).toBe(false);
    });

    test('validateLaunchParams blocks ECP path traversal, query injection, and non-RFC1918 IPs', () => {
        expect(Trust.validateLaunchParams('192.168.1.50', '837', 'dQw4w9WgXcQ', 'shortFormVideo').ok).toBe(true);
        expect(Trust.validateLaunchParams('10.0.0.15', '22297', 'spotify:track:abc', 'music').ok).toBe(true);

        // ECP path traversal attacks blocked
        expect(Trust.validateLaunchParams('192.168.1.50', '../keypress/Home', 'x', 'movie').ok).toBe(false);
        expect(Trust.validateLaunchParams('192.168.1.50', '../install/12345', 'x', 'movie').ok).toBe(false);
        // Query/fragment injection blocked
        expect(Trust.validateLaunchParams('192.168.1.50', '837', 'abc?evil=1', 'movie').ok).toBe(false);
        expect(Trust.validateLaunchParams('192.168.1.50', '837', 'abc#frag', 'movie').ok).toBe(false);
        // Public IPs, loopback, invalid octets blocked
        expect(Trust.validateLaunchParams('8.8.8.8', '837', 'abc', 'movie').ok).toBe(false);
        expect(Trust.validateLaunchParams('127.0.0.1', '837', 'abc', 'movie').ok).toBe(false);
        expect(Trust.validateLaunchParams('localhost', '837', 'abc', 'movie').ok).toBe(false);
        expect(Trust.validateLaunchParams('192.168.999.1', '837', 'abc', 'movie').ok).toBe(false);
    });

    test('buildIosShortcutUrl builds a clean shortcuts:// URL and rejects unsafe inputs', () => {
        const url = Trust.buildIosShortcutUrl('192.168.1.50', '837', 'dQw4w9WgXcQ', 'shortFormVideo');
        expect(url).toMatch(/^shortcuts:\/\/run-shortcut\?name=Couchbeam%20Play&input=text&text=/);
        expect(decodeURIComponent(url.split('&text=')[1])).toBe(
            'http://192.168.1.50:8060/launch/837?contentId=dQw4w9WgXcQ&mediaType=shortFormVideo'
        );
        expect(() => Trust.buildIosShortcutUrl('8.8.8.8', '837', 'abc', 'movie')).toThrow();
        expect(() => Trust.buildIosShortcutUrl('192.168.1.50', '../keypress/Home', 'abc', 'movie')).toThrow();
    });

    test('Philo parser works in browser-like environment with atob', () => {
        const token = Buffer.from('Episode:987654').toString('base64');
        const parsed = parseUrl(`https://www.philo.com/player/player/vod/show?episode=${encodeURIComponent(token)}`);
        expect(parsed).not.toBeNull();
        expect(parsed.appId).toBe('196460');
        expect(parsed.contentId).toBe('987654');
        expect(parsed.mediaType).toBe('episode');
    });

    test('magic.html and send.html enforce contact-trust and private IP checks', () => {
        const magicHtml = fs.readFileSync(path.join(__dirname, '..', 'public', 'magic.html'), 'utf8');
        const sendHtml = fs.readFileSync(path.join(__dirname, '..', 'public', 'send.html'), 'utf8');
        expect(magicHtml).toContain('/js/contact-trust.js');
        expect(magicHtml).toContain('QuickbeamTrust.validateLaunchParams');
        expect(magicHtml).not.toContain('launch/${linkData.appId}?contentId=${linkData.contentId}');
        expect(magicHtml).toMatch(/call .* in real time/i);
        expect(sendHtml).toContain('/js/roku-probe.js');
        expect(sendHtml).toContain('/js/contact-trust.js');
        expect(sendHtml).not.toContain('icon-512.jpg');
    });
});
