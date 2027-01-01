import AppKit
import ApplicationServices
import Foundation

signal(SIGPIPE, SIG_IGN)

// The only target is a new instance launched from the reviewed application
// bundle. No system-wide element, simulated key event or pasteboard is used.
enum Failure: String, Error {
  case permission, bundle, running, launch, session, window, protected, limit, read, control,
    action, input
}

func reply(_ payload: [String: Any]) throws {
  var data = try JSONSerialization.data(withJSONObject: payload, options: [.sortedKeys])
  data.append(10)
  try FileHandle.standardOutput.write(contentsOf: data)
}

func pause(_ seconds: Double) {
  let end = Date().addingTimeInterval(seconds)
  while Date() < end { _ = RunLoop.current.run(mode: .default, before: end) }
}
func get(_ item: AXUIElement, _ key: String) -> AnyObject? {
  var value: CFTypeRef?
  guard AXUIElementCopyAttributeValue(item, key as CFString, &value) == .success else { return nil }
  return value
}
func string(_ item: AXUIElement, _ key: String) -> String {
  guard let text = get(item, key) as? String else { return "" }
  return text.trimmingCharacters(in: .whitespacesAndNewlines)
}
func children(_ e: AXUIElement, _ key: String = "AXChildren") -> [AXUIElement] {
  return get(e, key) as? [AXUIElement] ?? []
}
func writable(_ el: AXUIElement) -> Bool {
  var result: DarwinBoolean = false
  return AXUIElementIsAttributeSettable(el, "AXValue" as CFString, &result) == .success
    && result.boolValue
}
func pressable(_ el: AXUIElement) -> Bool {
  var names: CFArray?
  return AXUIElementCopyActionNames(el, &names) == .success
    && ((names as? [String]) ?? []).contains("AXPress")
}
func checkOwner(_ el: AXUIElement, _ owner: pid_t) throws {
  var pid: pid_t = 0
  guard AXUIElementGetPid(el, &pid) == .success && pid == owner else { throw Failure.session }
}
func validName(_ value: String) -> Bool {
  return !value.isEmpty && value.utf16.count <= 120
    && value == value.trimmingCharacters(in: .whitespacesAndNewlines)
    && value.rangeOfCharacter(from: .controlCharacters) == nil
}
func identifierOf(_ el: AXUIElement) -> String {
  let raw = string(el, "AXIdentifier")
  return raw.range(of: "^[a-zA-Z][a-zA-Z0-9_.-]{0,95}$", options: .regularExpression) != nil
    ? raw : ""
}
func menuScope(_ raw: String) throws -> Set<String> {
  guard raw.utf8.count <= 24576,
    let names = try? JSONDecoder().decode([String].self, from: Data(raw.utf8)),
    names.count <= 6, names.allSatisfy(validName), Set(names).count == names.count
  else { throw Failure.input }
  return Set(names)
}
// A transient AX read failure cannot turn a submenu into a pressable leaf.
func menuChildren(_ el: AXUIElement, leaf: Bool = false) throws -> [AXUIElement] {
  var length = 0
  let status = AXUIElementGetAttributeValueCount(el, "AXChildren" as CFString, &length)
  if leaf && (status == .attributeUnsupported || status == .noValue) { return [] }
  guard status == .success else { throw Failure.read }
  guard length >= 0, length <= 128 else { throw Failure.limit }
  if length == 0 { return [] }
  var value: CFArray?
  guard AXUIElementCopyAttributeValues(el, "AXChildren" as CFString, 0, length, &value) == .success,
    let items = value as? [AXUIElement], items.count == length
  else { throw Failure.read }
  return items
}
// System actions and recent-document lists must not become application tools.
let systemMenus: Set<String> = [
  "Apple", "", "Services", "Window", "Windows", "Help", "Share", "Recent Items", "Open Recent",
  "服务", "服務", "窗口", "视窗", "視窗", "帮助", "輔助說明", "說明", "共享", "分享",
  "最近使用的项目", "最近使用的項目", "打开最近使用", "打开最近使用的文件", "打開最近使用的檔案",
]
func nameOf(_ e: AXUIElement, _ pid: pid_t) throws -> String {
  for key in ["AXTitle", "AXDescription"] {
    let value = string(e, key)
    if !value.isEmpty { return value }
  }
  if let title = get(e, "AXTitleUIElement"), CFGetTypeID(title) == AXUIElementGetTypeID() {
    let label = title as! AXUIElement
    try checkOwner(label, pid)
    if string(label, "AXRole") == "AXStaticText" {
      let name = string(label, "AXValue")
      if !name.isEmpty { return name }
    }
  }
  return string(e, "AXPlaceholderValue")
}
struct Target {
  let node: AXUIElement
  let description: [String: Any]
}
struct Snapshot {
  let window: AXUIElement
  let title: String
  var targets: [Target] = []
  var lines: [String] = []
  var menus: [String]?
  var payload: [String: Any] {
    var data: [String: Any] = [
      "title": title, "controls": targets.map { $0.description }, "lines": lines,
    ]
    if let menus { data["menus"] = menus }
    return data
  }
  func unique(_ before: [String: Any]) throws -> Target {
    // A path is checked for drift, never used to break a semantic tie.
    func title(_ info: [String: Any]) -> String {
      let groups = info["groups"] as? [String] ?? []
      return (groups + [info["label"] as? String ?? ""]).joined(separator: " › ")
    }
    let matches = targets.filter { title($0.description) == title(before) }
    guard matches.count == 1, let item = matches.first,
      item.description["disabled"] as? Bool == false,
      try JSONSerialization.data(withJSONObject: item.description, options: [.sortedKeys])
        == JSONSerialization.data(withJSONObject: before, options: [.sortedKeys])
    else { throw Failure.control }
    return item
  }
}
final class Session {
  let app: NSRunningApplication
  let root: AXUIElement
  let url: URL
  let bundleID: String
  let executable: URL
  let requestedMenus: Set<String>?
  var originalWindow: AXUIElement?
  init(_ url: URL, _ home: String, _ requestedMenus: Set<String>?) throws {
    guard AXIsProcessTrusted() else { throw Failure.permission }
    guard let bundle = Bundle(url: url), let identifier = bundle.bundleIdentifier,
      !identifier.isEmpty,
      let binary = bundle.executableURL?.resolvingSymlinksInPath(),
      binary.deletingLastPathComponent().path == url.appendingPathComponent("Contents/MacOS").path,
      bundle.object(forInfoDictionaryKey: "CFBundlePackageType") as? String == "APPL"
    else { throw Failure.bundle }
    guard NSRunningApplication.runningApplications(withBundleIdentifier: identifier).isEmpty else {
      throw Failure.running
    }
    let config = NSWorkspace.OpenConfiguration()
    config.createsNewApplicationInstance = true
    config.addsToRecentItems = false
    config.activates = false
    config.promptsUserIfNeeded = false
    config.arguments = ["-ApplePersistenceIgnoreState", "YES", "-NSQuitAlwaysKeepsWindows", "NO"]
    config.environment = ["HOME": home, "CFFIXED_USER_HOME": home, "TMPDIR": home + "/"]
    var opened: NSRunningApplication?
    var done = false
    let started = Date()
    NSWorkspace.shared.openApplication(at: url, configuration: config) { fresh, _ in
      opened = fresh
      done = true
    }
    while !done && Date().timeIntervalSince(started) < 10 { pause(0.03) }
    guard let fresh = opened, fresh.processIdentifier > 0,
      fresh.bundleIdentifier == identifier,
      fresh.executableURL?.resolvingSymlinksInPath().path == binary.path,
      fresh.bundleURL?.resolvingSymlinksInPath().path == url.path,
      let date = fresh.launchDate, date.timeIntervalSince(started) >= -0.15
    else { throw Failure.launch }
    app = fresh
    self.requestedMenus = requestedMenus
    bundleID = identifier
    executable = binary
    self.url = url
    root = AXUIElementCreateApplication(fresh.processIdentifier)
    AXUIElementSetMessagingTimeout(root, 1.25)
  }
  func verify() throws {
    guard !app.isTerminated,
      let live = NSRunningApplication(processIdentifier: app.processIdentifier), live == app,
      live.bundleIdentifier == bundleID,
      live.executableURL?.resolvingSymlinksInPath().path == executable.path
    else { throw Failure.session }
  }
  func finish() {
    // Only the launch service handle we own may receive this polite quit.
    // A transient failure reading app metadata must not skip cleanup.
    guard !app.isTerminated else { return }
    _ = app.terminate()
    let deadline = Date().addingTimeInterval(3)
    while !app.isTerminated && Date() < deadline { pause(0.04) }
  }
  func checkedWindow() throws -> AXUIElement {
    try verify()
    let windows = children(root, "AXWindows")
    guard windows.count == 1, let window = windows.first else { throw Failure.window }
    try checkOwner(window, app.processIdentifier)
    if let first = originalWindow, !CFEqual(first, window) { throw Failure.window }
    guard string(window, "AXRole") == "AXWindow",
      ["AXStandardWindow", ""].contains(string(window, "AXSubrole")),
      !app.isHidden, (get(window, "AXHidden") as? Bool) != true,
      (get(window, "AXMinimized") as? Bool) != true,
      (get(window, "AXModal") as? Bool) != true
    else { throw Failure.window }
    return window
  }
  func inspectMenus(_ scope: Set<String>, _ view: inout Snapshot, _ count: inout Int) throws {
    view.menus = []
    guard let raw = get(root, "AXMenuBar") else { return }
    guard CFGetTypeID(raw) == AXUIElementGetTypeID() else { throw Failure.read }
    let bar = raw as! AXUIElement
    let pid = app.processIdentifier
    try checkOwner(bar, pid)
    guard string(bar, "AXRole") == "AXMenuBar", get(bar, "AXHidden") as? Bool != true else {
      return
    }
    func eligible(_ el: AXUIElement, _ role: String) throws -> Bool {
      count += 1
      guard count <= 480 else { throw Failure.limit }
      try checkOwner(el, pid)
      return string(el, "AXRole") == role && get(el, "AXHidden") as? Bool != true
        && get(el, "AXProtectedContent") as? Bool != true
    }
    func descend(_ parent: AXUIElement, _ path: [Int], _ groups: [String], _ blocked: Bool)
      throws
    {
      let branch = try menuChildren(parent, leaf: true)
      if branch.isEmpty {
        // Roots are never actions. Only a named AXMenuItem without a submenu
        // can be exposed, and enumeration does not perform AXPress.
        guard groups.count > 1, pressable(parent) else { return }
        guard view.targets.count < 64 else { throw Failure.limit }
        let info: [String: Any] = [
          "kind": "menu", "role": "AXMenuItem", "identifier": identifierOf(parent),
          "label": groups.last!, "groups": Array(groups.dropLast()), "path": path,
          "disabled": blocked || get(parent, "AXEnabled") as? Bool != true,
        ]
        view.targets.append(Target(node: parent, description: info))
        return
      }
      guard groups.count <= 6, branch.count == 1, let menu = branch.first,
        try eligible(menu, "AXMenu")
      else { return }
      let disabled = blocked || get(menu, "AXEnabled") as? Bool == false
      for (index, item) in try menuChildren(menu).enumerated() {
        guard try eligible(item, "AXMenuItem") else { continue }
        let title = string(item, "AXTitle")
        guard validName(title), !systemMenus.contains(title) else { continue }
        try descend(
          item, path + [0, index], groups + [title],
          disabled || get(item, "AXEnabled") as? Bool == false)
      }
    }
    var available: [(index: Int, node: AXUIElement, name: String)] = []
    var applicationIndex = 0
    for (index, item) in try menuChildren(bar).enumerated() {
      guard try eligible(item, "AXMenuBarItem") else { continue }
      let name = string(item, "AXTitle")
      if index == 0 && (name.isEmpty || name == "Apple" || name == "") { applicationIndex = 1 }
      guard index > applicationIndex, validName(name), name != app.localizedName,
        !systemMenus.contains(name)
      else { continue }
      available.append((index, item, name))
    }
    guard available.count <= 32 else { throw Failure.limit }
    for (index, item, name) in available {
      guard available.filter({ $0.name == name }).count == 1,
        get(item, "AXEnabled") as? Bool != false
      else { continue }
      view.menus?.append(name)
      if scope.contains(name) { try descend(item, [index], [name], false) }
    }
  }
  func inspect() throws -> Snapshot {
    let window = try checkedWindow()
    var view = Snapshot(window: window, title: string(window, "AXTitle"))
    var count = 0
    var length = 0
    func add(_ line: String) throws {
      if line.isEmpty { return }
      length += line.utf8.count
      guard length <= 16384, view.lines.count < 180 else { throw Failure.limit }
      view.lines.append(line)
    }
    func visit(_ el: AXUIElement, _ path: [Int], _ groups: [String], _ disabled: Bool) throws {
      count += 1
      guard count <= 480, path.count <= 18 else { throw Failure.limit }
      try checkOwner(el, app.processIdentifier)
      let role = string(el, "AXRole")
      let sub = string(el, "AXSubrole")
      if ["AXSheet", "AXDialog", "AXSystemDialog", "AXPopover", "AXDrawer", "AXWebArea"].contains(
        role)
      {
        throw Failure.window
      }
      if sub == "AXSecureTextField" || (get(el, "AXProtectedContent") as? Bool) == true {
        throw Failure.protected
      }
      if [
        "AXToolbar", "AXMenu", "AXMenuItem", "AXMenuBar", "AXMenuBarItem", "AXLink", "AXScrollBar",
      ].contains(role)
        || [
          "AXCloseButton", "AXZoomButton", "AXMinimizeButton", "AXFullScreenButton",
          "AXToolbarButton",
        ].contains(sub) || get(el, "AXHidden") as? Bool == true
      {
        return
      }
      let id = identifierOf(el)
      if role == "AXStaticText" {
        let label = string(el, "AXDescription")
        let v = string(el, "AXValue")
        let name = label.isEmpty ? id : label
        if v.isEmpty || v == name {
          try add(name.isEmpty ? string(el, "AXTitle") : name)
        } else {
          try add(name.isEmpty ? v : name + " = " + v)
        }
        return
      }
      var kind = ""
      switch role {
      case "AXTextField", "AXTextArea":
        if writable(el) {
          kind = role == "AXTextArea" ? "multiline" : "text"
        } else {
          try add(string(el, "AXValue"))
          return
        }
      case "AXCheckBox", "AXRadioButton", "AXButton":
        if pressable(el) {
          kind = role == "AXCheckBox" ? "check" : role == "AXRadioButton" ? "radio" : "press"
        }
      case "AXSlider":
        if writable(el) { kind = "range" }
      default: break
      }
      if !kind.isEmpty {
        var label = try nameOf(el, app.processIdentifier)
        if label.isEmpty { label = id }
        guard validName(label) else { return }
        let enabled = (get(el, "AXEnabled") as? Bool) ?? false
        var info: [String: Any] = [
          "kind": kind, "role": role, "label": label, "identifier": id, "path": path,
          "disabled": disabled || !enabled,
        ]
        if !groups.isEmpty { info["groups"] = groups }
        if kind == "text" || kind == "multiline" {
          guard let text = get(el, "AXValue") as? String, text.utf16.count <= 4096 else { return }
          info["value"] = text
          length += text.utf8.count
        } else if kind == "check" || kind == "radio" {
          guard let val = get(el, "AXValue") as? NSNumber, [0, 1].contains(val.intValue) else {
            return
          }
          info["value"] = val.boolValue
        } else if kind == "range" {
          guard let value = get(el, "AXValue") as? NSNumber,
            let low = get(el, "AXMinValue") as? NSNumber,
            let high = get(el, "AXMaxValue") as? NSNumber, low.doubleValue < high.doubleValue,
            value.doubleValue.isFinite, low.doubleValue.isFinite, high.doubleValue.isFinite
          else { return }
          info["value"] = value.stringValue
          info["min"] = low.doubleValue
          info["max"] = high.doubleValue
        }
        guard length <= 16384, view.targets.count < 64 else { throw Failure.limit }
        view.targets.append(Target(node: el, description: info))
        return
      }
      var ancestry = groups
      if ["AXGroup", "AXSplitGroup", "AXRadioGroup", "AXTabGroup"].contains(role) {
        // Only explicit names, never AXValue, placeholders or sibling text.
        let title = string(el, "AXTitle")
        let name = title.isEmpty ? string(el, "AXDescription") : title
        if !name.isEmpty {
          guard validName(name), ancestry.count < 6 else { return }
          ancestry.append(name)
        }
      }
      let blocked = disabled || (get(el, "AXEnabled") as? Bool) == false
      for (index, child) in children(el).enumerated() {
        try visit(child, path + [index], ancestry, blocked)
      }
    }
    try visit(window, [], [], false)
    if let requestedMenus { try inspectMenus(requestedMenus, &view, &count) }
    guard view.title.utf16.count <= 240 else { throw Failure.limit }
    return view
  }
  func begin() throws -> Snapshot {
    let deadline = Date().addingTimeInterval(7)
    while Date() < deadline {
      guard !app.isTerminated else { throw Failure.session }
      if app.isFinishedLaunching && !children(root, "AXWindows").isEmpty {
        pause(0.17)
        let view = try inspect()
        if !view.targets.isEmpty || !view.lines.isEmpty || view.menus?.isEmpty == false {
          originalWindow = view.window
          return view
        }
      }
      pause(0.09)
    }
    throw Failure.window
  }
  func act(_ msg: [String: Any], _ view: Snapshot) throws {
    guard let before = msg["target"] as? [String: Any], let kind = before["kind"] as? String else {
      throw Failure.input
    }
    let previous = try view.unique(before)
    func recheck() throws -> Target {
      let fresh = try inspect()
      let current = try fresh.unique(before)
      guard CFEqual(previous.node, current.node), CFEqual(fresh.window, view.window),
        fresh.title == view.title
      else { throw Failure.control }
      if kind == "menu" || msg["strictView"] != nil {
        guard (view.payload as NSDictionary).isEqual(to: fresh.payload) else {
          throw Failure.control
        }
      }
      try checkOwner(current.node, app.processIdentifier)
      guard get(current.node, "AXHidden") as? Bool != true,
        get(current.node, "AXEnabled") as? Bool == true
      else { throw Failure.control }
      return current
    }
    let item = try recheck()
    let status: AXError
    if kind == "text" || kind == "multiline" {
      guard let text = msg["value"] as? String, text.utf16.count <= 512, writable(item.node) else {
        throw Failure.input
      }
      var canFocus: DarwinBoolean = false
      if AXUIElementIsAttributeSettable(item.node, "AXFocused" as CFString, &canFocus) == .success
        && canFocus.boolValue
      {
        guard
          AXUIElementSetAttributeValue(item.node, "AXFocused" as CFString, kCFBooleanTrue)
            == .success
        else { throw Failure.action }
        _ = try recheck()
      }
      status = AXUIElementSetAttributeValue(item.node, "AXValue" as CFString, text as CFString)
    } else if kind == "range" {
      guard let val = msg["value"] as? NSNumber, let low = before["min"] as? NSNumber,
        let high = before["max"] as? NSNumber, val.doubleValue >= low.doubleValue,
        val.doubleValue <= high.doubleValue, writable(item.node)
      else { throw Failure.input }
      status = AXUIElementSetAttributeValue(item.node, "AXValue" as CFString, val)
    } else {
      guard pressable(item.node) else { throw Failure.control }
      if kind == "menu" {
        guard msg["value"] == nil, let groups = before["groups"] as? [String], let top = groups.first,
          requestedMenus?.contains(top) == true, string(item.node, "AXRole") == "AXMenuItem",
          string(item.node, "AXTitle") == before["label"] as? String,
          identifierOf(item.node) == before["identifier"] as? String,
          try menuChildren(item.node, leaf: true).isEmpty
        else { throw Failure.control }
        let window = try checkedWindow()
        guard CFEqual(window, view.window), string(window, "AXTitle") == view.title,
          children(window, "AXSheets").isEmpty
        else { throw Failure.window }
        try checkOwner(item.node, app.processIdentifier)
      }
      status = AXUIElementPerformAction(item.node, "AXPress" as CFString)
    }
    guard status == .success else { throw Failure.action }
    pause(0.08)
  }
}

func run() throws {
  guard (3...4).contains(CommandLine.arguments.count) else { throw Failure.input }
  let menus = CommandLine.arguments.count == 4 ? try menuScope(CommandLine.arguments[3]) : nil
  let url = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)
    .resolvingSymlinksInPath()
  let session = try Session(url, CommandLine.arguments[2], menus)
  defer { session.finish() }
  var view = try session.begin()
  try reply(["bundle": session.bundleID, "view": view.payload])
  while let line = readLine() {
    guard line.utf8.count <= 65536,
      let req = try JSONSerialization.jsonObject(with: Data(line.utf8)) as? [String: Any]
    else { throw Failure.input }
    if req["target"] != nil { try session.act(req, view) }
    view = try session.inspect()
    try reply(["view": view.payload])
  }
}
do { try run() } catch let failure as Failure {
  try? reply(["error": "DESKTOP_" + failure.rawValue.uppercased()])
} catch { try? reply(["error": "DESKTOP_SESSION"]) }
