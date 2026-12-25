// The widget extension: the Atemschutz Live Activity (owner pick 4A, 22.12.2026 – the most urgent
// Trupp, one big clock counting up from its last Kontakt), and two ways into the app.
import ActivityKit
import SwiftUI
import WidgetKit

@main
struct KpWidgets: WidgetBundle {
    var body: some Widget {
        TruppLiveActivity()
        DoorWidget()
        if #available(iOS 18.0, *) { DoorControl() }
    }
}

private let kpRed = Color(red: 0.91, green: 0.22, blue: 0.17)
private let amber = Color(red: 0.96, green: 0.69, blue: 0.20)

struct TruppLiveActivity: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: TruppActivity.self) { context in
            LockScreenView(context: context)
                .padding(EdgeInsets(top: 14, leading: 16, bottom: 14, trailing: 16))
                .activityBackgroundTint(Color(red: 0.07, green: 0.09, blue: 0.13).opacity(0.85))
                .activitySystemActionForegroundColor(.white)
                .widgetURL(TruppActivity.link(context.state.trupp))
        } dynamicIsland: { context in
            DynamicIsland {
                DynamicIslandExpandedRegion(.leading) { TruppName(state: context.state).padding(.leading, 4) }
                DynamicIslandExpandedRegion(.trailing) { ContactClock(context: context, size: 40).padding(.trailing, 4) }
                DynamicIslandExpandedRegion(.bottom) { Progress(context: context).padding(.horizontal, 4) }
            } compactLeading: {
                // «Trupp 2 · Schmid Peter» does not fit beside the camera: its number, or the name alone
                Text(context.state.name.components(separatedBy: " · ")[0]).font(.system(size: 15, weight: .bold)).lineLimit(1)
            } compactTrailing: {
                ContactClock(context: context, size: 15).frame(maxWidth: 52)
            } minimal: {
                ContactClock(context: context, size: 12)
            }
            .widgetURL(TruppActivity.link(context.state.trupp))
        }
    }
}

private struct LockScreenView: View {
    let context: ActivityViewContext<TruppActivity>
    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 8) {
                Text("KP").font(.system(size: 9, weight: .heavy)).foregroundStyle(.white)
                    .frame(width: 20, height: 20).background(kpRed, in: RoundedRectangle(cornerRadius: 5))
                Text(context.attributes.incident).lineLimit(1)
                Spacer(minLength: 8)
                Text(timerInterval: context.attributes.started...context.attributes.started.addingTimeInterval(86400), countsDown: false)
                    .monospacedDigit().multilineTextAlignment(.trailing).frame(maxWidth: 72, alignment: .trailing)
            }
            .font(.system(size: 13, weight: .semibold)).foregroundStyle(.white.opacity(0.75))
            HStack(alignment: .bottom) {
                TruppName(state: context.state)
                Spacer(minLength: 8)
                ContactClock(context: context, size: 48)
            }
            Progress(context: context)
        }
        .foregroundStyle(.white)
    }
}

private struct TruppName: View {
    let state: TruppActivity.ContentState
    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Text(state.name).font(.system(size: 21, weight: .bold)).lineLimit(1).minimumScaleFactor(0.7)
            Text("Seit Kontakt").font(.system(size: 13)).foregroundStyle(.white.opacity(0.75))
        }
    }
}

private extension ActivityViewContext<TruppActivity> {
    /// The Kontakt is due: while the clock runs the system says so (the staleDate), and one that starts late knows it.
    var tint: Color { isStale || state.due <= .now ? amber : .white }
}

/// Counts up on its own. White while running, amber once the Kontakt is due: the system redraws
/// the view at the staleDate, the only change of colour a locked phone can make without a push.
private struct ContactClock: View {
    let context: ActivityViewContext<TruppActivity>
    let size: CGFloat
    var body: some View {
        Text(timerInterval: context.state.contact...context.state.contact.addingTimeInterval(8 * 3600), countsDown: false, showsHours: false)
            .font(.system(size: size, weight: .bold)).monospacedDigit().lineLimit(1).minimumScaleFactor(0.6)
            .multilineTextAlignment(.trailing).foregroundStyle(context.tint)
    }
}

private struct Progress: View {
    let context: ActivityViewContext<TruppActivity>
    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            ProgressView(timerInterval: context.state.contact...context.state.due, countsDown: false, label: { EmptyView() }, currentValueLabel: { EmptyView() })
                .tint(context.tint)
            if context.state.others > 0 {
                Text("+ \(context.state.others) \(context.state.others == 1 ? "Trupp" : "Trupps") im Einsatz")
                    .font(.system(size: 13)).foregroundStyle(.white.opacity(0.75))
            }
        }
    }
}

// MARK: Ways into the app

/// Opens the app from the Home Screen (small) or the Lock Screen (round).
struct DoorWidget: Widget {
    static let link = URL(string: "ch.kpfront.app://widget")
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "ch.kpfront.door", provider: DoorTimeline()) { _ in
            DoorView().widgetURL(Self.link)
        }
        .configurationDisplayName("KP Front")
        .description("Öffnet KP Front mit einem Tippen.")
        .supportedFamilies([.systemSmall, .accessoryCircular])
    }
}

private struct DoorTimeline: TimelineProvider {
    struct Entry: TimelineEntry { let date: Date }
    func placeholder(in context: Context) -> Entry { Entry(date: .now) }
    func getSnapshot(in context: Context, completion: @escaping (Entry) -> Void) { completion(Entry(date: .now)) }
    func getTimeline(in context: Context, completion: @escaping (Timeline<Entry>) -> Void) {
        completion(Timeline(entries: [Entry(date: .now)], policy: .never))
    }
}

private struct DoorView: View {
    @Environment(\.widgetFamily) private var family
    var body: some View {
        if family == .accessoryCircular {
            Text("KP").font(.system(size: 20, weight: .heavy)).onOwnBackground(AccessoryWidgetBackground())
        } else {
            VStack(alignment: .leading) {
                Text("KP").font(.system(size: 34, weight: .heavy))
                Spacer()
                Text("KP Front öffnen").font(.system(size: 15, weight: .semibold))
            }
            .foregroundStyle(.white).frame(maxWidth: .infinity, alignment: .leading).onOwnBackground(kpRed)
        }
    }
}

private extension View {
    /// iOS 17 draws a widget's background itself and pads the content; before, the view does both.
    @ViewBuilder func onOwnBackground(_ background: some View) -> some View {
        if #available(iOS 17.0, *) { containerBackground(for: .widget) { background } } else { padding().background(background) }
    }
}

@available(iOS 18.0, *)
struct DoorControl: ControlWidget {
    var body: some ControlWidgetConfiguration {
        StaticControlConfiguration(kind: "ch.kpfront.door.control") {
            ControlWidgetButton(action: DoorIntent()) { Label("KP Front", systemImage: "flame.fill") }
        }
        .displayName("KP Front öffnen")
    }
}
