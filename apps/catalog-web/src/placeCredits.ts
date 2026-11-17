import type {ExplorerItemV1} from '@topomare/rockdb-contracts';
import {sourceCredits} from '@topomare/rockexplorer';
import {t} from './i18n.js';

/** The owner retains source titles and actual human authoring independently. */
export function placeCredits(item:Pick<ExplorerItemV1,'source'|'provenance'>):{label:string;url?:string}[]{
  return sourceCredits(item,t);
}
