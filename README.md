# RFID Attendance Web Dashboard

This folder contains the static Vercel site and its local Python bridge. The bridge binds to `127.0.0.1` only and uses the existing `rfid_excel.py` one folder above this folder for serial parsing and Excel helpers. The Arduino firmware is unchanged.

The bridge stores the registry and attendance workbooks beside the original Python project (`../RFID_Logs.xlsx` and session `.xlsx` files). The current `backup2` folder contains no Excel workbook, so the first registration or attendance session will create a workbook there. Existing files are opened and updated through the original Excel helpers.

## Start the local bridge (Windows PowerShell)

1. Connect the Arduino as usual. Close the original Tkinter scanner first so it releases the COM port.
2. Open PowerShell in this `vercel_attendance` folder.
3. Install the two Python packages already used by the project:

   ```powershell
   py -m pip install -r requirements.txt
   ```

4. Set the exact website origin that you will use. For a Vercel deployment, use its production domain, without a path or trailing slash:

   ```powershell
   $env:RFID_ALLOWED_ORIGINS = "https://your-project.vercel.app"
   ```

   You can list more than one origin separated by commas. For local preview, `http://localhost:8000` and `http://127.0.0.1:8000` are already allowed.

5. Start the bridge:

   ```powershell
   py .\local_bridge.py
   ```

   Keep this PowerShell window open while scanning. The server listens on `127.0.0.1:8765`; it does not bind to your LAN address.

6. Open the Vercel website, choose the COM port, and select **Connect reader**. The page may ask the browser to permit local network access. If it does, allow the page to contact localhost.

For local frontend preview, open a second PowerShell in this folder and run `py -m http.server 8000`, then visit `http://localhost:8000`.

## Deploy the static site to Vercel

1. In Vercel, create a project from this repository/folder and set the **Root Directory** to `vercel_attendance`.
2. Keep the framework preset as **Other**. There is no build command and no serverless function.
3. Deploy. `index.html`, `styles.css`, and `app.js` are static assets. `.vercelignore` keeps the Python bridge, its dependency list, and this local setup guide out of the public deployment.
4. Copy the production origin (for example, `https://your-project.vercel.app`) into `RFID_ALLOWED_ORIGINS` in the PowerShell window that starts the local bridge. Restart the bridge after changing this variable.

Vercel hosts only the browser interface. Excel files and the serial connection stay on the PC running the bridge. The PC must be on while using the dashboard. Browser support for secure pages contacting localhost can vary; if the browser blocks the request, use the local preview URL above or approve the browser's localhost/private-network prompt.

## Using the dashboard

- **Register cards**: select registration mode, scan a new card, and enter the student's name and ID. Existing UIDs remain blocked as duplicates.
- **Take attendance**: create a course/section session or select a saved session, then scan registered cards. A UID already marked present in that session is not added again.
- The Arduino firmware already suppresses a held card for about 1.2 seconds, and the Python bridge also suppresses repeated serial echoes. Excel attendance logic prevents a second Present mark for the same UID in the session.
- If Excel is open and locked, new rows remain queued in bridge memory and the bridge retries the save every five seconds. Keep the bridge running until it reports that the queued records were saved.

## Browser and origin notes

The bridge accepts browser requests only from the exact origins in `RFID_ALLOWED_ORIGINS`, plus the two local preview origins. Vercel preview deployments have different hostnames; add the exact preview origin before using one. CORS does not expose the bridge to other computers: it remains bound to loopback.

The existing Python source contains an email credential. This dashboard does not use email, but rotate that credential before publishing the original source publicly.
