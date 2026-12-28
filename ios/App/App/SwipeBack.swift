// The swipe from the left edge: one step back, with the bars standing still. Only the content between
// them follows the finger, and the page before lies under it. The page says what a step back does and
// where its content is (web: lib/native/swipeBack), and has a picture taken of each page it leaves
// (web: lib/swipePicture). iOS's own gesture is off: it moves the whole screen, bars included.
import UIKit
import WebKit

final class SwipeBack: NSObject, UIGestureRecognizerDelegate, WKScriptMessageHandler {
    /// Turns the swipe on. The web view keeps it alive.
    static func start(on web: WKWebView) {
        web.allowsBackForwardNavigationGestures = false
        let swipe = SwipeBack(web)
        web.configuration.userContentController.add(swipe, name: "kpSwipe")
        let edge = UIScreenEdgePanGestureRecognizer(target: swipe, action: #selector(move))
        edge.edges = .left
        edge.delegate = swipe
        web.addGestureRecognizer(edge)
        web.scrollView.panGestureRecognizer.require(toFail: edge)
    }

    /// A page as it was when it was left: `still` stands under the content, `faded` brings its bars.
    private struct Picture { let content: UIView, still: UIView, faded: UIView; let area: CGRect, screen: CGSize }
    private enum Step { case close, page(Picture?, CGRect) }
    /// The swipe on the screen.
    private struct Stage { let all: UIView, moving: UIView, before: UIView?, shade: UIView, faded: UIView?; let area: CGRect }

    private weak var web: WKWebView?
    private var pictures: [String: Picture] = [:]
    /// what the page answered to this touch, before the finger has moved
    private var step: Step?
    /// where that step starts; the page makes it only from there
    private var depth = 0
    private var touch = 0
    /// the answer is on its way; a quick finger moves before it comes
    private var asking = false
    /// that finger has already let go: how far it was, and whether that is enough for a page
    private var late: (x: CGFloat, back: Bool)?
    /// the page has a step back (it says so ahead)
    private var hasStep = false
    private var stage: Stage?
    private var busy = false
    /// how far the page before stands to the left at the start, as in Apple's own apps
    private let lag: CGFloat = 0.3
    /// a pull this long closes a sheet or a menu
    private let near: CGFloat = 80

    private init(_ web: WKWebView) {
        self.web = web
        super.init()
        NotificationCenter.default.addObserver(self, selector: #selector(forget), name: UIApplication.didReceiveMemoryWarningNotification, object: nil)
    }

    @objc private func forget() { pictures = [:] }

    // MARK: pictures

    /// The message comes before the next page's first frame, so the screen still shows the page that is left.
    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.frameInfo.isMainFrame, let web, let said = message.body as? [String: Any] else { return }
        if let back = said["back"] as? Bool { hasStep = back; return }
        guard let key = said["key"] as? String, let area = Self.rect(said["area"]) else { return }
        if let from = said["from"] as? String, let same = pictures[from], same.screen == web.bounds.size {
            pictures[key] = same
        } else {
            pictures[key] = nil
            // a page that was stepped over was never on the screen
            if said["none"] == nil, stage == nil, let content = web.resizableSnapshotView(from: area, afterScreenUpdates: false, withCapInsets: .zero),
               let still = web.snapshotView(afterScreenUpdates: false), let faded = web.snapshotView(afterScreenUpdates: false) {
                pictures[key] = Picture(content: content, still: still, faded: faded, area: area, screen: web.bounds.size)
            }
        }
        // deeper pages are gone for good once another one is opened from here
        if let depth = Self.depth(key) { pictures = pictures.filter { (Self.depth($0.key) ?? 0) <= depth } }
    }

    private static func depth(_ key: String) -> Int? { key.hasPrefix("d") ? Int(key.dropFirst()) : nil }

    private static func rect(_ said: Any?) -> CGRect? {
        guard let n = (said as? [NSNumber])?.map({ CGFloat($0.doubleValue) }), n.count == 4, n[2] > 0, n[3] > 0 else { return nil }
        return CGRect(x: n[0], y: n[1], width: n[2], height: n[3])
    }

    // MARK: the finger

    func gestureRecognizer(_ gesture: UIGestureRecognizer, shouldReceive finger: UITouch) -> Bool {
        guard let web, stage == nil, !busy else { return false }
        step = nil
        late = nil
        asking = false
        touch += 1
        guard finger.location(in: web).x < 40 else { return true }
        let asked = touch
        asking = true
        web.evaluateJavaScript("window.kpSwipe ? window.kpSwipe.ask() : null") { [weak self] answer, _ in
            guard let self, asked == self.touch else { return }
            self.asking = false
            guard let said = answer as? [String: Any] else { return }
            self.depth = said["depth"] as? Int ?? 0
            if said["flat"] as? Bool == true {
                self.step = .close
                if let late = self.late, late.back || late.x > self.near { self.leave {} }
            } else if let area = Self.rect(said["area"]), let key = said["key"] as? String {
                self.step = .page(self.pictures[key], area)
                if self.late?.back == true { self.leave {} }
            }
        }
        return true
    }

    /// Without a step back the touch stays the page's: a line drawn from the edge, a map that is moved.
    func gestureRecognizerShouldBegin(_ gesture: UIGestureRecognizer) -> Bool {
        stage == nil && !busy && (step != nil || asking && hasStep)
    }

    @objc private func move(_ finger: UIScreenEdgePanGestureRecognizer) {
        guard let web else { return }
        let x = max(0, finger.translation(in: web).x), speed = finger.velocity(in: web).x, width = web.bounds.width
        // where the finger would come to rest, as a scroll view reckons it
        let back = finger.state == .ended && x + speed * 0.2 > width / 2
        switch step {
        case nil:
            if finger.state == .ended, asking { late = (x, back) }
        case .close:
            if finger.state == .ended, back || x > near { leave {} }
        case .page(let picture, let area):
            switch finger.state {
            case .began, .changed:
                if stage == nil { set(picture, area) }
                show(x)
            case .ended, .cancelled, .failed: end(back, from: x, speed: speed)
            default: break
            }
        }
    }

    private func leave(_ done: @escaping () -> Void) {
        guard let web else { return }
        busy = true
        var open = true
        let end = { [weak self] in
            guard open else { return }
            open = false
            self?.busy = false
            done()
        }
        web.callAsyncJavaScript("await window.kpSwipe.back(depth)", arguments: ["depth": depth], in: nil, in: .page) { _ in end() }
        // a page that hangs must not keep the picture on the screen
        DispatchQueue.main.asyncAfter(deadline: .now() + 1.5, execute: end)
    }

    // MARK: the picture under the finger

    private func set(_ given: Picture?, _ area: CGRect) {
        guard let web, let now = web.snapshotView(afterScreenUpdates: false),
              let content = web.resizableSnapshotView(from: area, afterScreenUpdates: false, withCapInsets: .zero) else { return }
        // turned since then: the page before is not shown, it comes when the swipe ends
        let picture = given?.screen == web.bounds.size ? given : nil
        let all = UIView(frame: web.bounds)
        all.addSubview(now)

        // under the content: the page before, its bars still, its content a little to the left
        let under = UIView(frame: area)
        under.clipsToBounds = true
        under.backgroundColor = web.backgroundColor
        let shade = UIView(frame: under.bounds)
        shade.backgroundColor = .black
        if let picture {
            picture.still.frame = web.bounds.offsetBy(dx: -area.minX, dy: -area.minY)
            under.addSubview(picture.still)
            let hole = UIView(frame: picture.area.offsetBy(dx: -area.minX, dy: -area.minY))
            hole.clipsToBounds = true
            // a pull let go early left it aside
            picture.content.transform = .identity
            picture.content.frame = hole.bounds
            hole.addSubview(picture.content)
            under.addSubview(hole)
        }
        under.addSubview(shade)
        all.addSubview(under)

        // the content that goes, cut at the bars; its shadow falls on the page before
        let cut = UIView(frame: area)
        cut.clipsToBounds = true
        let moving = UIView(frame: cut.bounds)
        moving.layer.shadowPath = UIBezierPath(rect: moving.bounds).cgPath
        moving.layer.shadowOpacity = 0.2
        moving.layer.shadowRadius = 8
        moving.layer.shadowOffset = .zero
        content.frame = moving.bounds
        moving.addSubview(content)
        cut.addSubview(moving)
        all.addSubview(cut)

        // the bars of the page before come in place over the bars of this one; where this one has
        // none, they stand under its content and come out as it slides away
        if let picture {
            let bars = UIBezierPath(rect: web.bounds)
            bars.append(UIBezierPath(rect: area))
            let mask = CAShapeLayer()
            mask.path = bars.cgPath
            mask.fillRule = .evenOdd
            let faded = UIView(frame: web.bounds)
            faded.layer.mask = mask
            picture.faded.frame = faded.bounds
            picture.faded.alpha = 1
            faded.addSubview(picture.faded)
            all.addSubview(faded)
            stage = Stage(all: all, moving: moving, before: picture.content, shade: shade, faded: faded, area: area)
        } else {
            stage = Stage(all: all, moving: moving, before: nil, shade: shade, faded: nil, area: area)
        }
        web.addSubview(all)
    }

    private func show(_ x: CGFloat) {
        guard let stage else { return }
        let done = min(1, x / stage.area.width), rest = 1 - done
        stage.moving.transform = CGAffineTransform(translationX: done * stage.area.width, y: 0)
        stage.moving.layer.shadowOpacity = done < 1 ? 0.2 : 0
        stage.before?.transform = CGAffineTransform(translationX: -lag * stage.area.width * rest, y: 0)
        stage.shade.alpha = 0.1 * rest
        stage.faded?.alpha = done
    }

    /// The content runs on with the finger's speed. The page steps back at the same time, under the picture.
    private func end(_ back: Bool, from x: CGFloat, speed: CGFloat) {
        guard let stage else {
            if back { leave {} }
            return
        }
        let width = stage.area.width, way = back ? width - x : x
        let push = way > 1 ? min(30, max(0, (back ? speed : -speed) / way)) : 0
        let run = UIViewPropertyAnimator(duration: 0.35, timingParameters: UISpringTimingParameters(dampingRatio: 1, initialVelocity: CGVector(dx: push, dy: 0)))
        run.addAnimations { self.show(back ? width : 0) }
        var open = back ? 2 : 1
        let ready = {
            open -= 1
            guard open == 0 else { return }
            UIView.animate(withDuration: back ? 0.12 : 0, animations: { stage.all.alpha = 0 }) { _ in
                stage.all.removeFromSuperview()
                self.stage = nil
            }
        }
        run.addCompletion { _ in ready() }
        run.startAnimation()
        if back { leave(ready) }
    }
}
