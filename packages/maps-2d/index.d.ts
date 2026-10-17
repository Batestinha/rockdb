import type {MapOptions,Map,ExpressionSpecification} from 'maplibre-gl';
export function createMapRenderer(options:MapOptions):Map;
export function mapWayWidth(highway:ExpressionSpecification,casing?:boolean):ExpressionSpecification;
export function geometryBounds(geometry:{type:string;coordinates:unknown}|null):[number,number,number,number]|null;
export function planTiles(bounds:readonly number[],minzoom:number,maxzoom:number,maximum?:number):Array<{z:number;x:number;y:number}>;
