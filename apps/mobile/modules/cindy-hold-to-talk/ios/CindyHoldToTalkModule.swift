import ExpoModulesCore
import OSLog
import UIKit
import UIKit.UIGestureRecognizerSubclass

public final class CindyHoldToTalkModule: Module {
  public func definition() -> ModuleDefinition {
    Name("CindyHoldToTalk")
    Constant("voiceKeyboardTrace") { VoiceKeyboardEvents.enabled }
    Function("markVoiceKeyboard") { (round: String, stage: String) in
      DispatchQueue.main.async {
        let window = stage == "beforeTap" ? UIApplication.shared.connectedScenes
          .compactMap { $0 as? UIWindowScene }
          .first { $0.activationState == .foregroundActive }?.windows.first { $0.isKeyWindow } : nil
        VoiceKeyboardEvents.post(round, stage, window: window)
      }
    }
    Events("onPcmTranscript", "onPcmError", "onOverlayAction", "onHoldInterruption")
    Constant("holdInterruptionDiagnosticsSupported") {
      if #available(iOS 18.0, *) { return true }
      return false
    }
    OnStartObserving("onHoldInterruption") { [weak self] in
      DispatchQueue.main.async { [weak self] in
        guard #available(iOS 18.0, *) else { return }
        HoldToTalkDriver.shared.onInterruption = { [weak self] fields in
          self?.sendEvent("onHoldInterruption", fields)
        }
      }
    }
    OnStopObserving("onHoldInterruption") {
      DispatchQueue.main.async {
        guard #available(iOS 18.0, *) else { return }
        HoldToTalkDriver.shared.onInterruption = nil
      }
    }
    Constant("supported") { () -> Bool in
      if #available(iOS 26.0, *) { return true }
      return false
    }
    Function("ownsTouch") { () -> Bool in HoldToTalkTouchClaim.shared.active }
    Constant("pcmSpeechSupported") { () -> Bool in
      if #available(iOS 26.0, *) { return true }
      return false
    }
    Constant("externalOverlaySupported") { () -> Bool in
      if #available(iOS 18.0, *) { return true }
      return false
    }
    Constant("tapOverlaySupported") { () -> Bool in
      if #available(iOS 18.0, *) { return true }
      return false
    }
    Constant("tapOverlayMinimizeSupported") { () -> Bool in
      if #available(iOS 18.0, *) { return true }
      return false
    }
    AsyncFunction("availability") { (locale: String) async -> String in
      guard #available(iOS 26.0, *) else { return HoldToTalkAvailability.unsupported.rawValue }
      #if DEBUG
      if HoldToTalkScript.fromEnvironment() != nil { return HoldToTalkAvailability.ready.rawValue }
      #endif
      let resolved = CindyHoldToTalkTarget.resolveLocale(locale)
      let result = await HoldToTalkRecognizer.availability(locale: resolved)
      if result == .ready {
        Task { @MainActor in await HoldToTalkWarmCache.prewarm(locale: resolved) }
      }
      return result.rawValue
    }
    AsyncFunction("prepareAssets") { (locale: String) async -> Bool in
      guard #available(iOS 26.0, *) else { return false }
      return await HoldToTalkPcmSessionManager.shared.prepareAssets(locale: CindyHoldToTalkTarget.resolveLocale(locale))
    }
    AsyncFunction("startPcmTranscription") { [weak self] (sessionId: String, locale: String, sampleRate: Double, allowDownload: Bool) async -> Bool in
      guard #available(iOS 26.0, *) else { return false }
      return await HoldToTalkPcmSessionManager.shared.start(
        sessionId: sessionId,
        locale: CindyHoldToTalkTarget.resolveLocale(locale),
        sampleRate: sampleRate,
        allowDownload: allowDownload,
        onUpdate: { [weak self] id, transcript, isFinal in
          self?.sendEvent("onPcmTranscript", [
            "sessionId": id,
            "settled": transcript.settled,
            "pending": transcript.pending,
            "text": transcript.text,
            "isFinal": isFinal,
          ])
        },
        onError: { [weak self] id, failure in
          self?.sendEvent("onPcmError", [
            "sessionId": id,
            "reason": failure.code,
          ])
        }
      )
    }
    Function("appendPcm16") { (sessionId: String, base64Pcm16: String) in
      guard #available(iOS 26.0, *) else { return }
      DispatchQueue.main.async {
        MainActor.assumeIsolated {
          HoldToTalkPcmSessionManager.shared.append(sessionId: sessionId, base64Pcm16: base64Pcm16)
        }
      }
    }
    AsyncFunction("finishPcmTranscription") { (sessionId: String, timeoutMs: Double) async -> String in
      guard #available(iOS 26.0, *) else { return "" }
      return await HoldToTalkPcmSessionManager.shared.finish(sessionId: sessionId, timeoutMs: timeoutMs)
    }
    Function("cancelPcmTranscription") { (sessionId: String) in
      guard #available(iOS 26.0, *) else { return }
      DispatchQueue.main.async {
        MainActor.assumeIsolated {
          HoldToTalkPcmSessionManager.shared.cancel(sessionId: sessionId)
        }
      }
    }
    AsyncFunction("presentExternalTapOverlay") { [weak self] (sessionId: String, limitSeconds: Double, strings: HoldToTalkStrings, palette: HoldToTalkPalette, elapsedSeconds: Double?) async -> Bool in
      guard #available(iOS 18.0, *) else { return false }
      return await MainActor.run {
        let limit = limitSeconds > 0 ? limitSeconds : HoldToTalkLimit.configured
        let started = HoldToTalkDriver.shared.beginExternalStandalone(
          sessionId: sessionId,
          limit: limit,
          strings: strings,
          palette: palette,
          elapsedSeconds: elapsedSeconds
        ) { [weak self] action in
          self?.sendEvent("onOverlayAction", action.payload(sessionId: sessionId))
        }
        if started {
          UIImpactFeedbackGenerator(style: .medium).impactOccurred()
        }
        return started
      }
    }
    Function("updateExternalOverlay") { (settled: String, pending: String, level: Double, phase: String, sessionId: String?) in
      guard #available(iOS 18.0, *) else { return }
      DispatchQueue.main.async {
        MainActor.assumeIsolated {
          HoldToTalkDriver.shared.updateExternal(
            settled: settled,
            pending: pending,
            level: Float(level),
            phase: phase,
            sessionId: sessionId
          )
        }
      }
    }
    Function("dismissExternalOverlay") { (sessionId: String?) in
      guard #available(iOS 18.0, *) else { return }
      DispatchQueue.main.async {
        MainActor.assumeIsolated {
          HoldToTalkDriver.shared.dismissExternal(sessionId: sessionId)
        }
      }
    }
    View(CindyHoldToTalkTarget.self) {
      Events("onHoldStart", "onOutcome", "onDiagnostic", "onExternalAction")
      Prop("enabled") { (view: CindyHoldToTalkTarget, value: Bool) in view.enabled = value }
      Prop("blockedReason") { (view: CindyHoldToTalkTarget, value: String) in view.blockedReason = value }
      Prop("externalEngine") { (view: CindyHoldToTalkTarget, value: Bool) in view.externalEngine = value }
      Prop("limitSeconds") { (view: CindyHoldToTalkTarget, value: Double) in view.limitSeconds = value }
      Prop("locale") { (view: CindyHoldToTalkTarget, value: String) in view.localeIdentifier = value }
      Prop("strings") { (view: CindyHoldToTalkTarget, value: HoldToTalkStrings) in view.strings = value }
      Prop("palette") { (view: CindyHoldToTalkTarget, value: HoldToTalkPalette) in view.palette = value }
    }
  }
}

