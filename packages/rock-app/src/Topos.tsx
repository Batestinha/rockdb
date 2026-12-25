import {useEffect,useRef,useState} from 'react'
import {AdwaitaPreferencesGroup,Button,SearchField,Input} from '@topomare/ui'
import {BookOpen,ChevronLeft,ChevronRight,GalleryHorizontal,ZoomIn,ZoomOut} from 'lucide-react'
import type {Context} from './contract'
import './topos.css'

export const originalPreview=(raster:string)=>
  '/api/v2/catalog/source-evidence/'+encodeURIComponent(raster)+'/raster?collection=original-topos'

type Book={id:string;title:string;count:number;web:boolean}
type Sheet={raster:string;title:string;part:string;number:number;terms:string[];caption:string}
type Edition=Omit<Book,'count'>&{pages:Sheet[];tables?:{part:string;headers:string[];rows:string[][]}[]}
const fold=(s:string)=>s.toLowerCase().normalize('NFD').replace(/\p{M}/gu,'')
function useTopos<T>({request}:Context,path:string){
  const [data,setData]=useState<T>()
  const [failed,setFailed]=useState(false)
  const [attempt,retry]=useState(0)
  useEffect(()=>{
    const controller=new AbortController()
    setFailed(false)
    request<T>('/v2/catalog/source-evidence?collection=original-topos'+path,{signal:controller.signal}).then(d=>{
      if(!controller.signal.aborted)setData(d)
    }).catch(()=>{if(!controller.signal.aborted)setFailed(true)})
    return ()=>controller.abort()
  },[path,request,attempt])
  return {data,failed,retry:()=>retry(a=>a+1)}
}

function Shelf({ctx}:{ctx:Context}){
  const {t,navigate}=ctx
  const {data,failed,retry}=useTopos<Book[]>(ctx,'')
  const [query,search]=useState('')
  const books=data?.filter(b=>fold(b.title).includes(fold(query.trim())))
  return <section className="rock-page rt-shelf">
    <h2>{t('Original topos','Croquis originais')}</h2>
    <SearchField type="search" aria-label={t('Find a guide','Procurar guia')} placeholder={t('Find a guide','Procurar guia')}
      value={query} onChange={e=>search(e.currentTarget.value)}/>
    {failed?<Button onClick={retry}>{t('Try again online','Tentar de novo com ligação')}</Button>:
      !books?<p role="status">{t('Loading…','A carregar…')}</p>:
      !books.length?<p>{t('No matching guides','Nenhum guia encontrado')}</p>:
      <AdwaitaPreferencesGroup title={t('Guides','Guias')}>{books.map(b=>
        <button key={b.id} className="rt-book" type="button" onClick={()=>navigate('topos',{topo:b.id,sheet:'1'})}>
          <BookOpen size={19}/><span><strong>{b.title}</strong>
          <small>{b.count} {b.web?t('photos','fotos'):t('pages','páginas')}</small></span><ChevronRight size={17}/>
        </button>)}</AdwaitaPreferencesGroup>}
  </section>
}

function ImagePage({src,label,ctx}:{src:string;label:string;ctx:Context}){
  const [failed,fail]=useState(false)
  if(failed)return <Button onClick={()=>fail(false)}>{ctx.t('Retry image','Repetir imagem')}</Button>
  return <img alt={label} src={src} onError={()=>fail(true)}/>
}

