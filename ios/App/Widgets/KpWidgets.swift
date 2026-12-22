// The widget extension: today only the Atemschutz Live Activity (owner pick 4A, 22.12.2026) –
// the most urgent Trupp, one big clock counting up from its last Kontakt.
import ActivityKit
import SwiftUI
import WidgetKit

@main
struct KpWidgets: WidgetBundle {
    var body: some Widget { TruppLiveActivity() }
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
        } dynamicIsland: { context in
            DynamicIsland {
                DynamicIslandExpandedRegion(.leading) { TruppName(state: context.state).padding(.leading, 4) }
                DynamicIslandExpandedRegion(.trailing) { ContactClock(context: context, size: 40).padding(.trailing, 4) }
                DynamicIslandExpandedRegion(.bottom) { Progress(context: context).padding(.horizontal, 4) }
            } compactLeading: {
                Text(context.state.trupp).font(.system(size: 15, weight: .bold)).lineLimit(1)
            } compactTrailing: {
                ContactClock(context: context, size: 15).frame(maxWidth: 52)
            } minimal: {
                ContactClock(context: context, size: 12)
            }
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
            Text("Trupp \(state.trupp)").font(.system(size: 21, weight: .bold)).lineLimit(1).minimumScaleFactor(0.7)
            Text("Seit Kontakt").font(.system(size: 13)).foregroundStyle(.white.opacity(0.75))
        }
    }
}

/// Counts up on its own. White while running, amber once the Kontakt is due: the system redraws
/// the view at the staleDate, the only change of colour a locked phone can make without a push.
private struct ContactClock: View {
    let context: ActivityViewContext<TruppActivity>
    let size: CGFloat
    var body: some View {
        Text(timerInterval: context.state.contact...context.state.contact.addingTimeInterval(8 * 3600), countsDown: false, showsHours: false)
            .font(.system(size: size, weight: .bold)).monospacedDigit().lineLimit(1).minimumScaleFactor(0.6)
            .multilineTextAlignment(.trailing).foregroundStyle(context.isStale ? amber : .white)
    }
}

private struct Progress: View {
    let context: ActivityViewContext<TruppActivity>
    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            ProgressView(timerInterval: context.state.contact...context.state.due, countsDown: false, label: { EmptyView() }, currentValueLabel: { EmptyView() })
                .tint(context.isStale ? amber : .white)
            if context.state.others > 0 {
                Text("+ \(context.state.others) \(context.state.others == 1 ? "Trupp" : "Trupps") im Einsatz")
                    .font(.system(size: 13)).foregroundStyle(.white.opacity(0.75))
            }
        }
    }
}
