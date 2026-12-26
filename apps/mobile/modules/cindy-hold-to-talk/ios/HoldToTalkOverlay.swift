import CoreImage
import SwiftUI
import UIKit

struct HoldToTalkSnapshot: @unchecked Sendable {
  let image: CGImage
}

@available(iOS 18.0, *)
@MainActor
final class HoldToTalkPresenter {
  static let shared = HoldToTalkPresenter()
  private var window: UIWindow?
  nonisolated private static let blurSigma: CGFloat = 18
  nonisolated private static let context = CIContext(options: [.cacheIntermediates: false])

  var showing: Bool { window != nil }

  @discardableResult
  func show(_ controller: HoldToTalkController, over source: UIWindow?) -> Bool {
    dismiss(animated: false)
    let scene = source?.windowScene
      ?? UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first { $0.activationState == .foregroundActive }
    guard let scene else { return false }
    let reference = source ?? scene.windows.first { $0.isKeyWindow } ?? scene.windows.first
    let window = UIWindow(windowScene: scene)
    window.windowLevel = .normal + 5
    window.backgroundColor = .clear
    window.overrideUserInterfaceStyle = controller.palette.dark ? .dark : .light

    let root = UIViewController()
    root.view.backgroundColor = .clear
    if let reference, !UIAccessibility.isReduceTransparencyEnabled, let shot = Self.snapshot(of: reference) {
      let image = UIImageView()
      image.contentMode = .scaleToFill
      image.frame = root.view.bounds
      image.autoresizingMask = [.flexibleWidth, .flexibleHeight]
      root.view.addSubview(image)
      Task.detached(priority: .userInitiated) {
        let backdrop = Self.blurred(shot)
        await MainActor.run {
          guard let backdrop else { return }
          UIView.transition(with: image, duration: 0.12, options: .transitionCrossDissolve) { image.image = backdrop }
        }
      }
    }
    let host = UIHostingController(rootView: HoldToTalkOverlay(controller: controller))
    host.view.backgroundColor = .clear
    root.addChild(host)
    host.view.frame = root.view.bounds
    host.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
    root.view.addSubview(host.view)
    host.didMove(toParent: root)

    window.rootViewController = root
    window.accessibilityViewIsModal = true
    window.alpha = 0
    window.isHidden = false
    UIView.animate(withDuration: 0.22) { window.alpha = 1 }
    self.window = window
    if controller.tapMode { announceTapControls() }
    return true
  }

  func announceTapControls() {
    UIAccessibility.post(notification: .screenChanged, argument: window?.rootViewController?.children.first?.view)
  }

  static func snapshot(of window: UIWindow) -> HoldToTalkSnapshot? {
    let format = UIGraphicsImageRendererFormat()
    format.scale = 1
    let shot = UIGraphicsImageRenderer(bounds: window.bounds, format: format).image { _ in
      _ = window.drawHierarchy(in: window.bounds, afterScreenUpdates: false)
    }
    return shot.cgImage.map(HoldToTalkSnapshot.init)
  }

  nonisolated static func blurred(_ shot: HoldToTalkSnapshot) -> UIImage? {
    let input = CIImage(cgImage: shot.image)
    let blurred = input.clampedToExtent().applyingGaussianBlur(sigma: blurSigma).cropped(to: input.extent)
    guard let cgImage = context.createCGImage(blurred, from: input.extent) else { return nil }
    return UIImage(cgImage: cgImage)
  }

  func dismiss(animated: Bool = true, completion: (() -> Void)? = nil) {
    guard let window else { return }
    self.window = nil
    window.isUserInteractionEnabled = false
    guard animated, !UIAccessibility.isReduceMotionEnabled else {
      window.isHidden = true
      window.rootViewController = nil
      completion?()
      return
    }
    UIView.animate(withDuration: 0.18, animations: { window.alpha = 0 }, completion: { _ in
      window.isHidden = true
      window.rootViewController = nil
      completion?()
    })
  }
}

@available(iOS 18.0, *)
private struct HoldToTalkColors {
  let background: Color
  let raised: Color
  let text: Color
  let secondary: Color
  let tertiary: Color
  let border: Color
  let accent: Color
  let onAccent: Color
  let danger: Color
  let record: Color
  let onRecord: Color
  let cancel: Color
  let onCancel: Color
  let dark: Bool