function Reader({ctx,id}:{ctx:Context;id:string}){
  const {t,navigate,params}=ctx
  const {data:book,failed,retry}=useTopos<Edition>(ctx,'&book='+encodeURIComponent(id))
  const [zoom,setZoom]=useState(1)
  const [spread,toggle]=useState(false)
  const [query,search]=useState('')
  const frame=useRef<HTMLDivElement>(null)
  const sheet=Math.max(1,Math.min(book?.pages.length||1,Number(params.get('sheet'))||1))
  const pos=Number.isInteger(sheet)?sheet:1
  const page=book?.pages[pos-1]
  function go(n:number){
    if(book&&n>=1&&n<=book.pages.length&&Number.isInteger(n)){
      search('')
      navigate('topos',{topo:id,sheet:String(n)},true)
    }
  }
  useEffect(()=>{frame.current?.scrollTo(0,0)},[pos])
  const back=<Button icon={<ChevronLeft/>} onClick={()=>navigate('topos',{topo:null,sheet:null})}>{t('All topos','Todos os croquis')}</Button>
  if(!book||!page)return <div className="rock-page">{back}{failed?<Button onClick={retry}>{t('Retry','Repetir')}</Button>:<p role="status">{t('Loading…','A carregar…')}</p>}</div>
  const pages=book.pages
  const q=fold(query.trim())
  const show=spread&&!book.web&&pos<pages.length
  const heading=(p:Sheet)=>[p.part,p.title].filter(Boolean).join(' · ')
  const table=book.tables?.find(s=>s.part===page.part)
  const selected=params.get('selected')
  return <section className="rt-reader">
    <div className="rt-header">
      <div className="rock-actions">{back}<strong>{book.title}</strong>
      {selected&&<Button onClick={()=>navigate('explore',{selected})}>{t('Return to Explorer','Voltar ao mapa')}</Button>}</div>
      <SearchField type="search" aria-label={t('Find in this guide','Procurar no guia')} placeholder={t('Place or climb','Local ou escalada')}
        value={query} onChange={e=>search(e.currentTarget.value)}/>
    </div>
    {q?<div className="rt-results">
      <small>{t('Matches in the guide index','Resultados no índice do guia')}</small>
      {book.tables?.map(s=>{
        const matched=s.rows.filter(row=>fold(row.join(" ")).includes(q))
        const first=pages.findIndex(p=>p.part===s.part)
        return matched.length&&first>=0?<button type="button" className="rt-book" key={s.part} onClick={()=>go(first+1)}>
          <span>{s.part} · {t("Sector routes","Vias do setor")}<small>{matched.slice(0,4).map(row=>row.slice(1,4).join(" ")).join(" · ")}</small></span><ChevronRight size={18}/></button>:null
      })}
      {pages.map((p,i)=>{
        const terms=p.terms.filter(term=>fold(term).includes(q))
        return terms.length||fold(heading(p)+' '+p.caption).includes(q)?
          <button type="button" key={i} className="rt-book" onClick={()=>go(i+1)}><strong>{i+1}</strong>
          <span>{heading(p)||book.title}<small>{terms.slice(0,4).join(' · ')}</small></span><ChevronRight size={18}/></button>:null
      })}
      <p className="rt-empty">{t('No match in this index. Clear the search to browse every page.','Sem resultados neste índice. Limpe a pesquisa para ver todas as páginas.')}</p>
    </div>:<>
    <div className="rt-controls">
      <Button icon={<ChevronLeft/>} aria-label={t('Previous page','Página anterior')} disabled={pos===1} onClick={()=>go(pos-1)}/>
      <form key={pos} onSubmit={e=>{e.preventDefault();go(Number(new FormData(e.currentTarget).get('n')))}}><Input type="number" name="n" aria-label={t('Page','Página')} defaultValue={pos} min={1} max={pages.length} required/>
        <span>/ {pages.length}</span></form>
      <Button icon={<ChevronRight/>} aria-label={t('Next page','Página seguinte')} disabled={pos===pages.length} onClick={()=>go(pos+1)}/>
      <Button icon={<ZoomOut/>} disabled={zoom<=1} aria-label={t('Zoom out','Reduzir')} onClick={()=>setZoom(zoom-.5)}/>
      <Button icon={<ZoomIn/>} disabled={zoom>=4} aria-label={t('Zoom in','Ampliar')} onClick={()=>setZoom(zoom+.5)}/>
      {!book.web&&<Button icon={<GalleryHorizontal/>} aria-pressed={spread} aria-label={t('Two pages','Duas páginas')} onClick={()=>toggle(!spread)}/>}
    </div>
    <div className="rt-heading" aria-live="polite">{heading(page)}{!book.web&&page.number!==pos?' · '+t('PDF page ','Página do PDF ')+page.number:''}</div>
    <div className="rt-stage" tabIndex={0} ref={frame} onKeyDown={e=>{
      if(zoom!==1)return
      if(e.key==='ArrowRight')go(pos+1)
      if(e.key==='ArrowLeft')go(pos-1)
    }}>
      <div className="rt-pages" style={{width:zoom*100+'%',height:zoom*100+'%'}}>
        {pages.slice(pos-1,pos+(show?1:0)).map((p,i)=><ImagePage key={pos+i} ctx={ctx} label={book.title+' · '+heading(p)+' · '+(pos+i)}
          src={originalPreview(p.raster)}/>)}
      </div>
    </div>
    {page.caption&&<div className="rt-caption" tabIndex={0}>{page.caption}</div>}
    {table&&<details className="rt-table" key={table.part}>
      <summary>{t('Sector routes','Vias do setor')} · {table.part} ({table.rows.length})</summary>
      <div tabIndex={0}><table><thead><tr>{table.headers.map((h,i)=><th key={i}>{h}</th>)}</tr></thead>
        <tbody>{table.rows.map((row,i)=><tr key={i}>{row.map((cell,j)=><td key={j}>{cell}</td>)}</tr>)}</tbody>
      </table></div>
    </details>}
    </>}
  </section>
}
export function Topos(ctx:Context){
  const id=ctx.params.get('topo')
  return id&&/^[a-z0-9][a-z0-9-]{0,62}$/.test(id)?<Reader ctx={ctx} key={id} id={id}/>:<Shelf ctx={ctx}/>
}
