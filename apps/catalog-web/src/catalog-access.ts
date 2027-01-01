import {accessPassageMarkers,readApproachPassages} from '@topomare/rockexplorer';
import {isObsolete} from '@topomare/rockexplorer/map/obsolete-presentation';
import type {ExplorerItemV1} from '@topomare/rockdb-contracts';
import {explorerReference} from '@topomare/rockexplorer/climbing/explorer';
import {sectorAccess,type AccessSelection} from '@topomare/rockexplorer/map/access-visibility';
import {readConnectorRanges,type ExplorerAccess} from '@topomare/rockexplorer/map/access-presentation';
const ids=(value:unknown):string[]=>Array.isArray(value)?value.filter((id):id is string=>typeof id==='string'):[];
/** Translate producer identities, keeping direct parking links and approach
 * ownership. Shared publication roots are deliberately not sector ownership. */
export function catalogAccess(items:readonly ExplorerItemV1[],selection:AccessSelection,openSectorIds:readonly string[]=[],openParkingPlaceIds:readonly string[]=openSectorIds):ExplorerAccess {
  const identity=explorerReference;
  const lines=items.flatMap(item=>item.kind==='APPROACH'&&item.geometry?.type==='LineString'?[{
    id:item.id,name:item.name,coordinates:item.geometry.coordinates as [number,number][],
    connectorRanges:readConnectorRanges(item.details.connectorRanges,item.geometry.coordinates.length),
    // Connectors Valhalla definitely could not route: dashed and labelled "Unverified" by the shared map.
    unverifiedRanges:readConnectorRanges(item.details.unverifiedRanges,item.geometry.coordinates.length),
    // The owner's terminal stops short of the sector (core 2.5.1): the shared map labels it "Termina a N m do setor".
    ...(typeof item.details.endsShortMetres==='number'&&Number.isFinite(item.details.endsShortMetres)?{endsShortMetres:item.details.endsShortMetres}:{}),
    preferred:item.details.parkingStartBlocked!==true&&item.details.preferred===true,obsolete:isObsolete(item.details.obsolete),properties:{...item.details,notes:item.description},
    // Its name is an unverified reading (core 2.6.1): the shared map labels it "<name> · Não verificado".
    ...(item.details.unverifiedName===true?{unverifiedName:true}:{}),
    ownerSectorIds:[...ids(item.details.sectors).map(id=>identity(item,id)),...(item.parentId?[item.parentId]:[])],
    parkingStartBlocked:item.details.parkingStartBlocked===true,
    parkingId:typeof item.details.parkingId==='string'?identity(item,item.details.parkingId):undefined,
  }]:[]);
  // A walk without a name of its own is labelled "Aproximação desde <parking>" by the shared map (core 2.8.2).
  const parkingNames=new Map(items.flatMap(item=>item.kind==='PARKING'&&item.name?[[item.id,item.name] as const]:[]));
  // Keep the stored link for selection while suppressing inferred "Approach from" labels.
  for(const line of lines){const parkingName=line.parkingId&&!line.parkingStartBlocked?parkingNames.get(line.parkingId):undefined;if(parkingName)Object.assign(line,{parkingName});}
  const parkingOwners=new Map<string,Set<string>>();
  for(const line of lines)if(line.parkingId){const owners=parkingOwners.get(line.parkingId)??new Set<string>();
    line.ownerSectorIds.forEach(id=>owners.add(id));parkingOwners.set(line.parkingId,owners);}
  const parkings=items.flatMap(item=>item.kind==='PARKING'&&item.geometry?.type==='Point'?[{
    id:item.id,name:item.name,estimated:item.details.estimated===true,obsolete:isObsolete(item.details.obsolete),
    ...(item.details.unverifiedName===true?{unverifiedName:true}:{}),coordinate:item.geometry.coordinates as [number,number],properties:{...item.details,notes:item.description},
    ownerSectorIds:[...ids(item.details.places).map(id=>identity(item,id)),...(item.parentId?[item.parentId]:[]),...(parkingOwners.get(item.id)??[])],
  }]:[]);
  const access=sectorAccess({parkings,lines},selection,openSectorIds,openParkingPlaceIds);
  // Technical passages of the walks shown (core 2.8.1): a marker at each, with a dashed drop to its bottom when known.
  const shown=new Set(access.lines.map(line=>line.id));
  const passages=items.flatMap(item=>item.kind==='APPROACH'&&shown.has(item.id)?
    accessPassageMarkers(readApproachPassages(item.details.passages),{obsolete:isObsolete(item.details.obsolete)}):[]);
  return passages.length?{...access,passages}:access;
}
