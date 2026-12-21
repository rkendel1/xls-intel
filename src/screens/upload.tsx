import { useState } from "react";
import { useFeltKit, useMutation } from "@feltdb/feltkit/react";
import { api } from "../../feltkit/_generated/api";
import { Fact, Failure, Hero, More, Mono, Track, useRun, when } from "../ui";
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
        : <div><strong>Drop your spreadsheet here, or choose it</strong><div className="small muted">Excel (.xlsx) or CSV</div></div>}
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
      <div className="page-head"><div><div className="eyebrow">New project</div><h1>Turn your spreadsheet into an app</h1>
        <p className="muted">Upload the spreadsheet you already run on. We work out what it does, you approve it, and we build and run the app for you.</p></div></div>
      <form className="panel panel-pad stack" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
        <Picker file={file} onFile={setFile} />
        <div className="field"><label htmlFor="pname">Name (optional)</label><input id="pname" className="input" placeholder={file?.name.replace(/\.[^.]+$/, "") ?? "Order tracker"} value={name} onChange={(e) => setName(e.target.value)} maxLength={120} /></div>
        <Failure error={error} />
        <div><button className="btn primary" disabled={busy || !file}>{busy ? "Uploading…" : "Upload"}</button></div>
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
  const a = v.analysis;
  return (
    <div className="section">
      {wb.rejection ? (
        <Hero eyebrow="Upload" title="We couldn't use this file">
          <p>{wb.rejection.message}</p>
        </Hero>
      ) : !a ? (
        <Hero eyebrow="Upload" title="Reading your workbook…">
          <p>This takes a few seconds. The page updates on its own.</p>
          <Track stages={["Received", "Reading sheets and formulas", "Working out the process"]} at={1} />
        </Hero>
      ) : (
        <Hero eyebrow="Upload" title={<>We've read <em>{wb.name}</em></>}
          action={<button type="button" className="btn primary" onClick={() => go(p.id, "understanding")}>See what it does →</button>}>
          <p>Every calculation in it was checked and we can reproduce it exactly. Your original file is kept unchanged.</p>
          <div className="big-stats">
            <div><strong>{a.stats.sheets}</strong><span>sheets</span></div>
            <div><strong>{a.stats.formulas}</strong><span>formulas</span></div>
            <div><strong>{a.stats.recomputed ? `${Math.round((a.stats.matched / a.stats.recomputed) * 100)}%` : "—"}</strong><span>calculations reproduced</span></div>
          </div>
        </Hero>
      )}
      <More summary="File details">
        <div className="facts">
          <Fact label="File">{wb.name}</Fact>
          <Fact label="Format">{wb.format.toUpperCase()}</Fact>
          <Fact label="Size">{(wb.size / 1024).toFixed(1)} KB</Fact>
          <Fact label="Uploaded">{when(wb.uploadedAt)} by {wb.uploadedBy.name ?? wb.uploadedBy.id}</Fact>
          <Fact label="Fingerprint (SHA-256)"><Mono>{wb.sha256}</Mono></Fact>
          {a ? <Fact label="Analysed by">{a.engine}</Fact> : null}
        </div>
        <div><button type="button" className="btn small" disabled={busy} onClick={() => run(async () => { const l = (await client.query(api.workbooks.download, { projectId: p.id })) as any; window.open(l.url, "_blank", "noopener"); })}>Download the original</button></div>
        <Failure error={error} />
      </More>
    </div>
  );
}
