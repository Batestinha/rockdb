import portuguese from "./pt-PT.json" with { type: "json" };
import {explorerPortuguese} from '@topomare/rockexplorer';
import { getPreferences } from "./workspace-preferences.js";
/** Interface copy only. Interpolated names, messages and evidence retain their exact values. */
export function t(english: string, ...values: unknown[]): string {
  const template = getPreferences().language === "pt" ? ((portuguese as Record<string, string>)[english] ?? explorerPortuguese[english] ?? english) : english;
  const named=values.length===1&&values[0]!==null&&typeof values[0]==='object'?values[0] as Record<string,unknown>:undefined;
  return template.replace(/\{([a-zA-Z_][a-zA-Z0-9_]*|\d+)\}/gu,(match,key:string)=>{
    const value=named&&Object.hasOwn(named,key)?named[key]:/^\d+$/u.test(key)?values[Number(key)]:undefined;
    return value===undefined?match:String(value);
  });
}
