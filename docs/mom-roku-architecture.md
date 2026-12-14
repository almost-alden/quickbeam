# Couchbeam for Mom's Roku: Architecture Options, Security & Abuse Analysis

This document compares **three concrete, mom-friendly delivery methods** for launching videos on a family member's Roku TV via SMS, paired with the **Cryptographic Known-Contact Trust Layer** (`relay/public/js/contact-trust.js`) that works across all three.

---

## 1. Solved Across All Methods: Known-Contact Trust & Anti-Abuse (`contact-trust.js`)

Before any video ever touches Mom's TV, Couchbeam verifies **who** sent the link—without accounts, logins, or storing any personal info in Firestore:

1. **Sender Keypair (Zero Accounts, Zero Cloud PII):** The first time you open `/send`, your browser creates an **ECDSA P-256** keypair in `localStorage` and displays your human-friendly **Family Safety Code** (e.g., `4821 · BLUE PINE`).
2. **URL-Fragment Signing (`#v=...`):** Every magic link is cryptographically signed over `linkId | appId | contentId | mediaType | serviceName | videoTitle | originalUrl` and attached inside the `#v=...` URL fragment. Browsers never send `#fragment` to servers or Firestore, so zero sender identity or PII ever touches the cloud.
3. **Recipient Approval Gate on `/magic`:**
   - **First time from you:** Mom sees **"📞 Please Call Johnny Before Approving"** instructing her to **call you on the phone in real time** to verify you sent the text, hear what video is being shared, and confirm your **Family Safety Code** (`4821 · BLUE PINE`) + destination domain (`youtube.com`), with **✓ I Called & Verified Johnny — Trust** or **Block Sender**. Playback stays locked until she approves.
   - **Every future text from you:** Mom sees a green **✓ Verified from Johnny** shield and unlocks 1-tap play.
   - **Imposter / Spoof Protection:** If a stranger sends a link claiming to be `"Johnny"` with a different key, Mom gets a loud red **"Security Warning — Not your saved Johnny!"** screen with a 1-tap **Block** button.
   - **Tamper Protection:** If anyone modifies the title, channel ID, or video ID after signing, verification fails and TV playback is locked.
4. **Roku ECP Command-Injection & SSRF Hardening:**
   - `firestore.rules` enforces digit-only `appId` (`^[0-9]{1,16}$`), whitespace/query-free `contentId`, valid `0..255` RFC 1918 LAN IPs, and server-side expiry on `allow get`.
   - `magic.html` and `send.html` reject public IPs, loopback (`127.0.0.1`), and non-digit channel IDs—completely blocking `/launch/../keypress/Home` or `/launch/../install/...` injection.

---

## 2. Three Delivery Methods for Mom's Roku (Pick One or Combine!)

Because modern browsers (iOS Safari, Android Chrome) enforce **HTTPS → HTTP Mixed Content** and **Private Network Access (PNA)** rules, and modern **Roku OS 11.5–14.x** firmware increasingly rejects browser-originated ECP `POST` requests carrying an `Origin` header (or defaults *Control by mobile apps* to **Limited**), no single browser hack is guaranteed on every phone + Roku combination. Below are three distinct paths so you can test and choose the right balance of zero-install vs. rock-solid reliability.

