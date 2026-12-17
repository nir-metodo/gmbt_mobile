import Foundation
import PushKit
import CallKit
import AVFoundation
import ObjectiveC

/// iPhone side of "an incoming call always rings in the app":
///  - PushKit: the gateway sends a VoIP push when a call is about to ring an agent whose app is closed / locked;
///  - CallKit: the push MUST immediately be reported as an incoming call (the system call screen, also on the lock screen);
///  - "Answer" is stored for JavaScript, which registers to the phone system and answers the SIP call that arrives a moment later
///    (CallUiModule.consumePendingAction / the onCallAnswered event).
final class CallUiCore: NSObject, PKPushRegistryDelegate, CXProviderDelegate {
  static let shared = CallUiCore()

  private let tokenKey = "gambot_voip_token"
  private let pendingKey = "gambot_pending_answer"
  private let pendingTtlMs: Double = 60_000
  private let ringTimeoutSec: Double = 40

  private struct Info {
    let callId: String
    let from: String
    let name: String
    var answered: Bool
    /// Put on hold from the system call screen (or mirrored from the app): the system took the audio session away until it is resumed.
    var held: Bool = false
  }

  /// The logo the system call screen shows next to the app name: a 120x120 PNG whose ALPHA is the shape (iOS paints it itself).
  /// Without one iOS draws a black square.
  private static let iconTemplate: Data? = Data(base64Encoded: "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")

  private var started = false
  private var registry: PKPushRegistry?
  private var provider: CXProvider?
  private let callController = CXCallController()
  private var calls: [UUID: Info] = [:]

  /// The JS module (only set while JavaScript is running) - events are lost otherwise, so everything is also stored for pickup.
  weak var module: CallUiModule?

  func start() {
    if started { return }
    started = true

    let config = CXProviderConfiguration()
    config.supportsVideo = false
    config.maximumCallsPerCallGroup = 1
    config.supportedHandleTypes = [.phoneNumber, .generic]
    config.includesCallsInRecents = false
    config.iconTemplateImageData = CallUiCore.iconTemplate
    let p = CXProvider(configuration: config)
    p.setDelegate(self, queue: DispatchQueue.main)
    provider = p

    let r = PKPushRegistry(queue: DispatchQueue.main)
    r.delegate = self
    r.desiredPushTypes = [.voIP]
    registry = r
  }

  // MARK: JS API

  func currentToken() -> String? {
    return UserDefaults.standard.string(forKey: tokenKey)
  }

  func consumePending() -> [String: Any]? {
    let d = UserDefaults.standard
    guard let dict = d.dictionary(forKey: pendingKey) else { return nil }
    d.removeObject(forKey: pendingKey)
    let at = (dict["at"] as? Double) ?? 0
    if Date().timeIntervalSince1970 * 1000 - at > pendingTtlMs { return nil }
    return dict
  }

  func hasPending() -> Bool {
    guard let dict = UserDefaults.standard.dictionary(forKey: pendingKey) else { return false }
    let at = (dict["at"] as? Double) ?? 0
    return Date().timeIntervalSince1970 * 1000 - at <= pendingTtlMs
  }

  /// Ends the system call (the SIP call ended / was answered elsewhere). `callId` nil or empty = every call.
  func endCalls(callId: String?) {
    for (uuid, info) in calls where (callId == nil || callId == "" || info.callId == callId) {
      let action = CXEndCallAction(call: uuid)
      callController.request(CXTransaction(action: action)) { _ in }
    }
  }

  /// The user put the call on hold / resumed it inside the app: mirror it on the system call, so its hold button and its audio session
  /// follow (a resume in the app while the system still thinks the call is held would leave the call without audio).
  func setHeld(callId: String?, held: Bool) {
    for (uuid, info) in calls where info.answered && info.held != held && (callId == nil || callId == "" || info.callId == callId) {
      let action = CXSetHeldCallAction(call: uuid, onHold: held)
      callController.request(CXTransaction(action: action)) { _ in }
    }
  }

  // MARK: PushKit