final class HoldToTalkTouchClaim: @unchecked Sendable {
  static let shared = HoldToTalkTouchClaim()
  static let grace: TimeInterval = 0.5
  private let lock = NSLock()
  private var holding = false
  private var releasedAt: Date?

  func claim() {
    lock.withLock {
      holding = true
      releasedAt = nil
    }
  }

  func release() {
    lock.withLock {
      guard holding else { return }
      holding = false
      releasedAt = Date()
    }
  }

  var active: Bool {
    lock.withLock {
      if holding { return true }
      guard let releasedAt else { return false }
      return Date().timeIntervalSince(releasedAt) < Self.grace
    }
  }
}

enum HoldToTalkReadiness: Equatable {
  case ready
  case wait(String)
  case busy(String)
  case decline(String)

  static let waitingReasons: Set<String> = ["sending", "voiceStarting"]
  static let decliningReasons: Set<String> = ["notEditable", "draftNotEmpty"]

  static func resolve(textBlocker: String?, blockedReason: String, enabled: Bool,
                      driver: HoldToTalkDriverPhase) -> HoldToTalkReadiness {
    if let textBlocker { return .decline(textBlocker) }
    if decliningReasons.contains(blockedReason) { return .decline(blockedReason) }
    switch driver {
    case .live: return .busy("sessionActive")
    case .finishing: return .wait("previousFinishing")
    case .settling: return .wait("previousSettling")
    case .idle: break
    }
    if waitingReasons.contains(blockedReason) { return .wait(blockedReason) }
    if !blockedReason.isEmpty { return .busy(blockedReason) }
    return enabled ? .ready : .wait("notEnabledYet")
  }

