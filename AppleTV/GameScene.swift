import SpriteKit

/// Ties the Apple TV pieces together: the phone server, the game core in JavaScriptCore, and a
/// SpriteKit scene that shows the core's pixels scaled up with nearest-neighbour filtering.
final class GameScene: SKScene {
    private let server = ControllerServer()
    private let core: CoreBridge?
    private let audio: AudioPlayer?
    private let screen: SKSpriteNode
    private var lastTime: TimeInterval = 0
    private var accumulator: Double = 0
    private var frames = 0
    private var joinURL = ""

    init(core: CoreBridge?) {
        self.core = core
        audio = core.map { core in
            let manifest = core.audioManifest()
            return AudioPlayer(sfxNames: manifest.sfx, musicNames: manifest.music)
        }
        let size = CGSize(width: core?.width ?? 480, height: core?.height ?? 270)
        screen = SKSpriteNode(color: .black, size: size)
        super.init(size: size)
        scaleMode = .aspectFit
        anchorPoint = .zero
        backgroundColor = .black
        screen.position = CGPoint(x: size.width / 2, y: size.height / 2)
        addChild(screen)

        server.onMessage = { [weak self] id, text in self?.core?.message(from: id, text: text) }
        server.onDisconnect = { [weak self] id in self?.core?.disconnected(id) }
        server.onError = { [weak self] e in self?.core?.setNetworkError(e) }
        do {
            try server.start()
        } catch {
            core?.setNetworkError("\(error)")
        }
        refreshJoinInfo()
    }

    required init?(coder aDecoder: NSCoder) {
        fatalError("init(coder:) is not used")
    }

    func remoteStart() {
        core?.remoteStart()
    }

    /// The Apple TV's address can change (or wifi can come up after launch), so check it now and then.
    private func refreshJoinInfo() {
        guard let ip = NetworkInfo.localIPv4() else {
            if !joinURL.isEmpty {
                joinURL = ""
                core?.setJoinInfo(url: "", qr: nil)
            }
            return
        }
        let url = "http://\(ip):\(server.httpPort)/"
        guard url != joinURL else { return }
        joinURL = url
        core?.setJoinInfo(url: url, qr: QRCode.make(url))
    }

    override func update(_ currentTime: TimeInterval) {
        guard let core else { return }
        if lastTime == 0 { lastTime = currentTime }
        accumulator += min(0.1, currentTime - lastTime)
        lastTime = currentTime

        var steps = 0
        while accumulator >= 1.0 / 60.0 {
            accumulator -= 1.0 / 60.0
            steps += 1
        }
        if steps > 0 {
            core.advance(steps)
            if let image = core.render() {
                let texture = SKTexture(cgImage: image)
                texture.filteringMode = .nearest
                screen.texture = texture
            }
            frames += steps
            if frames >= 300 {
                frames = 0
                refreshJoinInfo()
            }
        }
        for (id, text) in core.drainOutbox() { server.send(text, to: id) }
        for name in core.drainSounds() { audio?.play(name) }
        audio?.setMusic(core.currentMusic())
    }
}
