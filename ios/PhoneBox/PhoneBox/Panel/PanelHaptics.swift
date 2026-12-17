import CoreHaptics
import UIKit

/// Plays the panel's taps and vibration patterns. iOS allows this only while the app is in the foreground.
@MainActor
final class PanelHaptics {
    static let shared = PanelHaptics()

    private static let maxSteps = 32
    private static let maxStepMs = 3000.0
    private static let maxTotalMs = 10000.0

    private let impact = UIImpactFeedbackGenerator(style: .light)
    private var engine: CHHapticEngine?

    private init() {}

    /// The light tick for a press.
    func tap() {
        impact.impactOccurred()
        impact.prepare()
    }

    /// An Android vibration pattern: milliseconds off, on, off, on, separated by commas. `strength` is 1 to 100.
    func buzz(_ pattern: String, strength: Double) {
        guard CHHapticEngine.capabilitiesForHardware().supportsHaptics else { return }
        let intensity = Float(min(max(strength, 1), 100) / 100)
        var events: [CHHapticEvent] = []
        var at = 0.0
        for (index, part) in pattern.split(separator: ",").prefix(Self.maxSteps).enumerated() {
            guard let value = Double(part.trimmingCharacters(in: .whitespaces)), value.isFinite else { return }
            let ms = min(max(value, 0), Self.maxStepMs)
            guard at + ms <= Self.maxTotalMs else { break }
            if index % 2 == 1, ms > 0 {
                events.append(CHHapticEvent(
                    eventType: .hapticContinuous,
                    parameters: [
                        CHHapticEventParameter(parameterID: .hapticIntensity, value: intensity),
                        CHHapticEventParameter(parameterID: .hapticSharpness, value: 0.5),
                    ],
                    relativeTime: at / 1000,
                    duration: ms / 1000
                ))
            }
            at += ms
        }
        guard !events.isEmpty else { return }
        do {
            try play(events)
        } catch {
            // The system can stop or invalidate an engine, for example in the background: try once with a new one.
            engine = nil
            try? play(events)
        }
    }

    private func play(_ events: [CHHapticEvent]) throws {
        let current: CHHapticEngine
        if let engine {
            current = engine
        } else {
            current = try CHHapticEngine()
            current.playsHapticsOnly = true
            current.isAutoShutdownEnabled = true
            engine = current
        }
        try current.start()
        let player = try current.makePlayer(with: CHHapticPattern(events: events, parameters: []))
        try player.start(atTime: CHHapticTimeImmediate)
    }
}
