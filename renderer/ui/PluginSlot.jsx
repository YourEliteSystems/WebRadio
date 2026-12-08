import React, { useEffect, useRef, useState } from 'react';
import { subscribe, slots } from './componentRegistry';
import { pluginUIRuntime } from '../plugins/ui/PluginUIRuntime';

/**
 * Renders all plugin UI entries registered to a specific slot via PluginUIRuntime.
 */
const EMPTY_SLOT = new Map();

export default function PluginSlot({ id }) {
  const containerRef = useRef(null);
  // Die Registry arbeitet copy-on-write: die Map-Identität ändert sich nur, wenn
  // genau dieser Slot geändert wurde. Fremde Registrierungen lösen kein Remount aus.
  const [slotPlugins, setSlotPlugins] = useState(() => slots.get(id) || EMPTY_SLOT);

  useEffect(() => {
    setSlotPlugins(slots.get(id) || EMPTY_SLOT);
    const unsubscribe = subscribe(() => {
      setSlotPlugins(slots.get(id) || EMPTY_SLOT);
    });
    return unsubscribe;
  }, [id]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const mountedKeys = [];
    container.innerHTML = '';

    slotPlugins.forEach((descriptor, pluginId) => {
      const safePluginId = String(pluginId || '').replace(/[^a-zA-Z0-9_-]/g, '-');
      const wrapper = document.createElement('div');
      wrapper.className = `plugin-slot-item plugin-${safePluginId}`;
      container.appendChild(wrapper);

      const mountKey = `slot:${id}:${pluginId}`;
      const result = pluginUIRuntime.mount(mountKey, wrapper, descriptor, {
        pluginId,
        slotId: id
      });

      if (!result.ok) {
        console.error(`Error rendering plugin slot ${id} for plugin ${pluginId}:`, result.error);
      }
      mountedKeys.push(mountKey);
    });

    return () => {
      for (const mountKey of mountedKeys) {
        pluginUIRuntime.unmount(mountKey);
      }
      if (container) {
        container.innerHTML = '';
      }
    };
  }, [slotPlugins, id]);

  if (slotPlugins.size === 0) return null;

  const safeSlotId = String(id || '').replace(/[^a-zA-Z0-9_-]/g, '-');
  return (
    <div className={`plugin-slot slot-${safeSlotId}`} ref={containerRef}></div>
  );
}
