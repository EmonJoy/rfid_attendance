# RFID Attendance Dashboard — LAN setup

The Vercel project serves only the static dashboard. `local_bridge.py` runs on the PC with the Arduino, reads its one USB serial port, and uses the existing `rfid_excel.py` helpers to write the existing Excel format. The bridge sends one shared event stream to every authenticated dashboard device; it does not create a database. The Arduino firmware and original Python GUI remain unchanged.

## Configure the PC bridge

At the very top of `local_bridge.py`, edit the **NETWORK CONFIGURATION** block:

```python
HOST = "0.0.0.0"
PORT = 8765
SERVER_IP = ""  # blank means auto-detect; otherwise enter this PC's Wi-Fi IPv4
VERCEL_ORIGINS = ["https://your-project.vercel.app"]
ALLOWED_LAN_CIDRS = []  # optional, for unusual subnet masks
```

1. Replace the example in `VERCEL_ORIGINS` with the exact production origin from Vercel. Do not add a path, and do not use `*`. Add each trusted custom/production origin as a separate list item.
2. Leave `SERVER_IP` blank for automatic detection. At startup the bridge prints the PC's private LAN IPv4 address and a URL such as `http://192.168.1.100:8765`. If Windows detects the wrong network adapter, set `SERVER_IP` to the PC's Wi-Fi/hotspot IPv4 from `ipconfig`. If the value is not assigned to this PC, the bridge warns and falls back to a detected address.
3. If you change `PORT`, also change `BRIDGE_PORT` and `DEFAULT_SERVER_IP` in the **FRONTEND BRIDGE CONFIGURATION** block at the top of `app.js`. The Bridge Settings form on each device can override that default URL.
4. If the local network is not a `/24` subnet, set `ALLOWED_LAN_CIDRS`, for example ` ["192.168.1.0/24"]` or the actual CIDR shown by your network administrator. By default, the bridge permits the detected private IPv4 subnets as `/24` ranges.

The bridge generates a strong access token when it starts and prints it in the PC terminal. Give the token only to devices you trust. It changes on every restart unless you set a long random `RFID_BRIDGE_TOKEN` environment variable (at least 32 characters). All API routes, including registration/session actions, require this token.

## Start on Windows

1. Connect the Arduino as usual. Close the original Tkinter RFID scanner first so it releases the COM port.
2. Open PowerShell in the `vercel_attendance` folder. Install the existing project dependencies if needed:

   ```powershell
   py -m pip install -r requirements.txt
   ```

3. Start the bridge:

   ```powershell
   py .\local_bridge.py
   ```

4. Keep that terminal open. Copy the printed LAN URL and access token. The bridge binds to `0.0.0.0` so LAN devices can reach it, but accepts only private clients in the configured subnet and serves only the dashboard's three static assets. It never serves Excel files or arbitrary paths.

The dashboard frontend can also be opened directly from the bridge at the printed LAN URL. This same-origin option is useful if a mobile browser does not permit a Vercel page to reach a local HTTP service.

## Windows Firewall

On the PC, set the trusted home Wi-Fi or your own phone hotspot network profile to **Private** in Windows Settings → Network & internet → Wi-Fi → the connected network → Network profile type. Do not use this setup on an untrusted public network.

Then open PowerShell **as Administrator** and add an inbound rule limited to the Windows local subnet and Private profile:

```powershell
New-NetFirewallRule -DisplayName "RFID Attendance Bridge TCP 8765" -Direction Inbound -Action Allow -Protocol TCP -LocalPort 8765 -Profile Private -RemoteAddress LocalSubnet
```

If you changed `PORT`, replace `8765` in the command. Do not create router port forwarding or a public firewall rule. The bridge also rejects public client IPs and checks the configured local subnet.

## Connect phones and computers

