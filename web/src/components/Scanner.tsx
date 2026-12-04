import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';
import type { IScannerControls } from '@zxing/browser';
import { Icon } from '../ui';

/** The camera decoder is large; it is loaded only when the camera is first turned on. */
async function makeReader() {
  const [{ BrowserMultiFormatReader }, { BarcodeFormat, DecodeHintType }] = await Promise.all([import('@zxing/browser'), import('@zxing/library')]);
  const hints = new Map<unknown, unknown>([
    [DecodeHintType.POSSIBLE_FORMATS, [BarcodeFormat.DATA_MATRIX, BarcodeFormat.QR_CODE, BarcodeFormat.CODE_128, BarcodeFormat.UPC_A, BarcodeFormat.EAN_13]],
    [DecodeHintType.TRY_HARDER, true],
  ]);
  return new BrowserMultiFormatReader(hints as never, { delayBetweenScanAttempts: 120 });
}

let audio: AudioContext | null = null;
/** Short confirmation tone (high = accepted, low = rejected) plus vibration on phones. */
export function beep(ok: boolean) {
  try {
    audio ??= new AudioContext();
    const o = audio.createOscillator();
    const g = audio.createGain();
    o.frequency.value = ok ? 1320 : 220;
    o.type = ok ? 'sine' : 'square';
    g.gain.value = 0.08;
    o.connect(g).connect(audio.destination);
    o.start();
    o.stop(audio.currentTime + (ok ? 0.12 : 0.35));
  } catch {
    /* audio not available */
  }
  navigator.vibrate?.(ok ? 60 : [120, 60, 120]);
}

export interface ScannerHandle { focus: () => void }

/**
 * Accepts barcodes from (a) a Bluetooth/USB scanner acting as a keyboard (types the code and Enter),
 * (b) the phone camera, or (c) manual typing. The camera stays on between scans.
 */
export const Scanner = forwardRef<ScannerHandle, { onScan: (text: string) => void; prompt: string; disabled?: boolean }>(function Scanner({ onScan, prompt, disabled }, ref) {
  const [text, setText] = useState('');
  const [camera, setCamera] = useState(false);
  const [camErr, setCamErr] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const last = useRef<{ t: string; at: number }>({ t: '', at: 0 });
  const cb = useRef(onScan);
  cb.current = onScan;
  useImperativeHandle(ref, () => ({ focus: () => input.current?.focus() }));

  const emit = (raw: string) => {
    const t = raw.replace(/\r|\n/g, '').trim();
    if (!t) return;
    const now = Date.now();
    if (t === last.current.t && now - last.current.at < 2500) return; // the camera sees the same code many times a second
    last.current = { t, at: now };
    cb.current(t);
  };

  useEffect(() => {
    if (!camera || !video.current) return;
    let controls: IScannerControls | undefined;
    let stopped = false;
    setCamErr(null);
    const el = video.current;
    makeReader()
      .then((reader) =>
        reader.decodeFromConstraints({ video: { facingMode: 'environment', width: { ideal: 1280 } } }, el, (res) => {
          if (res) emit(res.getText());
        }),
      )
      .then((c) => {
        controls = c;
        if (stopped) c.stop();
      })
      .catch((e: Error) => {
        setCamErr(e.name === 'NotAllowedError' ? 'Camera permission was denied.' : `Camera unavailable: ${e.message}`);
        setCamera(false);
      });
    return () => {
      stopped = true;
      controls?.stop();
    };
  }, [camera]);

  useEffect(() => {
    if (!disabled && !camera) input.current?.focus();
  }, [prompt, disabled, camera]);

  return (
    <div className="stack" style={{ gap: 10 }}>
      {camera && (
        <div className="video-wrap">
          <video ref={video} muted playsInline />
          <div className="reticle" />
          <div className="vhint">{prompt}</div>
        </div>
      )}
      <div className="row" style={{ gap: 8 }}>
        <input
          ref={input}
          className="scan-input"
          style={{ flex: 1 }}
          placeholder={camera ? 'Or type / use a handheld scanner…' : prompt}
          value={text}
          disabled={disabled}
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              emit(text);
              setText('');
            }
          }}
          aria-label={prompt}
        />
        <button type="button" className={`btn lg ${camera ? 'primary' : ''}`} onClick={() => setCamera((c) => !c)} title={camera ? 'Turn camera off' : 'Scan with camera'}>
          <Icon name="camera" size={20} />
          <span className="hide-mobile">{camera ? 'Camera on' : 'Camera'}</span>
        </button>
      </div>
      {camErr && <div className="err">{camErr} You can still type or use a handheld scanner.</div>}
    </div>
  );
});
