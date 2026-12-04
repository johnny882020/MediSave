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
/**
 * Scan feedback that does not rely on one sense (FDA human factors guidance, Table B.1):
 * the screen always shows the result in words and colour; in addition a sound and, on phones,
 * a vibration. Tones combine several frequencies so that users with high-frequency hearing loss
 * or in a noisy room can still hear them, and accept/reject differ in pitch, rhythm and length.
 *   accepted: one short rising two-note chirp; rejected: three low buzzes.
 */
export function beep(ok: boolean) {
  try {
    audio ??= new AudioContext();
    const t0 = audio.currentTime;
    const tone = (freqs: number[], start: number, dur: number, type: OscillatorType) => {
      const g = audio!.createGain();
      g.gain.setValueAtTime(0.0001, t0 + start);
      g.gain.exponentialRampToValueAtTime(0.09, t0 + start + 0.01);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + start + dur);
      g.connect(audio!.destination);
      for (const f of freqs) {
        const o = audio!.createOscillator();
        o.type = type;
        o.frequency.value = f;
        o.connect(g);
        o.start(t0 + start);
        o.stop(t0 + start + dur + 0.02);
      }
    };
    if (ok) {
      tone([880, 1760], 0, 0.08, 'sine');
      tone([1175, 2350], 0.09, 0.1, 'sine');
    } else {
      for (const s of [0, 0.22, 0.44]) tone([220, 330, 660], s, 0.16, 'square');
    }
  } catch {
    /* audio not available: the on-screen message still shows the result */
  }
  navigator.vibrate?.(ok ? 60 : [150, 80, 150, 80, 150]);
}

/** How the code reached MediSave: phone camera, a handheld scanner (keyboard wedge), or typed. */
export type InputMethod = 'camera' | 'scanner' | 'manual';

export interface ScannerHandle { focus: () => void }

/**
 * Accepts barcodes from (a) a Bluetooth/USB scanner acting as a keyboard (types the code and Enter),
 * (b) the phone camera, or (c) manual typing. The camera stays on between scans.
 */
export const Scanner = forwardRef<ScannerHandle, { onScan: (text: string, method: InputMethod) => void; prompt: string; disabled?: boolean }>(function Scanner({ onScan, prompt, disabled }, ref) {
  const [text, setText] = useState('');
  const [camera, setCamera] = useState(false);
  const [camErr, setCamErr] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const last = useRef<{ t: string; at: number }>({ t: '', at: 0 });
  // Handheld scanners "type" a whole code in a few milliseconds; people do not.
  const typing = useRef<{ first: number; keys: number; pasted: boolean }>({ first: 0, keys: 0, pasted: false });
  const cb = useRef(onScan);
  cb.current = onScan;
  useImperativeHandle(ref, () => ({ focus: () => input.current?.focus() }));

  const emit = (raw: string, method: InputMethod) => {
    const t = raw.replace(/\r|\n/g, '').trim();
    if (!t) return;
    const now = Date.now();
    if (t === last.current.t && now - last.current.at < 2500) return; // the camera sees the same code many times a second
    last.current = { t, at: now };
    cb.current(t, method);
  };
  const keyedMethod = (): InputMethod => {
    const k = typing.current;
    const perKey = k.keys > 1 ? (Date.now() - k.first) / k.keys : Infinity;
    typing.current = { first: 0, keys: 0, pasted: false };
    return !k.pasted && perKey < 35 ? 'scanner' : 'manual';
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
          if (res) emit(res.getText(), 'camera');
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
          onPaste={() => { typing.current.pasted = true; }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              emit(text, keyedMethod());
              setText('');
            } else if (e.key.length === 1) {
              if (!typing.current.keys) typing.current.first = Date.now();
              typing.current.keys++;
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
