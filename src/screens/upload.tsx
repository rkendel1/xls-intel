import { useState } from "react";
import { useFeltKit, useMutation } from "@feltdb/feltkit/react";
import { api } from "../../feltkit/_generated/api";
import { Badge, Fact, Failure, Mono, useRun, when } from "../ui";
import { go } from "../App";

/** Inline upload carries base64 in one request; the server accepts up to 12 MB of it (about 9 MB of file). */
const MAX_INLINE = 9 * 1024 * 1024;

async function toBase64(file: File): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

function Picker({ file, onFile }: { file: File | null; onFile: (f: File | null) => void }) {
  const [over, setOver] = useState(false);
  return (
    <label className={`dropzone ${over ? "over" : ""}`} onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)}
      onDrop={(e) => { e.preventDefault(); setOver(false); onFile(e.dataTransfer.files[0] ?? null); }}>
      <input type="file" accept=".xlsx,.xlsm,.csv,.tsv,.txt" className="sr-only" onChange={(e) => onFile(e.target.files?.[0] ?? null)} />
      {file ? <div><strong>{file.name}</strong><div className="small muted">{(file.size / 1024).toFixed(1)} KB</div></div>
        : <div><strong>Drop the workbook here, or choose it</strong><div className="small muted">.xlsx or .csv, up to 9 MB. Macros are never run; the file is kept unchanged as evidence.</div></div>}
    </label>
  );
}

export function NewProject({ onCreated }: { onCreated: (id: string) => void }) {
  const create = useMutation(api.projects.create);
  const upload = useMutation(api.workbooks.upload);
  const [name, setName] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const { busy, error, run } = useRun();
  const submit = () => run(async () => {
    if (!file) throw new Error("Choose the workbook.");
    if (file.size > MAX_INLINE) throw new Error("This file is larger than 9 MB, which this upload accepts.");
    const id = (await create({ name: (name || file.name.replace(/\.[^.]+$/, "")).trim() })) as string;
    await upload({ projectId: id, name: file.name, base64: await toBase64(file) });
    onCreated(id);
  });
  return (
    <div>
      <div className="page-head"><div><div className="eyebrow">Step 1 · Upload</div><h1>Start with the spreadsheet you already use</h1>
        <p className="muted">It is read deterministically: sheets, tables, formulas, validation, formatting and the data itself. Everything it concludes cites the cells it came from. You approve what gets built.</p></div></div>
      <form className="panel panel-pad stack" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
        <Picker file={file} onFile={setFile} />
        <div className="field"><label htmlFor="pname">Project name</label><input id="pname" className="input" placeholder={file?.name.replace(/\.[^.]+$/, "") ?? "Order tracker"} value={name} onChange={(e) => setName(e.target.value)} maxLength={120} /></div>
        <Failure error={error} />
        <div><button className="btn primary" disabled={busy || !file}>{busy ? "Uploading…" : "Upload and analyse"}</button></div>
      </form>
    </div>
  );
}

export function Upload({ v }: { v: any }) {
  const client = useFeltKit();
  const upload = useMutation(api.workbooks.upload);
  const [file, setFile] = useState<File | null>(null);
  const { busy, error, run } = useRun();
  const wb = v.workbook;
  const p = v.project;
  if (!wb) {
    return (
      <form className="panel panel-pad stack" onSubmit={(e) => { e.preventDefault(); void run(async () => { if (!file) return; if (file.size > MAX_INLINE) throw new Error("Larger than 9 MB."); await upload({ projectId: p.id, name: file.name, base64: await toBase64(file) }); }); }}>
        <Picker file={file} onFile={setFile} />
        <Failure error={error} />
        <div><button className="btn primary" disabled={busy || !file}>Upload and analyse</button></div>
      </form>
    );
  }
  return (
    <div className="section">
      <div className="panel panel-pad stack">
        <div className="spread"><h2>The workbook</h2><Badge value={wb.status} /></div>
        <div className="facts">
          <Fact label="File">{wb.name}</Fact>
          <Fact label="Format">{wb.format.toUpperCase()}</Fact>
          <Fact label="Size">{(wb.size / 1024).toFixed(1)} KB</Fact>
          <Fact label="Uploaded">{when(wb.uploadedAt)} by {wb.uploadedBy.name ?? wb.uploadedBy.id}</Fact>
          <Fact label="SHA-256 (the evidence's identity)"><Mono>{wb.sha256}</Mono></Fact>
        </div>
        {wb.rejection ? <div className="error" role="alert"><strong>Not accepted:</strong> {wb.rejection.message}</div> : null}
        {p.status === "analyzing" ? <p className="muted">Reading the workbook. This page updates by itself.</p> : null}
        {v.analysis ? (
          <div className="facts">
            <Fact label="Sheets">{v.analysis.stats.sheets}</Fact>
            <Fact label="Formulas">{v.analysis.stats.formulas}</Fact>
            <Fact label="Recomputed and matched">{v.analysis.stats.matched} / {v.analysis.stats.recomputed}</Fact>
            <Fact label="Findings">{v.analysis.stats.observed} observed · {v.analysis.stats.inferred} inferred · {v.analysis.stats.proposed} proposed</Fact>
            <Fact label="Unknowns">{v.analysis.stats.unknowns}</Fact>
            <Fact label="Engine">{v.analysis.engine}</Fact>
          </div>
        ) : null}
        <div className="row">
          {v.analysis ? <button type="button" className="btn primary" onClick={() => go(p.id, "understanding")}>See what it does →</button> : null}
          <button type="button" className="btn" disabled={busy} onClick={() => run(async () => { const l = (await client.query(api.workbooks.download, { projectId: p.id })) as any; window.open(l.url, "_blank", "noopener"); })}>Download the original</button>
        </div>
        <Failure error={error} />
      </div>
    </div>
  );
}
