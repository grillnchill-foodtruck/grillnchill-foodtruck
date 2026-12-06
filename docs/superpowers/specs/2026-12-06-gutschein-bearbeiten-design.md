# Aktionscodes bearbeiten und reaktivieren

Stand 06.12.2026. Abgestimmt mit Pasquale für Kubi und die Admins.

## 1. Ziel

Kubi und die Admins können einen Aktionscode nach dem Anlegen ändern und einen abgelaufenen oder aufgebrauchten Code wieder einschalten. Anlass: UNI15 ist seit dem 31.10.2026 abgelaufen und gilt nur in der App. Kubi will ihn mit neuem Ende wieder anbieten, auch auf der Website.

Heute kann das Admin-Tool einen Code nur anlegen, pausieren, aktivieren, löschen und als eingelöst markieren. „Aktivieren“ hilft bei einem abgelaufenen Code nicht, weil die Laufzeit bleibt.

## 2. Entscheidungen

| Frage | Entscheidung |
|---|---|
| Welche Codes | Nur Aktionscodes: alles, was im Admin angelegt wurde, und GRILL5. Geschenkgutscheine, Bonus-Codes und Empfehlungscodes bleiben unverändert, weil für sie eigene Regeln gelten. |
| Was sich ändern lässt | Alles außer dem Code selbst: Art, Wert, Rabatt-Deckel, Mindestbestellwert, Gültig ab, Gültig bis, Einlösungen gesamt, Einlösungen pro Kunde, Abholung oder Lieferung, Nur in der App, Kombinierbar, Notiz. |
| Zähler beim Reaktivieren | Zählen weiter. Einlösungen gesamt und je Kunde bleiben, die Limits gelten weiter. Für mehr Einlösungen erhöht Kubi das Limit. |
| Oberfläche | Ein Blatt je Code mit denselben Feldern wie beim Anlegen, vorausgefüllt. „Reaktivieren“ öffnet dasselbe Blatt mit Fokus auf dem Feld, das den Code sperrt. |
| Rechte | Alle Admins, wie beim Anlegen. |

## 3. Was ein Aktionscode ist

Ein Eintrag im Store `vouchers` unter `c:<CODE>`, der keines dieser Kennzeichen trägt:

- `giftcard: true` (gekaufter Geschenkgutschein, `lib/geschenk.js`)
- `kind: 'bonus'` (Black-Week-Bonus, `lib/geschenk.js`)
- `referral: true` (Empfehlungscode aus einem Kundenkonto, `account.js`)

Die festen Einträge der Übersicht (`system: true`, zum Beispiel WM) liegen nicht im Store und sind nie bearbeitbar. Die Regel steht an einer Stelle im Server (`bearbeitbar(v)`), die Liste liefert sie je Eintrag als `bearbeitbar` mit, die Oberfläche zeigt danach den Knopf.

## 4. Server: Aktion `update` in `netlify/functions/vouchers-admin.js`

**Eingabe:** `{ action: 'update', code, voucher: { type, value, maxDiscount, minOrder, validFrom, validUntil, maxUses, maxPerCustomer, oncePerCustomer, combinable, mode, appOnly, note }, reaktivieren?: true }`.

**Prüfen:** Dieselben Regeln wie `create`. Die Prüfung der Felder zieht in eine gemeinsame reine Funktion `felderAus(inV)` in `netlify/functions/lib/gutschein-felder.js`, die `create` und `update` beide nutzen. Sie liefert entweder die bereinigten Felder oder `{ error, hint }` mit den heutigen Codes und Texten (`bad_value`, `bad_dates`). Zusätzlich müssen `validFrom` und `validUntil` leer oder genau `JJJJ-MM-TT` mit gültigem Kalendertag sein, sonst `bad_dates` mit Hinweis „Datum bitte als JJJJ-MM-TT.“

**Wirkung:**

- Die Felder aus der Eingabe ersetzen die gespeicherten.
- Unverändert bleiben `code`, `uses`, `usedBy`, `createdAt`, `createdBy`, die Einlöse-Felder (`lastRedeemedAt`, `manualRedeemedAt`, `redeemedVia`) und die Zähler je Kunde (`n:<CODE>:…`).
- Neu gesetzt werden `editedAt` und `editedBy`.
- `active` bleibt, wie es ist. Mit `reaktivieren: true` wird es `true`.
- Der zwischengespeicherte Stand der Auswertung (`stat:<CODE>`) wird gelöscht, damit die Auswertung mit den neuen Limits rechnet.

**Reaktivieren:** Mit `reaktivieren: true` muss der Code nach dem Speichern einlösbar sein. Sonst lehnt der Server ab und schreibt nichts:

- `validUntil` liegt vor heute (Berliner Datum): 400 `noch_abgelaufen`, Hinweis „Bitte ein neues Ende ab heute wählen.“
- Der Code war abgelaufen (gespeichertes `validUntil` vor heute) und das neue `validUntil` ist leer: 400 `ende_fehlt`, Hinweis „Bitte ein neues Ende wählen. Ohne Ende geht über Bearbeiten.“ Geprüft wird vor `noch_abgelaufen`. Ein Code ohne Ablauf (zum Beispiel nur aufgebraucht) braucht kein Datum. Einen abgelaufenen Code ganz ohne Ende freizugeben geht über „Bearbeiten“ (Gültig bis leer) und dann „Aktivieren“.
- `maxUses > 0` und `uses >= maxUses`: 400 `noch_aufgebraucht`, Hinweis „Bisher N eingelöst. Neues Limit über N oder 0 für unbegrenzt.“

Ein Start in der Zukunft ist erlaubt, der Code steht dann als „Geplant“ in der Liste.

**Schreiben ohne verlorene Einlösung:** `send-email` zählt Einlösungen im selben Eintrag hoch. Das Speichern liest den Eintrag mit `getWithMetadata`, wendet die Felder an und schreibt mit `onlyIfMatch` auf den gelesenen ETag. Schlägt das fehl, liest es neu und wendet dieselben Felder auf den frischen Stand an, höchstens dreimal, danach 409 `parallel` mit Hinweis „Gerade gleichzeitig geändert. Bitte noch einmal speichern.“ Ohne ETag (lokaler Speicher) schreibt es ohne Bedingung.

Bekannte Grenze: `send-email` selbst schreibt ohne Bedingung. Fällt dessen Lesen und Schreiben genau um ein Speichern im Admin, kann es die Änderung überschreiben. Das gilt heute schon für „Pausieren“. Das Admin-Tool lädt die Liste nach jedem Speichern neu und zeigt den echten Stand.

**Keine Änderung:** Sind alle Felder gleich und ist `reaktivieren` nicht gesetzt, antwortet der Server 200 `{ ok: true, unveraendert: true }` und schreibt nichts, auch kein Protokoll.

**Protokoll:** Eine Zeile im Admin-Protokoll (`auditLog`, Aktion „Gutschein“) mit allen geänderten Feldern, Vorher und Nachher, zum Beispiel `Reaktiviert: UNI15: Gültig bis 31.10.2026 → 31.12.2026; Nur App ja → nein`. Ohne `reaktivieren` beginnt sie mit `Geändert:`. Feldnamen wie im Formular, Datumswerte als TT.MM.JJJJ, leeres Datum als „offen“.

**Antwort:** 200 `{ ok: true, voucher }` (ohne `usedBy`).

**Fehler:**

| Fall | Antwort |
|---|---|
| Code unbekannt | 404 `not_found` |
| Geschenk-, Bonus- oder Empfehlungscode | 403 `nicht_bearbeitbar` |
| Feld ungültig | 400 `bad_value` bzw. `bad_dates`, Hinweis wie beim Anlegen |
| Reaktivieren, abgelaufen ohne neues Ende | 400 `ende_fehlt` |
| Reaktivieren, noch abgelaufen | 400 `noch_abgelaufen` |
| Reaktivieren, noch aufgebraucht | 400 `noch_aufgebraucht` |
| Dreimal gleichzeitig geändert | 409 `parallel` |
| Nicht angemeldet | 401 wie heute |

## 5. Admin-Oberfläche (`admin.html`, Tab „Gutscheine“)

**Status in der Liste:** Die Reihenfolge der Prüfung wird Abgelaufen, Aufgebraucht, Pausiert, Geplant, Aktiv. Heute steht „Pausiert“ zuerst, und ein aufgebrauchter Code, den `send-email` von selbst pausiert, erscheint deshalb als „Pausiert“.

**Knöpfe an der Karte** eines bearbeitbaren Codes:

- „Bearbeiten“ für jeden Status.
- Bei „Abgelaufen“ und „Aufgebraucht“ ersetzt „Reaktivieren“ den Knopf „Aktivieren“. Bei „Pausiert“ bleibt „Aktivieren“.
- „Löschen“ bleibt.

Geschenk-, Bonus- und Empfehlungscodes zeigen keinen Bearbeiten-Knopf.

**Blatt:** im Muster der vorhandenen Blätter des Admin-Tools (`bf-ov`/`bf-sheet`).

