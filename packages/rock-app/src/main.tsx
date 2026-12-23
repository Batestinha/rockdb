import {createRoot} from 'react-dom/client'
import './base.css'
import App from './App'

createRoot(document.getElementById('root')!).render(<App/>)
if(import.meta.env.PROD && 'serviceWorker' in navigator){
  void navigator.serviceWorker.register('/service-worker.js',{type:'module',scope:'/'}).catch(()=>{
    window.dispatchEvent(new Event('rockdb:offline-unavailable'))
  })
}
