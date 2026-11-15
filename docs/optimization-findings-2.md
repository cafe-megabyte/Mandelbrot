# Optimierungs-Fundstellen, Runde 2 (Rechenkern und Scheduler)

Stand 15. November 2026, Commit `8dec1be`. Fortsetzung von
[optimization-findings.md](optimization-findings.md). Frage: Geht es noch
schneller, ohne ungenauer zu rechnen, oder ist das Limit erreicht?

**Umsetzung (15. November 2026):** T1 (2⁻¹⁶, mit Index-Test und Band pro
Pixel), S1 (`setupRatio` 4) und P7 (einschließlich billiger BLA-Prüfung) sind
umgesetzt; 4K gesamt 192,8 s → 86,9 s (Median aus drei Läufen). Ergebnisse
und Abweichungen vom Vorschlag in [NOTES.md](NOTES.md), Abschnitt
„November 2026 round 2“. P6 ist gemessen (≈ 5 % in DD-lastigen Regionen),
aber nicht umgesetzt; B1 und P8 sind nicht umgesetzt.

Die Zahlen unten stammen aus Prototypen in Scratch-Kopien des Kerns. Patches und Messskripte liegen unter
`build/internal/optimization-analysis-2/` (nicht versioniert, `make clean`
löscht sie). Status pro Fundstelle:

- **gemessen** – am unveränderten Produktionscode gemessen
- **Prototyp** – in einer Scratch-Kopie umgesetzt, gebaut, gemessen und Pixel verglichen
- **Hypothese** – begründet, aber nicht umgesetzt
- **verworfen** – als Prototyp gemessen, ohne Gewinn

## 1. Kurzfassung

Das Limit ist nicht erreicht. Die verbleibenden Hebel liegen aber nicht in den
Rechenschleifen, sondern an zwei Stellen, an denen mehr gerechnet wird, als das
Bild braucht: einer festen Fehlertoleranz, die etwa 2¹⁴-mal strenger ist als
der Palettenindex verlangt, und einem Scheduler, der den Referenzaufbau als
Pixelkosten zählt.

| Nr. | Fundstelle | Status | Wirkung |
| --- | --- | --- | --- |
| T1 | Fehlertoleranz am Ergebnis ausrichten (2⁻¹⁶ statt 2⁻³⁰/2⁻³²) | Prototyp | 4K gesamt 204 s → 150 s; branch29 2,8×, stern-explosion 2,5×, seahorse-24 1,9× |
| S1 | Kachelgröße nach Aufbaukosten wählen | gemessen | cusp38 37,5 s → 9,8 s; branch29 40 s → 33 s; links-ring wird mit großen Kacheln langsamer |
| P6 | FMA-Zweierprodukt für Double-Double (Relaxed SIMD) | Prototyp | seahorse-24, branch29 −10 bis −13 %, bitgleich |
| P7 | Störungskern: Bahnzustand in Registern, Zähler über einen Takt | Hypothese | geschätzt 1,2–1,5× auf den Kern, bitgleich |
| P8 | Double-Double-Störung verschränken (heute skalar, ~28 ns) | Hypothese | branch29 einige Prozent; nach T1 klein |
| B1 | BLA-Tabellen lokaler Referenzen erst bei Bedarf bauen | Prototyp | bitgleich, Gewinn im Messrauschen (< 5 %) |
| M10 | Innenpixel-Zertifikat pro Pixel (anziehende Kugel) | verworfen | trifft 0–4 % der schwarzen Pixel |
| D1 | Direkte Double-Iteration mit Fehlerschranke als Vorstufe | verworfen | lohnt nur bis etwa 2⁻³⁰ |

T1 und S1 sind nicht gemeinsam gemessen. T1 ändert das numerische Kriterium
und braucht eine Entscheidung (Abschnitt 4).

## 2. Messgrundlage

Node 26.13.1 / V8, Apple M6 (virtuell), 6 logische Kerne.

- **Vollbild:** `tests/measure-regions.mjs`, 3840 × 2160, 5 Worker, ein Bild
  pro Region, kein Median.
- **Stichprobe:** ein Thread, jede 17. Wurzelkachel (30 von 510, 491 520
  Pixel) mit der Produktions-Warteschlange; die dabei aufgezeichnete
  Kachelfolge wird für jede Variante identisch wiederholt. Pixel werden
  byteweise verglichen.