  var engages: Bool {
    if case .decline = self { return false }
    return true
  }
}

final class CindyHoldToTalkTarget: ExpoView {
  static let waitLimit: TimeInterval = 2.5
  static let waitTick: TimeInterval = 0.05
  private static let log = Logger(subsystem: "app.cindy.holdtotalk", category: "Gesture")
  let onHoldStart = EventDispatcher()
  let onOutcome = EventDispatcher()
  let onDiagnostic = EventDispatcher()
  let onExternalAction = EventDispatcher()
  var enabled = false { didSet { if enabled != oldValue { refreshAccessibilityAction() } } }
  var blockedReason = ""
  var externalEngine = false { didSet { if externalEngine != oldValue { refreshAccessibilityAction() } } }
  var limitSeconds: Double = HoldToTalkLimit.seconds
  var localeIdentifier = ""
  var strings = HoldToTalkStrings() { didSet { refreshAccessibilityAction() } }
  var palette = HoldToTalkPalette()
  private weak var host: UIView?
  private lazy var pressDelegate = HoldToTalkPressDelegate(owner: self)
  private var waiting: (timer: Timer, started: Date, reason: String)?
  private lazy var press: HoldToTalkGesture = {
    let gesture = HoldToTalkGesture(target: self, action: #selector(handle(_:)))
    gesture.delegate = pressDelegate
    gesture.onMiss = { [weak self] reason, fields in self?.diagnostic("missed", reason: reason, fields) }
    return gesture
  }()

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    backgroundColor = .clear
    isAccessibilityElement = false
    accessibilityElementsHidden = true
  }

  nonisolated static func resolveLocale(_ identifier: String) -> Locale {
    identifier.isEmpty ? Locale.current : Locale(identifier: identifier)
  }

  override func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? { nil }

  override func point(inside point: CGPoint, with event: UIEvent?) -> Bool { false }

