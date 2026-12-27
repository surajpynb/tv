import Hls, { ErrorTypes, Events, type ErrorData, type HlsConfig } from 'hls.js';

export interface HlsAttachOptions {
  video: HTMLVideoElement;
  url: string;
  token: string;
  live: boolean;
  muted?: boolean;
  autoplay?: boolean;
  onReady?: () => void;
  onPlaying?: () => void;
  onFatal?: (kind: 'network' | 'media' | 'other', message: string) => void;
}

export interface HlsHandle {
  destroy(): void;
  hls: Hls | null;
}

function buildConfig(options: HlsAttachOptions): Partial<HlsConfig> {
  const live = options.live;
  return {
    enableWorker: true,
    lowLatencyMode: false,
    backBufferLength: live ? 10 : 30,
    maxBufferLength: live ? 8 : 30,
    maxMaxBufferLength: live ? 16 : 90,
    liveSyncDurationCount: 2,
    liveMaxLatencyDurationCount: 4,
    manifestLoadingTimeOut: 9000,
    manifestLoadingMaxRetry: 1,
    manifestLoadingRetryDelay: 700,
    levelLoadingTimeOut: 9000,
    levelLoadingMaxRetry: 2,
    levelLoadingRetryDelay: 700,
    fragLoadingTimeOut: 20000,
    fragLoadingMaxRetry: 3,
    fragLoadingRetryDelay: 700,
    fragLoadingMaxRetryTimeout: 8000,
    startFragPrefetch: true,
    xhrSetup: (xhr: XMLHttpRequest) => {
      if (options.token) xhr.setRequestHeader('Authorization', `Bearer ${options.token}`);
    },
  };
}

/**
 * Attach hls.js (or native HLS as a fallback) to a video element.
 * Caller owns reconnect policy: fatal errors are reported once through onFatal.
 */
export function attachHls(options: HlsAttachOptions): HlsHandle {
  const { video } = options;
  let destroyed = false;
  let fatalSent = false;
  let mediaRecoveries = 0;
  let hls: Hls | null = null;
  let cleanupVideo: (() => void) | null = null;

  video.muted = options.muted !== false;
  video.playsInline = true;
  video.setAttribute('playsinline', '');
  video.autoplay = options.autoplay !== false;

  const fail = (kind: 'network' | 'media' | 'other', message: string) => {
    if (destroyed || fatalSent) return;
    fatalSent = true;
    options.onFatal?.(kind, message);
  };

  const tryPlay = () => {
    if (destroyed || options.autoplay === false) return;
    const promise = video.play();
    if (promise && typeof promise.catch === 'function') {
      promise.catch(() => {
        if (destroyed) return;
        // Autoplay policies may require muted playback to begin.
        if (!video.muted) {
          video.muted = true;
          const retry = video.play();
          if (retry && typeof retry.catch === 'function') retry.catch(() => {});
        }
      });
    }
  };

  const bindVideoEvents = () => {
    const onPlaying = () => {
      if (!destroyed) options.onPlaying?.();
    };
    const onCanPlay = () => tryPlay();
    const onVideoError = () => {
      if (destroyed || hls) return;
      fail('media', video.error?.message || 'Video playback error');
    };
    video.addEventListener('playing', onPlaying);
    video.addEventListener('canplay', onCanPlay);
    video.addEventListener('error', onVideoError);
    cleanupVideo = () => {
      video.removeEventListener('playing', onPlaying);
      video.removeEventListener('canplay', onCanPlay);
      video.removeEventListener('error', onVideoError);
      cleanupVideo = null;
    };
  };

  if (Hls.isSupported()) {
    try {
      hls = new Hls(buildConfig(options));
    } catch (err) {
      hls = null;
      fail('other', `Could not initialise the stream player: ${(err as Error).message}`);
    }
    if (hls) {
      const instance = hls;
      bindVideoEvents();
      instance.on(Events.MEDIA_ATTACHED, () => {
        // loading starts once media is attached
      });
      instance.on(Events.MANIFEST_PARSED, () => {
        if (destroyed) return;
        options.onReady?.();
        tryPlay();
      });
      instance.on(Events.ERROR, (_event, data: ErrorData) => {
        if (destroyed) return;
        const detail = data.details || data.type || 'stream error';
        const reason = data.reason || data.response?.code ? `${detail} (${data.reason || `HTTP ${data.response?.code}`})` : detail;
        if (!data.fatal) return;
        if (data.type === ErrorTypes.MEDIA_ERROR && mediaRecoveries < 2) {
          mediaRecoveries += 1;
          try {
            instance.recoverMediaError();
            return;
          } catch {
            // fall through to fatal
          }
        }
        fail(data.type === ErrorTypes.NETWORK_ERROR ? 'network' : data.type === ErrorTypes.MEDIA_ERROR ? 'media' : 'other', reason);
      });
      try {
        instance.loadSource(options.url);
        instance.attachMedia(video);
      } catch (err) {
        fail('other', `Could not open the stream: ${(err as Error).message}`);
      }
    }
  } else if (video.canPlayType('application/vnd.apple.mpegurl')) {
    bindVideoEvents();
    video.src = options.url;
    tryPlay();
  } else {
    fail('other', 'HLS video playback is not supported on this TV');
  }

  return {
    get hls() {
      return hls;
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      cleanupVideo?.();
      if (hls) {
        try {
          hls.destroy();
        } catch {
          // ignore teardown errors
        }
        hls = null;
      } else {
        try {
          video.pause();
          video.removeAttribute('src');
          video.load();
        } catch {
          // ignore
        }
      }
    },
  };
}
