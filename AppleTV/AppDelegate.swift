import SpriteKit
import UIKit

@main
final class AppDelegate: UIResponder, UIApplicationDelegate {
    func application(_ application: UIApplication,
                     didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
        application.isIdleTimerDisabled = true  // nobody touches the remote while playing
        return true
    }

    func application(_ application: UIApplication, configurationForConnecting connectingSceneSession: UISceneSession,
                     options: UIScene.ConnectionOptions) -> UISceneConfiguration {
        let config = UISceneConfiguration(name: "Default", sessionRole: connectingSceneSession.role)
        config.delegateClass = SceneDelegate.self
        return config
    }
}

final class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options connectionOptions: UIScene.ConnectionOptions) {
        guard let windowScene = scene as? UIWindowScene else { return }
        let window = UIWindow(windowScene: windowScene)
        window.rootViewController = GameViewController()
        window.makeKeyAndVisible()
        self.window = window
    }
}

final class GameViewController: UIViewController {
    private var gameScene: GameScene?

    override func loadView() {
        view = SKView()
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        guard let skView = view as? SKView else { return }
        skView.ignoresSiblingOrder = true
        skView.preferredFramesPerSecond = 60
        let core: CoreBridge?
        do {
            core = try CoreBridge(platform: "tv")
        } catch {
            print("Kunde inte starta spelkärnan:", error)
            core = nil
        }
        let scene = GameScene(core: core)
        gameScene = scene
        skView.presentScene(scene)
    }

    /// Set when Menu ended a round, so the same press does not also leave the app.
    private var menuHandled = false

    override func pressesBegan(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
        if presses.contains(where: { $0.type == .select || $0.type == .playPause }) {
            gameScene?.remoteStart()
        } else if presses.contains(where: { $0.type == .menu }), gameScene?.remoteAbort() == true {
            menuHandled = true  // during a round, Menu ends it; otherwise Menu/Back leaves the app
        } else {
            super.pressesBegan(presses, with: event)
        }
    }

    override func pressesEnded(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
        if menuHandled && presses.contains(where: { $0.type == .menu }) {
            menuHandled = false
        } else {
            super.pressesEnded(presses, with: event)
        }
    }
}
