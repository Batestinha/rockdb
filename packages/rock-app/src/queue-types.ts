// Minimum persisted fields used by the audited logbook queue. Validation remains with the logbook API.
export interface LogbookEntryInput {
  climbId:string
  climbedOn:string
  [field:string]:unknown
}
export interface LogbookEntry extends LogbookEntryInput {
  id:string
  version:number
  createdAt:string
}
