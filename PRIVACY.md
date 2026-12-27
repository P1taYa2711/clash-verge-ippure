# Privacy Policy

**Applies to:** the **Clash 3D** Windows desktop application (a customized fork
of Clash Verge Rev with IP purity verification and unlock/availability testing),
distributed from <https://github.com/P1taYa2711/clash-verge-ippure>.

**Last updated:** 2026-12-26

Clash 3D is a free and open-source graphical client for the
[mihomo](https://github.com/MetaCubeX/mihomo) proxy core. The project has no
company behind it, no user accounts, and no telemetry server of its own that the
application reports to.

## 1. Summary

- The project **collects nothing**. There is no telemetry, no analytics, no
  crash or usage reporting, no advertising or tracking SDK, and no registration.
  No data of any kind is sent to the maintainers or to infrastructure operated
  by this project.
- Your configuration, proxy profiles, custom test items, and logs are stored
  **only on your own device** in local files and local WebView2 storage that you
  can inspect, back up, or delete at any time (Section 3).
- The application connects only to endpoints that you configure (proxy servers,
  subscription URLs, custom test targets, optional backup server) or to the
  third-party services explicitly listed in Section 4.
- Only one connection outside your own proxy configuration is enabled by default:
  the **IP information & purity card** on the Home page (Section 4.5). The
  **application update check** (Section 4.3) is **disabled by default** until an
  independent signed Clash 3D release channel is configured, and is always
  disabled in the Portable edition. Section 6 explains how to turn automatic IP
  checks off and how to clear local data.

## 2. Who is responsible

The Clash 3D repository maintainer, reachable through the project's issue
tracker at <https://github.com/P1taYa2711/clash-verge-ippure/issues>. Because
the application performs no data collection, there is no data controller
relationship, no processing agreement, and no personal data stored on project
servers to request or erase.

## 3. Data stored on your device

### 3.1 Configuration and log directory

Application configuration and logs live in a single directory on Windows:

| Mode | Location |
| --- | --- |
| Windows (installed) | `%APPDATA%\io.github.p1taya2711.clash-3d` |
| Windows (portable) | `.config\` next to the executable (when `.config\PORTABLE` or `PORTABLE` is present) |

If an upstream Clash Verge Rev directory (`%APPDATA%\io.github.clash-verge-rev.clash-verge-rev`) is detected on first launch of the installed edition, Clash 3D offers an optional one-time migration that backs up the target directory first, copies allowlisted configuration files with SHA-256 and YAML verification, supports rollback from *Settings → Advanced → Backup Setting*, and **never modifies or deletes the upstream directory**.

- **Protocol handler registration:** On Windows and Linux, the installed edition registers only the `clash-3d://` URI scheme by default so it does not overwrite an existing `clash://` registration. Incoming `clash://`, `clash-verge://`, and `clash-3d://` links remain supported when passed directly to Clash 3D. Portable mode does not register URI schemes.
- **Portable auto-launch:** Auto-launch is disabled by default in Portable mode and includes residue detection and cleanup in *Settings → System Setting* for leftover Run registry entries or scheduled tasks.

It contains:

- `verge.yaml` — application settings, including Home page custom latency test
  items (`test_list`). If you configure WebDAV backup, the server URL, user
  name, and password are stored here **in plain text**.
- `config.yaml`, `profiles.yaml`, and `profiles/` — your proxy configuration and
  downloaded subscriptions. These normally contain **subscription URLs (which
  often embed a personal token), proxy server addresses, ports, passwords, and
  UUIDs**.
- `logs/` and `service-logs/` — application and privileged-service logs. Core
  logs can contain requested domain names, IP addresses, and connection metadata
  depending on the log level you select. Error notices and frontend debug logs
  redact embedded URL credentials, subscription query tokens, authorization
  headers, and full public IP addresses.
- Core runtime files (for example mihomo's `cache.db` and GeoIP/GeoSite
  databases) used by the proxy core.

### 3.2 Local WebView2 storage

The desktop UI stores lightweight local preferences and user-defined data in
WebView2 `localStorage` on your device (never synced to any server):

- `clash_3d_system_titlebar` — the Windows title bar preference.
- `ip-info-auto-refresh` — whether automatic IP purity refresh is enabled.
- `clash_3d_favorite_nodes` — profile-scoped favorite node identifiers and
  display names. Stored separately from diagnostic history so clearing history
  never removes your favorites.
- `clash_verge_custom_unlock_targets` — custom website names, categories, stable
  IDs, URL versions, and URLs added in the Availability Center. Custom URLs
  containing embedded usernames or passwords are rejected before saving or
  testing. Stored separately from diagnostic history.
- `clash_3d_diagnostic_history_enabled` and `clash_3d_diagnostic_history` —
  **disabled by default**. Diagnostic observations are kept **in memory only**
  unless you explicitly opt in from the IP Health Report. When enabled, history
  retains at most 30 entries for 7 days containing **sanitized summaries only**
  (masked IP prefixes, deterministic correlatable local node tags using
  128-bit dual-lane FNV-1a — **not cryptographic anonymization** — service
  outcomes, exit-proof status/family without echoed exit IPs, and score metadata;
  never full IP addresses, raw node names, proxy chains, credentials, raw HTTP
  responses, or token-bearing URLs). When two distinct node keys collide or are
  ambiguous, history comparison and scoring fail closed. Turning history off or
  clicking *Clear History* deletes `clash_3d_diagnostic_history` and the legacy
  `clash_verge_unlock_results` cache without touching favorites or custom
  targets.
- `clash_verge_unlock_results` — legacy unlock result cache read for
  backward compatibility only. Legacy entries lacking identity and evidence
  metadata are marked *Retest required* and never feed node quality scoring.

Copying the diagnostic report from the UI always outputs a sanitized summary
with masked IP addresses even when the IP visibility toggle is turned on.

None of your local data leaves your device unless you enable WebDAV backup
(Section 4.9), export a backup yourself, or attach files to an issue report.

Application logs are deleted automatically after a retention period you choose
in *Settings → Miscellaneous → Auto Log Clean* (default: 7 days; `Never Clean`
keeps them indefinitely).

**When reporting a bug**, review logs and configuration before attaching them:
core logs and profile files may still reveal proxy servers, subscription tokens,
or browsing destinations.

## 4. Network connections the application makes

### 4.1 Proxy traffic

Traffic you route through the application is handled by the bundled mihomo core
and goes to the proxy servers **you** configured. It is not inspected, recorded,
or forwarded anywhere by this project. Your proxy provider can see this traffic
to the extent any proxy operator can; their privacy policy applies.

### 4.2 Subscription (profile) updates

When you add a remote profile, the application downloads it from the URL you
supplied, sending a `User-Agent` of `clash-verge/v<version>` unless you set a
different one for that profile. If you enable automatic updates for a profile,
this request repeats on the interval you choose. The subscription provider sees
your IP address and this request; it is the same request your browser would
make. Requests can be sent directly, through the system proxy, or through the
application's own proxy port, as configured per profile.

### 4.3 Application update check — *disabled by default*

Upstream Clash Verge Rev update endpoints, third-party update mirrors, and the
upstream signing public key have been removed and blocked. Until the maintainer
configures an independent signed Clash 3D release channel (HTTPS endpoint and
minisign public key), Clash 3D performs **no automatic or manual application
update network requests**.

- **Portable edition:** In-app updates and automatic checks are always disabled;
  download new portable archives manually from
  <https://github.com/P1taYa2711/clash-verge-ippure/releases>.
- **Installed edition:** Once a signed Clash 3D channel is configured, update
  checks will remain opt-in via *Settings → Miscellaneous → Auto Check Update*,
  enforce signed versions, and reject downgrades.

### 4.4 Proxy core update — *user-initiated*

Updating the mihomo core downloads it from GitHub Releases
(`https://github.com/MetaCubeX/mihomo/releases/…`) only when you start the
update.

### 4.5 IP information and purity card — *enabled by default*

The Home page IP card displays your current proxy exit IP, geolocation, network
type, RIR registration consistency, and risk/purity score. **All enabled IP and
purity endpoints use HTTPS only**; the plaintext HTTP `ip-api.com` path is
disabled. When HTTPS providers are unreachable or do not supply a field, Clash
3D keeps that field as **Unknown** instead of guessing or falling back to
plaintext HTTP.

For rule-based and automatic routing, the app can correlate an IP check
with Mihomo's live connection table. It uses a short-lived random proxy
username on the local CONNECT request when the loopback proxy has no
configured authentication. This label is visible to the local core. The
app does not save the connection table or include it in copied reports.
If the route cannot be verified, the node remains unconfirmed.

**Enabled third-party HTTPS domains:**

- **Primary IP & purity check:** `https://my.ippure.com/v1/info` (`my.ippure.com`)
- **Secondary / same-IP purity enrichment:** `https://api.ipquery.io` (`api.ipquery.io`)
- **Independent IPv4 dual-stack probe & GeoIP fallback:** `https://api-ipv4.ip.sb/geoip` (`api-ipv4.ip.sb`)
- **RIR registration country verification:** `https://stat.ripe.net` (`stat.ripe.net`) and `https://rdap.org` (`rdap.org`)
- **Additional HTTPS GeoIP fallbacks (used only if primary detection fails, within the per-round budget of 6 requests / 15 seconds):** `api.ip.sb`, `ipapi.co`, `api.ipapi.is`, `ipwho.is`, `ip.api.skk.moe`, `get.geojs.io`

**When your exit IP is sent:**

- Requests are sent **only through your local proxy port** (if no local proxy
  port is available, the card reports that the proxy exit cannot be confirmed
  and does not silently probe your direct network).
- Requests run automatically only while the Home page IP card is visible and
  **Auto Refresh** is enabled: on initial load, about 1.5 seconds after a
  proxy, profile, mode, or core change stabilizes, and every 5 minutes while
  visible. No requests are sent while the window is hidden/minimized or when
  viewing other pages.
- Clicking the card's **Refresh** button triggers an immediate manual check.
- During a check, the first provider observes the proxy exit IP connecting to it.
  If score, network type, or RIR registration fields are missing for that exit
  IP, Clash 3D sends that detected exit IP over HTTPS to `api.ipquery.io`,
  `stat.ripe.net`, and/or `rdap.org` to verify matching metadata for the exact
  same IP.

Each provider is operated by an independent third party under its own privacy
policy; this project has no agreement with any of them.

**How to disable automatic IP checks:** turn off the **Auto Refresh** switch on
the Home IP card (manual refresh remains available when you click Refresh), hide
the IP card in Home page settings, or keep the Home page closed.

### 4.6 Latency tests — *user-initiated*

Testing a proxy, proxy group, or Home page test card sends a request through
your configured proxy to `https://www.gstatic.com/generate_204` or to the test
URL you configured. Custom test URLs containing embedded usernames or passwords
are rejected.

### 4.7 AI & website availability center — *user-initiated*

The Availability Center sends requests through your local proxy port only when
you start a test (single target, selected targets, retry failed, or Joint
Check). It never runs automatically during the Home IP card's 5-minute refresh.
Built-in targets are **Gemini**, **Antigravity**, **ChatGPT**, **Claude**,
**YouTube**, **Telegram**, **Pornhub**, **GitHub** (`https://api.github.com/zen`),
and **npm Registry** (`https://registry.npmjs.org/-/ping`), plus any custom
HTTP/HTTPS websites you add.

- **Strict TLS and redirect protections:** Checks enforce standard TLS
  certificate and hostname verification, cap redirects at 5 hops, block
  HTTPS-to-HTTP downgrades and non-HTTP(S) schemes, reject embedded URL
  credentials, and bound response bodies to 512 KiB.
- **Shared rate limits & cancellation:** Built-in and custom targets share a
  concurrency limit of 3 requests (15s per target, 60s per batch). HTTP 429
  `Retry-After` cooldowns are honored, and cancelling or switching nodes aborts
  in-flight requests and discards late callbacks.
- **Evidence grading & exit proof:** Generic custom websites record *Web
  Reachable* rather than *Feature Available* and are excluded from functional
  node quality scores. Challenge pages, login gates, region-only probes, and
  transport errors are never reported as available. Connecting through the local
  loopback proxy port alone does not prove which external IP address family a
  target saw; only a target-echoed non-loopback IP from the same endpoint marks
  exit proof confirmed. Unconfirmed services remain visible in the Availability
  Center but are excluded from address-family composite scores.

### 4.8 DNS

The generated core configuration uses public DoH resolvers by default
(`doh.pub`, `dns.alidns.com`), and your proxy configuration may define others.
Resolvers see the domain names being resolved. You can change or replace them in
the DNS settings and in your own configuration. DNS consistency checks inside
the IP Health Report are **off by default** and run only after you explicitly
opt in. In the current build, no third-party DNS leak probe domain is queried
and no extra DNS telemetry or resolver data is sent; the UI records honestly
that geographic differences alone cannot prove a DNS leak.

### 4.9 WebDAV backup — *disabled until you configure it*

If you set up backup, the application uploads a ZIP archive to the WebDAV server
you specify. The archive contains your profiles, `profiles.yaml`, `config.yaml`,
the DNS configuration, and `verge.yaml`; **WebDAV credentials are stripped from
`verge.yaml` before upload, but proxy servers, passwords, and subscription URLs
inside your profiles are not**. Treat a backup as sensitive and use a server you
trust. Backups are only transferred to that server.

### 4.10 Local listeners

The proxy ports and the internal control port bind to `127.0.0.1` only. They are
not exposed to your network unless you deliberately configure the core to allow
LAN access.

## 5. Third-party components and services

The application bundles or depends on software with its own behaviour and
policies:

- **mihomo (Clash.Meta) core** — <https://github.com/MetaCubeX/mihomo>.
  Performs the actual proxying and DNS resolution.
- **Tauri and Microsoft Edge WebView2** — the Windows user interface renders in
  Microsoft Edge WebView2 (subject to the
  [Microsoft Privacy Statement](https://privacy.microsoft.com/privacystatement)).
- **External dashboards** — opening a web dashboard (metacubexd, Yacd, Zash
  Board) loads a third-party site in your browser; it then talks to your local
  core.
- **GitHub** — hosts the source code and releases; it sees download requests,
  and anything you post in issues is public.
- **IP & purity providers** (`my.ippure.com`, `api.ipquery.io`, `api-ipv4.ip.sb`,
  `api.ip.sb`, `ipapi.co`, `api.ipapi.is`, `ipwho.is`, `ip.api.skk.moe`,
  `get.geojs.io`, `stat.ripe.net`, `rdap.org`) and any proxy, subscription,
  WebDAV, or DNS provider you configure are independent of this project and
  govern their own data handling.

## 6. Your controls and clearing stored data

- **Disable automatic IP checks:** toggle **Auto Refresh** off on the Home page
  IP card, or hide the IP card in Home page settings.
- **Application update checks:** disabled by default until an independent
  signed Clash 3D release channel is configured (and always disabled in the
  Portable edition). When a signed channel is configured, control automatic
  checks via *Settings → Miscellaneous → Auto Check Update*.
- **Control log retention:** *Settings → Miscellaneous → Auto Log Clean*, or
  manually delete `logs/` and `service-logs/` inside the application data
  directory.
- **Stop automatic subscription refresh:** set per-profile update interval to
  disabled/0.
- **Remove custom test targets, favorites, and cached diagnostic history:**
  - On the **Unlock Test** page, click the delete icon on any custom target to
    remove it from `clash_verge_custom_unlock_targets`.
  - On the **Home** page test card, right-click any custom item to delete it
    from `verge.yaml`.
  - In the **IP Health Report**, diagnostic history saving (`clash_3d_diagnostic_history_enabled`)
    is **off by default**. Turning it off or clicking *Clear History* removes
    `clash_3d_diagnostic_history` and legacy `clash_verge_unlock_results` while
    preserving `clash_3d_favorite_nodes` and `clash_verge_custom_unlock_targets`.
  - To clear all WebView2 local storage (`ip-info-auto-refresh`,
    `clash_3d_favorite_nodes`, `clash_verge_custom_unlock_targets`,
    `clash_3d_diagnostic_history_enabled`, `clash_3d_diagnostic_history`, and
    `clash_verge_unlock_results`), delete the WebView2 user data folder inside
    the application data directory (or delete the entire application data /
    portable `.config\` directory after closing Clash 3D).
- **Complete removal:** close Clash 3D, uninstall it (or remove the portable
  folder), and delete the data directory listed in Section 3.1.

## 7. Children

The application is a network tool with no content directed at children and no
data collection of any kind.

## 8. Changes

Changes to this policy are made in the repository and are visible in its Git
history. The date at the top reflects the most recent change.

## 9. Contact

Open an issue at
<https://github.com/P1taYa2711/clash-verge-ippure/issues>. Please do not
include logs or configuration files containing credentials, subscription URLs,
or personal tokens in public issues.