- **Streuung:** identische Läufe weichen um etwa ±10 % voneinander ab.
  Unterschiede darunter sind nicht belegt.
- **Hashes:** Zwei identische Basisläufe liefern für branch29 und seahorse-24
  verschiedene Vollbild-Hashes (24 720 gegen 24 131 Kacheln), weil die adaptive
  Aufteilung vom Timing abhängt. Ein abweichender Vollbild-Hash belegt dort
  keine Änderung; maßgeblich ist der Vergleich bei fester Kachelfolge.

Vollbild, Basis gegen T1 (Regionen ab 1 s):

| Region | e | Basis s | T1 s | Faktor | Hash |
| --- | ---: | ---: | ---: | ---: | --- |
| branch29 | −39 | 40,36 | 14,56 | 2,77 | abweichend* |
| cusp38 | −48 | 37,47 | 34,81 | 1,08 | gleich |
| cusp32 | −43 | 26,79 | 22,55 | 1,19 | gleich |
| links-ring | −42 | 26,61 | 24,38 | 1,09 | gleich |
| seahorse-24 | −34 | 26,17 | 14,16 | 1,85 | abweichend* |
| elefant | −37 | 23,69 | 21,07 | 1,12 | gleich |
| cusp24 | −34 | 5,75 | 4,87 | 1,18 | gleich |
| preperiodic-1600 | −1610 | 4,49 | 4,23 | 1,06 | gleich |
| seahorse-18 | −28 | 4,28 | 2,74 | 1,56 | abweichend* |
| stern-explosion | −64 | 2,06 | 0,82 | 2,52 | abweichend* |
| boundary-400 | −410 | 1,69 | 1,70 | 0,99 | gleich |
| preperiodic-400 | −410 | 1,05 | 1,00 | 1,05 | gleich |
| drei-kern-samen | −35 | 1,01 | 0,81 | 1,25 | abweichend* |
| übrige 12 Regionen | | 2,38 | 2,39 | 1,00 | gleich |
| **gesamt** | | **203,8** | **150,1** | **1,36** | 20 von 25 gleich |

\* Bei fester Kachelfolge bytegleich (Abschnitt 4).

Der Hash von elefant stimmt auch mit dem historischen Wert in
[baseline-4k.md](baseline-4k.md) überein.

## 3. Wohin die Zeit geht

Sechs Regionen tragen 181 s von 204 s (89 %). Kosten pro Einheit, aus den
Stichproben per nichtnegativer Regression über die Kacheln geschätzt (die
Merkmale sind teils kollinear; cusp32 ist schlecht erklärt):

| Region | Störung (Double) | DD direkt | DD-Störung | Festkomma | Referenzaufbau |
| --- | ---: | ---: | ---: | ---: | ---: |
| cusp32 | 68 % (3,1 ns) | 22 % | – | – | Rest |
| elefant | 59 % (2,4 ns) | 21 % (8,2 ns) | – | – | 19 % |
| links-ring | 56 % (2,5 ns) | 17 % (5,7 ns) | – | – | 25 % |
| cusp38 | 19 % (2,7 ns) | 5 % (7,4 ns) | – | – | 76 % |
| branch29 | gering | 41 % (8,5 ns) | 25 % (27,6 ns) | 18 % (130 ns) | 11 % |
| seahorse-24 | 27 % (2,5 ns) | 48 % (7,2 ns) | 8 % (30,7 ns) | 2 % (119 ns) | 11 % |

Zum Vergleich: Der flache SIMD-Kern kostet 0,3–0,5 ns pro Iteration.

Anteil der Störungsiterationen nach Ausgang des Pixels (instrumentierte Kopie):

| Region | endet schwarz | entkommt | wird unsicher (verlorene Arbeit) |
| --- | ---: | ---: | ---: |
| cusp32 | 49 % | 46 % | 5 % |
| elefant | 57 % | 36 % | 7 % |
| links-ring | 36 % | 55 % | 9 % |
| cusp38 | 54 % | 41 % | 6 % |
| seahorse-24 | 65 % | 5 % | 30 % |
| branch29 | 0 % | 44 % | 56 % |

