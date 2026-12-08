#if os(macOS)
import AppKit
import ApplicationServices
import Foundation
import LocalAuthentication

@MainActor
public final class MacLockedUse {
  private let directory: URL
  private var form: CredentialPasswordForm?
  private var unlocking = false
  private var generation: UInt64 = 0

  public init(directory: URL) { self.directory = directory }

  public func status() throws -> [String: Bool] {
    let account = try MacSystemAccount.current()
    return ["saved": try vault().contains(binding: binding(account)), "accessibility": AXIsProcessTrusted()]
  }

  public func setup(locale: String, theme: String) async throws -> [String: Bool] {
    guard form == nil, !unlocking else { throw CredentialError.authenticationBusy }
    let account = try MacSystemAccount.current()
    guard try !MacConsoleState.read(account: account).locked else { throw CredentialError.unlockUnavailable }
    let labels = try CredentialLabels(locale: locale)
    defer { form = nil }
    let entered: (Data, Bool) = try await withCheckedThrowingContinuation { continuation in
      let form = CredentialPasswordForm(labels: labels, account: account.name, saveRequired: true) {
        continuation.resume(with: $0.mapError { $0 as Error })
      }
      self.form = form
      form.present(theme: theme)
    }
    try account.verify(entered.0)
    try vault().store(entered.0, binding: binding(account), requireBiometric: false)
    let trusted = AXIsProcessTrusted()
    if !trusted {
      _ = AXIsProcessTrustedWithOptions([kAXTrustedCheckOptionPrompt.takeUnretainedValue(): true] as CFDictionary)
    }
    return ["saved": true, "accessibility": trusted]
  }

  public func forget() throws {
    form?.cancel()
    try vault().forget(binding: binding(try MacSystemAccount.current()))
  }

  public func cancel() {
    generation &+= 1
    form?.cancel()
  }

  public func unlock() async throws -> [String: Bool] {
    guard !unlocking, form == nil else { throw CredentialError.authenticationBusy }
    unlocking = true
    defer { unlocking = false }
    let started = generation
    let current: () async throws -> Void = { [weak self] in
      guard let self, self.generation == started, !Task.isCancelled else { throw CredentialError.cancelled }
    }
    let account = try MacSystemAccount.current()
    guard try MacConsoleState.read(account: account).locked else { return ["unlocked": true] }
    guard AXIsProcessTrusted() else { throw CredentialError.accessibilityRequired }
    let context = LAContext()
    context.interactionNotAllowed = true
    defer { context.invalidate() }
    let store = try vault(), key = binding(account)
    let secret = try store.read(binding: key, reason: "", context: context)
    try await current()
    do { try account.verify(secret) } catch {
      try? store.forget(binding: key)
      throw CredentialError.savedBindingChanged
    }
    try await current()
    try await MacScreenUnlocker.shared.unlock(account: account, password: secret, current: current)
    return ["unlocked": try !MacConsoleState.read(account: account).locked]
  }

  private func vault() throws -> CredentialVault {
    CredentialVault(installation: try InstallationMarker.loadOrCreate(directory: directory))
  }

  private func binding(_ account: MacSystemAccount) -> CredentialBinding {
    CredentialBinding(realm: .global, membership: "local", controller: "locked-use",
      target: account.recordID, targetThumbprint: "", systemRecord: account.recordID,
      protectionVersion: "locked-use-v1")
  }
}
#endif
