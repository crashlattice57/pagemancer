// The editor in ordinary Safari on an iPhone, with the keyboard on the screen: every letter is a tap on its key.
// scripts/try-keyboard.mjs starts the editors, and afterwards looks at what was published.
import XCTest

final class KeyboardTests: XCTestCase {
  let safari = XCUIApplication(bundleIdentifier: "com.apple.mobilesafari")
  var web: XCUIElement { safari.webViews.firstMatch }
  var board: XCUIElement { safari.keyboards.firstMatch }

  override func setUp() { continueAfterFailure = false }

  /// The first time Safari opens on a new machine can take longer than Apple's tool waits. Only the runs after this one count.
  func testAFirstStart() {
    XCTExpectFailure("Safari is slow to open once", options: .nonStrict())
    safari.launch()
  }

  func testBuiltFromComponents() { edit(ProcessInfo.processInfo.environment["REACT_LINK"]!, inBox: true) }
  func testPlainPage() { edit(ProcessInfo.processInfo.environment["HTML_LINK"]!, inBox: false) }

  func say(_ text: String) { print("PAGEMANCER " + text) }

  func need(_ thing: XCUIElement, _ what: String, _ seconds: TimeInterval = 40) {
    if thing.waitForExistence(timeout: seconds) { return }
    print("PAGEMANCER-TREE\n" + safari.debugDescription)
    XCTFail("Not on the screen: " + what)
  }

  func button(_ start: String) -> XCUIElement {
    web.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", start)).firstMatch
  }

  /// Press the keys one by one, as a thumb does.
  func thumb(_ text: String) {
    for letter in text {
      let name = letter == " " ? "space" : String(letter)
      let key = [name, name.uppercased()].map { board.keys[$0] }.first { $0.exists }
      guard let key else {
        print("PAGEMANCER-TREE\n" + safari.debugDescription)
        return XCTFail("No key for " + name)
      }
      key.tap()
    }
  }

  func picture(_ name: String) {
    let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
    shot.name = name
    shot.lifetime = .keepAlways
    add(shot)
  }

  func fill(_ field: XCUIElement, _ text: String, _ what: String) {
    need(field, what)
    field.tap()
    // Safari offers a password of its own where the keyboard goes.
    let offer = safari.buttons["GenerateStrongPasswordButton"]
    if field.elementType == .secureTextField, offer.waitForExistence(timeout: 6) { safari.buttons["xmark"].tap() }
    need(board, "the keyboard for " + what, 15)
    sleep(1)
    say("\(what) \(field.frame) screen \(safari.frame)")
    XCTAssertLessThan(field.frame.maxX, safari.frame.maxX - 8, "The page zoomed in")
    field.typeText(text)
  }

  func edit(_ link: String, inBox: Bool) {
    safari.launch()
    XCUIDevice.shared.system.open(URL(string: link)!)
    let kind = inBox ? "react" : "html"

    fill(web.textFields["Your name"], "Jane Doe", "the name")
    fill(web.textFields["Email"], "jane@example.com", "the email")
    fill(web.secureTextFields.firstMatch, "the-first-one-1", "the password")
    picture(kind + "-sign-up")
    board.buttons["Return"].exists ? board.buttons["Return"].tap() : button("Create account").tap()
    let later = safari.buttons["Not Now"]
    if later.waitForExistence(timeout: 15) { later.tap() }

    let start = web.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH 'Edit the home page'")).firstMatch
    need(start, "Edit the home page")
    start.tap()
    need(web.links["Three Parks"].firstMatch, "the page in the editor", 90)
    sleep(4)
    // The bar at the top names the page with the same words, so the heading is the last of them.
    let same = web.staticTexts.matching(identifier: "Geysers, granite and sandstone")
    need(same.firstMatch, "the heading")
    let heading = same.element(boundBy: same.count - 1)
    picture(kind + "-editor")
    heading.tap()
    if inBox, !board.waitForExistence(timeout: 5) {
      say("the keyboard waits for a tap on the box")
      picture(kind + "-box")
      web.textViews.firstMatch.tap()
    }
    need(board, "the keyboard after tapping the heading", 15)
    sleep(1)
    picture(kind + "-keyboard")

    if inBox {
      let box = web.textViews.firstMatch
      need(box, "the box for the words")
      say("box \(box.frame) keyboard \(board.frame) screen \(safari.frame)")
      XCTAssertLessThanOrEqual(box.frame.maxY, board.frame.minY, "The keyboard covers the box")
      XCTAssertLessThanOrEqual(web.buttons["Done"].firstMatch.frame.maxY, board.frame.minY, "The keyboard covers Done")
    } else {
      say("heading \(heading.frame) keyboard \(board.frame) screen \(safari.frame)")
    }
    let publish = button("Publish")
    say("publish \(publish.frame)")
    XCTAssertLessThanOrEqual(publish.frame.maxX, safari.frame.maxX, "The page zoomed in, and Publish is off the screen")
    // The words in the box are all selected, so typing takes their place. On the page the cursor goes where the finger was.
    thumb(inBox ? "zion park" : " zion ")
    sleep(1)
    picture(kind + "-typed")

    let done = web.buttons["Done"].firstMatch
    need(done, "Done")
    say("done \(done.frame) hittable \(done.isHittable)")
    XCTAssertTrue(done.isHittable, "Done cannot be reached with the keyboard open")
    done.tap()
    sleep(2)
    button("Publish").tap()
    need(web.staticTexts["Review and publish"].firstMatch, "the review")
    sleep(3)
    picture(kind + "-review")
    let buttons = web.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Publish'"))
    buttons.element(boundBy: buttons.count - 1).tap()
    need(web.staticTexts.matching(NSPredicate(format: "label CONTAINS 'Saved on this computer'")).firstMatch, "the published message")
    picture(kind + "-published")
  }
}
