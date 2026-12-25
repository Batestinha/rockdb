export class CatalogRequestError extends Error {
  readonly status:number
  /** The service's own error code and explanation, when it sent a small JSON body. Never shown without a translated lead. */
  readonly code:string|undefined
  readonly detail:string|undefined
  constructor(message:string,status:number,body?:unknown) {
    super(message)
    this.status=status
    const value=body&&typeof body==='object'?body as Record<string,unknown>:{}
    this.code=typeof value.error==='string'?value.error.slice(0,120):undefined
    this.detail=typeof value.message==='string'?value.message.slice(0,600):typeof value.detail==='string'?value.detail.slice(0,600):undefined
  }
}