  override func didMoveToSuperview() {
    super.didMoveToSuperview()
    attach()
  }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    attach()
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    refreshAccessibilityAction()
  }

  private func attach() {
    if window == nil, press.view != nil {
      DispatchQueue.main.async { [self] in
        if window == nil { bind(to: nil) }
      }
      return
    }
    bind(to: window)
  }

  private func bind(to window: UIWindow?) {
    let next = window == nil ? nil : superview
    if press.view !== window {
      stopWaiting()
      if #available(iOS 18.0, *) {
        HoldToTalkDriver.shared.interrupt(owner: self, source: window == nil ? .windowDetached : .windowChanged)
      }
      press.view?.removeGestureRecognizer(press)
      window?.addGestureRecognizer(press)
    }
    guard next !== host else { return }
    if let host { Self.setAccessibilityAction(nil, in: host) }
    host = next
    refreshAccessibilityAction()
  }

  private var runtimeSupported: Bool {
    if externalEngine {
      if #available(iOS 18.0, *) { return true }
      return false
    }
    if #available(iOS 26.0, *) { return true }
    return false
  }

  private func refreshAccessibilityAction() {
    guard let host else { return }
    guard runtimeSupported, enabled else {
      Self.setAccessibilityAction(nil, in: host)
      return
    }
    let action = HoldToTalkAccessibilityAction(name: strings.accessibilityAction) { [weak self] _ in
      self?.startTapMode() ?? false
    }
    Self.setAccessibilityAction(action, in: host)
  }

  private static func setAccessibilityAction(_ action: HoldToTalkAccessibilityAction?, in view: UIView) {
    guard view is UITextView || view is UITextField else {
      view.subviews.forEach { setAccessibilityAction(action, in: $0) }
      return
    }
    let existing = view.accessibilityCustomActions ?? []
    let current = existing.first { $0 is HoldToTalkAccessibilityAction }
    if current?.name == action?.name { return }
    let next = existing.filter { !($0 is HoldToTalkAccessibilityAction) } + (action.map { [$0] } ?? [])
    view.accessibilityCustomActions = next.isEmpty ? nil : next
  }

  fileprivate var readiness: HoldToTalkReadiness {
    guard runtimeSupported, #available(iOS 18.0, *) else { return .decline("unsupportedSystem") }
    guard let host, window != nil else { return .decline("detached") }
    return HoldToTalkReadiness.resolve(textBlocker: Self.textInputBlocker(in: host), blockedReason: blockedReason,
                                       enabled: enabled, driver: HoldToTalkDriver.shared.phase)
  }

  fileprivate func owns(_ gesture: UIGestureRecognizer) -> Bool { gesture === press }

  fileprivate var hostView: UIView? { host }

  var touchStartedAt: TimeInterval? { press.touchStartedAt }

  var touchDiagnostics: [String: Any] { press.touchDiagnostics }

  static func textInputBlocker(in view: UIView) -> String? {
    if view.isHidden { return nil }
    if let text = view as? UITextView {
      if text.markedTextRange != nil { return "markedText" }
      if !isBlank(text.text) { return "nativeText" }
    }
    if let field = view as? UITextField {
      if field.markedTextRange != nil { return "markedText" }
      if !isBlank(field.text) { return "nativeText" }
    }
    for subview in view.subviews {
      if let blocker = textInputBlocker(in: subview) { return blocker }
    }
    return nil
  }

  static func isBlank(_ text: String?) -> Bool {
    (text ?? "").allSatisfy(\.isWhitespace)
  }

  static func belongsToTextInput(_ view: UIView, within host: UIView) -> Bool {
    var current: UIView? = view
    while let candidate = current, candidate !== host {
      if candidate is UITextView || candidate is UITextField { return true }
      current = candidate.superview
    }
    return false
  }

  @objc private func handle(_ gesture: HoldToTalkGesture) {
    guard #available(iOS 18.0, *) else { return }
    let point = gesture.location(in: nil)
    if window == nil, gesture.state == .ended {
      HoldToTalkDriver.shared.interrupt(owner: self, source: .releaseWhileDetached)
      return
    }
    switch gesture.state {
    case .began:
      HoldToTalkTouchClaim.shared.claim()
      engage()
    case .changed:
      if waiting == nil { HoldToTalkDriver.shared.move(owner: self, to: point) }
    case .ended:
      HoldToTalkTouchClaim.shared.release()
      if let reason = stopWaiting() {
        refuse("releasedWhileWaiting", waitedFor: reason)
      } else {
        HoldToTalkDriver.shared.release(owner: self, at: point)
      }
    case .cancelled, .failed:
      HoldToTalkTouchClaim.shared.release()
      if let reason = stopWaiting() {
        diagnostic("waitAbandoned", reason: reason)
      } else if gesture.state == .cancelled && gesture.touchCancelled {
        HoldToTalkDriver.shared.touchCancelled(owner: self)
      } else {
        HoldToTalkDriver.shared.interrupt(owner: self, source: gesture.state == .failed ? .gestureFailed : .gestureCancelled)
      }
    default: break
    }
  }

  @available(iOS 18.0, *)
  private func engage() {
    cancelReactTouches()
    switch readiness {
    case .ready: startHolding(waitedFor: nil, since: nil)
    case let .wait(reason): startWaiting(reason)
    case let .busy(reason), let .decline(reason): refuse(reason, waitedFor: nil)
    }
  }

  @available(iOS 18.0, *)
  private func startHolding(waitedFor reason: String?, since started: Date?) {
    UIImpactFeedbackGenerator(style: .medium).impactOccurred()
    if let reason, let started {
      diagnostic("startedAfterWait", reason: reason, ["waitedMs": Self.milliseconds(since: started)])
    }
    guard begin(tapMode: false) else {
      diagnostic("driverRefused", reason: reason ?? "")
      return
    }
    HoldToTalkDriver.shared.move(owner: self, to: press.location(in: nil))
  }

  @available(iOS 18.0, *)
  private func startWaiting(_ reason: String) {
    stopWaiting()
    UISelectionFeedbackGenerator().selectionChanged()
    let timer = Timer(timeInterval: Self.waitTick, repeats: true) { [weak self] _ in
      MainActor.assumeIsolated { self?.pollWaiting() }
    }
    RunLoop.main.add(timer, forMode: .common)
    waiting = (timer, Date(), reason)
    diagnostic("waiting", reason: reason)
  }

  @available(iOS 18.0, *)
  private func pollWaiting() {
    guard let waiting else { return }
    switch readiness {
    case .ready:
      stopWaiting()
      startHolding(waitedFor: waiting.reason, since: waiting.started)
    case let .wait(reason):
      guard Date().timeIntervalSince(waiting.started) >= Self.waitLimit else { return }
      stopWaiting()
      refuse("waitTimedOut", waitedFor: reason)
    case let .busy(reason), let .decline(reason):
      stopWaiting()
      refuse(reason, waitedFor: waiting.reason)
    }
  }

  @discardableResult
  private func stopWaiting() -> String? {
    guard let waiting else { return nil }
    waiting.timer.invalidate()
    self.waiting = nil
    return waiting.reason
  }

  private func refuse(_ reason: String, waitedFor: String?) {
    UINotificationFeedbackGenerator().notificationOccurred(.warning)
    diagnostic("refused", reason: reason, waitedFor.map { ["waitedFor": $0] } ?? [:])
    onOutcome(["kind": "blocked", "reason": reason])
  }

  fileprivate func declined(_ reason: String) {
    diagnostic("declined", reason: reason)
  }

  func diagnostic(_ event: String, reason: String, _ fields: [String: Any] = [:]) {
    let detail = fields.keys.sorted().map { "\($0)=\(fields[$0] ?? "")" }.joined(separator: " ")
    Self.log.notice("\(event, privacy: .public) reason=\(reason, privacy: .public) enabled=\(self.enabled, privacy: .public) blocked=\(self.blockedReason, privacy: .public) \(detail, privacy: .public)")
    var payload = fields
    payload["event"] = event
    payload["reason"] = reason
    payload["enabled"] = enabled
    payload["blockedReason"] = blockedReason
    onDiagnostic(payload)
  }

  static func milliseconds(since date: Date) -> Int {
    Int((Date().timeIntervalSince(date) * 1000).rounded())
  }

  func startTapMode() -> Bool {
    guard runtimeSupported else { return false }
    let state = readiness
    guard state == .ready else {
      diagnostic("tapModeRefused", reason: Self.reason(of: state))
      return false
    }
    return begin(tapMode: true)
  }

  static func reason(of readiness: HoldToTalkReadiness) -> String {
    switch readiness {
    case .ready: return ""
    case let .wait(reason), let .busy(reason), let .decline(reason): return reason
    }
  }

  private func begin(tapMode: Bool) -> Bool {
    guard let window else { return false }
    window.endEditing(true)
    cancelReactTouches()
    if externalEngine {
      guard #available(iOS 18.0, *) else { return false }
      let limit = limitSeconds > 0 ? limitSeconds : HoldToTalkLimit.configured
      let sessionId = UUID().uuidString
      let module = appContext?.moduleRegistry.get(moduleWithName: "CindyHoldToTalk") as? CindyHoldToTalkModule
      let started = HoldToTalkDriver.shared.beginExternal(
        owner: self,
        window: window,
        tapMode: tapMode,
        limit: limit,
        strings: strings,
        palette: palette,
        sessionId: sessionId
      ) { [weak self, weak module] action in
        let payload = action.payload(sessionId: sessionId)
        module?.sendEvent("onOverlayAction", payload)
        self?.onExternalAction(payload)
      }
      if started {
        let payload: [String: Any] = [
          "tapMode": tapMode, "sessionId": sessionId,
          "interruptionDiagnosticsActive": HoldToTalkDriver.shared.onInterruption != nil
        ]
        onHoldStart(payload.merging(touchDiagnostics) { kept, _ in kept })
      }
      return started
    }
    guard #available(iOS 26.0, *) else { return false }
    onHoldStart(["tapMode": tapMode])
    return HoldToTalkDriver.shared.begin(owner: self, window: window, tapMode: tapMode,
                                         locale: Self.resolveLocale(localeIdentifier),
                                         strings: strings, palette: palette) { [weak self] outcome, timings in
      self?.onOutcome(outcome.payload)
      if !timings.isEmpty {
        self?.diagnostic("sessionTimings", reason: tapMode ? "tap" : "hold", timings)
      }
    }
  }

  private func cancelReactTouches() {
    var current: UIView? = host
    while let view = current {
      for recognizer in view.gestureRecognizers ?? [] where recognizer !== press
        && NSStringFromClass(type(of: recognizer)).hasSuffix("TouchHandler") && recognizer.isEnabled {
        recognizer.isEnabled = false
        recognizer.isEnabled = true
      }
      current = view.superview
    }
  }
}

