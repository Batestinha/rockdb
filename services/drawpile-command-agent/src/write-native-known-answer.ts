import { createNativeContractKnownAnswer } from "./native-known-answer.js";

const arguments_ = process.argv.slice(2);
if (arguments_.length > 3) {
  throw new Error("usage: write-native-known-answer [session-ulid] [photo-layer-id] [route-layer-id]");
}
const [drawpileSessionUlid, photoLayerIdText, routeLayerIdText] = arguments_;
const knownAnswer = await createNativeContractKnownAnswer({
  ...(drawpileSessionUlid ? { drawpileSessionUlid } : {}),
  ...(photoLayerIdText ? { photoLayerId: parseInteger(photoLayerIdText) } : {}),
  ...(routeLayerIdText ? { routeLayerId: parseInteger(routeLayerIdText) } : {}),
});
process.stdout.write(`${JSON.stringify(knownAnswer, null, 2)}\n`);

function parseInteger(value: string): number {
  if (!/^[1-9][0-9]{0,6}$/u.test(value)) throw new Error("layer ID is invalid");
  return Number(value);
}
