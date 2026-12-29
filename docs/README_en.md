<div align="center">
  <img src="../src-tauri/icons/icon.png" width="96" alt="Clash 3D" />
  <h1>Clash 3D</h1>
  <p>A Windows proxy client with exit IP reputation checks and service availability tests.</p>
  <p><a href="../README.md">简体中文</a> · <strong>English</strong></p>
</div>

## Choose a proxy and check your route

Select a node in **Proxies**, check the exit IP on **Home**, then open **Test** to see which services you can reach. If a site takes an unexpected route, find its domain in **Connections** to see the matching rule and the proxy chain it used.

| Feature | What you can do |
| --- | --- |
| IP information and purity | Check the exit region, network type, autonomous system number (ASN), and risk score. View separate IPv4 and IPv6 results when available. |
| Service tests | Test ChatGPT, Claude, YouTube, Telegram, and other services individually or in one batch. Add your own URLs to the list. |
| Profiles and proxies | Import a subscription URL or a local profile, measure latency, and switch nodes within a proxy group. |
| Traffic and rules | Switch between Rule, Global, and Direct modes. Inspect connections, rules, and logs to troubleshoot routing. |
| Appearance | Arrange dashboard cards, reorder the sidebar, and switch between light and dark themes. |

## Get started on Windows

Sign in to GitHub and open **Actions → Development Test** in this repository. Choose a successful run that includes a Windows build, then download the development build for your device architecture from **Artifacts**.

- **Installer** — Run the `.exe` installer and follow the prompts.
- **Portable** — Extract the entire `*_portable.zip` archive to a writable folder. Keep the `.config/PORTABLE` marker file in place when launching the app.

Have your own subscription URL or Mihomo configuration file ready.

1. Open **Profiles**, import your configuration, and activate it.
2. Open **Proxies**, check latency, and select a node.
3. Enable **System Proxy** on **Home**. To use **TUN Mode**, follow the steps for your edition.
   - **Portable** — Turn on TUN, click **Restart and enable**, then approve the Windows prompt. Cancelling keeps your current session open.
   - **Installed** — Install the system service in the app, then enable TUN.
4. Refresh **IP Information** on **Home**, then open **Test** to check the services you use.

## Understand the results

**Why does a website see a different IP from the one on Home?**

In Rule mode, requests can take different routes depending on the destination domain and other conditions. Home shows the exit used by the IP check. To verify a site's route, look up its domain in **Connections** while visiting it.

**Does a high purity score guarantee access?**

Clash 3D calculates purity as `100 − risk score`. It combines data only when it can verify that the records refer to the same IP. If no reliable score is available, purity stays unknown. Scoring scales vary across providers. A service test checks reachability at that moment. Account permissions and regional restrictions can still affect access.

**How do I run checks only when needed?**

Turn off **Auto Refresh** on the **IP Information** card on **Home**, then refresh manually as needed. Checks contact third-party services that can see the exit IP used for each request.

## Project and license

Clash 3D is based on Clash Verge Rev, uses the Mihomo core, and is distributed under the [GNU GPL v3](../LICENSE).
