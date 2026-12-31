import AppKit

private let ink = NSColor(srgbRed: 0.12, green: 0.17, blue: 0.23, alpha: 1)
private let muted = NSColor(srgbRed: 0.34, green: 0.39, blue: 0.45, alpha: 1)
private let paper = NSColor(srgbRed: 0.95, green: 0.96, blue: 0.97, alpha: 1)

private class Canvas: NSView {
    override var isFlipped: Bool { true }

    func caption(_ string: String, x: CGFloat, y: CGFloat, size: CGFloat,
                 weight: NSFont.Weight, color: NSColor) {
        (string as NSString).draw(at: NSPoint(x: x, y: y), withAttributes: [
            .font: NSFont.systemFont(ofSize: size, weight: weight),
            .foregroundColor: color
        ])
    }
}

private final class Section: Canvas {
    private let name: String
    private let accent: NSColor
    private let title: NSTextField
    let result: NSTextField

    init(name: String, draft: String, proof: String, accent: NSColor, x: CGFloat) {
        self.name = name
        self.accent = accent
        title = NSTextField(string: draft)
        result = NSTextField(labelWithString: proof)
        super.init(frame: NSMakeRect(x, 101, 380, 301))
        setAccessibilityElement(true)
        setAccessibilityRole(.group)
        setAccessibilityTitle(name)
        setAccessibilityLabel(name)

        title.frame = NSMakeRect(23, 115, 230, 34)
        title.bezelStyle = .roundedBezel
        title.controlSize = .large
        title.font = .systemFont(ofSize: 16, weight: .medium)
        title.textColor = ink
        title.maximumNumberOfLines = 1
        title.setAccessibilityLabel("Title")
        title.setAccessibilityIdentifier("")
        addSubview(title)

        let button = NSButton(title: "Apply", target: self, action: #selector(applyTitle(_:)))
        button.controlSize = .large
        button.bezelStyle = .rounded
        button.bezelColor = accent
        button.font = .systemFont(ofSize: 15, weight: .semibold)
        button.frame = NSMakeRect(260, 111, 100, 42)
        button.setAccessibilityLabel("Apply")
        button.setAccessibilityIdentifier("")
        addSubview(button)

        result.frame = NSMakeRect(38, 213, 304, 46)
        result.font = .systemFont(ofSize: 25, weight: .semibold)
        result.lineBreakMode = .byTruncatingTail
        result.textColor = ink
        result.setAccessibilityTitle(name + " result")
        result.setAccessibilityLabel(name + " result")
        addSubview(result)
        setAccessibilityChildren([title, button, result])
    }

    required init?(coder: NSCoder) { fatalError("Programmatic layout only") }

    @objc private func applyTitle(_ sender: NSButton) {
        result.stringValue = title.stringValue
    }

    @objc func reset(_ sender: NSMenuItem) {
        title.stringValue = ""
        result.stringValue = ""
    }

    override func draw(_ dirtyRect: NSRect) {
        let card = NSBezierPath(roundedRect: bounds.insetBy(dx: 1, dy: 1), xRadius: 18, yRadius: 18)
        NSColor.white.setFill()
        card.fill()
        ink.withAlphaComponent(0.10).setStroke()
        card.stroke()
        caption(name, x: 24, y: 23, size: 23, weight: .bold, color: accent)

        // A small two-ink landscape printed on the corner of each proof.
        accent.withAlphaComponent(0.2).setFill()
        NSBezierPath(ovalIn: NSMakeRect(318, 17, 25, 25)).fill()
        let ridge = NSBezierPath()
        ridge.move(to: NSMakePoint(279, 53))
        for (x, y) in [(307, 25), (326, 44), (339, 31), (360, 53)] {
            ridge.line(to: NSMakePoint(CGFloat(x), CGFloat(y)))
        }
        ridge.close()
        accent.setFill()
        ridge.fill()
        paper.setFill()
        NSMakeRect(23, 70, 334, 2).fill()
        caption("Title", x: 24, y: 87, size: 14, weight: .medium, color: muted)
        accent.withAlphaComponent(0.08).setFill()
        NSBezierPath(roundedRect: NSMakeRect(23, 175, 334, 102), xRadius: 11, yRadius: 11).fill()
        caption(name + " result", x: 40, y: 190, size: 13, weight: .semibold, color: accent)
    }
}

private final class ReviewBoard: Canvas {
    let north = Section(name: "North", draft: "Aurora", proof: "Pine",
                        accent: NSColor(srgbRed: 0.12, green: 0.31, blue: 0.67, alpha: 1), x: 28)
    let south = Section(name: "South", draft: "Lagoon", proof: "Reef",
                        accent: NSColor(srgbRed: 0.04, green: 0.42, blue: 0.37, alpha: 1), x: 428)

    override init(frame: NSRect) {
        super.init(frame: frame)
        appearance = NSAppearance(named: .aqua)
        addSubview(north)
        addSubview(south)
        setAccessibilityChildren([north, south])
    }

    required init?(coder: NSCoder) { fatalError("Programmatic layout only") }

    @objc func swapResults(_ sender: NSMenuItem) {
        let first = north.result.stringValue
        north.result.stringValue = south.result.stringValue
        south.result.stringValue = first
    }

    override func draw(_ dirtyRect: NSRect) {
        paper.setFill()
        bounds.fill()
        caption("Title review", x: 30, y: 20, size: 29, weight: .bold, color: ink)
        caption("Edit each draft and apply it to the proof below.", x: 31, y: 60,
                size: 15, weight: .regular, color: muted)
        caption("Use the Review menu to swap results or reset one side.", x: 31, y: 419,
                size: 13, weight: .medium, color: muted)
    }
}

@preconcurrency @MainActor
func makeReviewDesk() -> (NSView, NSMenu) {
    let board = ReviewBoard(frame: NSMakeRect(0, 0, 836, 456))
    let menu = NSMenu(title: "Main")
    func submenu(_ name: String, in parent: NSMenu) -> NSMenu {
        let item = parent.addItem(withTitle: name, action: nil, keyEquivalent: "")
        let child = NSMenu(title: name)
        item.submenu = child
        return child
    }
    _ = submenu("ReviewDesk", in: menu)
    let review = submenu("Review", in: menu)
    review.addItem(withTitle: "Swap results", action: #selector(ReviewBoard.swapResults(_:)),
                   keyEquivalent: "").target = board
    review.addItem(.separator())
    for (name, target) in [("North", board.north), ("South", board.south)] {
        let group = submenu(name, in: review)
        group.addItem(withTitle: "Reset", action: #selector(Section.reset(_:)),
                      keyEquivalent: "").target = target
    }
    return (board, menu)
}

#if !OFFSCREEN
@main
private final class ReviewDesk: NSObject, NSApplicationDelegate {
    private var window: NSWindow!

    @MainActor static func main() {
        let app = NSApplication.shared
        let delegate = ReviewDesk()
        app.delegate = delegate
        app.setActivationPolicy(.regular)
        withExtendedLifetime(delegate) { app.run() }
    }

    func applicationDidFinishLaunching(_ note: Notification) {
        let (board, menu) = makeReviewDesk()
        menu.items.first?.submenu?.addItem(withTitle: "Quit ReviewDesk",
                                           action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        NSApp.mainMenu = menu
        window = NSWindow(contentRect: board.frame, styleMask: [.titled, .closable],
                          backing: .buffered, defer: false)
        window.title = "ReviewDesk"
        window.isReleasedWhenClosed = false
        window.isRestorable = false
        window.contentView = board
        window.center()
        window.orderFront(nil)
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }
}
#endif