  init(_ palette: HoldToTalkPalette) {
    background = Color(uiColor: palette.background)
    raised = Color(uiColor: palette.raised)
    text = Color(uiColor: palette.text)
    secondary = Color(uiColor: palette.secondary)
    tertiary = Color(uiColor: palette.tertiary)
    border = Color(uiColor: palette.border)
    accent = Color(uiColor: palette.accent)
    onAccent = Color(uiColor: palette.onAccent)
    danger = Color(uiColor: palette.danger)
    dark = palette.dark
    record = Color(uiColor: palette.record ?? (dark ? Self.recordDark : Self.recordLight))
    onRecord = Color(uiColor: palette.onRecord ?? (dark ? Self.onRecordDark : Self.onRecordLight))
    cancel = dark ? Color(uiColor: Self.cancelDark) : danger
    onCancel = dark ? Color(uiColor: Self.onCancelDark) : onAccent
  }

  static let recordLight = UIColor(red: 0x07 / 255, green: 0xC1 / 255, blue: 0x60 / 255, alpha: 1)
  static let onRecordLight = UIColor(red: 0x11 / 255, green: 0x11 / 255, blue: 0x11 / 255, alpha: 1)
  static let recordDark = UIColor(red: 0x0F / 255, green: 0x7F / 255, blue: 0x47 / 255, alpha: 1)
  static let onRecordDark = UIColor.white
  static let cancelDark = UIColor(red: 0xC0 / 255, green: 0x41 / 255, blue: 0x3F / 255, alpha: 1)
  static let onCancelDark = UIColor.white

  var shadow: Color { .black.opacity(dark ? 0.4 : 0.14) }
  var softShadow: Color { .black.opacity(dark ? 0.3 : 0.06) }
}

enum HoldToTalkLayout {
  static let fade: CGFloat = 120
  static let zoneSide: CGFloat = 60
  static let zoneSideMax: CGFloat = 72
  static let arcHeight: CGFloat = 78
  static let rowMaxWidth: CGFloat = 520
  static let bubbleMaxWidth: CGFloat = 640
  static let bubbleMaxHeight: CGFloat = 240
  static let bubbleOverlap: CGFloat = 24
  static let minimizeDistance: CGFloat = 20

  static func swipeMinimizes(from start: CGPoint, by translation: CGSize, panelTop: CGFloat?, bubble: CGRect) -> Bool {
    if bubble.height >= bubbleMaxHeight, bubble.contains(start) { return false }
    guard let panelTop, start.y >= panelTop else { return true }
    return translation.height > abs(translation.width)
  }
}

@available(iOS 18.0, *)
struct HoldToTalkOverlay: View {
  let controller: HoldToTalkController
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @Environment(\.accessibilityReduceTransparency) private var reduceTransparency
  @State private var shown = false
  @State private var panelTop: CGFloat?
  @State private var bubbleFrame = CGRect.zero

  private var canMinimize: Bool { controller.minimizeSupported && !controller.closing }

  private func solidTop(empty: Bool) -> CGFloat? {
    guard let panelTop, controller.minimizeSupported, !empty, bubbleFrame.height > 0 else { return panelTop }
    return min(panelTop, bubbleFrame.minY + HoldToTalkLayout.bubbleOverlap)
  }

  private var minimizeSwipe: some Gesture {
    DragGesture(minimumDistance: HoldToTalkLayout.minimizeDistance, coordinateSpace: .global)
      .onChanged { drag in
        guard canMinimize, HoldToTalkLayout.swipeMinimizes(from: drag.startLocation, by: drag.translation,
                                                           panelTop: panelTop, bubble: bubbleFrame) else { return }
        controller.minimize()
      }
  }

