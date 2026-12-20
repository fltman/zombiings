import CoreVideo
import SpriteKit

/// Ties the Apple TV pieces together: the phone server, the game core in JavaScriptCore, and a
/// SpriteKit scene that shows the core's pixels scaled up with nearest-neighbour filtering.
final class GameScene: SKScene {
    private let server = ControllerServer()
    private let core: CoreBridge?
    private let audio: AudioPlayer?
    private let screen: SKSpriteNode
    /// The screen's pixels; refilled each frame instead of making a new texture.
    private let texture: SKMutableTexture
    private var lastTime: TimeInterval = 0
    private var accumulator: Double = 0
    private var frames = 0
    private var joinURL = ""
    // Timing for the log, to keep an eye on the frame budget: simulation, drawing + copy, and in all.
    private var advanceTime: CFTimeInterval = 0
    private var renderTime: CFTimeInterval = 0
    private var uploadTime: CFTimeInterval = 0
    private var coreTime: CFTimeInterval = 0
    private var coreFrames = 0
    private var slowFrames = 0

    init(core: CoreBridge?) {
        self.core = core
        audio = core.map { core in
            let manifest = core.audioManifest()
            return AudioPlayer(sfxNames: manifest.sfx, musicNames: manifest.music)
        }
        let size = CGSize(width: core?.width ?? 480, height: core?.height ?? 270)
        texture = SKMutableTexture(size: size, pixelFormat: Int32(kCVPixelFormatType_32RGBA))
        texture.filteringMode = .nearest
        screen = SKSpriteNode(texture: texture, size: size)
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

    func remoteAbort() -> Bool {
        core?.remoteAbort() ?? false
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
            let start = CACurrentMediaTime()
            core.advance(steps)
            let advanced = CACurrentMediaTime()
            let pixels = core.renderPixels()
            let drawn = CACurrentMediaTime()
            if let pixels {
                let row = core.width * 4, height = core.height
                texture.modifyPixelData { ptr, length in
                    guard let ptr, length >= row * height else { return }
                    // SpriteKit textures start at the bottom row, so copy the rows flipped.
                    for y in 0..<height { memcpy(ptr + (height - 1 - y) * row, pixels + y * row, row) }
                }
            }
            let end = CACurrentMediaTime()
            let spent = end - start
            advanceTime += advanced - start
            renderTime += drawn - advanced
            uploadTime += end - drawn
            coreTime += spent
            coreFrames += 1
            if spent > 1.0 / 60.0 { slowFrames += 1 }
            if coreFrames >= 600 {
                let n = Double(coreFrames)
                NSLog("[perf] %.2f ms/bild i snitt (spel %.2f, ritning %.2f, textur %.2f), %d av %d bilder över 16,7 ms",
                      coreTime / n * 1000, advanceTime / n * 1000, renderTime / n * 1000, uploadTime / n * 1000, slowFrames, coreFrames)
                coreTime = 0
                advanceTime = 0
                renderTime = 0
                uploadTime = 0
                coreFrames = 0
                slowFrames = 0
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