| Dimension | Method A: Zero-Install SMS + Hardened Browser ECP *(Shipped Today)* | Method B: Couchbeam Roku Channel Cloud-Inbox *(Recommended for True Zero-Tech Mom UX)* | Method C: Zero-Install SMS + 1-Tap iOS Roku Shortcut *(Immediate iPhone Bridge)* |
| :--- | :--- | :--- | :--- |
| **Mom's 1st-Time Setup** | Needs Roku's LAN IP once (Settings → Network → About) + Roku *Control by mobile apps* permissive | Install **Couchbeam** from Roku Channel Store once (like YouTube); scan on-screen pairing code with phone. **Zero IPs, zero settings!** | Same as Method A, plus 1 tap to add Johnny's shared iCloud Shortcut (`Couchbeam Play`) |
| **Mom's Ongoing Flow** | Tap SMS → ✓ Verified from Johnny → Tap **Play on TV** (with instant **Watch on Phone** rescue) | Tap SMS → ✓ Verified from Johnny → Tap **Approve & Play on TV** → TV starts automatically! | Tap SMS → ✓ Verified from Johnny → Tap **Try iOS Roku Shortcut** → TV starts cleanly! |
| **HTTPS Mixed Content / PNA** | ⚠️ Browser-dependent (hidden `<form>` → `<iframe>`; experimental until tested on target hardware) | ✅ **100% HTTPS everywhere** — Roku polls outbound over HTTPS | ✅ **Bypassed completely** — Apple Shortcuts runs native HTTP POST outside Safari |
| **Roku OS 14+ `Origin` Check** | ⚠️ Roku may reject browser `POST` with `Origin:` header unless set to Permissive | ✅ **Not affected** — Roku launches channel natively from BrightScript | ✅ **Bypassed** — Shortcuts sends no browser `Origin` header |
| **DHCP IP Changes & Cellular 5G** | ❌ Fails if router changes Roku IP or phone is on 5G | ✅ **Immune** — works after router reboots and even when Mom's phone is on 5G! | ❌ Still needs same Wi-Fi & known Roku IP |
| **Abuse / Blast Radius** | Requires LAN presence + Mom's approval; hard-locked to RFC 1918 + digit `appId` | Mom's phone approves signed sender first; Roku can show 5s on-TV banner (*"Playing from Johnny — Back to cancel"*) | Requires Mom's tap + explicit Shortcut confirmation; hard-locked to RFC 1918 + digit `appId` |

---

## 3. Recommended Rollout Strategy (Fastest Path to "Wow" on Mom's TV)

1. **Step 1 — 5-Minute Hardware Reality Check (Today, on your own Roku + Mom's phone model):**
   - Deploy this branch to Firebase Spark (`quickbeam-prod`) or run `relay/server.js` locally.
   - Send yourself a signed magic link from `/send` → open on iPhone Safari and Android Chrome → test **Method A** (*Tap to Play on TV*).
   - If Method A launches cleanly on your Roku OS version, great—Method A works immediately with zero installs!
2. **Step 2 — If Safari/Chrome/Roku OS 14 Blocks Method A:**
   - **Immediate Bridge (Method C — 2 minutes to set up):** Create a 3-action Apple Shortcut named **`Couchbeam Play`**:
     1. *Receive Text input*
     2. *Validate URL starts with `http://192.168.` or `http://10.` and contains `:8060/launch/`*
     3. *Get Contents of URL* (`Method: POST`)
     Share it with Mom via a single iCloud Shortcut link; `magic.html`'s **📱 Try iOS Roku Shortcut** button invokes it directly after cryptographic sender verification.
   - **Gold-Standard Permanent Fix (Method B — Couchbeam Roku Channel Cloud-Inbox):**
     - Publish the BrightScript channel (`source/main.brs` — already patched to fix the `roUrlTransfer` lifecycle bug and remove the third-party `api.qrserver.com` leak) as a Roku channel (Unlisted/Beta or Public Store).
     - Add an outbound HTTPS `tv_inbox/{tvId}` polling loop in BrightScript so Mom never touches an IP address, never checks Wi-Fi vs 5G, and gets an on-TV **"Johnny sent <Video> — Press Back to cancel"** toast.

---

## 4. Threat Model & Remaining Pre-Public Hardening

| Abuse Scenario | Mitigation in This Branch | Needed Before Public (Non-Family) Launch |
| :--- | :--- | :--- |
| **Stranger spoofs "Johnny"** | ECDSA P-256 signature verification + `imposter` red alert + 1-tap blocklist | Optional short expiry / single-use nonce |
| **Attacker tampers with video title / destination** | Signature covers `linkId`, `appId`, `contentId`, `serviceName`, `videoTitle`, `originalUrl` | Server-side verified title metadata |
| **Roku ECP command injection (`../keypress/Home`)** | Digit-only `appId` regex in `firestore.rules` + `validateLaunchParams` in client | Maintain allowlist of approved Roku channel IDs |
| **SSRF / targeting public IPs or `localhost`** | Strict `0..255` RFC 1918 checks in `firestore.rules`, `roku-probe.js`, `magic.html`, `send.html` | Keep enforced |
| **Firestore quota / storage spam** | Capability-URL IDs + `allow list: if false` + server-side `expiresAt > request.time` on `get` | Firebase App Check + per-IP rate limiting + scheduled cleanup |

---

*Assisted by Google Antigravity (Gemini 4 Neon (High)) · 2026-12-14 · Ref: UNK-197513ba*