- Titel „UNI15 bearbeiten“ bzw. „UNI15 reaktivieren“. Der Code steht im Titel und lässt sich nicht ändern.
- Darunter eine leise Zeile mit dem Stand: Einlösungen, Kunden, angelegt von und am, zuletzt geändert von und am.
- Die Felder wie beim Anlegen, vorausgefüllt: Art (Festbetrag oder Prozent), Wert, Rabatt-Deckel (nur bei Prozent), Mindestbestellwert, Einlösungen gesamt, Gültig ab, Gültig bis, Abholung oder Lieferung, Nur in der App, Einlösungen pro Kunde, Kombinierbar, Notiz.
- Bei GRILL5 ein Hinweis in Bernstein: „Die Bedingungen von GRILL5 stehen auch in den AGB. Änderst du Wert oder Limits, sag Pasquale Bescheid.“
- Knopf „Speichern“ bzw. „Reaktivieren“.

**Reaktivieren:**

- Abgelaufen: „Gültig bis“ ist leer und hat den Fokus. Darunter in Bernstein: „Abgelaufen am 31.10.2026. Neues Ende wählen.“
- Aufgebraucht: „Einlösungen gesamt“ hat den Fokus. Darunter in Bernstein: „Bisher N eingelöst. Neues Limit über N oder 0 für unbegrenzt.“
- Ist beides der Fall, stehen beide Hinweise da, der Fokus liegt auf „Gültig bis“.

**Rückmeldung:**

- Erfolg: Blatt zu, Toast „Gespeichert“ bzw. „UNI15 ist wieder aktiv“ (bei Start in der Zukunft „UNI15 startet am TT.MM.JJJJ“), Liste lädt neu.
- `unveraendert`: Toast „Nichts geändert“, Blatt zu.
- Feldfehler (`bad_value`, `bad_dates`, `ende_fehlt`, `noch_abgelaufen`, `noch_aufgebraucht`): Hinweis des Servers am betroffenen Feld, Blatt bleibt offen.
- `parallel` und Netzfehler: Toast, Blatt bleibt offen mit den Eingaben.

**Bedienung:** Schließen über das X, Escape und Tippen neben das Blatt, ohne Rückfrage. Tippflächen mindestens 44 px. Rot nur für Fehler, Hinweise in Bernstein. Keine Inline-Handler (CSP), Klicks über `data-*` und den vorhandenen Klick-Verteiler des Tabs.

## 6. Tests

Neues Testskript `werkzeug/gutschein-bearbeiten-test.js` mit Speicher im Arbeitsspeicher (mit ETag und `onlyIfMatch`):

- `felderAus`: gleiche Ergebnisse wie die bisherige Prüfung in `create` (Grenzen für Prozent und Betrag, Daten, Limits, Notiz).
- `update` ändert die Felder und lässt `uses`, `usedBy`, `createdAt`, `createdBy` und die Zähler je Kunde unverändert.
- Geschenk-, Bonus- und Empfehlungscode: 403 `nicht_bearbeitbar`, nichts geschrieben.
- Reaktivieren eines abgelaufenen Codes mit leerem Ende: 400 `ende_fehlt`, mit altem oder gestrigem Ende `noch_abgelaufen`, nichts geschrieben. Mit neuem Ende: aktiv.
- Reaktivieren eines aufgebrauchten Codes ohne höheres Limit: 400 `noch_aufgebraucht`. Mit höherem Limit: aktiv.
- Keine Änderung: `unveraendert`, kein Protokoll.
- Protokolltext mit Vorher und Nachher.
- Gleichzeitige Einlösung zwischen Lesen und Schreiben: der zweite Versuch übernimmt den frischen Zähler, keine Einlösung geht verloren. Dreimal Konflikt: 409 `parallel`.
- `voucher-check` nach dem Bearbeiten: UNI15 mit `appOnly: false` ist im Browser gültig, mit `appOnly: true` kommt `app_only`. Nach Reaktivieren mit neuem Ende ist er wieder gültig.
- `list` liefert `bearbeitbar` richtig.

Dazu laufen alle vorhandenen Testskripte unter `werkzeug/` unverändert grün, vor allem die Gutschein-, Geschenk-, Sicherheits- und CSP-Tests.

Sichtprüfung des Blatts im Browser bei 375 px und in Rechnerbreite: Bearbeiten, Reaktivieren bei abgelaufen und bei aufgebraucht, Feldfehler, GRILL5-Hinweis.

## 7. Auslieferung

- Branch `gutschein-bearbeiten` von `origin/main`, im Worktree `~/Downloads/grillnchill-gutschein`.
- `sw.js` `CACHE_VERSION` von `gnc-v240` auf `gnc-v241`, danach `node werkzeug/seiten-bauen.js` und `node werkzeug/csp-test.js`.
- Push auf `main` nur mit Pasquales OK. Der Push geht sofort live.
- Danach reaktiviert Kubi UNI15 selbst im Admin, mit neuem Ende und „Nur in der App“ aus.

## 8. Nicht in diesem Teil

Code umbenennen. Zähler zurücksetzen. Geschenk-, Bonus- und Empfehlungscodes bearbeiten. `send-email` auf bedingtes Schreiben umstellen.
