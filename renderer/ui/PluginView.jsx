import React, { useEffect, useRef, useState } from 'react';
import { t } from '../localization/instance.js';

/**
 * PluginView – Platzhalter und Positionsgeber für die native Plugin-View.
 *
 * Der eigentliche Plugin-Code läuft in einem eigenen WebContentsView
 * (sandboxed, eigene Session, eigener Prozess). Dieser Core-Renderer kennt
 * weder Plugin-Funktionen noch Plugin-DOM. Er meldet ausschließlich den
 * sichtbaren Content-Bereich an den Main-Prozess und aktiviert die Route.
 */
export default function PluginView({ viewId }) {
  const containerRef = useRef(null);
  const [state, setState] = useState({ checked: false, hosted: false, reason: null });

  useEffect(() => {
    const node = containerRef.current;
    const bridge = window.pluginHostAPI;
    if (!node || !bridge) {
      setState({ checked: true, hosted: false, reason: 'no-bridge' });
      return undefined;
    }

    let cancelled = false;
    let observer = null;

    const reportBounds = () => {
      try {
        const rect = node.getBoundingClientRect();
        if (rect.width < 1 || rect.height < 1) return;
        bridge.setBounds({
          x: Math.round(rect.left),
          y: Math.round(rect.top),
          width: Math.round(rect.width),
          height: Math.round(rect.height)
        });
      } catch {
        /* window may be closing */
      }
    };

    reportBounds();
    if (typeof ResizeObserver === 'function') {
      observer = new ResizeObserver(reportBounds);
      observer.observe(node);
    }
    window.addEventListener('resize', reportBounds);

    if (!viewId || viewId === 'home') {
      bridge.deactivate();
      setState({ checked: true, hosted: false, reason: 'core-route' });
    } else {
      bridge.activate(viewId).then((result) => {
        if (cancelled) return;
        setState({
          checked: true,
          hosted: Boolean(result?.hosted),
          reason: result?.reason || null
        });
        reportBounds();
      }).catch(() => {
        if (!cancelled) setState({ checked: true, hosted: false, reason: 'error' });
      });
    }

    return () => {
      cancelled = true;
      observer?.disconnect();
      window.removeEventListener('resize', reportBounds);
      try { bridge.deactivate(); } catch { /* window closing */ }
    };
  }, [viewId]);

  const safeViewClass = String(viewId || '').replace(/[^a-zA-Z0-9_-]/g, '-');
  return (
    <div
      className={`plugin-view-container plugin-${safeViewClass}`}
      style={{ padding: '0', height: '100%', overflow: 'hidden' }}
      ref={containerRef}
      data-plugin-view={viewId || ''}
      data-plugin-hosted={state.hosted ? 'true' : 'false'}
    >
      {state.checked && !state.hosted && (
        <div style={{ padding: '24px' }}>
          <h2 style={{ marginBottom: '8px' }}>{viewId || ''}</h2>
          <div className="error" style={{ color: 'var(--text-muted, #9ca3af)', fontSize: '13px' }}>
            {state.reason === 'forbidden'
              ? t('plugins.viewError', { message: 'Zugriff verweigert.' })
              : t('plugins.viewMissing', { id: viewId || '' })}
          </div>
        </div>
      )}
    </div>
  );
}