## 4. T1 – Fehlertoleranz am Ergebnis ausrichten (Prototyp)

### Befund

Drei Stufen brechen mit einer festen relativen Toleranz ab und reichen das
Pixel an die nächste, teurere Stufe weiter:

| Stufe | Stelle | Toleranz |
| --- | --- | --- |
| Störung in Doubles | `perturb_finish`, `perturb_lanes_step` | Fehler < 2⁻³⁰·\|z\| |
| DD direkt | `dd_pixel_impl`, `dd_batch_step` | Fehler ≤ 2⁻³²·\|z\| |
| DD-Störung | `dd_perturb_pixel` | Fehler < 2⁻³⁰·\|z\| |

Die Ausgabe ist ein Palettenindex `floor(96·(n + 1 − log2(½·log2 m)))` mit der
Escape-Magnitude m = |z|² > 4. Dessen Ableitung nach m ist
96 / (m·ln m·ln 2) ≤ 25. Eine relative Schranke ε auf |z| verschiebt den
Index also um höchstens etwa 200·ε:

| Toleranz | Unsicherheit von m | Unsicherheit des Index | Anteil Pixel, deren Intervall eine ganze Zahl überspannt |
| --- | ---: | ---: | ---: |
| 2⁻³⁰ | 7,5·10⁻⁹ | 1,9·10⁻⁷ | 0,00004 % |
| 2⁻²⁴ | 4,8·10⁻⁷ | 1,2·10⁻⁵ | 0,0024 % |
| 2⁻²⁰ | 7,6·10⁻⁶ | 1,9·10⁻⁴ | 0,038 % |
| 2⁻¹⁶ | 1,2·10⁻⁴ | 3,1·10⁻³ | 0,61 % |
| 2⁻¹² | 2,0·10⁻³ | 4,9·10⁻² | 9,8 % |

Die Werte gelten für ein Pixel genau an der Toleranzgrenze; die meisten Pixel
haben deutlich kleinere Schranken.

### Messung

Stichprobe bei fester Kachelfolge, nur die Double-Störung gelockert (ms; in
Klammern DD-Iterationen in Millionen):

| Region | 2⁻³⁰ (Basis) | 2⁻²⁴ | 2⁻²⁰ | 2⁻¹⁶ |
| --- | ---: | ---: | ---: | ---: |
| seahorse-24 | 6124 (351) | 5010 (183) | 4483 (111) | 4054 (66) |
| branch29 | 8684 (362) | 7532 (212) | 7069 (147) | 6701 (102) |
| elefant | 6322 (133) | 5481 (17) | 5379 (4) | 5341 (1) |

Alle drei Stufen auf 2⁻¹⁶ (`tolerance-all-stages.patch`):

| Region | Basis ms | T1 ms | Faktor | Pixelvergleich |
| --- | ---: | ---: | ---: | --- |
| branch29 | 8881 | 3461 | 2,57 | bytegleich |
| seahorse-24 | 5837 | 3065 | 1,90 | bytegleich |
| seahorse-18 | 1064 | 653 | 1,63 | bytegleich |
| stern-explosion | 515 | 201 | 2,56 | bytegleich |
| links-ring | 6107 | 4229 | 1,44 | bytegleich |
| drei-kern-samen | 278 | 201 | 1,38 | bytegleich |
| cusp32 | 4894 | 4130 | 1,18 | bytegleich |
| cusp38 | 5494 | 4712 | 1,17 | bytegleich |

Das sind 8 × 491 520 Pixel ohne eine einzige Abweichung; elefant ist mit der
gelockerten Double-Stufe in der Stichprobe und mit allen drei Stufen als
Vollbild bytegleich. Im Vollbild sinken die DD-Rückfälle (Pixel) so:

| Region | DD-Rückfälle Basis → T1 | Festkomma-Rückfälle Basis → T1 |
| --- | --- | --- |
| branch29 | 3 420 571 → 761 746 | 65 762 → 17 654 |
| seahorse-24 | 2 918 100 → 541 815 | 6 406 → 896 |
| seahorse-18 | 2 307 789 → 400 689 | 4 098 → 546 |
| drei-kern-samen | 682 211 → 19 136 | 20 → 0 |
| elefant | 368 828 → 1 652 | – |
| links-ring | 327 368 → 3 110 | – |
| cusp32 | 229 348 → 2 746 | – |
| cusp38 | 209 127 → 224 | – |

