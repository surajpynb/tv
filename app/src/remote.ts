export const KEY = {
  LEFT: 37,
  UP: 38,
  RIGHT: 39,
  DOWN: 40,
  ENTER: 13,
  SPACE: 32,
  BACKSPACE: 8,
  ESC: 27,
  BACK: 461,
  CHANNEL_UP: 33,
  CHANNEL_DOWN: 34,
  MEDIA_PLAY: 415,
  MEDIA_PAUSE: 19,
  MEDIA_PLAY_PAUSE: 179,
  MEDIA_STOP: 413,
  MEDIA_REWIND: 412,
  MEDIA_FAST_FORWARD: 417,
  RED: 403,
  GREEN: 404,
  YELLOW: 405,
  BLUE: 406,
} as const;

type Direction = 'left' | 'right' | 'up' | 'down';
type KeyHandler = (code: number) => boolean;

const KEY_ALIASES: Record<string, number> = {
  ArrowLeft: KEY.LEFT,
  ArrowUp: KEY.UP,
  ArrowRight: KEY.RIGHT,
  ArrowDown: KEY.DOWN,
  Enter: KEY.ENTER,
  Escape: KEY.ESC,
  Backspace: KEY.BACKSPACE,
  ' ': KEY.SPACE,
};

export function keyCodeOf(event: KeyboardEvent): number {
  const code = event.keyCode || event.which;
  if (code) return code;
  if (KEY_ALIASES[event.key] !== undefined) return KEY_ALIASES[event.key];
  if (event.key && event.key.length === 1) return event.key.toUpperCase().charCodeAt(0);
  return 0;
}

function isEditable(el: Element | null): boolean {
  if (!el) return false;
  const html = el as HTMLElement;
  if (html.isContentEditable) return true;
  if (el.tagName === 'TEXTAREA') return !(el as HTMLTextAreaElement).readOnly;
  if (el.tagName === 'INPUT') {
    const input = el as HTMLInputElement;
    if (input.readOnly || input.disabled) return false;
    return true;
  }
  return false;
}

function isFocusable(el: HTMLElement): boolean {
  if (el.hasAttribute('disabled')) return false;
  if (el.getAttribute('tabindex') === '-1' && !el.hasAttribute('data-focusable')) return false;
  if (el.getAttribute('aria-hidden') === 'true') return false;
  if (!el.isConnected) return false;
  const rect = el.getBoundingClientRect();
  if (rect.width < 2 || rect.height < 2) return false;
  const style = window.getComputedStyle(el);
  if (style.visibility === 'hidden' || style.display === 'none' || style.pointerEvents === 'none') return false;
  if (Number(style.opacity) === 0) return false;
  // Skip elements inside an aria-hidden ancestor (e.g. hidden overlay controls).
  if (el.closest('[aria-hidden="true"]')) return false;
  return true;
}

/**
 * Spatial-arrow remote control for LG webOS TVs (plus keyboard testing in a browser).
 * Screens can register key handlers to intercept keys (e.g. seeking in the player)
 * before the default spatial navigation handles them.
 */
export class Remote {
  onBack: (() => boolean | void) | null = null;
  private handlers = new Set<KeyHandler>();

  constructor() {
    window.addEventListener('keydown', this.onKeyDown, true);
  }

  destroy(): void {
    window.removeEventListener('keydown', this.onKeyDown, true);
  }

  addKeyHandler(handler: KeyHandler): () => void {
    this.handlers.add(handler);
    return () => {
      this.handlers.delete(handler);
    };
  }

  private onKeyDown = (event: KeyboardEvent): void => {
    const code = keyCodeOf(event);
    if (!code) return;
    if (event.altKey || event.ctrlKey || event.metaKey) return;

    if (isEditable(document.activeElement)) {
      if (code === KEY.BACK || code === KEY.ESC) {
        event.preventDefault();
        (document.activeElement as HTMLElement).blur();
      }
      return;
    }

    for (const handler of [...this.handlers]) {
      if (handler(code)) {
        event.preventDefault();
        event.stopPropagation();
        return;
      }
    }

    if (code === KEY.BACK || code === KEY.ESC || code === KEY.BACKSPACE) {
      event.preventDefault();
      event.stopPropagation();
      this.onBack?.();
      return;
    }

    if (code === KEY.LEFT || code === KEY.RIGHT || code === KEY.UP || code === KEY.DOWN) {
      event.preventDefault();
      event.stopPropagation();
      this.move(code);
      return;
    }

    if (code === KEY.ENTER) {
      const active = document.activeElement as HTMLElement | null;
      if (active && active.matches('[data-focusable], button, a, [role="button"]') && isFocusable(active)) {
        event.preventDefault();
        event.stopPropagation();
        active.click();
      }
    }
  };

  getFocusable(root: ParentNode = document): HTMLElement[] {
    return Array.from(root.querySelectorAll<HTMLElement>('[data-focusable]')).filter(isFocusable);
  }

  focus(el: HTMLElement | null): void {
    if (!el || !el.isConnected) return;
    try {
      el.focus({ preventScroll: true });
    } catch {
      el.focus();
    }
    try {
      el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    } catch {
      // older engines
    }
  }

  /** Focus the best initial control inside a freshly rendered screen. */
  focusInitial(root: ParentNode = document): void {
    const focusables = this.getFocusable(root);
    if (!focusables.length) return;
    const preferred =
      focusables.find((el) => el.hasAttribute('data-autofocus')) ||
      (document.activeElement && focusables.includes(document.activeElement as HTMLElement)
        ? (document.activeElement as HTMLElement)
        : focusables[0]);
    this.focus(preferred);
  }

  focusChannel(channel: number): void {
    const target = document.querySelector<HTMLElement>(`[data-tile-channel="${channel}"]`);
    if (target) this.focus(target);
  }

  private move(code: number): void {
    const focusables = this.getFocusable();
    if (!focusables.length) return;
    const direction: Direction =
      code === KEY.LEFT ? 'left' : code === KEY.RIGHT ? 'right' : code === KEY.UP ? 'up' : 'down';
    const active = document.activeElement as HTMLElement | null;
    if (!active || !focusables.includes(active)) {
      this.focusInitial();
      return;
    }
    const from = active.getBoundingClientRect();
    let best: HTMLElement | null = null;
    let bestScore = Number.POSITIVE_INFINITY;

    for (const candidate of focusables) {
      if (candidate === active) continue;
      const rect = candidate.getBoundingClientRect();
      const dx = rect.left + rect.width / 2 - (from.left + from.width / 2);
      const dy = rect.top + rect.height / 2 - (from.top + from.height / 2);
      const primary = direction === 'left' ? -dx : direction === 'right' ? dx : direction === 'up' ? -dy : dy;
      if (primary <= 4) continue;

      // Gap on the axis perpendicular to travel (0 when projections overlap).
      let overlap: number;
      if (direction === 'left' || direction === 'right') {
        overlap = Math.min(from.bottom, rect.bottom) - Math.max(from.top, rect.top);
      } else {
        overlap = Math.min(from.right, rect.right) - Math.max(from.left, rect.left);
      }
      const orthoGap = overlap > 0 ? 0 : -overlap;
      const score = primary + orthoGap * 2.4;
      if (score < bestScore - 0.5) {
        bestScore = score;
        best = candidate;
      }
    }
    if (best) this.focus(best);
  }
}
