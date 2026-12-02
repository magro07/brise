import { useEffect } from "react";
import {
  AppWindow,
  Columns2,
  LayoutGrid,
  Maximize2,
  Pin,
  Plus,
  RotateCcw,
  Save,
  Trash2,
} from "lucide-react";
import { askText } from "../../lib/dialogs";
import { useStore } from "../../lib/store";
import { BUILTIN_LAYOUTS, useWindows, windowsApi } from "../../lib/windows";
import { Menu, MenuContent, MenuItem, MenuLabel, MenuSeparator, MenuTrigger, clsx } from "../ui";

/** Fenster- & Layout-Menü in der Kopfzeile (Presets, Multi-Window, Always-on-Top). */
export function WindowMenu() {
  const info = useWindows((s) => s.info);
  const customLayouts = useWindows((s) => s.customLayouts);
  const activeLayoutId = useWindows((s) => s.activeLayoutId);
  const panes = useStore((s) => s.panes.length);
  const { refreshInfo, applyLayout, saveCurrentLayout, deleteLayout, equalizePanes } = useWindows.getState();

  useEffect(() => {
    void refreshInfo();
  }, [refreshInfo]);

  const togglePin = async () => {
    await windowsApi.setAlwaysOnTop(!(info?.alwaysOnTop ?? false)).catch(() => {});
    await refreshInfo();
  };

  return (
    <Menu onOpenChange={(o) => o && void refreshInfo()}>
      <MenuTrigger asChild>
        <button
          title="Fenster & Layouts"
          aria-label="Fenster & Layouts"
          className={clsx(
            "flex h-7 items-center gap-1 rounded-lg px-1.5 text-[0.8em] transition-colors",
            info?.alwaysOnTop ? "bg-accent-soft text-accent" : "text-muted hover:bg-hover hover:text-fg",
          )}
        >
          <LayoutGrid className="h-3.5 w-3.5" />
          {info?.alwaysOnTop && <Pin className="h-2.5 w-2.5" />}
        </button>
      </MenuTrigger>
      <MenuContent align="end" className="w-64">
        <MenuLabel>Arbeitsbereich-Layouts</MenuLabel>
        {BUILTIN_LAYOUTS.map((l) => (
          <MenuItem key={l.id} checked={activeLayoutId === l.id} description={l.description} onSelect={() => applyLayout(l)}>
            {l.name}
          </MenuItem>
        ))}

        {customLayouts.length > 0 && (
          <>
            <MenuSeparator />
            <MenuLabel>Eigene Layouts</MenuLabel>
            {customLayouts.map((l) => (
              <MenuItem key={l.id} checked={activeLayoutId === l.id} description={l.description} onSelect={() => applyLayout(l)}>
                {l.name}
              </MenuItem>
            ))}
          </>
        )}

        <MenuSeparator />
        <MenuItem
          icon={<Save />}
          onSelect={async () => {
            const name = await askText("Aktuelles Layout speichern", "z. B. Mein Review-Setup");
            if (name?.trim()) saveCurrentLayout(name.trim());
          }}
        >
          Aktuelles Layout speichern …
        </MenuItem>
        {customLayouts.length > 0 && (
          <MenuItem
            icon={<Trash2 />}
            onSelect={() => {
              const last = customLayouts[customLayouts.length - 1];
              if (last) deleteLayout(last.id);
            }}
          >
            Letztes eigenes Layout löschen
          </MenuItem>
        )}
        {panes > 1 && (
          <MenuItem icon={<Columns2 />} onSelect={equalizePanes}>
            Split-Breiten angleichen
          </MenuItem>
        )}

        <MenuSeparator />
        <MenuLabel>Fenster-Steuerung</MenuLabel>
        <MenuItem icon={<Plus />} onSelect={() => void windowsApi.newWindow()}>
          Neues Brise-Fenster öffnen
        </MenuItem>
        <MenuItem icon={<Pin />} checked={!!info?.alwaysOnTop} onSelect={() => void togglePin()}>
          Immer im Vordergrund
        </MenuItem>
        <MenuItem
          icon={<Maximize2 />}
          checked={!!info?.fullscreen}
          onSelect={async () => {
            await windowsApi.toggleFullscreen().catch(() => {});
            await refreshInfo();
          }}
        >
          Vollbild umschalten
        </MenuItem>
        <MenuItem icon={<AppWindow />} onSelect={() => void windowsApi.center().catch(() => {})}>
          Fenster zentrieren
        </MenuItem>
        <MenuItem icon={<RotateCcw />} onSelect={() => applyLayout(BUILTIN_LAYOUTS[0])}>
          Standard-Layout wiederherstellen
        </MenuItem>
      </MenuContent>
    </Menu>
  );
}
