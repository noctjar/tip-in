![A passage is selected on a web page. The Tip-In panel beside it shows the passage, saved to a Leafen page.](docs/tip-in.png)

# Tip-In for Leafen

Tip-In is a Chrome extension. It saves text, pictures and whole pages from the web to your [Leafen](https://leafen.org) server. Each clip keeps a link to its source.

Tip-In is an independent project. The makers of Leafen did not make it and do not endorse it.

## What you need

- Chrome 120 or newer
- A Leafen account on a server with version 0.10.2 or newer

The server can be on the web, on your computer, on your local network or on Tailscale.

## Install

Tip-In is not in the Chrome Web Store. Download it from this repository:

1. Open the [latest release](https://github.com/noctjar/tip-in/releases/latest).
2. Download the file `tip-in-for-leafen-<version>-chrome.zip`.
3. Unzip the file. Put the folder in a permanent location, because Chrome uses the files in it.
4. Open `chrome://extensions`.
5. Turn on **Developer mode**.
6. Click **Load unpacked** and select the folder.

Chrome does not update Tip-In automatically. To update it:

1. Download and unzip the new release.
2. Replace the files in your folder with the new files.
3. Open `chrome://extensions` and click the reload button of Tip-In.

You stay connected, and your clips stay in the panel. Do not click **Remove**, because that deletes them from the panel.

## Connect

1. Click the Tip-In button in the Chrome toolbar.
2. Click **Connect to Leafen**.
3. Type the address of your Leafen server.
4. Click **Approve in Leafen**. Chrome asks for access to that one address.
5. In the Leafen window, select the workspaces that Tip-In can use. Then allow the connection.
6. In the Tip-In panel, select the page or database for your clips.

If the approval does not work, click **Paste a token** and follow the steps on the screen.

## Save

| To save | Do this |
| --- | --- |
| Text | Select it. Press Option+S on a Mac, or Alt+S on other computers. |
| A picture | Right-click it, or drag it into the panel. |
| A whole page | Press the shortcut with no text selected, or click **Save page**. |

You can also right-click selected text, or drag it into the panel.

After you save, you can undo the save, add a title, or change the fields of a database row. If your server is off, the clip waits in your browser. Tip-In saves it when the server is on again. On an address without encryption, this occurs when you open the panel.

## Security and privacy

- Tip-In sends your clips only to your server. It has no analytics and no server of its own.
- Tip-In reads a page only when you save something from it.
- The key to your server stays in your browser. Web pages cannot read it.
- The key can add, change and delete content in the workspaces that you select. Leafen has no smaller permission for this.
- An `http` address on your network is not encrypted. Tip-In shows a warning before you connect.
- **Disconnect** ends the key on your server and deletes the data of Tip-In from your browser.

Read [the privacy page](docs/privacy.md) for the data that Tip-In keeps, and [the architecture](docs/architecture.md) for the security rules.

## Limits

- Tip-In cannot read the pages of Chrome itself, the Chrome Web Store or PDF files.
- Some pages show only a part of an article but contain the full text in their data. Tip-In saves the full text.
- Tip-In can save text that a page hides with transparency or puts off the screen.
- A picture can be 25 MB or smaller. A whole page can have 40 pictures. Tip-In saves the other pictures as links.
- The panel shows approximately the last 60 clips. Older clips stay in Leafen.
- We did not test the Leafen desktop app, screen readers or other browsers.

## Develop

You need [mise](https://mise.jdx.dev), or Node 24 and pnpm 12. To build the extension:

```sh
mise install
mise exec -- pnpm install
mise run build
```

Without mise, run `pnpm install` and then `pnpm exec wxt build`. Then load the folder `.output/chrome-mv3` in Chrome. On a Mac, press Command+Shift+. to show hidden folders.

| Command | Result |
| --- | --- |
| `mise run dev` | Starts Chrome with the extension and reloads it after each change |
| `mise run test` | Runs the unit tests |
| `mise run typecheck` | Checks the types |
| `mise run server:up` | Starts a Leafen server for tests in Docker, on this computer only |
| `mise run e2e` | Tests the extension in Chrome with that server |

The `e2e` tests need a Leafen account with the name "Test Person" on the test server. They also need `CHROME`, the path to Chrome for Testing.

We develop Tip-In in a private repository. Each release arrives here as one commit.

To report a bug, open an issue. Do not put a key or private content in it.

## License

[MIT](LICENSE). The extension contains Preact, Defuddle and the Atkinson Hyperlegible Next font. [Their licenses](public/licenses.txt) are in the package. The test picture in `design/pictures` is a painting by Hilma af Klint and is in the public domain.