  func pushRegistry(_ registry: PKPushRegistry, didUpdate pushCredentials: PKPushCredentials, for type: PKPushType) {
    guard type == .voIP else { return }
    let token = pushCredentials.token.map { String(format: "%02x", $0) }.joined()
    UserDefaults.standard.set(token, forKey: tokenKey)
    module?.sendEvent("onVoipToken", ["token": token])
  }

  func pushRegistry(_ registry: PKPushRegistry, didInvalidatePushTokenFor type: PKPushType) {
    UserDefaults.standard.removeObject(forKey: tokenKey)
  }

  func pushRegistry(
    _ registry: PKPushRegistry,
    didReceiveIncomingPushWith payload: PKPushPayload,
    for type: PKPushType,
    completion: @escaping () -> Void
  ) {
    guard type == .voIP else { completion(); return }
    let d = payload.dictionaryPayload
    let kind = (d["type"] as? String) ?? "incomingCall"
    let callId = (d["callId"] as? String) ?? ""
    let from = (d["from"] as? String) ?? ""
    let name = (d["name"] as? String) ?? ""

    if kind == "cancel" {
      handleCancel(callId: callId, completion: completion)
      return
    }
    var stale = false
    if let sent = (d["sentAt"] as? NSNumber)?.doubleValue {
      stale = Date().timeIntervalSince1970 * 1000 - sent > 45_000
    }
    reportIncoming(callId: callId, from: from, name: name, endImmediately: stale, completion: completion)
  }

  /// iOS kills an app that receives a VoIP push and does not report a call - so even a "stale" or "cancel" push is reported, then ended.
  private func reportIncoming(callId: String, from: String, name: String, endImmediately: Bool, completion: @escaping () -> Void) {
    guard let provider = provider else { completion(); return }
    let uuid = UUID()
    let update = CXCallUpdate()
    let shown = from.isEmpty ? "Gambot" : from
    update.remoteHandle = CXHandle(type: from.isEmpty ? .generic : .phoneNumber, value: shown)
    update.localizedCallerName = name.isEmpty ? shown : name
    update.hasVideo = false
    update.supportsHolding = true // the system call screen's "Hold" button: the customer hears the hold music (see onCallHeld)
    update.supportsGrouping = false
    update.supportsUngrouping = false
    update.supportsDTMF = false
    calls[uuid] = Info(callId: callId, from: from, name: name, answered: false)

    provider.reportNewIncomingCall(with: uuid, update: update) { [weak self] error in
      if error != nil {
        self?.calls.removeValue(forKey: uuid)
      } else if endImmediately {
        provider.reportCall(with: uuid, endedAt: nil, reason: .unanswered)
        self?.calls.removeValue(forKey: uuid)
      } else {
        DispatchQueue.main.asyncAfter(deadline: .now() + (self?.ringTimeoutSec ?? 40)) { [weak self] in
          guard let self = self, let info = self.calls[uuid], !info.answered else { return }
          provider.reportCall(with: uuid, endedAt: nil, reason: .unanswered)
          self.calls.removeValue(forKey: uuid)
        }
      }
      completion()
    }
  }

  private func handleCancel(callId: String, completion: @escaping () -> Void) {
    if let entry = calls.first(where: { $0.value.callId == callId }) {
      if !entry.value.answered {
        provider?.reportCall(with: entry.key, endedAt: nil, reason: .answeredElsewhere)
        calls.removeValue(forKey: entry.key)
      }
      completion()
      return
    }
    reportIncoming(callId: "", from: "", name: "", endImmediately: true, completion: completion)
  }

  // MARK: CallKit

  func providerDidReset(_ provider: CXProvider) {
    calls.removeAll()
    setManualAudio(false)
  }

  func provider(_ provider: CXProvider, perform action: CXAnswerCallAction) {
    if var info = calls[action.callUUID] {
      info.answered = true
      calls[action.callUUID] = info
      // CallKit only ACTIVATES the audio session - the app must set its category (Apple: configure it when answering). It keeps whatever
      // the app used last otherwise, e.g. the ring sound's "playback" category, which has a speaker but no microphone.
      configureCallAudioSession()
      // WebRTC must not touch the audio session by itself: CallKit hands it over in didActivate.
      setManualAudio(true)
      let pending: [String: Any] = [
        "action": "answer", "callId": info.callId, "from": info.from, "name": info.name,
        "at": Date().timeIntervalSince1970 * 1000,
      ]
      UserDefaults.standard.set(pending, forKey: pendingKey)
      module?.sendEvent("onCallAnswered", ["callId": info.callId, "from": info.from, "name": info.name])
    }
    action.fulfill()
  }

