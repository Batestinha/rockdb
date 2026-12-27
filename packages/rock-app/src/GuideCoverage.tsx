import {useEffect,useState} from 'react'
import type {Context} from './contract'

interface Guide {
  id:string
  title:string
  listings:number
  linked:number
  visible:number
  photo:number
  topo:number
  unmatched:number
  placement:number
  unnamed:number
  maps:number
  checks:Record<string,number>
}
type Snapshot = {asOf:string;books:Guide[]}

export default function GuideCoverage({request,t,lang,navigate}:Context) {
  const [open,expand]=useState(false)
  const [snapshot,show]=useState<Snapshot>()
  const [failed,fail]=useState(false)
  const [book,select]=useState('')
  useEffect(()=>{
    if(!open)return
    const controller=new AbortController()
    fail(false)
    request<Snapshot>('/v2/catalog/source-evidence?collection=original-topos&coverage=1',
      {signal:controller.signal}).then(d=>{if(!controller.signal.aborted)show(d)},
      ()=>{if(!controller.signal.aborted)fail(true)})
    return ()=>controller.abort()
  },[open,request])
  const guide=snapshot?.books.find(b=>b.id===book)??snapshot?.books[0]
  return <details onToggle={e=>expand(e.currentTarget.open)} style={{margin:'1rem auto',maxWidth:820,padding:'0 1rem'}}>
    <summary style={{cursor:'pointer',fontWeight:650}}>{t('Guide coverage','Cobertura dos guias')}</summary>
    {open && (failed?<p role="alert">{t('Coverage unavailable','Cobertura indisponível')}</p>:
      !guide||!snapshot?<p role="status">{t('Loading…','A carregar…')}</p>:<>
      <p>{t('Last audit','Última verificação')} · {new Date(snapshot.asOf).toLocaleString(lang)}</p>
      <select style={{maxWidth:'100%',padding:6}} value={guide.id} onChange={e=>select(e.target.value)}
        aria-label={t('Guide','Guia')}>{snapshot.books.map(g=><option key={g.id} value={g.id}>{g.title}</option>)}</select>
      <dl style={{display:'grid',gridTemplateColumns:'minmax(0,1fr) auto',gap:6}}>
        <dt>{t('Source listings','Entradas no guia')}</dt><dd>{guide.listings}</dd>
        <dt>{t('Linked climbs visible','Escaladas associadas visíveis')}</dt><dd>{guide.visible} / {guide.linked}</dd>
        <dt>{t('No matching name','Sem nome correspondente')}</dt><dd>{guide.unmatched}</dd>
        <dt>{t('Unnamed listings','Entradas sem nome')}</dt><dd>{guide.unnamed}</dd>
        <dt>{t('Climbs placed at sector only','Escaladas apenas no setor')}</dt><dd>{guide.placement}</dd>
        <dt>{t('Climbs linked to a printed photo','Escaladas com fotografia do guia')}</dt><dd>{guide.photo}</dd>
        <dt>{t('Climbs linked to a published topo','Escaladas com croqui publicado')}</dt><dd>{guide.topo}</dd>
        <dt>{t('Linked maps','Mapas associados')}</dt><dd>{guide.maps}</dd>
        {guide.checks.guide_sectors!==undefined&&<>
          <dt>{t('Sectors checked','Setores analisados')}</dt>
          <dd>{guide.checks.guide_checked} / {guide.checks.guide_sectors}</dd>
          <dt>{t('Sectors verified in Explorer','Setores verificados no Explorer')}</dt>
          <dd>{guide.checks.guide_verified} / {guide.checks.guide_sectors}</dd>
          <dt>{t('Boulders and cliffs positioned','Blocos e falésias localizados')}</dt>
          <dd>{guide.checks.guide_positioned} / {guide.checks.guide_rocks}</dd>
          <dt>{t('Mapped approaches','Acessos no mapa')}</dt><dd>{guide.checks.guide_mapped}</dd>
          <dt>{t('Written directions only','Apenas indicações escritas')}</dt><dd>{guide.checks.guide_directions}</dd>
          <dt>{t('Access unresolved','Acesso por resolver')}</dt><dd>{guide.checks.guide_unresolved}</dd>
          {guide.checks.guide_withheld!==undefined&&<>
            <dt>{t('Access guidance withheld','Indicações de acesso omitidas')}</dt><dd>{guide.checks.guide_withheld}</dd>
          </>}
          <dt>{t('Access undocumented','Acesso sem documentação')}</dt><dd>{guide.checks.guide_undocumented}</dd>
          <dt>{t('No approach needed','Sem aproximação necessária')}</dt><dd>{guide.checks.guide_not_applicable}</dd>
          <dt>{t('Marked photos awaiting digitization','Fotos assinaladas por digitalizar')}</dt>
          <dd>{guide.checks.guide_queued} / {guide.checks.guide_eligible}</dd>
        </>}
      </dl>
      {guide.checks.guide_sectors===undefined
        ? <p>{t('Access and digitization coverage have yet to be verified.',
          'A cobertura de acessos e digitalização ainda não foi verificada.')}</p>
        : <p>{t('Access and photo counts cover the checked sectors. A sector can have multiple approaches.',
          'As contagens de acessos e fotos abrangem os setores analisados. Um setor pode ter vários acessos.')}</p>}
      <p>{t('One climb can have several listings. A link does not confirm the line or crop.',
         'Uma escalada pode ter várias entradas. A ligação não confirma o traçado nem o recorte.')}</p>
      <button type="button" onClick={()=>navigate('topos',{topo:guide.id,sheet:'1'})}>
        {t('Open original','Abrir original')}</button>
      </>)}
  </details>
}