private final class HoldToTalkAccessibilityAction: UIAccessibilityCustomAction {}

private final class HoldToTalkPressDelegate: NSObject, UIGestureRecognizerDelegate {
  private weak var owner: CindyHoldToTalkTarget?

  init(owner: CindyHoldToTalkTarget) { self.owner = owner }

  func gestureRecognizer(_ gesture: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
    guard let owner, owner.owns(gesture), let host = owner.hostView,
          let view = touch.view, owner.window === gesture.view else { return false }
    return view.isDescendant(of: host)
  }

  func gestureRecognizerShouldBegin(_ gesture: UIGestureRecognizer) -> Bool {
    guard let owner, owner.owns(gesture) else { return false }
    let readiness = owner.readiness
    guard readiness.engages else {
      owner.declined(CindyHoldToTalkTarget.reason(of: readiness))
      return false
    }
    return true
  }

  func gestureRecognizer(_ gesture: UIGestureRecognizer, shouldBeRequiredToFailBy other: UIGestureRecognizer) -> Bool {
    guard let owner, owner.owns(gesture), other !== gesture, let host = owner.hostView, let view = other.view else { return false }
    let insideTextInput = view.isDescendant(of: host) && CindyHoldToTalkTarget.belongsToTextInput(view, within: host)
    let panningAncestor = other is UIPanGestureRecognizer && host.isDescendant(of: view)
    guard insideTextInput || panningAncestor else { return false }
    return owner.readiness.engages
  }
}