  var body: some View {
    let zone = controller.zone
    let colors = HoldToTalkColors(controller.palette)
    let strings = controller.strings
    let interactiveTap = controller.tapMode && !controller.closing
    let settledIn = shown || reduceMotion
    let cancelling = zone == .cancel && !controller.tapMode
    ZStack(alignment: .bottom) {
      (reduceTransparency ? colors.background : colors.background.opacity(colors.dark ? 0.82 : 0.7))
        .ignoresSafeArea()
        .accessibilityHidden(true)
      VStack(spacing: 0) {
        VStack(spacing: 0) {
          Color.clear
            .frame(maxWidth: .infinity, minHeight: 80, maxHeight: .infinity)
            .contentShape(Rectangle())
            .onTapGesture { if canMinimize { controller.minimize() } }
            .accessibilityHidden(true)
          if canMinimize {
            Button {
              controller.minimize()
            } label: {
              Label(strings.minimize, systemImage: "chevron.down")
                .font(.footnote.weight(.medium))
                .foregroundStyle(colors.text)
                .padding(.horizontal, 12)
                .padding(.vertical, 4)
                .frame(minHeight: 44)
                .background(colors.raised, in: Capsule())
                .overlay(Capsule().strokeBorder(colors.border, lineWidth: 0.5))
            }
            .buttonStyle(.plain)
            .accessibilityLabel(strings.minimize)
            .accessibilityIdentifier("holdToTalk.minimize")
            .frame(maxWidth: .infinity)
            .fixedSize(horizontal: false, vertical: true)
          }
        }
        HoldToTalkBubble(settled: controller.displaySettled,
                         pending: controller.displayPending,
                         level: controller.closing ? 0 : controller.displayLevel,
                         preparing: controller.displayPreparing,
                         cancelling: cancelling,
                         closing: controller.closing,
                         colors: colors, strings: strings)
          .onGeometryChange(for: CGRect.self) { $0.frame(in: .global) } action: { bubbleFrame = $0 }
          .padding(.horizontal, 28)
          .scaleEffect(settledIn ? 1 : 0.82, anchor: .bottom)
          .opacity(settledIn ? 1 : 0)
        HStack(alignment: .bottom) {
          HoldToTalkZoneButton(title: strings.cancel, symbol: "xmark", lit: zone == .cancel ? colors.cancel : nil, ink: colors.onCancel,
                               tapMode: interactiveTap, colors: colors) {
            controller.choose(.cancel)
          }
          .onGeometryChange(for: CGRect.self) { $0.frame(in: .global) } action: { controller.cancelFrame = $0 }
          .accessibilityIdentifier("holdToTalk.cancel")
          Spacer()
          HoldToTalkZoneButton(title: strings.edit, symbol: "pencil", lit: zone == .edit ? colors.accent : nil, ink: colors.onAccent,
                               tapMode: interactiveTap, colors: colors) {
            controller.choose(.edit)
          }
          .onGeometryChange(for: CGRect.self) { $0.frame(in: .global) } action: { controller.editFrame = $0 }
          .accessibilityIdentifier("holdToTalk.edit")
        }
        .onGeometryChange(for: CGFloat.self) { $0.frame(in: .global).minY } action: { panelTop = $0 }
        .padding(.horizontal, 36)
        .padding(.top, 44)
        .opacity(settledIn ? 1 : 0)
        .offset(y: settledIn ? 0 : 16)
        Text(controller.hint)
          .font(.subheadline.weight(.semibold))
          .monospacedDigit()
          .foregroundStyle(cancelling ? colors.danger : colors.secondary)
          .contentTransition(.opacity)
          .padding(.top, 22)
          .padding(.bottom, 14)
          .accessibilityIdentifier("holdToTalk.hint")
        HoldToTalkSendArc(active: zone == .send || controller.tapMode,
                          level: controller.closing ? 0 : controller.displayLevel,
                          tapMode: controller.tapMode,
                          interactive: interactiveTap,
                          held: controller.held,
                          colors: colors, strings: strings) {
          controller.choose(.send)
        }
        .offset(y: settledIn ? 0 : 56)
      }
      .simultaneousGesture(minimizeSwipe, including: canMinimize ? .all : .subviews)
      .offset(y: shown || reduceMotion ? 0 : 24)
    }
    .animation(.snappy(duration: 0.2), value: zone)
    .animation(.smooth(duration: 0.2), value: controller.closing)
    .animation(.smooth(duration: 0.2), value: controller.tapMode)
    .sensoryFeedback(trigger: zone) { _, next in
      next == .send ? .selection : .impact(weight: .light)
    }
    .sensoryFeedback(.impact(flexibility: .soft), trigger: controller.closing)
    .onAppear { withAnimation(.spring(response: 0.32, dampingFraction: 0.78)) { shown = true } }
    .accessibilityElement(children: .contain)
    .accessibilityAddTraits(.isModal)
  }
}

