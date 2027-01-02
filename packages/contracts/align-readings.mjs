// The 2.19.0 tarball predates RockExplorer 6ca0d28 and 2592e55.
// The record-information JS output must
// match the owner module byte for byte. Remove at the next package pin.
import {createHash} from 'node:crypto';
import {readFileSync, writeFileSync, renameSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';

// Backport the owner wire validators only. No local record resolution.
const base=fileURLToPath(new URL('../../node_modules/@topomare/rockexplorer/dist/climbing/',import.meta.url));
const sha=text=>createHash('sha256').update(text).digest('hex');
const decisions=`// The decision is atomic. Retain the source baseline snapshot even if a vote
// later changes the effective grade. An option never normalizes printed prose.
const decision = entry.extend({ sourceId: Id, evidenceIds: z.array(Id).min(1).max(64) });
export const DisciplineDecisionSchema = decision.extend({ kind: z.enum(['DWS', 'ROPED']) }).strict();
const ExactGradeSchema = z.object({ system: z.literal('French'), value: z.enum(FRENCH_ROUTE_GRADES) }).strict();
export const GradeApplicationSchema = decision.extend({
    baseline: StatedGradeSchema.nullable(),
    unconditional: z.literal('BASELINE').nullable(),
    options: z.array(z.object({ condition: z.string().trim().min(1).max(240),
        grade: z.union([z.literal('BASELINE'), ExactGradeSchema]) }).strict()).max(64),
}).strict().superRefine((v, ctx) => {
    const usesBaseline = v.options.some(o => o.grade === 'BASELINE');
    if ((usesBaseline || v.unconditional) && !v.baseline)
        ctx.addIssue({ code: 'custom', message: 'A baseline reference requires a stated baseline' });
    if (usesBaseline && v.unconditional)
        ctx.addIssue({ code: 'custom', message: 'A conditional baseline cannot also be unconditional' });
});
`;
const declarations=`type Decision={id:string;text:string;sourceId:string;evidenceIds:string[];observedAt?:string;sourceDate?:string};
type DisciplineDecision=Decision&{kind:'DWS'|'ROPED'};
type GradeApplication=Decision&{baseline:{system:string;value:string}|null;unconditional:'BASELINE'|null;
  options:{condition:string;grade:'BASELINE'|{system:'French';value:string}}[]};
export declare const DisciplineDecisionSchema:z.ZodType<DisciplineDecision>;
export declare const GradeApplicationSchema:z.ZodType<GradeApplication>;
`;
const changes=[
  ['explorer-browse.js',['b17c0413c39e5d7c5d3557738155adfdbc44c661d22c16f39a57ac9d9a857bfe'],'c04e13e3c4fd5ccadd24ff8054dee4ef16b3da9b39c93d94c3b20f77972a31d8',
    src=>src.replace(`/** Printed or topo numbers`,`export function routeSearchText(context) {
    if (!context)
        return '';
    return [context.discipline === 'DWS' ? 'DWS deep-water solo deep water solo psicobloc' : context.discipline ?? '',
        ...context.classifications, ...context.options.map(o => [o.condition, o.system, o.value].join(' '))].join(' ');
}
/** One and the same published option must satisfy both bounds. Sorting still
 * uses only an unconditional grade, independent of the current search. */
export function matchesDifficulty(kind, details, q, french, font) {
    const route = kind === 'ROUTE' || kind === 'PITCH', context = details.routeContext;
    const dws = route && context?.discipline === 'DWS';
    if (q.discipline === 'BOULDERING' && kind !== 'PROBLEM' || q.discipline === 'ROPED' && (!route || dws) || q.discipline === 'DWS' && !dws)
        return false;
    if (q.protectionStyle && (dws || (details.protectionStyle ?? (route ? 'UNKNOWN' : undefined)) !== q.protectionStyle))
        return false;
    if (!q.minimumGrade && !q.maximumGrade)
        return true;
    const rank = route ? french : font, lo = q.minimumGrade ? rank(q.minimumGrade) : -Infinity, hi = q.maximumGrade ? rank(q.maximumGrade) : Infinity;
    if (lo === undefined || hi === undefined)
        return false;
    const matches = (value) => { const n = rank(value); return n !== undefined && n >= lo && n <= hi; };
    return (!context?.noUnconditionalGrade && typeof details.gradeValue === 'string' && matches(details.gradeValue)) ||
        !!context?.options.some(o => o.system === 'French' && matches(o.value));
}
/** Printed or topo numbers`)],
  ['explorer-browse.d.ts',['3c99e619b65402daa529d027cec2b9d33fe35919a4c2b18a337833e192db02ce'],'5c993bb963e2e18277f8b67fe24e16bf0256c109dcc903802fdf9475d4160560',
    src=>src.replace(`export type ChildFacts = {
    order?: number;
    quality?: number;
    grade?: number;
};
export type ChildSort`,`export type RouteContext = {
    discipline?: 'DWS' | 'ROPED';
    classifications: string[];
    noUnconditionalGrade: boolean;
    options: {
        condition: string;
        system: string;
        value: string;
        basis: 'BASELINE' | 'EXACT';
    }[];
};
export type ChildFacts = {
    order?: number;
    quality?: number;
    grade?: number;
    routeContext?: RouteContext;
};
export declare function routeSearchText(context: RouteContext | undefined): string;
/** One and the same published option must satisfy both bounds. Sorting still
 * uses only an unconditional grade, independent of the current search. */
export declare function matchesDifficulty(kind: string, details: Record<string, unknown>, q: {
    discipline?: string | null | undefined;
    protectionStyle?: string | null | undefined;
    minimumGrade?: string | null | undefined;
    maximumGrade?: string | null | undefined;
}, french: (v: string) => number | undefined, font: (v: string) => number | undefined): boolean;
export type ChildSort`)],
  ['record-information.js',['9fe57f74780c67458e2ee5316be7c0427789b9d88d6e198bdfd388a4d611f365',
    '4c67b88530423c0b875302e6470a703888ee59a9b753fde34adcfecd6d67d166'],'442982fef22c40d2aea8d9c78d474b29153173b0e39f4ef485e81a7972c023d0',
    src=>"import { FRENCH_ROUTE_GRADES, StatedGradeSchema } from './route-grades.js';\n"+src
      .replace("'TABLE', 'PHOTO_CAPTION']","'TABLE', 'PHOTO_CAPTION', 'SCHEMATIC', 'HIGHLIGHT']")
      .replace('export const MAX_SOURCE',decisions+'export const MAX_SOURCE')
      .replace('    classifications: entries',`    disciplines: z.array(DisciplineDecisionSchema).length(1).optional(),
    gradeApplications: z.array(GradeApplicationSchema).length(1).optional(),
    classifications: entries`)
      .replace("'classifications', 'gradeReadings']","'classifications', 'gradeReadings', 'disciplines', 'gradeApplications']")
      .replace("    classifications: ['PROBLEM'", "    disciplines: ['ROUTE', 'PITCH'], gradeApplications: ['ROUTE', 'PITCH'],\n    classifications: ['PROBLEM'")],
  ['record-information.d.ts',['1108e837e46659d28e74c13476f243ab8912fc080df310c77b18d896d6d6160e',
    '967990189c7f2bc2f3593a60dc027c32abf256e2aafe07688e441d3e0df5ee11'],'e222e478366904bd43bafa469ece69f5bba66e6fa1556977816effd2fbeef4da',
    src=>declarations+src.replaceAll('"TABLE", "PHOTO_CAPTION"]','"TABLE", "PHOTO_CAPTION", "SCHEMATIC", "HIGHLIGHT"]')
      .replaceAll('"TABLE" | "PHOTO_CAPTION";','"TABLE" | "PHOTO_CAPTION" | "SCHEMATIC" | "HIGHLIGHT";')
      .replace('    classifications: z.',`    disciplines:z.ZodOptional<z.ZodArray<typeof DisciplineDecisionSchema>>;
    gradeApplications:z.ZodOptional<z.ZodArray<typeof GradeApplicationSchema>>;
    classifications: z.`)
      .replaceAll('    classifications?: {',`    disciplines?:DisciplineDecision[];
    gradeApplications?:GradeApplication[];
    classifications?: {`)
      .replace('"classifications", "gradeReadings"]','"classifications", "gradeReadings", "disciplines", "gradeApplications"]')
      .replace('    readonly classifications:',`    readonly disciplines: readonly ["ROUTE", "PITCH"];
    readonly gradeApplications: readonly ["ROUTE", "PITCH"];
    readonly classifications:`)],
  ['explorer.js',['28422cefcb732fb1525f6c2af357a8d715a1363b5f6d60c41642432a625de73f'],'944b98905d20c1f9bc6cc77533da544fe43a372226ec443c0de0548944a7b808',
    src=>src.replace("discipline: z.enum(['BOULDERING', 'ROPED'])","discipline: z.enum(['BOULDERING', 'ROPED', 'DWS'])")
      .replace("q.discipline === 'ROPED' ? frenchRouteRank","q.discipline !== 'BOULDERING' ? frenchRouteRank")
      .replace("import { OPENING_GROUPS,", "import { matchesDifficulty, OPENING_GROUPS,")
      .replace(/    if \(q.discipline === 'BOULDERING'[\s\S]*?(?=    if \(q.minimumPitches !== undefined \|\|)/,`    if (!matchesDifficulty(item.kind, item.details, q, frenchRouteRank, gradeRank))
        return false;
`)],
  ['explorer.d.ts',['20c0ce6c3042449b0cea4bb3236db4e875e4949c9f94586e141cd06f06137ecd'],'8be3e76412258807bd380281d4c7e178f720ea4ef45fda9f049594a30c791a9b',
    src=>src.replace('["BOULDERING", "ROPED"]','["BOULDERING", "ROPED", "DWS"]')
      .replaceAll('discipline?: "BOULDERING" | "ROPED"', 'discipline?: "BOULDERING" | "ROPED" | "DWS"')],
];
const pending=[];
for(const [extension,before,after,update] of changes){
  const file=base+extension;
  const src=readFileSync(file,'utf8');
  if(sha(src)===after)continue;
  assert.ok(before.includes(sha(src)),'Recheck RockExplorer source readings after dependency change: '+extension);
  const next=update(src);
  assert.equal(sha(next),after,'Unexpected RockExplorer grade contract: '+extension);
  pending.push({file,next});
}
for(const {file,next} of pending){
  const temp=file+'.'+process.pid;
  writeFileSync(temp,next,{flag:'wx'});
  renameSync(temp,file);
}
