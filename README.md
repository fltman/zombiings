# Zombiings

Ett partyspel för upp till fyra spelare på samma skärm. Varje spelare leder sin hord av zombier från
sin krypta till hjärnfabriken längst ner på banan genom att ge enskilda zombier förmågor. Mobilerna
är handkontroller: man skannar QR-koden på TV:n och spelar i webbläsaren, ingen app behövs.

![Zombiings](docs/screenshots/splash.png)

| | |
|---|---|
| ![Lobbyn: skanna QR-koden med mobilen](docs/screenshots/lobby.png) | ![En runda med fyra spelare](docs/screenshots/spel.png) |
| **Lobbyn.** Skanna QR-koden med mobilen för att vara med. | **En runda.** Fyra horder på väg mot hjärnfabriken. |
| ![Mobilen som handkontroll bredvid TV-bilden](docs/screenshots/mobilen.png) | ![Närbild vid hjärnfabriken](docs/screenshots/narbild.png) |
| **Mobilen.** Dra över rutnätet för att välja en zombie och tryck på en förmåga. | **Närbild.** Grävare, broar och svepningar vid fabriken. |
| ![Resultatet efter en runda](docs/screenshots/resultat.png) | |
| **Resultatet.** Nya spelare kan skanna koden i hörnet. | |

## Spela

**Webbversionen** (en dator kopplad till TV:n):

```bash
npm install
npm start
```

Öppna `http://localhost:47800` på datorn och tryck **F** för helskärm. Mobilerna skannar QR-koden.

**Apple TV:** öppna `Zombiings.xcodeproj` i Xcode och kör schemat *Zombiings*. Spelkärnan byggs
automatiskt i ett byggsteg (det kräver Node.js). För att köra på en riktig Apple TV väljer du ditt
team under *Signing & Capabilities*.

Projektfilen genereras med XcodeGen från `project.yml`. Efter ändringar där: `xcodegen generate`.

## Så spelar man

- Den som ansluter först blir **värd** och startar rundan från mobilen. På Apple TV går det också
  med fjärrkontrollen, på webben med Enter.
- Mobilen visar dina 20 zombier i ett rutnät. **Dra fingret** över rutnätet för att välja en zombie
  (den markeras på TV:n) och **tryck på en förmåga** för att ge den till den valda zombien.
- **✕** uppe till höger avslutar: *Bye bye* gör att alla dina kvarvarande zombier stinkbombar, och
  värden kan också avsluta rundan för alla. På Apple TV avslutar Menu-knappen rundan, på webben Esc.
- Mellan rundorna visar resultatskärmen en liten QR-kod för nya spelare, och värden kan trycka
  **Visa QR-kod** för att gå tillbaka till lobbyn (Menu på fjärrkontrollen, Esc på webben).
- Zombierna väntar på kryptans platta tills du gör ditt första drag.
- Plocka **hjärnor** på banan för att få fler förmågor. Fall från för hög höjd och sörjan på botten
  är dödliga. En runda är 4 minuter, och den som räddar flest vinner.

| Förmåga | Vad den gör |
|---|---|
| Gnagare | Tuggar sig vågrätt genom jord |
| Grävare | Gräver rakt ner |
| Armbro | Bygger en stigande bro av sina armar |
| Hjärnlös | Står still och vänder alla som kommer, även motståndarnas |
| Stinkbomb | Exploderar efter 3 sekunder och tar med sig jord och zombier i närheten; andra tända bomber i smällen går också av |
| Klättrare | Klättrar uppför väggar i stället för att vända (behåller förmågan) |
| Svepning | Svävar ner på sin likduk och klarar alla fall (behåller förmågan) |
| Hackare | Hackar en sluttande tunnel framåt och nedåt |

Grå sten går inte att gräva i. Testa utan mobiler på webben: **L** lägger till en muspelare,
**1–8** väljer förmåga och klick använder den.

## Ljud och musik

Ljudfilerna ligger i `assets/audio/` och används av båda versionerna. Saknas en fil blir det bara
tyst där.

- `sfx/<namn>.mp3`: ljudeffekterna, gjorda med ElevenLabs. Prompter, längder och ljudnivå (`level`,
  medelnivå i dB) står i `assets/audio/sfx.json`. Med `ELEVENLABS_API_KEY` i miljön eller i en `.env`
  i projektroten skapar `npm run sfx` de ljud som saknas, och `npm run sfx -- --force explode` gör
  om ett ljud. ElevenLabs original sparas i `sfx-raw/`, och spelets filer görs från dem med jämnade
  nivåer (det kräver ffmpeg). `npm run sfx -- --levels` justerar bara nivåerna igen, utan att anropa
  ElevenLabs.
- `sfx/win.mp3`: vinstjingeln, från Suno.
- `music/lobby.mp3` och `music/game.mp3`: musiken, från Suno. Den loopar och tonas över vid byte.

Webbläsare spelar inget ljud förrän någon har tryckt på sidan, så lobbyn visar
"TRYCK PÅ EN TANGENT FÖR LJUD" tills dess.

## Hur det hänger ihop

```
core/      Spelkärnan i TypeScript: regler, banor, grafik, lobby. Byggs till dist/core.js.
web/       Node-server: spelskärmen (/), mobilsidan (/m) och vidarebefordran över WebSocket.
AppleTV/   Swift-skal: kör dist/core.js i JavaScriptCore, visar bilden och har egen server för mobilerna.
phone/     Mobilsidan, som båda versionerna använder.
tools/     sim.ts: kör rundor utan skärm, mäter balansen och sparar skärmbilder (npm run sim).
```

Spelreglerna finns bara i `core/`, så webben och Apple TV beter sig alltid likadant.
Kärnan rör aldrig nätverket själv: skalen skickar in meddelanden och hämtar ut det som ska skickas
(`drainOutbox`).

Portar: webben använder 47800. Apple TV använder 47800 (sidan) och 47801 (WebSocket).

## Ikoner

`npm run icon` ritar ikonerna med spelets egen pixelgrafik: Apple TV-ikonen i tre lager (natthimmel,
zombier och titel), Top Shelf-bilderna i `AppleTV/Assets.xcassets`, och `web/public/icon.png` som
webben och mobilsidan visar som flikikon och hemskärmsikon.

## Produktvideo

`npm run video` gör en cirka en minut lång produktvideo med riktigt spelande i 1920 × 1080 och
60 bilder/s: `dist/video/zombiings.mp4`. En datorspelare (`tools/video/bot.ts`) spelar rundorna,
och skriptet letar själv fram bra ögonblick för varje förmåga och zoomar in på dem. Mobilen visas
bredvid TV-bilden (skärmdumpar av den riktiga mobilsidan från Chrome). Ljudet är spelets egna
effekter, Suno-musiken och en svensk speaker från ElevenLabs (Eleven v4), som skapas med
`npm run video:vo` (behöver `ELEVENLABS_API_KEY`). Manuset finns i `tools/video-vo.mjs`.

Skärmdumparna ovan görs om med `npm run screenshots` (`docs/screenshots/`). Bilden med mobilen
är en bildruta ur produktvideon.

## Licens

Koden och pixelgrafiken: [MIT](LICENSE). Ljudfilerna i `assets/audio` är gjorda med Suno (musik)
och ElevenLabs (ljudeffekter) och omfattas av de tjänsternas villkor, inte av MIT-licensen.