  func provider(_ provider: CXProvider, perform action: CXEndCallAction) {
    if let info = calls.removeValue(forKey: action.callUUID) {
      module?.sendEvent("onCallEnded", ["callId": info.callId, "answered": info.answered])
      // A held call's audio session was already deactivated, so didDeactivate will not come again to switch the manual audio off.
      if info.held { setManualAudio(false) }
    }
    action.fulfill()
  }

  func provider(_ provider: CXProvider, perform action: CXSetHeldCallAction) {
    // JavaScript does the real work (the gateway moves the customer to the hold music / back) - without it the hold would only be a lie.
    guard var info = calls[action.callUUID], let mod = module else { action.fail(); return }
    info.held = action.isOnHold
    calls[action.callUUID] = info
    mod.sendEvent("onCallHeld", ["held": action.isOnHold])
    action.fulfill()
  }

  func provider(_ provider: CXProvider, perform action: CXSetMutedCallAction) {
    module?.sendEvent("onCallMuted", ["muted": action.isMuted])
    action.fulfill()
  }

  func provider(_ provider: CXProvider, didActivate audioSession: AVAudioSession) {
    guard let rtc = rtcAudioSession() else { return }
    let activate = NSSelectorFromString("audioSessionDidActivate:")
    if rtc.responds(to: activate) { _ = rtc.perform(activate, with: audioSession) }
    if rtc.responds(to: NSSelectorFromString("setIsAudioEnabled:")) { rtc.setValue(true, forKey: "isAudioEnabled") }
  }

  func provider(_ provider: CXProvider, didDeactivate audioSession: AVAudioSession) {
    if let rtc = rtcAudioSession() {
      if rtc.responds(to: NSSelectorFromString("setIsAudioEnabled:")) { rtc.setValue(false, forKey: "isAudioEnabled") }
      let deactivate = NSSelectorFromString("audioSessionDidDeactivate:")
      if rtc.responds(to: deactivate) { _ = rtc.perform(deactivate, with: audioSession) }
    }
    // A call on hold gets its audio session back when it is resumed (didActivate): WebRTC must keep waiting for CallKit until then.
    if calls.values.contains(where: { $0.held }) { return }
    setManualAudio(false)
  }

  // MARK: WebRTC audio session (react-native-webrtc's RTCAudioSession, reached through the ObjC runtime so this pod needs no WebRTC import)

  private func rtcAudioSession() -> NSObject? {
    guard let cls = NSClassFromString("RTCAudioSession") else { return nil }
    let sel = NSSelectorFromString("sharedInstance")
    guard let method = class_getClassMethod(cls, sel) else { return nil }
    typealias SharedInstanceFn = @convention(c) (AnyObject, Selector) -> Unmanaged<AnyObject>?
    let fn = unsafeBitCast(method_getImplementation(method), to: SharedInstanceFn.self)
    return fn(cls as AnyObject, sel)?.takeUnretainedValue() as? NSObject
  }

  private func configureCallAudioSession() {
    do {
      try AVAudioSession.sharedInstance().setCategory(.playAndRecord, mode: .voiceChat, options: [.allowBluetooth])
    } catch {
      // the system still activates the session; WebRTC sets its own configuration when it starts
    }
  }

  private func setManualAudio(_ on: Bool) {
    guard let rtc = rtcAudioSession() else { return }
    if rtc.responds(to: NSSelectorFromString("setUseManualAudio:")) { rtc.setValue(on, forKey: "useManualAudio") }
    if rtc.responds(to: NSSelectorFromString("setIsAudioEnabled:")) { rtc.setValue(!on, forKey: "isAudioEnabled") }
  }
}
