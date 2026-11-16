import type {ComponentProps} from 'react';
import {RopedDetails} from '@topomare/rockexplorer';
import {RouteStructureSchema} from '@topomare/rockexplorer/climbing/roped-model';

/** An empty optional route structure is not evidence of missing pitches. Keep
 * real pitch sequences and route information, without turning every line into
 * an empty multi-pitch collection in the viewer. */
export function ClimbRopedDetails(props:ComponentProps<typeof RopedDetails>){
 const route=RouteStructureSchema.safeParse(props.item.details.route).data;
 const empty=route&&!route.pitchIds.length&&route.statedPitchCount===null&&!route.belays.length&&!route.descents.length
  &&!route.startDirections&&!route.startSegmentIds.length&&!route.variantOfId;
 return <RopedDetails {...props} item={empty?{...props.item,details:{...props.item.details,route:undefined}}:props.item}/>;
}
