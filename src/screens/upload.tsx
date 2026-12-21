import { useState } from "react";
import { useAction, useFeltKit, useMutation } from "@feltdb/feltkit/react";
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
      <input type="file" accept=".xlsx,.xlsm,.csv,.tsv,.txt,.gsheet" className="sr-only" onChange={(e) => onFile(e.target.files?.[0] ?? null)} />
      {file ? <div><strong>{file.name}</strong><div className="small muted">{(file.size / 1024).toFixed(1)} KB</div></div>
        : <div><strong>Drop your spreadsheet here, or choose it</strong><div className="small muted">Excel (.xlsx) or CSV</div></div>}
    </label>
  );
}

/** A Google Sheet, by its link: SI fetches the sheet's .xlsx export (a snapshot), so the sheet must be shared by link. */
function SheetLink({ link, onLink }: { link: string; onLink: (v: string) => void }) {
  return (
    <div className="field">
      <label htmlFor="gsheet">Or paste a Google Sheets link</label>
      <input id="gsheet" className="input" inputMode="url" placeholder="https://docs.google.com/spreadsheets/d/…" value={link} onChange={(e) => onLink(e.target.value)} />
      <div className="small muted">Share the sheet as "Anyone with the link" (Viewer) first. We take a copy as it is now; your sheet is not changed or watched.</div>
    </div>
  );
}

export function NewProject({ onCreated }: { onCreated: (id: string) => void }) {
  const upload = useMutation(api.workbooks.upload);
  const importSheet = useAction(api.workbooks.importGoogleSheet);
  const [name, setName] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [link, setLink] = useState("");
  const { busy, error, run } = useRun();
  const submit = () => run(async () => {
    if (link.trim() && !file) {
      const r = (await importSheet.run({ link: link.trim(), ...(name.trim() ? { name: name.trim() } : {}) })) as { projectId: string };
      onCreated(r.projectId);
      return;
    }
    if (!file) throw new Error("Choose the workbook, or paste a Google Sheets link.");
    if (file.size > MAX_INLINE) throw new Error("This file is larger than 9 MB, which this upload accepts.");
    // The project is created with the upload, in one step: a refused or failed upload leaves no empty project.
    const r = (await upload({ ...(name.trim() ? { projectName: name.trim() } : {}), name: file.name, base64: await toBase64(file) })) as { projectId: string };
    onCreated(r.projectId);
  });
  return (
    <div>
      <div className="page-head"><div><div className="eyebrow">New project</div><h1>Turn your spreadsheet into an app</h1>
        <p className="muted">Upload the spreadsheet you already run on. We work out what it does, you approve it, and we build and run the app for you.</p></div></div>
      <form className="panel panel-pad stack" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
        <Picker file={file} onFile={(f) => { setFile(f); if (f) setLink(""); }} />
        {file ? null : <SheetLink link={link} onLink={setLink} />}
        <div className="field"><label htmlFor="pname">Name (optional)</label><input id="pname" className="input" placeholder={file?.name.replace(/\.[^.]+$/, "") ?? (link.trim() ? "The sheet's own name" : "Order tracker")} value={name} onChange={(e) => setName(e.target.value)} maxLength={120} /></div>
        <Failure error={error} />
        <div><button className="btn primary" disabled={busy || (!file && !link.trim())}>{busy ? (file ? "Uploading…" : "Fetching from Google…") : file || !link.trim() ? "Upload" : "Import from Google Sheets"}</button></div>
      </form>
    </div>
  );
}

export function Upload({ v }: { v: any }) {
  const client = useFeltKit();
  const upload = useMutation(api.workbooks.upload);
  const importSheet = useAction(api.workbooks.importGoogleSheet);
  const [file, setFile] = useState<File | null>(null);
  const [link, setLink] = useState("");
  const { busy, error, run } = useRun();
  const wb = v.workbook;
  const p = v.project;
  if (!wb) {
    return (
      <form className="panel panel-pad stack" onSubmit={(e) => { e.preventDefault(); void run(async () => {
        if (!file && link.trim()) { await importSheet.run({ projectId: p.id, link: link.trim() }); return; }
        if (!file) return; if (file.size > MAX_INLINE) throw new Error("Larger than 9 MB."); await upload({ projectId: p.id, name: file.name, base64: await toBase64(file) }); }); }}>
        <Picker file={file} onFile={(f) => { setFile(f); if (f) setLink(""); }} />
        {file ? null : <SheetLink link={link} onLink={setLink} />}
        <Failure error={error} />
        <div><button className="btn primary" disabled={busy || (!file && !link.trim())}>{busy && !file ? "Fetching from Google…" : file || !link.trim() ? "Upload and analyse" : "Import and analyse"}</button></div>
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
          <p>{a.stats.notComputed
            ? <>We checked every calculation we can work out, and {a.stats.notComputed} use {a.stats.producer === "google-sheets" ? "Google Sheets functions" : "functions"} we can't compute yet: we'll ask you about those.</>
            : <>Every calculation in it was checked and we can reproduce it exactly.</>} {wb.source ? "We took a copy of your Google Sheet as it was; the sheet itself is unchanged." : "Your original file is kept unchanged."}</p>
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
          <Fact label={wb.source ? "Imported" : "Uploaded"}>{when(wb.uploadedAt)} by {wb.uploadedBy.name ?? wb.uploadedBy.id}</Fact>
          {wb.source ? <Fact label="From">Google Sheets (a copy of the sheet at that moment; later edits to the sheet are not included)</Fact> : null}
          <Fact label="Fingerprint (SHA-256)"><Mono>{wb.sha256}</Mono></Fact>
          {a ? <Fact label="Analysed by">{a.engine}</Fact> : null}
        </div>
        <div><button type="button" className="btn small" disabled={busy} onClick={() => run(async () => { const l = (await client.query(api.workbooks.download, { projectId: p.id })) as any; window.open(l.url, "_blank", "noopener"); })}>Download the original</button></div>
        <Failure error={error} />
      </More>
    </div>
  );
}