@available(iOS 18.0, *)
private struct HoldToTalkBubbleTail: Shape {
  func path(in rect: CGRect) -> Path {
    var path = Path()
    path.move(to: CGPoint(x: rect.minX, y: rect.minY))
    path.addQuadCurve(to: CGPoint(x: rect.midX, y: rect.maxY),
                      control: CGPoint(x: rect.midX - rect.width * 0.12, y: rect.minY + rect.height * 0.35))
    path.addQuadCurve(to: CGPoint(x: rect.maxX, y: rect.minY),
                      control: CGPoint(x: rect.midX + rect.width * 0.12, y: rect.minY + rect.height * 0.35))
    path.closeSubpath()
    return path
  }
}

@available(iOS 18.0, *)
private struct HoldToTalkBubble: View {
  let settled: String
  let pending: String
  let level: Float
  let preparing: Bool
  let cancelling: Bool
  let closing: Bool
  let colors: HoldToTalkColors
  let strings: HoldToTalkStrings
  @ScaledMetric(relativeTo: .body) private var textSize: CGFloat = 18

  private var empty: Bool { settled.isEmpty && pending.isEmpty }
  private var fill: Color { cancelling ? colors.cancel : colors.record }
  private var ink: Color { cancelling ? colors.onCancel : colors.onRecord }

  var body: some View {
    let shape = RoundedRectangle(cornerRadius: 26, style: .continuous)
    Group {
      if preparing, empty {
        HStack(spacing: 10) {
          ProgressView().tint(ink)
          Text(strings.preparing).foregroundStyle(ink)
        }
        .font(.callout.weight(.medium))
        .padding(.horizontal, 22).padding(.vertical, 18)
      } else if empty {
        HoldToTalkWaveform(level: level, color: ink, count: 15, height: 30, mirrored: true)
          .padding(.horizontal, 30).padding(.vertical, 18)
      } else {
        VStack(alignment: .leading, spacing: 12) {
          ScrollView {
            Text("\(Text(settled).foregroundStyle(ink))\(Text(pending).foregroundStyle(ink.opacity(0.7)))")
              .font(.system(size: textSize, weight: .medium))
              .lineSpacing(7)
              .frame(maxWidth: .infinity, alignment: .leading)
          }
          .defaultScrollAnchor(.bottom)
          .scrollBounceBehavior(.basedOnSize)
          .frame(maxHeight: 240)
          .fixedSize(horizontal: false, vertical: true)
          HStack(spacing: 8) {
            HoldToTalkWaveform(level: level, color: ink.opacity(0.75), count: 11, height: 14, mirrored: false)
            Spacer(minLength: 0)
            if closing, !cancelling {
              ProgressView().controlSize(.small).tint(ink).accessibilityHidden(true)
            }
          }
          .frame(height: 16)
        }
        .padding(.horizontal, 22).padding(.top, 18).padding(.bottom, 14)
      }
    }
    .background(alignment: .bottom) {
      ZStack(alignment: .bottom) {
        shape.fill(fill)
        HoldToTalkBubbleTail()
          .fill(fill)
          .frame(width: 22, height: 11)
          .offset(y: 10)
      }
    }
    .compositingGroup()
    .shadow(color: colors.shadow, radius: 22, y: 10)
    .scaleEffect(cancelling ? 0.96 : 1, anchor: .bottom)
    .frame(maxWidth: empty ? nil : .infinity, alignment: .center)
    .animation(.smooth(duration: 0.2), value: empty)
    .animation(.snappy(duration: 0.18), value: cancelling)
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(empty ? (preparing ? strings.preparing : strings.listening) : settled + pending)
    .accessibilityIdentifier("holdToTalk.text")
  }
}

@available(iOS 18.0, *)
private struct HoldToTalkWaveform: View {
  let level: Float
  let color: Color
  let count: Int
  let height: CGFloat
  let mirrored: Bool
  @State private var samples: [Float] = []
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  private var historyLength: Int { mirrored ? count / 2 + 1 : count }

  private func value(at index: Int) -> Float {
    if reduceMotion { return level }
    let history = samples.isEmpty ? Array(repeating: Float(0), count: historyLength) : samples
    let position = mirrored ? historyLength - 1 - abs(index - count / 2) : index
    return history[max(0, min(position, history.count - 1))]
  }

