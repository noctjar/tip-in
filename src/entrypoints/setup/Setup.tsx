import { Fragment } from 'preact';
import { useState } from 'preact/hooks';
import { browser } from 'wxt/browser';
import { hostPermission } from '@/lib/server-address';
import type { Account } from '@/lib/view';
import { problemText, send, useView } from '@/ui/bridge';
import { Icon, Mark } from '@/ui/icons';
import { SHORTCUT } from '@/ui/words';
import { useServer } from './use-server';

export function Setup() {
  const view = useView();
  const [goodbye, setGoodbye] = useState('');
  const [warning, setWarning] = useState('');
  return (
    <div class="setup">
      <main class="side">
        <p class="brand">
          <Mark />
          <span>
            Tip-In <span class="brand-for">for Leafen</span>
          </span>
        </p>
        {view &&
          (view.account ? (
            <Ready account={view.account} warning={warning} onGoodbye={setGoodbye} />
          ) : (
            <Connect goodbye={goodbye} onWarning={setWarning} />
          ))}
        <p class="trust">Your clips go straight from this browser to your own server.</p>
      </main>
      <Scene />
    </div>
  );
}

function Scene() {
  return (
    <aside class="scene" aria-hidden="true">
      <div class="sheet">
        <b>The first photo book was a book of seaweed</b>
        <p>
          Anna Atkins laid each plant on treated paper and left it in the sun.{' '}
          <span class="pen">Light does the drawing.</span> Water does the rest.
        </p>
      </div>
      <div class="clip">
        <p>
          <Icon name="check" />
          <span>
            Saved to <b>Early photography</b>
          </span>
        </p>
        <strong>Light does the drawing.</strong>
      </div>
    </aside>
  );
}

function Connect({ goodbye, onWarning }: { goodbye: string; onWarning(text: string): void }) {
  const [address, setAddress] = useState('');
  const [waiting, setWaiting] = useState(false);
  const [problem, setProblem] = useState(goodbye);
  const [byKey, setByKey] = useState(false);
  const [key, setKey] = useState('');
  const search = useServer(address);
  const server = search.kind === 'found' ? search.server : null;

  async function connect(event: Event) {
    event.preventDefault();
    if (!server || waiting || (byKey && !key.trim())) return;
    // Chrome only asks while the click is still being handled, so this goes first.
    const asked = browser.permissions.request({ origins: [hostPermission(server.origin)] });
    setProblem('');
    onWarning('');
    setWaiting(true);
    try {
      if (await asked) {
        const { oldEndedOnServer } = await send<'connect'>({
          type: 'connect',
          origin: server.origin,
          ...(byKey && { key }),
        });
        if (!oldEndedOnServer) {
          onWarning(
            'Your earlier connection did not answer, so its key may still work. In that Leafen, open Settings, Features, Agents and remove Tip-In.',
          );
        }
      } else {
        setProblem(
          `Chrome has no access to ${new URL(server.origin).host}, so nothing was connected. Press the button again and choose Allow.`,
        );
      }
    } catch (error) {
      setProblem(problemText(error));
    } finally {
      setWaiting(false);
    }
  }

  return (
    <form class="stage" onSubmit={connect}>
      <h1>
        Keep the good bits in <span class="pen">your own</span> Leafen.
      </h1>
      <div class="card">
        <label for="address">Your Leafen address</label>
        <div class="field">
          <input
            id="address"
            value={address}
            onInput={(event) => {
              setProblem('');
              setAddress(event.currentTarget.value);
            }}
            readOnly={waiting}
            autoFocus
            autocomplete="url"
            autocapitalize="off"
            spellcheck={false}
            inputMode="url"
            aria-describedby="address-help"
            aria-invalid={search.kind === 'bad'}
          />
          <span class="found" role="status">
            {search.kind === 'looking' && (
              <>
                <Icon name="busy" size={18} />
                Looking
              </>
            )}
            {server && (
              <>
                <Icon name="check" size={18} />
                Found Leafen
              </>
            )}
            {search.kind === 'missing' && 'Not found'}
          </span>
        </div>
        <p class="help" id="address-help" aria-live="polite">
          {search.kind === 'bad' && search.reason}
          {search.kind === 'missing' &&
            'No Leafen answered there. Check the spelling, and that the server is running and open to this computer.'}
          {(server?.reach === 'tailscale' || server?.reach === 'local-network') && (
            <span class="caution">
              <Icon name="alert" size={18} />
              This address is not encrypted, so others on the network could read what you send.
            </span>
          )}
          {(search.kind === 'idle' ||
            search.kind === 'looking' ||
            server?.reach === 'encrypted' ||
            server?.reach === 'this-computer') &&
            'A web address, localhost or a Tailscale name all work.'}
        </p>
        {server && byKey && <KeyField origin={server.origin} value={key} busy={waiting} onInput={setKey} />}
        <button class="primary go" disabled={!server || waiting || (byKey && !key.trim())}>
          {byKey ? (waiting ? 'Checking the token' : 'Connect with this token') : waiting ? 'Waiting for your approval' : 'Approve in Leafen'}
        </button>
        {!byKey && (
          <p class="next">
            {waiting
              ? 'Finish in the Leafen window. This page updates by itself.'
              : 'Leafen opens and you approve once. Tick only the workspaces you want to save into.'}
          </p>
        )}
        {server && !waiting && (
          <button
            type="button"
            class="quiet"
            onClick={() => {
              setProblem('');
              setKey('');
              setByKey(!byKey);
            }}
          >
            {byKey ? 'Approve in Leafen instead' : 'Approval not working? Paste a token'}
          </button>
        )}
      </div>
      <Said text={problem} />
    </form>
  );
}

