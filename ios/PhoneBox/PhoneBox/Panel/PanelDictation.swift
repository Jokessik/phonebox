import AVFoundation
import Speech
import UIKit

/// Turns speech into text for the panel, with the same events as the Android app: "ready", "partial", "final" and
/// "error", each with the id of the session the page started. The microphone is open only during a session, and the
/// recording is neither stored nor, when the iPhone has the language installed, sent anywhere.
/// Everything here runs on the main queue.
final class PanelDictation {
    /// Sends an event (kind, text, session id) to the page.
    var send: ((String, String, Int) -> Void)?

    private static let maxSeconds = 120.0
    private static let silenceSeconds = 4.0

    private var session = 0
    private var engine: AVAudioEngine?
    private var request: SFSpeechAudioBufferRecognitionRequest?
    private var task: SFSpeechRecognitionTask?
    private var recognizer: SFSpeechRecognizer?
    private var committed = ""
    private var current = ""
    private var segmentEnded = false
    private var stopping = false
    private var limit: DispatchWorkItem?
    private var silence: DispatchWorkItem?
    private var observers: [NSObjectProtocol] = []

    init() {
        let center = NotificationCenter.default
        // Not willResignActive: the system's own permission question causes that one.
        observers.append(center.addObserver(
            forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main
        ) { [weak self] _ in self?.cancel(0) })
        observers.append(center.addObserver(
            forName: AVAudioSession.interruptionNotification, object: nil, queue: .main
        ) { [weak self] _ in
            guard let self, self.engine != nil else { return }
            self.stop(self.session)
        })
    }

    deinit {
        observers.forEach { NotificationCenter.default.removeObserver($0) }
    }

    func start(id: Int, language: String, offline: Bool) {
        cancel(0)
        session = id
        SFSpeechRecognizer.requestAuthorization { [weak self] status in
            DispatchQueue.main.async {
                guard let self, self.session == id else { return }
                guard status == .authorized else { self.fail("permission-blocked"); return }
                AVAudioSession.sharedInstance().requestRecordPermission { [weak self] granted in
                    DispatchQueue.main.async {
                        guard let self, self.session == id else { return }
                        guard granted else { self.fail("permission-blocked"); return }
                        self.listen(id: id, language: language, offline: offline)
                    }
                }
            }
        }
    }

    /// Ends the recording; the text so far follows as "final".
    func stop(_ id: Int) {
        guard id != 0, id == session, !stopping else { return }
        guard engine != nil else { fail("cancelled"); return }
        stopping = true
        stopAudio()
        // the recognizer normally answers at once; without an answer the last text counts
        DispatchQueue.main.asyncAfter(deadline: .now() + 2) { [weak self] in
            guard let self, self.session == id else { return }
            self.finish()
        }
    }

    /// Drops the session without a text. 0 means whichever is running.
    func cancel(_ id: Int) {
        guard session != 0, id == 0 || id == session else { return }
        fail("cancelled")
    }

    private func listen(id: Int, language: String, offline: Bool) {
        let locale = language.isEmpty ? Locale(identifier: Locale.preferredLanguages.first ?? "en-US") : Locale(identifier: language)
        guard let recognizer = SFSpeechRecognizer(locale: locale), recognizer.isAvailable else { fail("unavailable"); return }
        if offline, !recognizer.supportsOnDeviceRecognition { fail("offline-unsupported"); return }

        let request = SFSpeechAudioBufferRecognitionRequest()
        request.shouldReportPartialResults = true
        request.requiresOnDeviceRecognition = recognizer.supportsOnDeviceRecognition
        request.taskHint = .dictation
        if #available(iOS 16.0, *) { request.addsPunctuation = true }

        let engine = AVAudioEngine()
        do {
            let audio = AVAudioSession.sharedInstance()
            try audio.setCategory(.record, mode: .measurement, options: .duckOthers)
            try audio.setActive(true, options: .notifyOthersOnDeactivation)
            let input = engine.inputNode
            let format = input.outputFormat(forBus: 0)
            // installing a tap with an empty format would crash the app
            guard format.sampleRate > 0, format.channelCount > 0 else { fail("unavailable"); return }
            input.installTap(onBus: 0, bufferSize: 1024, format: format) { buffer, _ in request.append(buffer) }
            engine.prepare()
            try engine.start()
        } catch {
            engine.inputNode.removeTap(onBus: 0)
            fail("unavailable")
            return
        }

        self.recognizer = recognizer
        self.request = request
        self.engine = engine
        task = recognizer.recognitionTask(with: request) { [weak self] result, error in
            DispatchQueue.main.async {
                guard let self, self.session == id else { return }
                if let result { self.heard(result) }
                if error != nil || result?.isFinal == true { self.finish() }
            }
        }
        let limit = DispatchWorkItem { [weak self] in self?.stop(id) }
        self.limit = limit
        DispatchQueue.main.asyncAfter(deadline: .now() + Self.maxSeconds, execute: limit)
        send?("ready", "", id)
    }

    private func heard(_ result: SFSpeechRecognitionResult) {
        let text = result.bestTranscription.formattedString
        // On some iOS versions the text starts from nothing again after a pause: keep what was said before it.
        if segmentEnded, !current.isEmpty, !text.isEmpty, text.count * 2 < current.count {
            committed = whole
            current = ""
        }
        segmentEnded = result.speechRecognitionMetadata != nil
        guard !text.isEmpty, text != current else { return }
        current = text
        send?("partial", whole, session)
        guard !stopping else { return }
        silence?.cancel()
        let id = session
        let quiet = DispatchWorkItem { [weak self] in self?.stop(id) }
        silence = quiet
        DispatchQueue.main.asyncAfter(deadline: .now() + Self.silenceSeconds, execute: quiet)
    }

    private var whole: String {
        [committed, current].filter { !$0.isEmpty }.joined(separator: " ")
    }

    private func finish() {
        let text = whole
        let id = session
        reset()
        if text.isEmpty { send?("error", "7", id) } else { send?("final", text, id) }
    }

    private func fail(_ reason: String) {
        let id = session
        reset()
        send?("error", reason, id)
    }

    private func stopAudio() {
        limit?.cancel()
        silence?.cancel()
        if let engine {
            engine.stop()
            engine.inputNode.removeTap(onBus: 0)
        }
        request?.endAudio()
    }

    private func reset() {
        session = 0 // first: a late answer of the recognizer is then ignored
        let wasRecording = engine != nil
        stopAudio()
        task?.cancel()
        task = nil
        request = nil
        recognizer = nil
        engine = nil
        limit = nil
        silence = nil
        committed = ""
        current = ""
        segmentEnded = false
        stopping = false
        if wasRecording {
            try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
        }
    }
}
