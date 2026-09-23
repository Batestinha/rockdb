import { createHash, randomUUID } from "node:crypto";
import { canonicalJson } from "@topomare/rockdb-contracts";
import { describe, expect, it, vi } from "vitest";
import { HttpSourceCopyVerifier, SourceCopyError } from "../src/source-copy-verifier.js";

describe("Rockingest source-copy proposal gate",()=>{
  it("requires a verified receipt for the exact provenance document and hash",async()=>{
    const id=randomUUID(),sha256="a".repeat(64);
    const body={contract:"topomare.rockdb.source-copy.v1",sourceDocumentId:id,sha256,
      sizeBytes:100,objectKey:`source-copies/objects/${sha256}`,verifiedAt:"2026-09-23T00:00:00.000Z"};
    const receipt={...body,receiptSha256:createHash("sha256").update(canonicalJson(body)).digest("hex")};
    const fetcher=vi.fn().mockImplementation(async()=>new Response(JSON.stringify(receipt),{status:200}));
    const verifier=new HttpSourceCopyVerifier("http://media:3201","token",1000,fetcher);
    const provenance=[{kind:"SOURCE_DOCUMENT",reference:`sha256:${sha256}`,citation:JSON.stringify({sourceDocumentId:id})}];
    await expect(verifier.verify(provenance)).resolves.toBeUndefined();
    expect(fetcher.mock.calls[0]?.[0]).toContain(`/${id}/receipt?sha256=${sha256}`);
    await expect(verifier.verify([{...provenance[0]!,reference:`sha256:${"b".repeat(64)}`}]))
      .rejects.toMatchObject({code:"source_copy_unavailable"});
  });
  it("blocks absent or missing copied source evidence",async()=>{
    const id=randomUUID();
    const verifier=new HttpSourceCopyVerifier("http://media:3201","token",1000,
      vi.fn().mockResolvedValue(new Response(JSON.stringify({error:"not_found"}),{status:404})));
    await expect(verifier.verify([])).rejects.toBeInstanceOf(SourceCopyError);
    await expect(verifier.verify([{kind:"SOURCE_DOCUMENT",reference:`source-document:${id}`}]))
      .rejects.toMatchObject({code:"source_copy_required"});
    await expect(verifier.verify([{kind:"SOURCE_DOCUMENT",reference:`source-document:${id}`},
      {kind:"SOURCE_DOCUMENT",reference:"source-document:invalid"}]))
      .rejects.toMatchObject({code:"source_copy_required"});
  });
});