Die Bilder bleiben gleich, weil der tatsächliche Fehler weit unter der
bewiesenen Schranke liegt.

### Vorschlag

Nicht einfach die Konstante ändern, sondern das Ergebnis zertifizieren:

1. **Während der Bahn** bleibt eine grobe Obergrenze (etwa 2⁻¹⁶·|z|). Sie muss
   nur sicherstellen, dass die Escape-Entscheidung jedes Schritts gewiss ist.
   Dafür muss das Band, in dem `perturb_margin` entscheidet, breiter sein als
   die Unsicherheit von m: (2|z| + e)·e ≤ 1,3·10⁻⁴, der Prototyp nutzt 10⁻³
   statt 10⁻⁷.
2. **Am Escape** wird U = e·(2|z| + e) nach außen gerundet und geprüft, ob der
   Nachkommateil von 96·smooth in (25·U + δ, 1 − 25·U − δ) liegt, δ für die
   Rundung der Farbformel. Wenn ja, ist der Index beweisbar derselbe wie bei
   exakter Rechnung für dieses c. Wenn nein, geht das Pixel wie bisher in die
   nächste Stufe.
3. **Schwarze Pixel** ändern sich nicht: Jeder Schritt bleibt als „nicht
   entkommen" zertifiziert.

Das ist eine stärkere Aussage als heute. Die Toleranz 2⁻³⁰ garantiert den
Index nicht, sie macht eine Abweichung nur unwahrscheinlich.

### Offen

- Der Prototyp ändert nur Konstanten. Der Index-Test fehlt.
- Der Beweis an `perturb_margin` setzt „|z|² innerhalb 10⁻⁷ von 4" voraus; die
  Konstanten sind für ein Band von 10⁻³ neu herzuleiten. DD direkt hat einen
  exakten Randtest ohne festes Band und braucht das nicht.
- Die Festkomma-Stufe (2⁻⁴⁸, dann mehr Präzision) ist unverändert und nicht
  untersucht.
- 2⁻¹⁶ ist nicht abgestimmt. 2⁻²⁰ bringt in seahorse-24 schon den größeren
  Teil (Tabelle oben).
- **Entscheidung nötig:** [NOTES.md](NOTES.md) schließt gelockerte Toleranzen
  aus. T1 lockert die interne Genauigkeit von |z|, verschärft aber die
  Aussage über das Ergebnis.

## 5. S1 – Kachelgröße nach Aufbaukosten (gemessen)

`createTileQueue` teilt eine Kachel, sobald `costPerPixel · Pixel` das Ziel von
12 ms überschreitet. `costPerPixel` enthält den Referenzaufbau der Kachel
(Festkomma-Bahn, Reihe, Zertifikat, BLA-Tabellen). Jede Teilung verdoppelt
diesen Aufbau, erhöht damit die gemessenen Kosten pro Pixel und löst weitere
Teilungen aus, bis zur Untergrenze von 256 Pixeln. Der Schätzer
`max(sample, 0,85·alt)` steigt sofort und fällt langsam.

Stichprobe, Untergrenze variiert (ms, zwei Läufe):

| Region | 256 (heute) | 1024 | 4096 | 16384 |
| --- | ---: | ---: | ---: | ---: |
| cusp38 | 4618 / 7831 | 4749 / 4809 | 2386 / 2410 | 2986 / 3040 |
| branch29 | 8481 / 8774 | 7944 / 8111 | 7779 / 8024 | 9093 / 9012 |
| elefant | 6321 / 6389 | 5857 / 6156 | 5971 / 6063 | 6418 / 6405 |
| links-ring | 5166 / 5687 | 5609 / 5780 | 6984 / 7089 | 9782 / 9742 |

Vollbild mit Untergrenze 4096 (Produktions-WASM, nur `minimumTilePixels`
geändert):

| Region | Basis s | 4096 s | Kacheln | Hash |
| --- | ---: | ---: | --- | --- |
| cusp38 | 37,47 | 9,79 | 20 050 → 1 995 | gleich |
| branch29 | 40,36 | 32,56 | 24 720 → 1 995 | abweichend (wie zwischen zwei Basisläufen) |

