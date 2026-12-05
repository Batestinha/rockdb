import assert from "node:assert/strict";
import test from "node:test";
import {validateImageReference, validateLocalImageBindings} from "./validate-deployment.mjs";

test("actual installed signed role references and accepted reader candidates retain exact role binding", () => {
  // Digest and repository are the retained non-secret OCI identities from the
  // installed 9dae012b release and independently qualified reader candidate.
  const prior = {
  "ROCKDB_API_IMAGE": "169.254.74.1:5055/topomare/rocksuite-pending-review-20261125-rockdb-api@sha256:772c2c47011a7ba539376d9a3a9a3751f486d3bf5f59081c1c2140c51424fdd5",
  "ROCKDB_DATABASE_IMAGE": "169.254.74.1:5055/topomare/rockdb-database@sha256:9ca47d6cfbb8c3ab83dc33de9f270ec01f6731593a2b4e47168fd1485ff8147b",
  "ROCKDB_MEDIA_IMAGE": "169.254.74.1:5055/topomare/roped-20261111-rockdb-media@sha256:9a87d7fa1f71341b4f33a95dac44ba9dbec01df547082e82d5b3b6d81e1c44e5",
  "ROCKDB_OPERATOR_IMAGE": "169.254.74.1:5055/topomare/record-panels-20261120-rockdb-operator@sha256:e5bb1665c65e0405001a860c96cbb0384e27a1402fda24fb5a1101f13538086a",
  "ROCKDB_WEB_IMAGE": "169.254.74.1:5055/topomare/record-panels-20261120-rockdb-web@sha256:68ac345577b449f912e155bb96787a40fefe81d398a540f2e0c5bf3277c1186d"
};
  const candidate = {...prior, ...{
  "ROCKDB_API_IMAGE": "169.254.74.1:5055/topomare/rocksuite-pending-review-20261125-rockdb-api@sha256:a3a5f3382cea8452e21f9c913b940cca8f53fdb32d58647aefc496053e0409f6",
  "ROCKDB_WEB_IMAGE": "169.254.74.1:5055/topomare/record-panels-20261120-rockdb-web@sha256:ef31695a09f402080e6fc4b9523490b0387fe8f879e5a39cf57b3fcc927e06a4",
  "ROCKDB_OPERATOR_IMAGE": "169.254.74.1:5055/topomare/record-panels-20261120-rockdb-operator@sha256:62875d815dedb74516a38c38c772851e8f03532de300bb412bed04d7a87f12e6"
}};
  for (const roleImages of [prior, candidate]) {
    const input = new Map(Object.entries(roleImages));
    for (const [key, reference] of input) {
      assert.equal(validateImageReference(reference, key), reference);
    }
    const model = {services: {api: {image:roleImages.ROCKDB_API_IMAGE},
      web: {image:roleImages.ROCKDB_WEB_IMAGE},
      migration: {image:roleImages.ROCKDB_OPERATOR_IMAGE}
    }};
    assert.doesNotThrow(() => validateLocalImageBindings(model, input));
    assert.throws(() => validateLocalImageBindings({services:{api:{image:roleImages.ROCKDB_WEB_IMAGE}}},input),
      /image_not_digest_pinned:api.image/u);
    assert.throws(() => validateLocalImageBindings({services:{api:{image:"ghcr.io/batestinha/rockdb-api@sha256:"+"a".repeat(64)}}},input),
      /local_image_role_binding_invalid:api/u);
    const wrongDigest = roleImages.ROCKDB_API_IMAGE.replace(/@sha256:[a-f0-9]{64}$/u,"@sha256:"+"a".repeat(64));
    assert.throws(() => validateLocalImageBindings({services:{api:{image:wrongDigest}}},input),
      /local_image_role_binding_invalid:api/u);
  }
  assert.throws(() => validateImageReference(candidate.ROCKDB_API_IMAGE, "__proto__"), /image_not_digest_pinned/u);
  const image = candidate.ROCKDB_API_IMAGE;
  for (const reference of [
    image.replace("169.254.74.1:5055","169.254.74.2:5055"),
    image.replace("169.254.74.1:5055","169.254.74.1:5056"),
    image.replace("/topomare/","/other/"), image.replace("/topomare/","/topomare/foreign/"),
    image.replace("-rockdb-api@", "-rockdb-web@"),
    image.replace("-rockdb-api@", "-rockdev-api@"),
    image.replace("@sha256:",":latest@sha256:"), image.split("@",1)[0]+":latest",
  ]) {
    assert.throws(() => validateImageReference(reference, "ROCKDB_API_IMAGE"), /image_not_digest_pinned/u);
  }

});

