# Changes

## 0.1.1

Fixes for what happens when your connection to Leafen ends.

### Fixed

- When an old connection ended just as you connected again, Tip-In could sign you out of the new one. It now keeps the new connection.
- An ended connection no longer appears on the Errors page of the extension in Chrome. The panel shows the Connect screen, as before.

### Update from 0.1.0

1. Download and unzip the file below.
2. Replace the files in your Tip-In folder with the new files.
3. Open `chrome://extensions` and click the reload button of Tip-In.
4. If an old error is still there, click **Errors**, then **Clear all**.

You stay connected, and your clips stay in the panel. Do not click **Remove**, because that deletes them from the panel.

## 0.1.0

The first release.

- Save selected text, pictures and whole pages to a Leafen page or database.
- Undo a save, add a title, or change the fields of a database row.
- Connect to a Leafen server on the web, on your computer, on your local network or on Tailscale.
- Clips wait in the browser while the server is off.

To install, download the zip file below and follow the README.
