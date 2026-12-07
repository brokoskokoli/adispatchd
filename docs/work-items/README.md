# Work-Items – Übersicht

Zerlegung der Spec v0.1 in umsetzbare Pakete. **Status: alle Work-Items umgesetzt, reviewed und gemergt – siehe `../status.md`.** Abhängigkeiten bestimmen die Wellen; innerhalb einer Welle wird parallel gearbeitet.

| WI | Titel | Spec | Abhängig von | Welle |
|---|---|---|---|---|
| [01](WI-01-foundation.md) | Fundament: Projekt, Core-Typen, Hilfsfunktionen | §3, §4, §9, §20 | – | 1 |
| [02](WI-02-config.md) | Konfiguration: Schemas, Loader, Validierung | §5, §19 | 01 | 2 |
| [03](WI-03-persistence.md) | Persistenz: SQLite, Migrationen, Repositories, Instanz-Lock | §12, §21 | 01 | 2 |
| [04](WI-04-filters.md) | Filter-AST, Prioritäten, Shell-Filter/Conditions | §6, §7 | 01 | 2 |
| [05](WI-05-shell-executor.md) | Shell-Executor, Worker-Protokoll, Prozess-Supervision | §8, §9, §13 | 01 | 2 |
| [06](WI-06-github.md) | GitHub: App-Identitäten, Source-Adapter, Dependencies | §5.2, §5.3, §6, §10 | 01 | 2 |
| [07](WI-07-lifecycle.md) | Lifecycle-Aktionen, Action-Journal, Retries | §10 | 03, 05, 06 | 3 |
| [08](WI-08-run-controller.md) | Run-Controller, Ergebnisse, Retry-Blocks, Recovery, Shutdown | §8, §11, §13, §14 | 02–07 | 4 |
| [09](WI-09-scheduler.md) | Scheduler, Trigger (Source/Cron/Manual), Dry-Run | §7, §5.5, §19 | 08 | 5 |
| [10](WI-10-api-views-notifications.md) | HTTP-API, SSE, Views, Notifications, Retention | §15, §17, §18, §21 | 09 | 6 |
| [11](WI-11-web-ui.md) | Weboberfläche | §16 | 10 | 7 |
| [12](WI-12-cli-service.md) | CLI komplett, `init`, systemd-Service, Paketierung, Doku | §4, §14, §19 | 10 | 7 |
| [13](WI-13-config-fixes.md) | Korrekturen aus der Konfigurationsreferenz | §5, §6, §15, §17 | Referenz | 8 |
| [14](WI-14-project-fields.md) | Filter auf GitHub-Projects-Felder, weitere Issue-Felder, Identity `github_token` | §6, §5.3 | 13 | 9 (0.2.0) |
| [15](WI-15-named-filters.md) | Benannte, wiederverwendbare Filter (`filters/*.yaml`) | §6, §19 | 14 | 9 (0.2.0) |
| [16](WI-16-project-field-updates.md) | Projects-Felder per `source.update` setzen | §10 | 14, 15 | 10 (0.3.0) |
| [17](WI-17-outcomes-on-error.md) | Benannte Ergebnisse (`on_result`), Sammel-Hook `on_error` | §8, §10 | 15 | 10 (0.3.0) |
| [18](WI-18-token-files.md) | Erneuerbare Tokens als Datei, Secrets für Shell-Actions | §8, §20 | 15 | 10 (0.3.0) |
| [19](WI-19-container-executor.md) | Container-Executor (docker/podman) | §8, §13, §20 | 17, 18 | 11 (0.3.0) |
| [20](WI-20-multi-source-workflows.md) | Ein Workflow für mehrere Sources, Source-Variablen | §5.2, §7 | 16 | 11 (0.3.0) |
| [21](WI-21-linked-branches.md) | Verknüpfte Branches und PRs als Item-Felder | §6 | 16 | 11 (0.3.0) |
| [22](WI-22-keep-files.md) | Dateien vor dem Workspace-Cleanup sichern (`execute.keep`) | §8, §15, §21 | 15 | 10 (0.3.0) |
| [23](WI-23-resource-monitor.md) | Server-Ressourcen im Dashboard (CPU, RAM, Platte, Prozesse) | §16, §21 | 22 | 12 (0.3.1) |
| [24](WI-24-conditions-and-info.md) | Conditions in der Workflow-Ansicht, Info-Kacheln im Dashboard (`dashboard.yaml`) | §5, §16 | 22 | 12 (0.3.1) |
| [25](WI-25-external-links.md) | Externe Tools in der Toolbar (z. B. claude-inspect), optional eingebettet | §16 | 22 | 12 (0.3.1) |
| [26](WI-26-authentication.md) | Anmeldung für UI und API (Passwort oder vertrauenswürdiger Proxy-Header, Rollen, Audit) | §15, §16, §20 | 25 | 13 |
| [27](WI-27-act-as-identity.md) | In der UI als App-Identität handeln (Kommentar, Labels, Projektfelder) | §10, §16, §20 | 26 | 14 |
| [28](WI-28-view-sort-sections.md) | Views: Wertereihenfolge, mehrere Sortierschlüssel, Abschnitte | §17 | 27 | 15 (0.5.0) |
| [29](WI-29-dashboard-resources-tab.md) | Dashboard: kompakte Ressourcenleiste, Reiter „Resources“ | §16 | 27 | 15 (0.5.0) |
| [30](WI-30-retry-block-hooks.md) | Hooks beim Entstehen und Aufheben eines Retry-Blocks | §10, §11 | 29 | 0.6.0 |
| [31](WI-31-dynamic-parameter-options.md) | Parameter manueller Starts: Auswahllisten zur Laufzeit (`options_from`) | §5.5, §15, §16 | 30 | 0.7.0 |
| [32](WI-32-dashboard-layout.md) | Dashboard frei anordnen (`dashboard.yaml` → `layout`), Views als Widgets | §16, §17 | 31 | 0.8.0 |
| [33](WI-33-item-history.md) | Item-Verlauf: Weg eines Source-Items durch die Workflows | §12, §15, §16 | 32 | 0.9.0 |
| [34](WI-34-dashboard-run-history-links.md) | Item-Verlauf aus den Run-Widgets des Dashboards | §16 | 33 | 0.9.1 |
| [35](WI-35-artifacts.md) | Artefakte: Workflows erzeugen Dateien/Ordner, Artefakt-Seite, Artefakte als Workflow-Eingabe (Source `artifacts`) | §5, §9, §12, §15, §16 | 22, 33 | 0.10.0 |
| [36](WI-36-hub-core.md) | Hub-Kern: mehrere Workspaces als Kindprozesse mit gemeinsamem Slot-Limit | §7, §14 | 34 | 0.10.0 |
| [37](WI-37-hub-api-ui.md) | Hub-API und Übersicht: Workspaces, Verwaltung, Durchreichen der Workspace-UIs | §15, §16, §20 | 36 | 0.10.0 |
| [38](WI-38-hub-operations.md) | Hub im Betrieb: systemd, `init`, Doku und Website | §14, §19 | 36, 37 | 0.10.0 |
| [39](WI-39-slack-threads-replies.md) | Slack-Kanal mit Threads je Item, Action `notify`, Hook `on_reply` als Lifecycle-Run | §10, §11, §12, §18 | 30, 33 | 0.11.0 |
| [40](WI-40-git-files-source.md) | Source `git_files`: Issues als Markdown-Dateien mit Frontmatter in einem Git-Repository, `source.update.fields`, `source create-item` | §5.2, §6, §10, §17 | 06, 16, 21, 27 | 0.11.0 |
| [41](WI-41-unbounded-api-drain.md) | Drain über API, CLI, UI und Hub ohne Frist (Fehlerbehebung) | §14 | 36, 38 | nächster Patch |
| [42](WI-42-dependencies-from-list.md) | GitHub-Abhängigkeiten aus der Issue-Liste (`issue_dependencies_summary`) statt je Item per REST | §6, §7 | 06, 21 | nächste Minor |

Ablauf je Work-Item: Coder-Agent (eigener Branch/Worktree) → Reviewer-Agent (prüft gegen Acceptance Criteria + Spec) → ggf. Fix-Runde → Merge nach `main`.

Bewusst **außerhalb** des automatisierten Umfangs (benötigen echte Umgebung, siehe §22/§24): Integrationstests gegen echtes GitHub, systemd-Tests auf Linux-Host, Prozess-Supervisor-Spike unter Linux-cgroups. Diese werden als manuelle Testanleitungen dokumentiert.
