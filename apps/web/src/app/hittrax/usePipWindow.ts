'use client';

/* A small always-on-top window (Chrome's Document Picture-in-Picture) so
   the coach can change who's hitting while HitTrax fills the screen. The
   page renders into it with createPortal; the app's stylesheets and theme
   attributes are copied in so it looks like the rest of the app. */

import { useCallback, useEffect, useState } from 'react';

type DocumentPip = { requestWindow(o: { width: number; height: number }): Promise<Window> };

function docPip(): DocumentPip | null {
  if (typeof window === 'undefined') return null;
  return (window as unknown as { documentPictureInPicture?: DocumentPip }).documentPictureInPicture ?? null;
}

function copyStyles(target: Document) {
  for (const sheet of Array.from(document.styleSheets)) {
    try {
      const css = Array.from(sheet.cssRules).map((r) => r.cssText).join('\n');
      const style = target.createElement('style');
      style.textContent = css;
      target.head.appendChild(style);
    } catch {
      // Cross-origin sheet: link it instead.
      if (sheet.href) {
        const link = target.createElement('link');
        link.rel = 'stylesheet';
        link.href = sheet.href;
        target.head.appendChild(link);
      }
    }
  }
  for (const attr of Array.from(document.documentElement.attributes)) {
    if (attr.name === 'lang' || attr.name === 'class' || attr.name === 'style' || attr.name.startsWith('data-')) {
      target.documentElement.setAttribute(attr.name, attr.value);
    }
  }
  if (document.body.className) target.body.className = document.body.className;
}

export function usePipWindow() {
  const [win, setWin] = useState<Window | null>(null);
  const [supported, setSupported] = useState(false);

  useEffect(() => { setSupported(!!docPip()); }, []);

  const open = useCallback(async (title: string, width = 360, height = 560) => {
    const api = docPip();
    if (!api) throw new Error('This browser can’t open a floating window. Use Chrome.');
    const pip = await api.requestWindow({ width, height });
    copyStyles(pip.document);
    pip.document.title = title;
    pip.addEventListener('pagehide', () => setWin((w) => (w === pip ? null : w)));
    setWin(pip);
    return pip;
  }, []);

  const close = useCallback(() => {
    setWin((w) => { w?.close(); return null; });
  }, []);

  // Close it with the page.
  useEffect(() => () => { win?.close(); }, [win]);

  return { win, supported, open, close };
}
