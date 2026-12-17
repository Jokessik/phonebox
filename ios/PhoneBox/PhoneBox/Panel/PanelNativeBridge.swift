import Foundation
import WebKit

/// Exposes the small set of native panel actions that iOS can safely match.
final class PanelNativeBridge: NSObject, WKScriptMessageHandlerWithReply {
    static let messageName = "phoneboxNative"

    private let bridgeKey: String
    private let computerIDs: Set<String>
    private let onSelect: @MainActor (String) -> Void
    let dictation = PanelDictation()

    init(
        bridgeKey: String,
        computers: [PairedComputer],
        onSelect: @escaping @MainActor (String) -> Void
    ) {
        self.bridgeKey = bridgeKey
        self.computerIDs = Set(computers.map(\.id))
        self.onSelect = onSelect
        super.init()
    }

    func userContentController(
        _ userContentController: WKUserContentController,
        didReceive message: WKScriptMessage,
        replyHandler: @escaping (Any?, String?) -> Void
    ) {
        guard message.frameInfo.isMainFrame,
              let body = message.body as? [String: Any],
              body["key"] as? String == bridgeKey else {
            replyHandler(["ok": false], nil)
            return
        }

        switch body["method"] as? String {
        case "selectPc":
            guard let id = body["id"] as? String, computerIDs.contains(id) else { break }
            DispatchQueue.main.async { [onSelect] in
                onSelect(id)
                replyHandler(["ok": true], nil)
            }
            return
        case "haptic":
            DispatchQueue.main.async {
                PanelHaptics.shared.tap()
                replyHandler(["ok": true], nil)
            }
            return
        case "buzz":
            guard let pattern = body["pattern"] as? String, pattern.count <= 200 else { break }
            let strength = (body["strength"] as? NSNumber)?.doubleValue ?? 100
            DispatchQueue.main.async {
                PanelHaptics.shared.buzz(pattern, strength: strength)
                replyHandler(["ok": true], nil)
            }
            return
        case "listen":
            guard let id = (body["id"] as? NSNumber)?.intValue, id > 0 else { break }
            // a BCP 47 tag, as in the Android app
            let language = String((body["language"] as? String ?? "").prefix(20).filter { $0.isLetter || $0.isNumber || $0 == "-" })
            let offline = body["offline"] as? Bool ?? false
            DispatchQueue.main.async { [dictation] in
                dictation.start(id: id, language: language, offline: offline)
                replyHandler(["ok": true], nil)
            }
            return
        case "stopListening", "cancelListening":
            guard let id = (body["id"] as? NSNumber)?.intValue, id > 0 else { break }
            let keepsText = body["method"] as? String == "stopListening"
            DispatchQueue.main.async { [dictation] in
                if keepsText { dictation.stop(id) } else { dictation.cancel(id) }
                replyHandler(["ok": true], nil)
            }
            return
        default:
            break
        }
        replyHandler(["ok": false], nil)
    }
}
