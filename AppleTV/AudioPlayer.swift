import AVFoundation
import QuartzCore

/// Plays the sound effects and music the game core asks for. Files come from the app bundle's
/// assets/audio/sfx and assets/audio/music folders; missing files are simply skipped.
final class AudioPlayer {
    private var sfx: [String: [AVAudioPlayer]] = [:]
    private var lastPlayed: [String: CFTimeInterval] = [:]
    private var music: [String: AVAudioPlayer] = [:]
    private var currentMusic = ""
    private let sfxVolume: Float = 0.8
    private let musicVolume: Float = 0.4

    init(sfxNames: [String], musicNames: [String]) {
        try? AVAudioSession.sharedInstance().setCategory(.ambient)
        try? AVAudioSession.sharedInstance().setActive(true)
        for name in sfxNames {
            guard let url = url(name, folder: "sfx") else { continue }
            // A few players per sound so the same effect can overlap itself.
            sfx[name] = (0..<3).compactMap { _ in
                guard let p = try? AVAudioPlayer(contentsOf: url) else { return nil }
                p.enableRate = true
                p.volume = sfxVolume
                p.prepareToPlay()
                return p
            }
        }
        for name in musicNames {
            guard let url = url(name, folder: "music"), let p = try? AVAudioPlayer(contentsOf: url) else { continue }
            p.numberOfLoops = -1
            p.volume = 0
            p.prepareToPlay()
            music[name] = p
        }
    }

    private func url(_ name: String, folder: String) -> URL? {
        Bundle.main.url(forResource: name, withExtension: "mp3", subdirectory: "assets/audio/\(folder)")
    }

    func play(_ name: String) {
        guard let players = sfx[name] else { return }
        let now = CACurrentMediaTime()
        if now - (lastPlayed[name] ?? 0) < 0.07 { return }  // no machine-gun repeats
        guard let p = players.first(where: { !$0.isPlaying }) else { return }
        lastPlayed[name] = now
        p.currentTime = 0
        p.rate = Float.random(in: 0.94...1.06)  // small pitch variation
        p.play()
    }

    func setMusic(_ name: String) {
        guard name != currentMusic else { return }
        if let old = music[currentMusic] {
            old.setVolume(0, fadeDuration: 0.6)
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.7) { [weak self, weak old] in
                // Only stop it if it hasn't become the current track again meanwhile.
                if let old, self?.music[self?.currentMusic ?? ""] !== old { old.stop() }
            }
        }
        currentMusic = name
        guard let p = music[name] else { return }
        if !p.isPlaying {
            p.currentTime = 0
            p.volume = 0
            p.play()
        }
        p.setVolume(musicVolume, fadeDuration: 0.8)
    }
}