Befunde:

- cusp38 verbringt 76 % der Zeit im Referenzaufbau von rund 20 000 Kacheln.
- Dieselbe Arbeit dauerte in der cusp38-Stichprobe 4,6 s oder 7,8 s (659 gegen
  1000 Aufträge), je nachdem, ob ein früher langsamer Auftrag die Aufteilung
  angestoßen hat. Das Verhalten ist bistabil.
- Eine pauschal höhere Untergrenze ist falsch: links-ring wird mit 4096 Pixeln
  25–35 % langsamer, weil kleine Kacheln dort mehr Schwarz-Zertifikate
  (284 160 gegen 225 280 Pixel) und längere Reihen liefern (1049 gegen
  1680 Mio. Störungsiterationen).

Vorschlag: Der Worker meldet Aufbauzeit und Pixelzeit getrennt. Die
Warteschlange teilt nur, wenn die erwartete Ersparnis an Pixelarbeit den
zusätzlichen Aufbau übersteigt, zum Beispiel über laufende Mittel der
Kosten pro Pixel je Größenklasse. Tiefe Aufträge werden ohnehin durch
Beenden des Workers abgebrochen; das 12-ms-Ziel dient der Anzeige, nicht dem
Abbruch. Die Genauigkeit ändert sich nicht, jedes Pixel bleibt zertifiziert.

## 6. P6 – FMA-Zweierprodukt (Prototyp)

`dd_multiply` und `dl_multiply` bestimmen den Rundungsfehler von a·b mit dem
Veltkamp/Dekker-Split (17 Operationen). `fma(a, b, −p)` liefert denselben Wert
exakt, solange nichts unterläuft. Prototyp mit `f64x2.relaxed_madd`
(`fma-two-product.patch`, Bau mit `-mrelaxed-simd`), Stichprobe in ms, zwei
Läufe:

| Region | Basis | FMA | Pixel |
| --- | ---: | ---: | --- |
| seahorse-24 | 6234 / 6410 | 5476 / 5519 | bytegleich |
| branch29 | 8716 / 9005 | 7938 / 7962 | bytegleich |
| cusp38 | 5607 / 5722 | 5567 / 5325 | bytegleich |

Einschränkungen:

- `relaxed_madd` darf fusionieren, muss aber nicht. Ohne Fusion ist das
  Ergebnis falsch. Nötig sind eine dritte WASM-Variante und ein Laufzeittest
  mit bekannten Werten, der die Variante nur bei echter Fusion zulässt.
- Die Browser-Unterstützung für Relaxed SIMD ist nicht geprüft; Node 26
  übersetzt das Modul.
- [NOTES.md](NOTES.md) schließt ungeprüftes Relaxed SIMD und FMA aus. Hier
  wäre es geprüft, aber es bleibt eine Entscheidung.
- Nach T1 schrumpft der DD-Anteil und damit der Nutzen.

## 7. P7 – Störungskern (Hypothese)

Nach T1 dominiert die Double-Störung in fast allen teuren Regionen. Sie kostet
2,4–3,0 ns pro Bahn-Iteration, der flache Kern 0,3–0,5 ns.

Im WASM-Code der Hauptschleife von `perturb_batch`
(`build/internal/wasm/engine-simd.s`, Zeilen 51150–51700) stehen pro Durchlauf
über vier Bahnen:

| Befehle | Anzahl |
| --- | ---: |
| `f64x2.add` / `mul` / `sub` / `sqrt` | 40 / 34 / 4 / 4 |
| `v128.load` / `v128.store` | 24 / 14 |
| `i32.load` / `i32.store` | 13 / 4 |

Der Bahnzustand (`PerturbLanes lanes[2]`) wird über einen variablen Index
angesprochen und liegt deshalb im linearen Speicher statt in Registern. Die
Zähler n, m, computed werden pro Bahn und Iteration einzeln geführt, die
BLA-Fälligkeit pro Bahn und Iteration geprüft.

Kandidaten, alle bitgleich:

- Zwei benannte Vektorsätze als lokale Variablen statt eines indizierten Feldes.
- Ein gemeinsamer Takt wie in `render_stream`; Limit, Referenzende und
  BLA-Fälligkeit als vorab berechnetes Schleifenende statt als Prüfung pro
  Iteration.