final class HoldToTalkGesture: UIGestureRecognizer {
  static let pressDuration: TimeInterval = 0.3
  static let deliberateRelease: TimeInterval = 0.15
  var minimumDuration: TimeInterval = HoldToTalkGesture.pressDuration
  var allowableMovement: CGFloat = 24
  var onMiss: ((String, [String: Any]) -> Void)?
  private(set) var touchStartedAt: TimeInterval?
  private(set) var touchCancelled = false
  private weak var finger: UITouch?
  private var origin: CGPoint = .zero
  private var touchedAt = Date()
  private var settled = false
  private var latest: CGPoint = .zero
  private var travel: CGFloat = 0
  private var contactRadius: CGFloat = 0
  private var touchCount = 0
  private var timer: Timer?

  var touchDiagnostics: [String: Any] {
    guard touchStartedAt != nil, let bounds = view?.bounds else { return [:] }
    let values: [String: CGFloat] = [
      "touchX": latest.x, "touchY": latest.y, "touchTravel": travel,
      "touchRadius": contactRadius, "touchCount": CGFloat(touchCount),
      "windowWidth": bounds.width, "windowHeight": bounds.height
    ]
    return values.mapValues { Int(max(0, $0.rounded())) }
  }

  private func track(_ touch: UITouch, with event: UIEvent) {
    latest = touch.location(in: nil)
    travel = max(travel, hypot(latest.x - origin.x, latest.y - origin.y))
    contactRadius = max(contactRadius, touch.majorRadius)
    count(event)
  }

