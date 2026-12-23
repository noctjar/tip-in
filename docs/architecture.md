# Architecture: Tip-In for Leafen

Leafen's trademark rules let us say "for Leafen", but not call the extension Leafen or use its logo.

It was tested in Chrome 149 with Leafen 0.10.2 at a plain `http://127.0.0.1` address, and with a Tailscale name and a local network address that pointed to the same computer. Not tested: Leafen's desktop app. From source, it refuses requests that carry an extension's Origin header.

## Parts

| Part | Does | May see the key |
| --- | --- | --- |
| Background worker | All requests to Leafen, all storage, sign-in, menus, shortcut | Yes, and nothing else may |
| Extension pages (popup, side panel, setup) | Show places and results, by asking the worker | No |
| Page script | Reads the selection, image or article after the person acts | No |

Extension pages use Preact. The page script stays plain TypeScript to keep it small. The interface is a side panel plus a one-time setup page.

## Ways to save

| Way | Needs access to all sites |
| --- | --- |
| Shortcut (Alt+S): saves the selection, or the whole page when nothing is selected, and opens the panel | No |
| Right-click on a selection, a picture or the page: saves that and opens the panel | No |
| Toolbar button: opens the panel for that tab, with Save page and Save selection. It never saves by itself | No |
| Dragging into the panel | No, but the source link is only known for a tab the person opened the panel on |

There is no floating button and no all-sites access: four ways to save are enough.

## Connecting

1. The person types or pastes any Leafen address. We keep only its origin.
2. Chrome asks permission for that one host.
3. We check `/api/leafen/v1/health`, then read Leafen's sign-in details. Every address in them must be on the approved origin, or we stop.
4. The extension registers itself and, using PKCE (S256) and a one-time state value, opens Leafen's own approval screen. The person ticks the trust box, picks workspaces and allows it.
5. We ask for the `content` permission on the native API only, and refuse a key that comes back with anything else.

Fallback for a server where this fails: paste a token made in Leafen's developer tools. A new one can do everything its maker can, and Leafen does not let it narrow itself, so the setup page says which two tools to leave ticked. We ask Leafen what the token may do and refuse one with more than `content`, or any unclear answer. It is not renewed: when it ends, the person connects again.

| Address | Allowed |
| --- | --- |
| https, anywhere | Yes |
| http on this computer | Yes |
| http over Tailscale or the local network | Yes, with a plain warning. A bare name is always tried over https first |
| http on the open internet | No |

Over http that leaves this computer, the key is sent only for something the person just did, such as saving, or opening the panel or coming back to it. Never on a timer.

A clip that Leafen did not answer for waits on the shelf. While one waits, and only over https or on this computer, the worker looks every minute whether Leafen is back, without the key, and then saves what waits, oldest first. Elsewhere that happens when the person opens the panel. The ids stay the same, so nothing is saved twice.

An address where Leafen has no fixed public address set gets a key tied to that address. Someone who switches between localhost and Tailscale signs in once for each.

## Saving

1. The worker runs the page script in answer to the person's click, menu choice or shortcut, and takes its return value. The script turns what was chosen into a small neutral clip: headings, paragraphs, lists, quotes, code, images, links.
2. The worker checks the clip again, gives every part an id, and writes it to a local outbox before any request.
3. It uploads images, creates the page if it is new, then appends the blocks in one call, with a link back to the source.
4. Every step carries the same id when retried, so a retry cannot save twice.
5. The clip leaves the outbox only once Leafen confirms it.

### Older clips

Any saved tile opens to full size when pressed, with Open, Title or Details, and Remove. Remove asks first. A page of its own or a database row goes to Leafen's Trash; blocks on a page are deleted, unless somebody changed them in Leafen. The shelf remembers about 60 clips. The saved text itself is edited in Leafen.

When the panel opens, the page changes or the person comes back to it, the worker looks whether the clips on the chosen page, and that page, are still in Leafen. A page inside one in the Trash does not say so itself, so the worker looks at the pages above it too. A missing clip is marked, never taken off by itself, because a page the person lost access to answers the same as a deleted one. When Leafen does not answer, nothing changes.

### Whole pages

A page script copies the document, drops what `display` or `visibility` hides, and finds the article with Defuddle (MIT, the engine of Obsidian Web Clipper), which keeps pictures inside the article that Mozilla's Readability throws away. We use only its `parse`, which makes no requests. A large picture near the top is added when Defuddle leaves it out. When a page shows only part of an article but carries the full text in its own data (schema.org `articleBody`), the full text is saved. A page without an article is read whole, minus menus, headers and footers. The page itself is never changed. Text hidden another way, such as see-through or off screen, is kept, because articles that fade in look the same.

The person picks where a whole page goes, and the choice is remembered: its own page inside the chosen one, or the end of the chosen page under a heading. In a database it is always a row. The id of the page made for it follows from the clip, so a retry makes no second one. Undo moves that page to the Trash.

Pictures are read by the web page, 4 at a time, at most 40 pictures, 150 MB and 90 seconds. One that cannot be read becomes a link to it, and the panel says how many did. Reads are tied to the document that was captured, so they stop when the tab moves on.

Long articles go in parts of at most 1000 blocks and 200,000 characters. Over 5000 blocks or 1,000,000 characters, the panel asks the person to select a part.

A new page always goes under a chosen page or teamspace. If someone picks neither, the screen says it is private to them.

## Rules that protect the workspace

1. The key lives in local storage that page scripts cannot open. It is never synced, logged, or sent in a message, except once when the person pastes a token in the setup page and it goes to the worker.
2. The access key, refresh token and sign-in code only ever go to the approved origin, and redirects are refused.
3. A server that names a different address at sign-in is treated as a new server: the person starts again with that address and its own permission.
4. The worker pulls clips; page scripts cannot push them. No listener accepts a clip from a web page or page script. The one exception is the side panel, for something the person dropped there; it is checked like any other clip, and the destination always comes from the worker, never from the page.
5. Names and actions belong in the popup, side panel or setup page, which websites cannot frame. If a later design needs a frame inside a page, it uses a per-session address and only works when the worker opened it for that tab moments ago.
6. Page content is untrusted. Only http, https and mailto links survive, and no HTML is stored or drawn as HTML.
7. The extension never fetches a picture itself. The page reads it with its own access, so a hostile page can only hand over what it could already read. The worker accepts known image formats by their bytes, up to 25 MB. If the site blocks the read, we crop the visible tab instead and say so.
8. Nothing runs on a page until the person acts, and the extension has no standing access to any site.
9. Only one key refresh runs at a time, and the new key is stored before use. Reusing an old one ends the connection.
10. Disconnect ends the key on the server and wipes it here. If the server cannot be reached, we say so.

11. A save is tied to the person and connection it began with. If either changes, it stops.

Known limit: Leafen has no "add only" permission. The key can edit any page the person can edit in the workspaces they ticked. Setup should suggest ticking only what is needed.
