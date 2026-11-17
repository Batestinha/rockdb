import {describe,expect,it} from 'vitest';
import {placeCredits} from './placeCredits.js';

const item=(provenance:Record<string,unknown>,source:'ROCKDEV'|'CLIMBING_INGEST'='ROCKDEV')=>({source,provenance});
const guide={title:'Baia do Mexilhoeiro.pdf',kind:'file',url:null,edition:null,guide:null};

describe('place credits',()=>{
  it('credits the document, not Rockdev, for an imported place',()=>{
    expect(placeCredits(item({documents:[guide]}))).toEqual([{label:'Baia do Mexilhoeiro.pdf'}]);
  });
  it('credits both once a person edits it in Rockdev',()=>{
    expect(placeCredits(item({documents:[guide],humanEdited:true})).map(c=>c.label)).toEqual(['Baia do Mexilhoeiro.pdf','RockDev']);
  });
  it('names the guide of a split guidebook and links a website',()=>{
    expect(placeCredits(item({documents:[{...guide,title:'1. Mito.pdf',guide:'Sintra Boulder Guide'}]}))[0]!.label).toBe('Sintra Boulder Guide · 1. Mito.pdf');
    expect(placeCredits(item({documents:[{...guide,title:'Cabo',kind:'web',url:'https://cabo.example'}]}))[0]).toEqual({label:'Cabo',url:'https://cabo.example'});
  });
  it('still credits Rockdev for a place made there',()=>{
    expect(placeCredits(item({documents:[]}))).toEqual([{label:'RockDev'}]);
    expect(placeCredits(item({humanEdited:true}))).toEqual([{label:'RockDev'}]);
  });
  it('uses current owner source references for guidebook imports and hybrids',()=>{
    const sources=[{sourceId:'guide',subjectId:'route',title:'Cabo da Roca'}];
    expect(placeCredits(item({sources},'CLIMBING_INGEST'))).toEqual([{label:'Cabo da Roca'}]);
    expect(placeCredits(item({sources,humanEdited:true},'CLIMBING_INGEST')))
      .toEqual([{label:'Cabo da Roca'},{label:'RockDev'}]);
  });
});
