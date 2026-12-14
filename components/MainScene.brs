sub init()
    m.top.setFocus(true)
    
    ' Resolve UI references
    m.pairingCodeLabel = m.top.findNode("pairingCodeLabel")
    m.qrCodePoster = m.top.findNode("qrCodePoster")
    m.statusLabel = m.top.findNode("statusLabel")
end sub

sub onPairingCodeChange()
    code = m.top.pairingCode
    if code <> "" and code <> invalid
        ' Format code as "123 456" for better TV viewing legibility
        formattedCode = code.left(3) + " " + code.right(3)
        m.pairingCodeLabel.text = formattedCode
        updateQR()
    end if
end sub

sub onRelayUrlChange()
    updateQR()
end sub

sub updateQR()
    code = m.top.pairingCode
    url = m.top.relayUrl
    if code <> "" and code <> invalid and url <> "" and url <> invalid
        ' Privacy guardrail: never send the TV's live pairing URL or code to a third-party
        ' QR image host. Display the on-screen code directly for local pairing.
        m.qrCodePoster.uri = ""
        m.statusLabel.text = "Ready to connect! Enter code on Couchbeam."
    end if
end sub
