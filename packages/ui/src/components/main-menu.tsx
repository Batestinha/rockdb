import { Menu } from "@base-ui/react/menu";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useAppearance, type DesktopDensity, type ThemeChoice } from "../appearance.js";
import { Menu as MenuIcon } from "../icons.js";
import { Button } from "./button.js";
import { ComboBox } from "./combo-box.js";
import { showKeyboardShortcuts } from "./keyboard-shortcuts.js";
import { DialogPanel, usePopupZ } from "./overlays.js";
import { AdwaitaPreferencesGroup, PreferenceField } from "./preferences.js";

export function MainMenu({ app, description, language = "en", languagePicker, account, pageActions, signedIn = true }: {
  app: string;
  description: string;
  language?: "en" | "pt";
  languagePicker?: ReactNode;
  account?: ReactNode;
  pageActions?: () => void;
  signedIn?: boolean;
}) {
  const pt = language === "pt";
  const label = pt ? "Menu principal" : "Main Menu";
  const preferences = pt ? "Preferências" : "Preferences";
  const about = (pt ? "Acerca de " : "About ") + app;
  const [panel, setPanel] = useState<"preferences" | "about" | "account">();
  const trigger = useRef<HTMLButtonElement>(null);
  const returnFocus = useRef<HTMLElement | null>(null);
  useEffect(() => {
    const button = trigger.current;
    const openPreferences = (event: Event) => {
      event.preventDefault();
      returnFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : button;
      setPanel("preferences");
    };
    button?.addEventListener("topomare:preferences", openPreferences);
    return () => button?.removeEventListener("topomare:preferences", openPreferences);
  }, []);
  const openPanel = (next: NonNullable<typeof panel>) => {
    returnFocus.current = trigger.current;
    setPanel(next);
  };
  const z = usePopupZ(50);
  const { theme, density, device, editable, error, retry, setAppearance } = useAppearance();
  const themeLabel = pt ? "Tema" : "Theme";
  const densityLabel = pt ? "Densidade no computador" : "Desktop density";
  const accountLabel = pt ? "Conta" : "Account";
  return <>
    <Menu.Root>
      <Menu.Trigger ref={trigger} data-main-menu="" aria-keyshortcuts="F10" aria-label={label} title={label}
        render={<Button variant="text" icon={<MenuIcon size={20} aria-hidden />} />} />
      <Menu.Portal>
        <Menu.Positioner align="end" sideOffset={4} style={{ zIndex: z }}>
          <Menu.Popup data-ui="main-menu" aria-label={label} className="ui-menu">
            {pageActions && <Menu.Item className="ui-menu-item" onClick={pageActions}>Page Actions</Menu.Item>}
            {account && <Menu.Item className="ui-menu-item" onClick={() => openPanel("account")}>{accountLabel}</Menu.Item>}
            <Menu.Item className="ui-menu-item" aria-keyshortcuts="Control+," onClick={() => openPanel("preferences")}>{preferences}</Menu.Item>
            <Menu.Item className="ui-menu-item" onClick={() => {
              trigger.current?.focus();
              showKeyboardShortcuts();
            }}>{pt ? "Atalhos de teclado" : "Keyboard Shortcuts"}</Menu.Item>
            <Menu.Item className="ui-menu-item" onClick={() => openPanel("about")}>{about}</Menu.Item>
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
    {panel && <DialogPanel open unmountOnClose finalFocus={returnFocus} onDismiss={() => setPanel(undefined)}
      title={panel === "preferences" ? preferences : panel === "account" ? accountLabel : about}>
      {panel === "account" ? <div onClick={event => {
        if ((event.target as Element).closest("a, button")) setPanel(undefined);
      }}>{account}</div> : panel === "about" ? <p>{description}</p> : <>
        {signedIn && <AdwaitaPreferencesGroup title={pt ? "Aparência" : "Appearance"}
          description={device ? pt ? "O tema aplica-se a todos os dispositivos desta conta." : "Theme applies to all devices on this account." : undefined}>
          <PreferenceField kind="combo" label={themeLabel}>
            <ComboBox<ThemeChoice> aria-label={themeLabel} value={theme} disabled={!editable} onChange={theme => setAppearance({ theme })}
              options={[{ value: "system", label: pt ? "Sistema" : "System" }, { value: "light", label: pt ? "Claro" : "Light" },
                { value: "dark", label: pt ? "Escuro" : "Dark" }]} />
          </PreferenceField>
          {density && <PreferenceField kind="combo" label={densityLabel}>
            <ComboBox<DesktopDensity> aria-label={densityLabel} value={density} disabled={!editable} onChange={density => setAppearance({ density })}
              options={[{ value: "comfortable", label: pt ? "Confortável" : "Comfortable" }, { value: "compact", label: pt ? "Compacta" : "Compact" }]} />
          </PreferenceField>}
        </AdwaitaPreferencesGroup>}
        {error && <div role="status">{pt ? "Não foi possível sincronizar a aparência." : "Couldn’t sync appearance."}
          <Button onClick={() => void retry?.()}>{pt ? "Tentar novamente" : "Retry"}</Button></div>}
        {languagePicker && <AdwaitaPreferencesGroup>
          <PreferenceField kind="combo" label={pt ? "Idioma" : "Language"}>{languagePicker}</PreferenceField>
        </AdwaitaPreferencesGroup>}
      </>}
    </DialogPanel>}
  </>;
}