1. Connect the PC and all phones/tablets to the same Wi-Fi network. For a phone hotspot, connect the PC and every other device to that same hotspot.
2. Open the Vercel URL. On each device, open **Local bridge → settings** and enter the printed PC LAN URL and access token. Optionally enable **Remember this token on this device**. The default PC IP can be changed in the single `DEFAULT_SERVER_IP` setting at the top of `app.js`.
3. In Chrome, allow the Vercel site to access the local network when prompted. HTTPS pages need browser permission to contact a private HTTP bridge; the frontend marks those requests as local-network requests. Samsung Internet and other mobile browsers may implement the prompt differently. If the Vercel page cannot connect, open the bridge's printed LAN URL directly on that phone; the bridge serves the same dashboard locally.
4. Connect the Arduino from any one dashboard. All dashboards share that scanner state, mode, active session, Excel records, and live scan events. A second device does not open another serial connection.

Live updates use short HTTP polling so each browser keeps its own cursor and reconnects after a temporary disconnect. The bridge has one serial reader thread. Excel read/write operations use one shared lock, attendance checks and writes are atomic within the bridge, duplicate UIDs stay blocked, and queued rows retry every five seconds.

## Network and security notes

- A phone hotspot or Wi-Fi access point can enable **client/AP isolation**, which prevents connected devices from reaching each other. If the phone shows the PC as offline, confirm both devices use the same network, the Windows profile is Private, the firewall rule is present, and the hotspot/router allows clients to communicate. Some hotspots do not offer a setting to disable isolation; in that case use another Wi-Fi network or the direct PC dashboard from a device that can reach it.
- Vercel preview URLs have different origins. Add the exact preview origin to `VERCEL_ORIGINS` before using it. The bridge does not use wildcard CORS.
- The LAN API uses HTTP, so the bearer token is not encrypted between devices on Wi-Fi. Use only a password-protected network/hotspot you trust, keep the token private, and do not expose the port to the Internet.
- The bridge's local web server has an explicit allowlist for `index.html`, `app.js`, and `styles.css`; it does not expose `.xlsx`, Python source, or other local files.
- The current `backup2` folder has no `RFID_Logs.xlsx`. The bridge writes beside the original `rfid_excel.py`; if no registry workbook exists there, the original helper creates it on the first registration. It does not alter the separate sibling `rfid_check` project or its workbooks.

## Deploy the frontend to Vercel

1. Set the Vercel project's **Root Directory** to `vercel_attendance` and framework preset to **Other**.
2. Use no build command and no serverless function. `vercel.json` configures static hosting headers; `.vercelignore` keeps the local bridge and setup files out of the public deployment.
3. Deploy the frontend, then copy its exact production origin into `VERCEL_ORIGINS` at the top of `local_bridge.py` and restart the local bridge.

## Manual verification checklist

- Start the bridge and confirm it prints the detected LAN URL, configured Vercel origin, and access token. Set an incorrect `SERVER_IP` once and confirm the warning/fallback, then restore auto-detection or the correct IP.
- Open the Vercel dashboard on the PC and two phones. Enter the same URL/token on all devices; verify all show the same mode and session.
- Connect from one device. Confirm the other dashboards show the shared reader status and that a second click cannot open another COM reader.
- Scan a registered card. Confirm UID, student details, date/time, and a new Excel row appear on all dashboards. Scan it again and confirm the existing duplicate rule applies.
- Register a new card on one device. Confirm its result appears on all devices and the registry workbook updates once.
- Create or open a session on one device. Confirm all devices show the same session and attendance records.
- Temporarily disconnect Wi-Fi or stop the bridge, then restore it. Confirm dashboards show offline/retrying status and reconnect without restarting the page.
- Close the Excel workbook, scan a card, then reopen Excel access. Confirm the queued write is retried and saved while the bridge remains running.
- Repeat on the Samsung hotspot. If devices cannot reach the PC despite correct URL, token, and firewall, the hotspot is isolating clients; use a network that permits device-to-device traffic.
