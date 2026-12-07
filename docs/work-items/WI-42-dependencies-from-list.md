# WI-42 – GitHub-Abhängigkeiten aus der Issue-Liste statt je Item per REST

**Herkunft:** Betrieb (7. Dezember 2026), vom Maintainer freigegeben · **Abhängig von:** `main` (0.11.1) · **Branch:** `wi-42-dependencies-from-list` · **Zielversion:** nächste Minor (geändertes Verhalten bei unsichtbaren Blockern; kein DB-Schema-Wechsel, kein neues Format)

## Problem

`dependencies.*` ist ein teures Feld. `resolveDependencies` (`src/sources/github/adapter.ts`) macht dafür je Item und
Planungsschritt **zwei** REST-Aufrufe: das Issue frisch lesen (für `issue_dependencies_summary.total_blocked_by`) und
`GET …/issues/{n}/dependencies/blocked_by` (paginiert). Das Ergebnis gilt nur für einen Planungsschritt bzw.
View-Aufruf.

Bei einer Warteschlange von rund 100 offenen Items und `polling_interval: 60s` verbraucht eine einzige
Installation damit mehr als 5000 Anfragen pro Stunde. Beobachtet vom 4. bis 7. Dezember 2026: Die Identity der
Sources war fast jede Stunde im Rate-Limit. Danach waren `dependencies.*` unknown, nichts startete,
Projektfeld-Updates und Optionslisten manueller Starts (`options_from`) schlugen fehl. Der Verbrauch wächst
linear mit der Länge der Warteschlange.

Die Issue-Liste (`GET /repos/{o}/{r}/issues`), die jeder Planungsschritt ohnehin lädt, enthält bereits
`issue_dependencies_summary` mit `blocked_by` und `total_blocked_by`. Am 7. Dezember 2026 an echten Daten geprüft
(privates Repo, App-Identity, drei Issues, darunter ein Blocker in einem anderen Repo): `blocked_by` ist genau die
Anzahl **offener** Blocker, `total_blocked_by` die aller Blocker, auch repoübergreifend. Damit ist Annahme A5 in
`docs/manual-tests/github.md` bestätigt; bisher war sie offen.

## Entscheidungen

1. **Quelle der Werte:** Enthält das Issue-JSON, aus dem das Item gebaut wurde (Liste, Einzelabruf, Re-Read vor
   `on_start`), ein gültiges `issue_dependencies_summary`, kommen `dependencies.*` daraus:
   - `blocked_by_open = blocked_by`
   - `blocked_by_total = total_blocked_by`
   - `blocked = blocked_by > 0`
   - `status = ok`

   Dafür gibt es keinen weiteren GitHub-Aufruf.
2. **Gültig** heißt: Beide Werte sind ganze Zahlen ≥ 0, und `blocked_by ≤ total_blocked_by`. Sonst greift der
   bisherige Weg (zwei REST-Aufrufe, fail-closed). Ebenso, wenn das Summary fehlt (zum Beispiel bei älteren
   GitHub-Versionen).
3. **Unsichtbare Blocker:** Bisher wurde ein Item `unknown`, wenn die Identity Blocker zählte, die sie nicht sehen
   kann (fehlender Zugriff auf ein anderes Repo). Mit dem Summary ist die Zahl offener Blocker trotzdem bekannt,
   weil GitHub sie berechnet. Das Item ist deshalb `known`. Diese Verhaltensänderung kommt in den CHANGELOG
   („Geändert“).
4. **Aktualität:** Die Werte sind so aktuell wie die Liste des Planungsschritts. Schließt jemand einen Blocker,
   sieht der nächste Planungsschritt das, ohne dass sich das blockierte Issue ändert. Ein Cache über
   Planungsschritte hinweg ist nicht nötig und kommt nicht dazu.
5. **Feldklasse:** `dependencies.*` darf billig werden, wenn das Summary am Item hängt. Das ist der bevorzugte Weg,
   denn dann fällt auch die zweistufige Auswertung weg. Pushdown in die API-Abfrage gibt es weiterhin nicht. Der
   Fallback aus Entscheidung 2 bleibt lazy. Die Doku (Abschnitt „Teure Felder“) beschreibt, was gilt.
6. **git_files und andere Sources** bleiben unverändert.

## Umfang

- `src/sources/github/adapter.ts` und `fields.ts`: Summary beim Bauen des Items übernehmen, `resolveDependencies` nur
  noch als Fallback, Feldklasse nach Entscheidung 5.
- `src/sources/github/testing/fake-github.ts`: Die Liste und der Einzelabruf liefern `issue_dependencies_summary`
  (Werte aus den Fixture-Abhängigkeiten). Der Fake zählt Aufrufe je Endpunkt, damit Tests „kein Aufruf“
  zusichern können.
- Doku:
  - `docs/configuration-reference.md` (teure Felder, Tabelle der `dependencies.*`-Felder, unknown-Regeln)
  - `docs/manual-tests/github.md` (A4/A5 aktualisieren, A5 bestätigt mit Datum, ohne Repo-Namen)
  - Spec-Nachtrag
  - `CHANGELOG.md` (Unreleased: Geändert und Behoben)
  - `docs/status.md`
  - `docs/handoff/WI-42.md`
  - README EN/DE und `site/` nur, wenn dort etwas zur Kostenfrage oder zu unknown-Regeln steht

## Nicht Teil davon

- Caching anderer teurer Felder (`linked_branches`, `closing_prs`, `work_*`; diese laufen über GraphQL mit eigenem
  Kontingent).
- Eine Rate-Limit-Anzeige oder Anfragezählung im Dashboard.
- Änderungen an `polling_interval`.

## Acceptance Criteria

1. Ein Planungsschritt über eine GitHub-Source mit N Items, deren Liste ein gültiges Summary enthält, wertet einen
   Filter mit `dependencies.blocked_by_open` aus, **ohne** `…/dependencies/blocked_by` oder `…/issues/{n}`
   aufzurufen. Der Test zählt die Aufrufe im Fake; vor dem Fix ist er rot.
2. Ein View mit Spalte `dependencies.blocked_by_open` braucht ebenfalls keine Aufrufe dieser Endpunkte (Test).
3. Die Werte stimmen für diese Fälle (Tests):
   - keine Blocker
   - nur geschlossene Blocker (`blocked_by 0`, `total 2`)
   - offene und geschlossene gemischt
   - repoübergreifend
4. Ein Blocker in einem Repo ohne Zugriff (Summary zählt ihn, Liste zeigt ihn nicht): Das Item ist `known` mit dem
   Wert aus dem Summary (Test, Verhaltensänderung).
5. Fehlt das Summary oder ist es ungültig (Entscheidung 2), läuft der bisherige Weg mit seinen fail-closed-Regeln
   unverändert. Die bisherigen Tests bleiben grün oder werden auf diesen Fall umgestellt.
6. Das Re-Read vor `on_start` nutzt das Summary des frisch gelesenen Issues. Ein inzwischen offener Blocker
   verhindert den Start (Test).
7. Die Doku ist nach dem Umfang aktualisiert. Der Test, der die Beispiele der Konfigurationsreferenz prüft, ist
   grün.
8. `npm run check` ist grün.