  private func count(_ event: UIEvent) {
    touchCount = max(touchCount, event.allTouches?.count ?? 1)
  }

  override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) {
    super.touchesBegan(touches, with: event)
    guard finger == nil, let first = touches.first else {
      count(event)
      touches.forEach { ignore($0, for: event) }
      return
    }
    touches.filter { $0 !== first }.forEach { ignore($0, for: event) }
    finger = first
    touchStartedAt = first.timestamp
    origin = first.location(in: nil)
    touchedAt = Date()
    settled = false
    track(first, with: event)
    let timer = Timer(timeInterval: minimumDuration, repeats: false) { [weak self] _ in
      MainActor.assumeIsolated {
        guard let self, self.state == .possible, self.finger != nil else { return }
        self.settled = true
        self.state = .began
      }
    }
    RunLoop.main.add(timer, forMode: .common)
    self.timer = timer
  }

  override func touchesMoved(_ touches: Set<UITouch>, with event: UIEvent) {
    super.touchesMoved(touches, with: event)
    guard let finger, touches.contains(finger) else { return }
    track(finger, with: event)
    switch state {
    case .possible:
      let distance = hypot(latest.x - origin.x, latest.y - origin.y)
      if distance > allowableMovement { miss("movedTooFar", ["distance": Int(distance.rounded())]) }
    case .began, .changed:
      state = .changed
    default: break
    }
  }

  override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent) {
    super.touchesEnded(touches, with: event)
    guard let finger, touches.contains(finger) else { return }
    switch state {
    case .possible:
      let held = Date().timeIntervalSince(touchedAt)
      if held >= Self.deliberateRelease {
        miss("releasedEarly", ["heldMs": Int((held * 1000).rounded())])
      } else {
        settled = true
        state = .failed
      }
    case .began, .changed: state = .ended
    default: break
    }
  }

  override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent) {
    super.touchesCancelled(touches, with: event)
    guard let finger, touches.contains(finger) else { return }
    switch state {
    case .possible: miss("touchCancelled", [:])
    case .began, .changed:
      track(finger, with: event)
      touchCancelled = true
      state = .cancelled
    default: break
    }
  }

  override func reset() {
    let held = Date().timeIntervalSince(touchedAt)
    if finger != nil, !settled, held >= Self.deliberateRelease {
      onMiss?("preempted", ["heldMs": Int((held * 1000).rounded())])
    }
    super.reset()
    timer?.invalidate()
    timer = nil
    finger = nil
    touchStartedAt = nil
    touchCancelled = false
    travel = 0
    contactRadius = 0
    touchCount = 0
    settled = false
  }

  private func miss(_ reason: String, _ fields: [String: Any]) {
    settled = true
    state = .failed
    onMiss?(reason, fields)
  }
}