  var body: some View {
    HStack(spacing: height > 20 ? 4 : 3) {
      ForEach(0..<count, id: \.self) { index in
        let barWidth: CGFloat = height > 20 ? 4 : 3
        Capsule()
          .fill(color)
          .frame(width: barWidth, height: max(barWidth, height * CGFloat(max(0.14, min(value(at: index), 1)))))
      }
    }
    .frame(height: height)
    .animation(.smooth(duration: 0.12), value: samples)
    .onAppear { samples = Array(repeating: 0, count: historyLength) }
    .onChange(of: level) { _, next in
      guard !reduceMotion else { return }
      var history = samples.count == historyLength ? samples : Array(repeating: 0, count: historyLength)
      history.removeFirst()
      history.append(next)
      samples = history
    }
    .accessibilityHidden(true)
  }
}

@available(iOS 18.0, *)
private struct HoldToTalkZoneButton: View {
  let title: String
  let symbol: String
  let lit: Color?
  let ink: Color
  let tapMode: Bool
  let colors: HoldToTalkColors
  let action: () -> Void
  @ScaledMetric(relativeTo: .body) private var side: CGFloat = 66

  var body: some View {
    let size = min(side, 84)
    let active = lit != nil
    let label = VStack(spacing: 12) {
      Image(systemName: symbol)
        .font(.system(size: size * 0.34, weight: .semibold))
        .foregroundStyle(active ? ink : colors.secondary)
        .frame(width: size, height: size)
        .background(lit ?? colors.raised, in: Circle())
        .overlay(Circle().strokeBorder(colors.border, lineWidth: active ? 0 : 0.5))
        .shadow(color: active ? colors.shadow : colors.softShadow, radius: active ? 16 : 10, y: active ? 6 : 3)
        .scaleEffect(active ? 1.2 : 1)
      Text(title)
        .font(.footnote.weight(.semibold))
        .foregroundStyle(active ? colors.text : colors.tertiary)
        .offset(y: active ? 6 : 0)
    }
    if tapMode {
      Button(action: action) { label }.buttonStyle(.plain).accessibilityLabel(title)
    } else {
      label.accessibilityHidden(true)
    }
  }
}

@available(iOS 18.0, *)
private struct HoldToTalkSendArc: View {
  let active: Bool
  let level: Float
  let tapMode: Bool
  let interactive: Bool
  let held: Bool
  let colors: HoldToTalkColors
  let strings: HoldToTalkStrings
  let action: () -> Void

  var body: some View {
    GeometryReader { proxy in
      let width = proxy.size.width
      Ellipse()
        .fill(active ? colors.record : colors.background)
        .overlay(Ellipse().strokeBorder(colors.border, lineWidth: active ? 0 : 0.5))
        .shadow(color: active ? colors.shadow : colors.softShadow, radius: 28, y: -4)
        .frame(width: width * 1.9, height: proxy.size.height * 2.3)
        .position(x: width / 2, y: proxy.size.height * 1.15)
        .overlay(alignment: .top) {
          Group {
            if tapMode {
              VStack(spacing: 10) {
                if !held {
                  HoldToTalkWaveform(level: level, color: colors.onRecord, count: 15, height: 22, mirrored: true)
                }
                HStack(spacing: 6) {
                  Image(systemName: "arrow.up")
                    .font(.system(size: 18, weight: .semibold))
                  Text(strings.send)
                    .font(.subheadline.weight(.semibold))
                }
                .foregroundStyle(colors.onRecord)
              }
            } else {
              Image(systemName: "waveform")
                .font(.system(size: 26, weight: .semibold))
                .foregroundStyle(active ? colors.onRecord : colors.tertiary)
                .scaleEffect(active ? 1 : 0.9)
            }
          }
          .padding(.top, tapMode && !held ? 34 : 44)
        }
    }
    .frame(height: 132)
    .ignoresSafeArea(edges: .bottom)
    .contentShape(Rectangle())
    .onTapGesture { if interactive { action() } }
    .accessibilityElement()
    .accessibilityLabel(tapMode ? strings.send : strings.releaseToSend)
    .accessibilityAddTraits(interactive ? .isButton : [])
    .accessibilityAction { if interactive { action() } }
    .accessibilityIdentifier("holdToTalk.send")
  }
}
