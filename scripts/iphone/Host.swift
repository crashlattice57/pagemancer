// Apple's test tool needs an app to hang the tests on. The tests open Safari.
import SwiftUI

@main
struct Host: App {
  var body: some Scene { WindowGroup { Text("Pagemancer keyboard check") } }
}
