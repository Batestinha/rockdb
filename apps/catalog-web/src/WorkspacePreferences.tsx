import {Settings} from 'lucide-react';
import { Button, Popover, Select, Space } from "antd";
import { useWorkspacePreferences } from "./use-workspace-preferences.js";
import { publishPreferences } from "./workspace-preferences.js";

export function WorkspacePreferences() {
  const { theme, language } = useWorkspacePreferences();
  const controls=<Space wrap size="small" className="workspace-preferences">
    <Select aria-label={language === "pt" ? "Tema" : "Theme"} value={theme} style={{ minWidth: 106 }}
      onChange={theme => publishPreferences({ theme })}
      options={[{ value: "dark", label: language === "pt" ? "Escuro" : "Dark" }, { value: "light", label: language === "pt" ? "Claro" : "Light" }]} />
    <Select aria-label={language === "pt" ? "Idioma" : "Language"} value={language} style={{ minWidth: 122 }}
      onChange={language => publishPreferences({ language })}
      options={[{ value: "pt", label: "Português" }, { value: "en", label: "English" }]} />
  </Space>;
  return <><div className="desktop-preferences">{controls}</div><div className="mobile-preferences"><Popover trigger="click" content={controls}><Button aria-label={language==='pt'?'Preferências':'Preferences'} icon={<Settings size={17}/>}/></Popover></div></>;
}
