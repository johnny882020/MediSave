import { useMemo } from 'react';
import { toSVG } from 'bwip-js/browser';

/** DataMatrix (default) rendered as inline SVG so it prints sharply at any size. */
export function Barcode({ text, size = 72, type = 'datamatrix' }: { text: string; size?: number; type?: string }) {
  const svg = useMemo(() => {
    try {
      return toSVG({ bcid: type, text, scale: 3, padding: 0 });
    } catch {
      return '';
    }
  }, [text, type]);
  return <span className="barcode" style={{ width: size, height: size, display: 'inline-block', flex: 'none' }} dangerouslySetInnerHTML={{ __html: svg }} />;
}
