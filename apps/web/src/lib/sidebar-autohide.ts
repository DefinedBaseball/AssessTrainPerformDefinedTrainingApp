'use client';

import { useEffect } from 'react';

/* ── Auto-hiding left rail ─────────────────────────────────────────
   A page that wants the whole screen (the Session Video recording
   screen) calls `useSidebarAutoHide(true)`. That flags <html> with
   `data-sidebar-autohide`; Sidebar.module.css then takes the rail out
   of the layout and tucks it off the left edge. Hovering the left edge
   of the screen slides it back in (mouse), tapping the thin edge grip
   opens it (touch). Phones keep their bottom bar — the rules only apply
   above the phone breakpoint. The flag is removed when the page turns
   it off or unmounts, so every other page keeps the normal rail. */
export function useSidebarAutoHide(active: boolean) {
  useEffect(() => {
    if (!active) return;
    const root = document.documentElement;
    root.setAttribute('data-sidebar-autohide', '');
    return () => { root.removeAttribute('data-sidebar-autohide'); };
  }, [active]);
}
