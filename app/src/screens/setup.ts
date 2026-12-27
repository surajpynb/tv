import { ApiError, normalizeGatewayUrl } from '../api';
import type { AppContext, Screen } from '../types';
import { esc, icon } from '../ui';

const KEYPAD_KEYS: { key: string; label: string; cls?: string }[] = [
  { key: '1', label: '1' },
  { key: '2', label: '2' },
  { key: '3', label: '3' },
  { key: '4', label: '4' },
  { key: '5', label: '5' },
  { key: '6', label: '6' },
  { key: '7', label: '7' },
  { key: '8', label: '8' },
  { key: '9', label: '9' },
  { key: 'clear', label: 'Clear', cls: 'keypad-fn' },
  { key: '0', label: '0' },
  { key: 'del', label: 'Del', cls: 'keypad-fn' },
];

/** First-run / re-pairing screen: enter the gateway address and 6-digit pairing code. */
export function mountSetup(root: HTMLElement, ctx: AppContext): Screen {
  const initialUrl = ctx.gatewayUrl() || ctx.defaultGatewayUrl();
  const keypadHtml = KEYPAD_KEYS.map(
    (k) =>
      `<button type="button" class="keypad-key ${k.cls || ''}" data-focusable data-key="${k.key}">${esc(k.label)}</button>`,
  ).join('');

  root.innerHTML = `
    <div class="setup-screen">
      <div class="setup-hero">
        <div class="hero-glow"></div>
        <div class="hero-brand">
          <div class="brand-mark xl">${icon('logo')}</div>
          <div class="hero-kicker">InstaOn <span>TV</span></div>
        </div>
        <h1>Every camera.<br />One big screen.</h1>
        <p class="hero-lead">Watch your CP Plus InstaOn cameras live, in a full-screen grid or recorded playback — straight from the TV remote, around the clock.</p>
        <ul class="hero-points">
          <li>${icon('grid')}<div><strong>Live camera grid</strong><span>All 16 cameras, from 4 up to 16 tiles at once</span></div></li>
          <li>${icon('expand')}<div><strong>Full-screen live view</strong><span>Pick a tile and see it big with the remote</span></div></li>
          <li>${icon('film')}<div><strong>Recorded playback</strong><span>Browse by camera and date, then scrub to any moment</span></div></li>
        </ul>
      </div>

      <div class="setup-panel">
        <div class="setup-card">
          <div class="card-kicker">${icon('tv')} Pair this TV</div>

          <div class="setup-step">
            <label class="step-label" for="gateway-url"><span class="step-num">1</span> Gateway address</label>
            <input id="gateway-url" class="text-input" type="url" inputmode="url" autocomplete="off" autocapitalize="off"
              spellcheck="false" placeholder="http://192.168.1.20:8787" value="${esc(initialUrl)}" data-focusable />
            <div class="field-hint">The address shown by your gateway — for example <code>https://tv.example.com</code> or <code>http://192.168.1.20:8787</code></div>
          </div>

          <div class="setup-step">
            <div class="step-label"><span class="step-num">2</span> Pairing code</div>
            <div class="code-boxes" id="code-boxes" aria-hidden="true"></div>
            <input id="pairing-code" class="code-value" type="text" inputmode="none" readonly aria-label="Pairing code" value="" />
            <div class="field-hint">Type the 6 digits with the remote's number keys, or tap the keypad below.</div>
            <div class="keypad" role="group" aria-label="Pairing code keypad">${keypadHtml}</div>
          </div>

          <div class="setup-error" id="setup-error" role="alert" hidden></div>

          <div class="setup-actions">
            <button type="button" class="btn primary wide" id="connect-btn" data-focusable data-autofocus>
              ${icon('check')}<span>Connect to gateway</span>
            </button>
          </div>
          <div class="setup-foot">The pairing code is printed by the gateway (<code>print-pair-code.js</code>) and stays the same until its data folder is reset.</div>
        </div>
      </div>
    </div>`;

  const urlInput = root.querySelector<HTMLInputElement>('#gateway-url')!;
  const codeInput = root.querySelector<HTMLInputElement>('#pairing-code')!;
  const boxesEl = root.querySelector<HTMLElement>('#code-boxes')!;
  const keypadEl = root.querySelector<HTMLElement>('.keypad')!;
  const errorEl = root.querySelector<HTMLElement>('#setup-error')!;
  const connectBtn = root.querySelector<HTMLButtonElement>('#connect-btn')!;

  let code = '';
  let busy = false;
  let alive = true;

  function renderBoxes(): void {
    let html = '';
    for (let i = 0; i < 6; i += 1) {
      const digit = code[i] || '';
      const cls = ['code-box', digit ? 'filled' : '', i === code.length && code.length < 6 ? 'next' : '']
        .filter(Boolean)
        .join(' ');
      html += `<span class="${cls}">${digit}</span>`;
    }
    boxesEl.innerHTML = html;
    codeInput.value = code;
  }

  function setCode(next: string): void {
    code = next.replace(/\D/g, '').slice(0, 6);
    renderBoxes();
    if (code.length === 6) hideError();
  }

  function appendDigit(digit: string): void {
    if (code.length >= 6) return;
    setCode(code + digit);
  }

  function showError(message: string): void {
    errorEl.textContent = message;
    errorEl.hidden = false;
  }

  function hideError(): void {
    errorEl.hidden = true;
    errorEl.textContent = '';
  }

  function setBusy(next: boolean): void {
    busy = next;
    connectBtn.disabled = next;
    connectBtn.innerHTML = next
      ? '<span class="spinner" aria-hidden="true"></span><span>Connecting…</span>'
      : `${icon('check')}<span>Connect to gateway</span>`;
    urlInput.disabled = next;
    keypadEl.classList.toggle('disabled', next);
  }

  async function connect(): Promise<void> {
    if (busy || !alive) return;
    hideError();
    const url = normalizeGatewayUrl(urlInput.value);
    if (!url) {
      showError('Enter a valid gateway address, for example http://192.168.1.20:8787');
      ctx.remote.focus(urlInput);
      return;
    }
    if (!/^\d{6}$/.test(code)) {
      showError('Enter the 6-digit pairing code shown in the gateway terminal.');
      return;
    }
    setBusy(true);
    try {
      const res = await ctx.client.pair(url, code, 'LG webOS TV');
      if (!alive) return;
      ctx.savePairing(url, res.token);
      try {
        const boot = await ctx.client.bootstrap();
        if (!alive) return;
        ctx.applyBootstrap(boot);
        ctx.navigate({ name: 'live' });
        return;
      } catch (bootErr) {
        if (!alive) return;
        if (bootErr instanceof ApiError && bootErr.status === 401) {
          setBusy(false);
          showError('The gateway did not accept the pairing. Please check the code and try again.');
          ctx.remote.focus(connectBtn);
          return;
        }
        ctx.navigate({ name: 'boot' });
        return;
      }
    } catch (err) {
      if (!alive) return;
      setBusy(false);
      showError(err instanceof ApiError ? err.message : 'Could not connect to the gateway. Check the address and Wi-Fi.');
      ctx.remote.focus(connectBtn);
    }
  }

  urlInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      urlInput.blur();
      ctx.remote.focus(connectBtn);
    }
  });
  urlInput.addEventListener('input', () => hideError());
  connectBtn.addEventListener('click', () => {
    void connect();
  });

  keypadEl.addEventListener('click', (event) => {
    if (busy) return;
    const target = (event.target as HTMLElement).closest<HTMLButtonElement>('[data-key]');
    if (!target) return;
    const key = target.dataset.key || '';
    if (key === 'del') setCode(code.slice(0, -1));
    else if (key === 'clear') setCode('');
    else appendDigit(key);
  });

  // Number keys work wherever focus is (except the editable URL field).
  const removeKeyHandler = ctx.remote.addKeyHandler((key) => {
    if (busy) return false;
    if (key >= 48 && key <= 57) {
      appendDigit(String(key - 48));
      return true;
    }
    if (key >= 96 && key <= 105) {
      // Numeric keypad: 96 = 0 … 105 = 9
      appendDigit(String(key - 96));
      return true;
    }
    if (key === 8) {
      if (code.length) {
        setCode(code.slice(0, -1));
        return true;
      }
      return true;
    }
    return false;
  });

  renderBoxes();
  ctx.remote.focusInitial(root);

  return {
    destroy() {
      alive = false;
      removeKeyHandler();
    },
    onBack() {
      return true;
    },
  };
}