- Die Vergleiche „|m − 4| < Band" und „m > 4" zu einem Test „m > 4 − Band"
  zusammenlegen; den Rest entscheidet der skalare Ereignispfad.

Geschätzt 1,2–1,5×. Nicht gemessen; `docs/NOTES.md` dokumentiert, dass
Umbauten in diesen großen Funktionen unerwartete Regressionen auslösen können.

## 8. Geprüft, ohne Gewinn

### B1 – BLA im lokalen Bereich

In allen sechs teuren Regionen wird kein einziger BLA-Schritt angewendet. Die
Tabellen werden trotzdem für jede lokale Referenz gebaut (`deep_finish`) und
alle 16 Schritte pro Bahn geprüft:

| Region (Stichprobe) | BLA-Prüfungen | BLA-Schritte |
| --- | ---: | ---: |
| cusp32 | 70,5 Mio. | 0 |
| elefant | 83,0 Mio. | 0 |
| links-ring | 68,7 Mio. | 0 |
| seahorse-24 | 35,5 Mio. | 0 |
| cusp38 | 19,4 Mio. | 0 |
| branch29 | 10,0 Mio. | 0 |

Ohne Tabellen und Prüfungen (`no-local-bla.patch`) sind die Pixel bytegleich.
Der Zeitgewinn liegt im Messrauschen (zwei Läufe, teils schneller, teils
langsamer, unter 5 %).

Ein bitgleicher Weg wäre, die Tabellen erst zu bauen, wenn eine notwendige
Bedingung erfüllt ist: Der Radius eines Blocks ist höchstens der seines ersten
Einzelschritts, also 2⁻⁴⁰·|2Z_m|; BLA kann nur greifen, wenn
|δ|² ≤ 2⁻⁷⁷·|Z_m|². Niedrige Priorität.

BLA greift hier nicht, weil der Linearisierungsfehler |δ|² pro Schritt in
diesem Zoombereich um viele Größenordnungen über der Rundung der Störung
liegt. Das bestätigt M9 der ersten Runde. BLA zweiter Ordnung (Restglied
|δ|³) bleibt ungeprüft.

### M10 – Innenpixel-Zertifikat pro Pixel

Idee: Bildet f_c^P eine Kugel um z_n in sich ab, bleibt die kritische Bahn
beschränkt, und das Pixel ist für jedes Limit schwarz. Die Schranke
R_{j+1} = R_j·(2|z_j| + R_j) ist dieselbe Rekursion wie die vorhandene
Fehlerschranke; die Periode P kommt aus der ersten Rückkehr der Referenzbahn
in die Nähe von 0. Prototyp im skalaren Pfad
(`interior-ball-certificate.patch`):

| Region | schwarze Pixel | zertifiziert |
| --- | ---: | ---: |
| cusp32 | 72 017 | 0 |
| links-ring | 61 532 | 0 |
| cusp38 | 50 287 | 0 |
| elefant | 124 915 | 65 |
| seahorse-24 | 69 795 | 2 949 (4 %) |
| cusp24 | 22 827 | 545 (2 %) |

Grund: Die schwarzen Pixel dieser Regionen liegen an der Spitze eines
Minibrots (Multiplikator nahe 1) oder sind Außenpunkte, die innerhalb des
Limits nicht entkommen. Das Zentrum von cusp32 entkommt bei Iteration 34 366,
das Limit ist 9216. Zudem deckt das Limit dort, wo eine Periode gefunden
wurde, nur etwa 4–6 Perioden ab. Wo Innenflächen
weit vom Rand liegen, greift bereits das Kachel-Zertifikat (cusp32: 62 % der
Stichprobenpixel).

### D1 – Direkte Double-Iteration mit Fehlerschranke

Idee: Bei mäßiger Tiefe das auf Double gerundete c direkt iterieren (Kosten
wie der flache Kern) und die Koordinatenrundung als Fehlerquelle mitführen.
Prototyp skalar, mit T1 (`direct-double-stage.patch`); Iterationen in Mio.:

| Region | e | direkt gesamt | davon nützlich | Störung vorher → nachher |
| --- | ---: | ---: | ---: | --- |
| desktop-zoom20 | −30 | 24,7 | 22,7 | 11,6 → 1,4 |
| seahorse-18 | −28 | 158,9 | 112,2 | 128,0 → 49,9 |
| cusp24 | −34 | 426,9 | 318,7 | 240,8 → 124,0 |
| elefant | −37 | 1519,3 | 727,2 | 1322,0 → 846,6 |
| seahorse-24 | −34 | 525,6 | 177,7 | 624,2 → 460,8 |

Die Pixel sind in allen fünf Regionen bytegleich zu T1. Der direkte Weg
rechnet aber jede Iteration, während die Störung per Reihe überspringt, und
gescheiterte Versuche sind verloren. Bei einem Viertel der Kosten pro
Iteration lohnt es sich bis etwa 2⁻³⁰, ist bei 2⁻³⁴ ausgeglichen und bei
2⁻³⁷ ein Verlust. Der betroffene Bereich kostet heute unter 5 s pro Bild.

## 9. Am Limit

- **Flacher SIMD-Kern:** 0,02–0,2 s pro 4K-Bild, 0,3–0,5 ns pro Iteration.
  Breitere Vektoren gibt es in WASM nicht.
- **Tiefe Zooms mit globaler Referenz:** boundary-80 bis preperiodic-1600
  liegen bei 0,3–4,5 s; Reihe und BLA überspringen dort den Großteil.
- **Parabolische Kanäle** (cusp32, links-ring, elefant): Die verbleibende
  Arbeit sind echte Iterationen bis zum Limit. Weder BLA noch das
  Kugelzertifikat kürzen sie ab.

## 10. Arbeitspakete

1. **T1 entscheiden und umsetzen:** Index-Test am Escape, breiteres Band mit
   neuem Beweis an `perturb_margin`, Toleranz abstimmen (2⁻¹⁶ bis 2⁻²⁰),
   `tests/numerical-oracle.js`, voller 4K-A/B mit Medianen.
2. **S1 Kostenmodell:** Aufbau- und Pixelzeit getrennt melden, Teilung nur bei
   erwartetem Gewinn; cusp38 und links-ring als Gegenprobe.
3. **T1 und S1 gemeinsam messen.**
4. **P7 Störungskern** als eigene Funktion umbauen, A/B aller 25 Regionen.
5. **P6 FMA** nur, wenn Relaxed SIMD in den Zielbrowsern verfügbar ist und
   der DD-Anteil nach T1 noch zählt.
6. **B1, P8** nach Bedarf.

## 11. Reproduktion

    make web
    cd build/internal/optimization-analysis-2
    # Variante bauen: Kopie von core/ und web/native/, Patch anwenden
    mkdir -p var/web && cp -R ../../../core var/ && cp -R ../../../web/native var/web/
    patch -p0 -d var < tolerance-all-stages.patch
    ./build-variant.sh "$PWD/var" "$PWD/var.wasm"
    ./build-variant.sh "$PWD/../../.." "$PWD/base.wasm"   # Basis
    # Kachelfolge der Basis aufzeichnen (jede 17. Wurzelkachel)
    WASM=$PWD/base.wasm STRIDE=17 ROWS=$PWD/rows-base node sample.mjs branch29 seahorse-24
    # Varianten auf derselben Kachelfolge, Pixel werden verglichen
    VARIANTS="base var" ./ab.sh 2 branch29 seahorse-24
    node cmpdump.mjs dump-base-branch29.bin dump-var-branch29.bin
    # Kostenanteile aus der aufgezeichneten Folge
    node fit.mjs $PWD/rows-base branch29 seahorse-24
    # Kachel-Untergrenze: MINPX=4096 STRIDE=17 node sample.mjs cusp38
    # Vollbild: node ../../../tests/measure-regions.mjs --wasm=$PWD/var.wasm \
    #   --output=<neues Verzeichnis> --image-format=hash --workers=5

`instrumentation.patch` und `interior-ball-certificate.patch` exportieren
zusätzliche `deep_stat_x_*`-Zähler; deren Namen müssen `build-variant.sh` als
weitere Argumente übergeben werden. `fma-two-product.patch` braucht
`EXTRA_CFLAGS=-mrelaxed-simd`. `build-variant.sh` und `sample.mjs` enthalten
absolute Pfade auf dieses Projektverzeichnis.
