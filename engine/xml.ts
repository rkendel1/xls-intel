/**
 * A small, strict-enough XML reader for OOXML parts. No DTDs and no entity expansion beyond the five predefined
 * entities and numeric references (so no XXE or billion-laughs), no namespace resolution (prefixes are kept in names).
 */
export interface XmlNode {
  name: string;
  attrs: Record<string, string>;
  children: XmlNode[];
  text: string;
}

const ENT: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

export function decodeEntities(s: string): string {
  if (s.indexOf("&") < 0) return s;
  return s.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-z]+);/g, (m, e: string) => {
    if (e[0] === "#") {
      const code = e[1] === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : m;
    }
    return ENT[e] ?? m;
  });
}

export function parseXml(src: string, maxNodes = 5_000_000): XmlNode {
  const root: XmlNode = { name: "#root", attrs: {}, children: [], text: "" };
  const stack: XmlNode[] = [root];
  let i = 0;
  let nodes = 0;
  const n = src.length;
  while (i < n) {
    const lt = src.indexOf("<", i);
    if (lt < 0) break;
    if (lt > i) {
      const top = stack[stack.length - 1];
      top.text += decodeEntities(src.slice(i, lt));
    }
    if (src.startsWith("<?", lt)) { i = src.indexOf("?>", lt) + 2; continue; }
    if (src.startsWith("<!--", lt)) { i = src.indexOf("-->", lt) + 3; continue; }
    if (src.startsWith("<![CDATA[", lt)) {
      const end = src.indexOf("]]>", lt);
      stack[stack.length - 1].text += src.slice(lt + 9, end);
      i = end + 3;
      continue;
    }
    if (src.startsWith("<!", lt)) throw new Error("XML declarations (DOCTYPE/ENTITY) are not accepted in workbook parts");
    const gt = findTagEnd(src, lt);
    if (gt < 0) throw new Error("Malformed XML: unterminated tag");
    if (src[lt + 1] === "/") {
      const name = src.slice(lt + 2, gt).trim();
      const top = stack.pop();
      if (!top || top.name !== name) throw new Error(`Malformed XML: </${name}> does not close <${top?.name}>`);
      i = gt + 1;
      continue;
    }
    const selfClose = src[gt - 1] === "/";
    const body = src.slice(lt + 1, selfClose ? gt - 1 : gt);
    const sp = body.search(/[\s]/);
    const name = sp < 0 ? body : body.slice(0, sp);
    const attrs: Record<string, string> = {};
    if (sp >= 0) {
      const re = /([^\s=]+)\s*=\s*("([^"]*)"|'([^']*)')/g;
      let m: RegExpExecArray | null;
      const rest = body.slice(sp);
      while ((m = re.exec(rest))) attrs[m[1]] = decodeEntities(m[3] ?? m[4] ?? "");
    }
    const node: XmlNode = { name, attrs, children: [], text: "" };
    if (++nodes > maxNodes) throw new Error("Workbook part has too many XML elements");
    stack[stack.length - 1].children.push(node);
    if (!selfClose) stack.push(node);
    i = gt + 1;
  }
  return root;
}

function findTagEnd(src: string, from: number): number {
  let q: string | null = null;
  for (let j = from + 1; j < src.length; j++) {
    const c = src[j];
    if (q) { if (c === q) q = null; }
    else if (c === '"' || c === "'") q = c;
    else if (c === ">") return j;
  }
  return -1;
}

/** Local name without a namespace prefix. */
export const local = (name: string) => { const k = name.indexOf(":"); return k < 0 ? name : name.slice(k + 1); };
export const child = (n: XmlNode | undefined, name: string) => n?.children.find((c) => local(c.name) === name);
export const kids = (n: XmlNode | undefined, name: string) => (n ? n.children.filter((c) => local(c.name) === name) : []);
/** All text under a node (for <si><r><t>…</t></r></si> rich text). */
export function textOf(n: XmlNode): string {
  if (local(n.name) === "rPh") return ""; // phonetic hints are not cell text
  return n.text + n.children.map(textOf).join("");
}
