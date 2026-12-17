import Foundation
import WebKit

/// Exposes the small set of native panel actions that iOS can safely match.
final class PanelNativeBridge: NSObject, WKScriptMessageHandlerWithReply {
    static let messageName = "phoneboxNative"

    private let bridgeKey: String
    private let computerIDs: Set<String>
    private let onSelect: @MainActor (String) -> Void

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
        default:
            break
        }
        replyHandler(["ok": false], nil)
    }
}