interface KeyFieldProps {
  origin: string;
  value: string;
  busy: boolean;
  onInput(key: string): void;
}

function KeyField({ origin, value, busy, onInput }: KeyFieldProps) {
  return (
    <div class="by-key">
      <ol>
        <li>
          In Leafen, open{' '}
          <a href={`${origin}/developers`} target="_blank" rel="noreferrer">
            Developer tools
          </a>
          , then <b>MCP tokens</b>, and make a token for the workspace you want to save into.
        </li>
        <li>
          On its page, untick <b>All tools</b>. Then tick only <b>Create Leafen pages</b> under Insert content, and{' '}
          <b>Run a Leafen operation or tool</b> under Tasks.
        </li>
        <li>Copy the token and paste it here.</li>
      </ol>
      <label for="key">Your Leafen token</label>
      <div class="field">
        <input
          id="key"
          type="password"
          value={value}
          onInput={(event) => onInput(event.currentTarget.value)}
          readOnly={busy}
          autocomplete="off"
          spellcheck={false}
          aria-describedby="key-help"
        />
      </div>
      <p class="help" id="key-help">
        Make it just for Tip-In. Disconnecting ends it.
      </p>
    </div>
  );
}

interface ReadyProps {
  account: Account;
  warning: string;
  onGoodbye(text: string): void;
}

function Ready({ account, warning, onGoodbye }: ReadyProps) {
  const [leaving, setLeaving] = useState(false);
  const [problem, setProblem] = useState('');
  const host = new URL(account.origin).host;

  async function disconnect() {
    setLeaving(true);
    setProblem('');
    try {
      const { endedOnServer } = await send<'disconnect'>({ type: 'disconnect' });
      onGoodbye(
        endedOnServer
          ? `Disconnected from ${host}.`
          : `Tip-In forgot its key, but ${host} did not answer, so the key may still work there. In Leafen, open Settings, Features, Agents and remove Tip-In.`,
      );
    } catch (error) {
      setProblem(problemText(error));
      setLeaving(false);
    }
  }

  return (
    <section class="stage">
      <h1>You are ready.</h1>
      <p class="who">
        Connected to <b class="pen">{host}</b> as <b class="pen">{account.personName}</b>
        {account.workspaces.length > 0 && (
          <>
            , saving into{' '}
            {account.workspaces.map(({ id, name }, index) => (
              <Fragment key={id}>
                {index > 0 && ', '}
                <b class="pen">{name}</b>
              </Fragment>
            ))}
          </>
        )}
        .
      </p>
      <p class="first">
        Click Tip-In in the Chrome toolbar and pick a page. If you cannot see it, look under the puzzle piece.
      </p>
      <h2>Then, to save selected text or a picture</h2>
      <ul class="ways">
        <li>
          Press <kbd>{SHORTCUT}</kbd> for text
        </li>
        <li>Right-click it</li>
        <li>Drag it into the panel</li>
      </ul>
      <button class="quiet" onClick={disconnect} disabled={leaving}>
        {leaving ? 'Disconnecting' : 'Disconnect'}
      </button>
      <Said text={problem || warning} />
    </section>
  );
}

function Said({ text }: { text: string }) {
  return (
    <p class="said" role="alert">
      {text}
    </p>
  );
}
