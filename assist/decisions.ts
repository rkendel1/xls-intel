/**
 * The owner's decisions: SI's open questions, one per root cause, in business language, written without a model.
 *
 * SI asks about cells ("Jobs!L3: was 1850 typed over…"). An owner decides about their business ("someone typed over the
 * calculated Overhead. Keep what they typed, or recalculate?"). This module maps the first to the second:
 *
 *   - Every SI question belongs to exactly one decision, and every decision lists the questions and evidence behind it.
 *   - A decision groups only questions one answer settles. Where the engine applies an answer more widely than the
 *     question it came from (duplicate identifiers: the whole workbook; an override: the whole field), so does the group.
 *   - Each choice says what it does, and `effect` states it for a program: tests/decisions.test.ts applies every choice
 *     of every corpus and shape workbook to the real engine and fails if the effect is not what the choice claims.
 *     Several of SI's own options are recorded but not carried out; here they are offered as notes, and say so.
 *
 * Deterministic: the same reconstruction always gives the same decisions. The engine decides nothing differently
 * because of this module; answers resolve the original questions (`answers`), as they always did.
 */
import type { Reconstruction, Unknown } from "../engine/model.ts";
import { TYPED } from "../engine/reconstruct.ts";

/**
 * default   what SI does if nobody answers; choosing it records that a person agreed
 * changes   the application, its migrated records or whether it may be built differ from the default
 * recorded  the owner's answer is kept with the specification, but SI does not act on it yet
 * holds     the application stays unbuildable
 */
export type Effect = "default" | "changes" | "recorded" | "holds";
export interface Choice {
  id: string;
  label: string;
  consequence: string;
  effect: Effect;
  /** The choice needs the owner's words: what to ask for. */
  note?: string;
  /** What it answers each SI question with. A question left out stays as SI has it. */
  answers: Record<string, { choice?: string; text?: string }>;
}
export type Level = "blocks" | "decide" | "confirm";
export interface Decision {
  /** Stable for one reconstruction: the root cause and what it is about. */
  id: string;
  kind: string;
  /** blocks: nothing is built until it is answered. decide: the answer matters to the result. confirm: a default SI stands behind. */
  level: Level;
  ask: string;
  observed: string;
  matters: string;
  choices: Choice[];
  ifUnanswered: string;
  /** SI question ids this settles, and the evidence they cite. */
  covers: string[];
  evidence: string[];
  /** Names a rewording may not lose: the sheet, column or field it is about. */
  about: string[];
}

const HOLD_TEXT = "Nothing is built until SI can reproduce this. You can come back and change your answer.";
const SEPARATE = "If they differ, answer them one by one below.";
const s = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const uniq = <T>(xs: T[]) => [...new Set(xs)];
const list = (xs: string[], max = 4) => {
  const u = uniq(xs);
  const shown = u.slice(0, max), more = u.length - shown.length;
  if (more) return `${shown.join(", ")} and ${more} more`;
  return shown.length < 2 ? shown.join("") : `${shown.slice(0, -1).join(", ")} and ${shown[shown.length - 1]}`;
};

type Q = Unknown & { m: RegExpExecArray };
interface Kind {
  kind: string;
  /** The engine's own wording. A test fails if any corpus or shape question matches no kind. */
  match: RegExp;
  /** What one answer settles. */
  key: (u: Unknown, m: RegExpExecArray) => string;
  write: (qs: Q[], x: Ctx) => Omit<Decision, "id" | "kind" | "covers" | "evidence" | "ifUnanswered">;
}
interface Ctx { entity: (name: string) => string; field: (affects: string) => { entity: string; field: string }; rec: Reconstruction }

const each = (qs: Unknown[], a: (u: Unknown) => { choice?: string; text?: string }) => Object.fromEntries(qs.map((u) => [u.id, a(u)]));
const asAssumed = (qs: Unknown[]) => each(qs, (u) => ({ text: u.assumption! }));
/** The owner's words, recorded on every question the decision covers. `NOTE` is replaced by what they write. */
export const NOTE = "\u0000note";
const noted = (qs: Unknown[], prefix = "") => each(qs, () => ({ text: `${prefix}${NOTE}` }));

const KINDS: Kind[] = [
  {
    // Two of SI's checks can each find results a sheet would lose. For the owner that is one decision about the sheet.
    kind: "missing-results", match: /^(.+?) (?:shows results the application would not calculate: (.+?)\.(?: They depend on (.+?), which SI| SI could)|works out (\d+) results? the application would leave out or keep as a fixed value: )/s,
    key: (_u, m) => m[1],
    write: (qs, x) => {
      const sheet = qs[0].m[1], ev = qs.map((q) => x.rec.evidence.find((e) => e.id === q.evidence[0]));
      const n = qs.reduce((a, q, i) => a + (Number(q.m[4]) || (ev[i]?.range?.split(",").length ?? 1)), 0);
      const names = uniq(qs.flatMap((q, i) => (q.m[4] ? (ev[i]?.values ?? []).map(String) : [...q.m[2].matchAll(/\b[A-Z]{1,3}\d+ \((.+?)\)(?=, |$)/g)].map((m) => m[1]))));
      const why = qs.map((q) => q.m[3]).find(Boolean);
      const because = !why ? "SI could not turn them into calculations over the records it found" : /row to row|running/.test(why) ? "they build up from one row to the next, which SI cannot reproduce yet" : "they depend on putting values in order, which SI cannot reproduce yet";
      return {
        level: "blocks", about: [sheet],
        observed: `${sheet} works out ${s(n, "result")} the new application would not${names.length ? `, including ${list(names, 3)}` : ""}: ${because}.`,
        ask: `Can the application go ahead without working out ${n === 1 ? "this result" : "these results"} from ${sheet}?`,
        matters: "They would be missing, or stay at today's value, while the application looks finished.",
        choices: [
          { id: "without", label: "Go ahead without them", consequence: `The application is built and does not work ${n === 1 ? "this result" : "these results"} out. Your spreadsheet still does.`, effect: "changes", answers: each(qs, (u) => ({ choice: u.options![0] })) },
          { id: "hold", label: "Wait until they can be included", consequence: HOLD_TEXT, effect: "holds", answers: each(qs, (u) => ({ choice: u.holds![0] })) },
        ],
      };
    },
  },
  {
    kind: "ordered", match: /^(.+?) \(=.+\) is worked out in order across records: /s,
    key: (u) => u.id,
    write: ([q], x) => {
      const f = x.field(q.affects);
      return {
        level: "blocks", about: [q.m[1]],
        observed: `${q.m[1]} in ${f.entity} depends on the order of the rows: one row's result feeds another's. SI cannot reproduce that kind of calculation yet.`,
        ask: `Can the application keep today's ${q.m[1]} values without recalculating them?`,
        matters: `${q.m[1]} would stop following from the entries behind it, and nothing on screen would say so.`,
        choices: [
          { id: "keep", label: "Keep today's values, not recalculated", consequence: `The application is built. ${q.m[1]} holds the numbers from your spreadsheet and does not change when other entries do.`, effect: "changes", answers: each([q], (u) => ({ choice: u.options![0] })) },
          { id: "hold", label: "Wait until it can be calculated", consequence: HOLD_TEXT, effect: "holds", answers: each([q], (u) => ({ choice: u.holds![0] })) },
        ],
      };
    },
  },
  {
    kind: "macro-function", match: /^(\d+) formulas? on (.+?) uses? (\w+), a calculation written in the workbook's macros\./,
    key: (u) => u.id,
    write: ([q], x) => {
      const [name, ...sheets] = (x.rec.evidence.find((e) => e.id === q.evidence[0])?.values ?? []).map(String);
      const n = Number(q.m[1]);
      return {
        level: "blocks", about: sheets.slice(0, 4),
        observed: `${s(n, "result")}${sheets.length ? ` on ${list(sheets)}` : ""} ${n === 1 ? "comes" : "come"} from “${name}”, a calculation someone wrote in this spreadsheet's macros. SI does not reproduce it.`,
        ask: `Can the application keep today's ${n === 1 ? "result" : "results"} without recalculating ${n === 1 ? "it" : "them"}?`,
        matters: "They would stop following from the entries behind them, and nothing on screen would say so.",
        choices: [
          { id: "keep", label: "Keep today's values, not recalculated", consequence: "The application is built with the numbers from your spreadsheet, and nothing works them out for new entries.", effect: "changes", answers: each([q], (u) => ({ choice: u.options![0] })) },
          { id: "hold", label: "Wait until it can be calculated", consequence: HOLD_TEXT, effect: "holds", answers: each([q], (u) => ({ choice: u.holds![0] })) },
        ],
      };
    },
  },
  {
    kind: "macros", match: /^The workbook(?:'s macros do \d+ things? the application would not do| has macros SI could not read)/,
    key: (u) => u.id,
    write: ([q], x) => {
      const steps = (x.rec.evidence.find((e) => e.id === q.evidence[0])?.values ?? []).map(String);
      return {
        level: "blocks", about: [],
        observed: steps.length
          ? `This spreadsheet's macros do part of the work: ${list(steps, 5)}. SI read them without running them, and does not rebuild them.`
          : "This spreadsheet has macros SI could not read, so it does not know what they do. It did not run them.",
        ask: `Can the application go ahead without what ${steps.length === 1 ? "this macro does" : "these macros do"}?`,
        matters: "Checks, calculations or steps they do today would no longer happen unless people do them by hand.",
        choices: [
          { id: "without", label: "Go ahead without them", consequence: "The application is built without the macros. People do by hand whatever is still needed.", effect: "changes", answers: each([q], (u) => ({ choice: u.options![0] })) },
          { id: "hold", label: "Wait until they can be included", consequence: HOLD_TEXT, effect: "holds", answers: each([q], (u) => ({ choice: u.holds![0] })) },
        ],
      };
    },
  },
  {
    kind: "insufficient", match: /^SI could not find records, a form or a table/,
    key: () => "workbook",
    write: (qs) => ({
      level: "blocks", about: [],
      observed: "This spreadsheet has no list, form or table SI could recognise.",
      ask: "What should the application keep track of?",
      matters: "SI only builds what a spreadsheet shows. It does not invent an application.",
      choices: [{ id: "tell", label: "Describe it", note: "What do you keep track of?", consequence: "SI keeps your description. This spreadsheet still cannot be built from; upload one that holds the records.", effect: "holds", answers: noted(qs) }],
    }),
  },
  {
    // A repeated identifier, and the same rows also being identical, are one fact about those rows.
    kind: "duplicate-id", match: /^(\d+) rows share (.+?) "(.+?)" \((.+?) rows ([\d, ]+)\)\. Are they different/,
    key: () => "workbook",
    write: (qs) => {
      const ids = uniq(qs.filter((q) => q.m[3]).map((q) => `${q.m[2]} "${q.m[3]}"`)), sheets = uniq(qs.filter((q) => q.m[3]).map((q) => q.m[4]));
      const dup = qs.filter((q) => q.options?.length), same = qs.filter((q) => !q.options?.length);
      return {
        level: "decide", about: sheets,
        observed: `${list(ids)} ${ids.length === 1 ? "appears" : "each appear"} on more than one row of ${list(sheets)}${same.length ? ", and some of those rows are exact copies" : ""}.`,
        ask: `Are the rows that share ${ids.length === 1 ? "this identifier" : "an identifier"} separate records, or the same one entered twice?`,
        matters: "The application gives every record its own identifier. An extra copy would also inflate your totals.",
        choices: [
          { id: "separate", label: "Separate records", consequence: "All of them are brought over. The later ones get -2, -3 and so on added to the identifier, and are flagged for review.", effect: "default", answers: { ...each(dup, (u) => ({ choice: u.options![0] })), ...asAssumed(same) } },
          { id: "same", label: "Entered twice", consequence: "Only the first row of each repeated identifier is brought over, everywhere in this workbook. Totals will be lower than the spreadsheet's where a copy was counted.", effect: "changes", answers: { ...each(dup, (u) => ({ choice: u.options![1] })), ...each(same, () => ({ text: "Entered twice: settled by the answer on the repeated identifier." })) } },
        ],
      };
    },
  },
  {
    kind: "repeated-row", match: /^(.+?) rows (\d+) and (\d+) are identical\./,
    key: (u) => u.affects,
    write: (qs) => {
      const sheet = qs[0].m[1];
      return {
        level: "confirm", about: [sheet],
        observed: `${sheet} has ${s(qs.length, "row that is an exact copy", "rows that are exact copies")} of another: ${list(qs.map((q) => `row ${q.m[3]} repeats row ${q.m[2]}`))}.`,
        ask: `Did these really happen twice in ${sheet}?`,
        matters: "If not, every total that includes the copy is too high, in the spreadsheet and in the application.",
        choices: [
          { id: "keep", label: "Yes, keep both", consequence: "Both rows are brought over, so totals match your spreadsheet.", effect: "default", answers: asAssumed(qs) },
          { id: "twice", label: "No, entered twice", consequence: "SI records this, but does not remove rows: both are still brought over. Delete the copy in the spreadsheet and upload it again, or delete it in the application.", effect: "recorded", answers: each(qs, () => ({ text: "Entered twice: the copy should be removed. Both rows are still migrated." })) },
        ],
      };
    },
  },
  {
    kind: "typed-over", match: /^(.+?)!([A-Z]+\d+): was (.+?) typed over the calculated (.+?) \((.+?)\) on purpose/,
    key: (u) => u.affects,
    write: (qs, x) => {
      const label = qs[0].m[4], { entity } = x.field(qs[0].affects);
      return {
        level: "decide", about: [label],
        observed: `${label} in ${entity} is calculated, but ${qs.length === 1 ? "on one row someone typed a number instead" : `on ${qs.length} rows someone typed a number instead`}: ${list(qs.map((q) => `${q.m[3]} where the calculation gives ${q.m[5]}`), 3)}.`,
        ask: `Should ${qs.length === 1 ? "the typed" : "those typed"} ${label} ${qs.length === 1 ? "number" : "numbers"} stand?`,
        matters: "A typed number replaces the rule for that record. The application needs to know which one is right.",
        choices: [
          { id: "keep", label: "Yes, keep what was typed", consequence: `The application shows the typed ${qs.length === 1 ? "number" : "numbers"} as an exception, with any note on the row as the reason. ${label} is calculated everywhere else.`, effect: "default", answers: each(qs, (u) => ({ choice: u.options![0] })) },
          { id: "recalculate", label: "No, use the calculation", consequence: `${label} is calculated on every row of ${entity}, and nobody can type over it in the application. Affected figures will differ from the spreadsheet.`, effect: "changes", answers: each(qs, (u) => ({ choice: u.options![1] })) },
        ],
      };
    },
  },
  {
    kind: "saved-differs", match: /^(.+?)!([A-Z]+\d+)\S*(?: \((\d+) cells, one formula\))? (?:saved (.+?)(?: but its formula gives |: Google could not spill )|uses ([A-Z.]+), which SI does not evaluate, and the workbook saved)/s,
    key: (u) => u.id,
    write: ([q], x) => {
      const col = q.m[2].replace(/\d+$/, ""), sheet = q.m[1];
      const field = x.rec.model.entities.find((e) => e.source.sheet === sheet)?.fields.find((f) => f.source.column === col)?.label;
      const n = Number(q.m[3] ?? 1), where = field ? `${field} in ${sheet}` : `a calculation on ${sheet}`;
      const others = Number(/ (\d+) other cell\(s\)/.exec(q.question)?.[1] ?? 0);
      const gives = /formula(?: itself)? gives (.+?)\.(?: |$)/.exec(q.question)?.[1], saved = q.m[4];
      const error = !!saved && /^"?#/.test(saved), about = [field ?? sheet];
      const tail = others ? ` ${s(others, "other figure")} that use${others === 1 ? "s" : ""} it ${others === 1 ? "is" : "are"} affected too.` : "";
      if (!gives) return {
        level: "decide", about,
        observed: `${n > 1 ? `${n} values of ` : ""}${where} use${n > 1 ? "" : "s"} a function SI cannot work out, so SI cannot check ${n > 1 ? "them" : "it"}.${tail}`,
        ask: `What is ${field ?? "this calculation"} meant to show?`,
        matters: "SI cannot confirm that the application would give the same answer.",
        choices: [{ id: "tell", label: "Explain it", note: "What should it show?", consequence: "SI records your explanation with the specification. It does not build the calculation from it yet.", effect: "recorded", answers: noted([q]) }],
      };
      return {
        level: "decide", about,
        observed: error
          ? `The spreadsheet shows an error in ${n > 1 ? `${n} values of ` : ""}${where}. Working out ${n > 1 ? "the same formula" : "its own formula"} gives a real answer${n > 1 ? `, for example ${gives}` : `: ${gives}`}.${tail}`
          : `The spreadsheet shows ${saved} for ${where}, but its own formula gives ${gives}.${tail}`,
        ask: error ? `Is ${field ? `a ${field} like` : "a result like"} ${gives} what you expect to see there?` : "Which one is right?",
        matters: "SI checks the application against your spreadsheet. Here the spreadsheet disagrees with its own formula.",
        choices: [
          { id: "formula", label: error ? "Yes, that's right" : `The formula: ${gives}`, consequence: "SI records this. Where the application includes this calculation it follows the formula, and the difference is listed for your review.", effect: "recorded", answers: each([q], () => ({ text: `The formula's result (${gives}) is right.` })) },
          { id: "other", label: error ? "No, something else" : "The number shown, or something else", note: "What should it show?", consequence: "SI records this, but cannot apply it: where the application includes this calculation it still follows the formula. Correct the spreadsheet and upload it again.", effect: "recorded", answers: noted([q], "Not the formula's result: ") },
        ],
      };
    },
  },
  {
    kind: "not-calculated", match: /^What does (.+?) \(=.+\) mean in business terms\? It could not be mapped/s,
    key: (u) => u.affects.split(".")[0],
    write: (qs, x) => {
      const names = qs.map((q) => q.m[1]), { entity } = x.field(qs[0].affects), one = qs.length === 1;
      return {
        level: "blocks", about: [entity],
        observed: `The spreadsheet works out ${list(names, 6)} in ${entity} by itself. SI can read ${one ? "that formula" : "those formulas"} but could not turn ${one ? "it" : "them"} into ${one ? "a rule" : "rules"} for the application.`,
        ask: `Is it acceptable for people to fill in ${one ? names[0] : `these ${qs.length} values in ${entity}`} by hand?`,
        matters: `The application would keep today's ${one ? "value" : "values"} and stop working ${one ? "it" : "them"} out, so ${one ? "it" : "they"} can go out of date.`,
        choices: [
          { id: "by-hand", label: "Yes, by hand is fine", consequence: `Today's values are brought over. After that, people type ${one ? names[0] : "them"} in; the application does not calculate ${one ? "it" : "them"}.`, effect: "changes", answers: each(qs, (u) => ({ choice: u.options![0] })) },
          { id: "explain", label: "No, it must be calculated", note: `How is ${one ? names[0] : "each one"} worked out?`, consequence: `SI keeps your explanation with the question. ${HOLD_TEXT}`, effect: "holds", answers: each(qs, (u) => ({ choice: u.holds![0], text: `Must be calculated: ${NOTE}` })) },
        ],
      };
    },
  },
  {
    kind: "unread-table", match: /^(.+?) has (\d+) tables? \(.+\) whose entries would not be brought into the application/s,
    key: (u) => u.id,
    write: ([q], x) => {
      const n = Number(q.m[2]), one = n === 1, heads = uniq((x.rec.evidence.find((e) => e.id === q.evidence[0])?.values ?? []).map(String).filter(Boolean));
      return {
        level: "blocks", about: [q.m[1]],
        observed: `${q.m[1]} has ${s(n, "table")} SI could not read as ${one ? "it stands" : "they stand"}${heads.length ? `: ${list(heads.map((h) => `“${h}”`), 2)}` : ""}.`,
        ask: `Can the application go ahead without ${one ? "this table" : "these tables"}?`,
        matters: `What people typed in ${one ? "it" : "them"} would be missing from the application, or end up in the wrong place.`,
        choices: [
          { id: "without", label: `Go ahead without ${one ? "it" : "them"}`, consequence: `The application is built without ${one ? "this table" : "these tables"}. Your spreadsheet still has ${one ? "it" : "them"}.`, effect: "changes", answers: each([q], (u) => ({ choice: u.options![0] })) },
          { id: "hold", label: "Wait until they can be included", consequence: HOLD_TEXT, effect: "holds", answers: each([q], (u) => ({ choice: u.holds![0] })) },
        ],
      };
    },
  },
  {
    kind: "left-rows", match: /^(\d+) rows? of text on (.+) \([\d–, ]+\) would not be brought into the application: /s,
    key: (u) => u.id,
    write: ([q], x) => {
      const n = Number(q.m[1]), one = n === 1, sheet = q.m[2], shown = (x.rec.evidence.find((e) => e.id === q.evidence[0])?.values ?? []).map((v) => `“${v}”`);
      return {
        level: "blocks", about: [sheet],
        observed: `${sheet} has ${s(n, "row")} of text SI could not connect to any record, form or setting${shown.length ? `, such as ${list(shown, 2)}` : ""}.`,
        ask: `Can the application go ahead without ${one ? "this row" : "these rows"}?`,
        matters: "They may be entries that would be missing, or headings that say what the columns below them mean.",
        choices: [
          { id: "without", label: `Go ahead without ${one ? "it" : "them"}`, consequence: `The application is built without ${one ? "this row" : "these rows"}. Your spreadsheet still has ${one ? "it" : "them"}.`, effect: "changes", answers: each([q], (u) => ({ choice: u.options![0] })) },
          { id: "hold", label: "Wait until they can be included", consequence: HOLD_TEXT, effect: "holds", answers: each([q], (u) => ({ choice: u.holds![0] })) },
        ],
      };
    },
  },
  {
    kind: "hidden-results", match: /^(.+) is hidden, and (.+) depends? on (\d+) calculations? there that the application would not work out\./s,
    key: (u) => u.id,
    write: ([q]) => {
      const n = Number(q.m[3]), one = n === 1;
      return {
        level: "blocks", about: [q.m[1]],
        observed: `${q.m[2]} ${/,| and /.test(q.m[2]) ? "are" : "is"} worked out from the hidden sheet ${q.m[1]}, and SI could not bring ${s(n, "calculation")} from there into the application.`,
        ask: `Can the application go ahead without ${one ? "it" : "them"}?`,
        matters: "What people see would no longer follow from the entries behind it, and the reason would be on a sheet nobody looks at.",
        choices: [
          { id: "without", label: `Go ahead without ${one ? "it" : "them"}`, consequence: `The application is built and does not work ${one ? "this" : "these"} out. Your spreadsheet still does.`, effect: "changes", answers: each([q], (u) => ({ choice: u.options![0] })) },
          { id: "hold", label: "Wait until they can be included", consequence: HOLD_TEXT, effect: "holds", answers: each([q], (u) => ({ choice: u.holds![0] })) },
        ],
      };
    },
  },
  {
    kind: "hidden-unused", match: /^(?:The hidden sheet (.+) is|\d+ hidden sheets \((.+)\) are) not used by anything people see\./s,
    key: (u) => u.id,
    write: ([q]) => {
      const names = q.m[1] ? [q.m[1]] : q.m[2].split(", "), one = names.length === 1;
      return {
        level: "confirm", about: names.slice(0, 4),
        observed: `${one ? `The hidden sheet ${names[0]} is` : `The hidden sheets ${list(names)} are`} not read by any formula, list or chart on the sheets people see.`,
        ask: `Can ${one ? "it" : "they"} stay behind in the spreadsheet?`,
        matters: "Records kept there would not be in the application.",
        choices: [
          { id: "leave", label: `Yes, leave ${one ? "it" : "them"}`, consequence: `The application is built without ${one ? "it" : "them"}. Your spreadsheet keeps ${one ? "it" : "them"}.`, effect: "default", answers: asAssumed([q]) },
          { id: "needed", label: one ? "It is needed" : "Some are needed", note: "What is it for?", consequence: "SI records this, but does not bring it in. Unhide the sheet and upload the spreadsheet again.", effect: "recorded", answers: noted([q], "Needed in the application: ") },
        ],
      };
    },
  },
  {
    kind: "hidden-rest", match: /^(\d+) calculations? on hidden sheets \((.+)\) (?:is|are) not read by anything people see\./s,
    key: (u) => u.id,
    write: ([q]) => {
      const n = Number(q.m[1]), one = n === 1, names = q.m[2].split(", ");
      return {
        level: "confirm", about: names.slice(0, 4),
        observed: `${s(n, "calculation")} on ${list(names)}, which ${names.length === 1 ? "is" : "are"} hidden, ${one ? "is" : "are"} not read by anything on the sheets people see.`,
        ask: `Can ${one ? "it" : "they"} stay behind in the spreadsheet?`,
        matters: "If someone unhides the sheet to look at them, the application would not have them.",
        choices: [
          { id: "leave", label: `Yes, leave ${one ? "it" : "them"}`, consequence: `The application is built without ${one ? "it" : "them"}. Your spreadsheet keeps ${one ? "it" : "them"}.`, effect: "default", answers: asAssumed([q]) },
          { id: "needed", label: one ? "It is needed" : "Some are needed", note: "Which ones?", consequence: "SI records this, but does not bring them in. Unhide the sheet and upload the spreadsheet again.", effect: "recorded", answers: noted([q], "Needed in the application: ") },
        ],
      };
    },
  },
  {
    kind: "follows-filter", match: /^(?:One total is|(\d+) totals are) written to follow the filter in the spreadsheet \((.+)\)\. /s,
    key: (u) => u.id,
    write: ([q], x) => {
      const n = Number(q.m[1] ?? 1), sheets = uniq(q.evidence.map((id) => x.rec.evidence.find((e) => e.id === id)?.sheet ?? "").filter(Boolean));
      return {
        level: "confirm", about: sheets.slice(0, 4),
        observed: `${s(n, "total")} on ${list(sheets)} ${n === 1 ? "changes" : "change"} in the spreadsheet while a filter hides rows. No rows are hidden in this file.`,
        ask: `Should the application always total every record here?`,
        matters: "The figures are the same as today's. They would no longer change with what is on screen.",
        choices: [
          { id: "all", label: "Yes, total every record", consequence: "The totals cover every record, whatever is being looked at.", effect: "default", answers: asAssumed([q]) },
          { id: "filtered", label: "They must follow a filter", note: "Which ones?", consequence: "SI records this, but this version still totals every record.", effect: "recorded", answers: noted([q], "This version totals every record. Owner's note: ") },
        ],
      };
    },
  },
  {
    kind: "loose-text", match: /^(\d+) texts? on (.+) \(titles, addresses, notes\) would stay in the spreadsheet: /s,
    key: (u) => u.id,
    write: ([q], x) => {
      const n = Number(q.m[1]), sheets = uniq(q.evidence.map((id) => x.rec.evidence.find((e) => e.id === id)?.sheet ?? "").filter(Boolean));
      const shown = uniq(q.evidence.flatMap((id) => (x.rec.evidence.find((e) => e.id === id)?.values ?? []).map(String)));
      return {
        level: "confirm", about: sheets.slice(0, 4),
        observed: `${list(sheets)} also ${sheets.length === 1 ? "has" : "have"} ${s(n, "text")} outside the tables and forms, such as ${list(shown.map((v) => `“${v}”`), 3)}.`,
        ask: "Can these stay behind in the spreadsheet?",
        matters: "Titles and instructions can. A customer's name or address typed without a label would be missing from the application.",
        choices: [
          { id: "leave", label: "Yes, leave them", consequence: "The application is built without them.", effect: "default", answers: asAssumed([q]) },
          { id: "needed", label: "Some are needed", note: "Which ones?", consequence: "SI records this, but does not add them. Put a label beside each one in the spreadsheet and upload it again.", effect: "recorded", answers: noted([q], "Needed in the application: ") },
        ],
      };
    },
  },
  {
    kind: "left-behind", match: /^(\d+) numbers? typed on (.+) would not be brought into the application: /s,
    key: (u) => u.id,
    write: ([q], x) => {
      const n = Number(q.m[1]), one = n === 1, sheets = uniq(q.evidence.map((id) => x.rec.evidence.find((e) => e.id === id)?.sheet ?? "").filter(Boolean));
      const names = uniq(q.evidence.flatMap((id) => (x.rec.evidence.find((e) => e.id === id)?.values ?? []).map(String)));
      return {
        level: "blocks", about: sheets.slice(0, 4),
        observed: `${list(sheets)} ${sheets.length === 1 ? "holds" : "hold"} ${s(n, "number")} someone typed that SI could not connect to any record, form or setting${names.length ? `, beside ${list(names.map((v) => `“${v}”`), 3)}` : ""}.`,
        ask: `Can the application go ahead without ${one ? "this number" : "these numbers"}?`,
        matters: `${one ? "It" : "They"} would not be in the application. ${one ? "It" : "They"} may be part of a table SI did not recognise.`,
        choices: [
          { id: "without", label: "Go ahead without them", consequence: `The application is built without ${one ? "it" : "them"}. Your spreadsheet still has ${one ? "it" : "them"}.`, effect: "changes", answers: each([q], (u) => ({ choice: u.options![0] })) },
          { id: "hold", label: "Wait until they can be included", consequence: HOLD_TEXT, effect: "holds", answers: each([q], (u) => ({ choice: u.holds![0] })) },
        ],
      };
    },
  },
  {
    // One column, several rules: the workbook does not say which one is meant for a new record.
    kind: "mixed-rule", match: /^(.+?) is worked out differently on (\d+) of (\d+) rows of (.+?) \(=/s,
    key: (u) => u.id,
    write: ([q], x) => {
      const label = q.m[1].replace(/\s+/g, " "), n = Number(q.m[2]), { entity } = x.field(q.affects), typed = q.options!.find((o) => o === TYPED)!, rule = q.options!.find((o) => o.startsWith("Always "))!;
      const enter: Choice = { id: "entered", label: "People enter it", consequence: `Today's values are brought over, and people fill in ${label} for each new record. The application does not work it out.`, effect: "changes", answers: each([q], () => ({ choice: typed })) };
      const always: Choice = { id: "always", label: "Same calculation on every row", consequence: `${label} is worked out on every row the way the largest group of rows does it. The other rows get a new value, and are flagged for review.`, effect: "changes", answers: each([q], () => ({ choice: rule })) };
      return {
        level: "blocks", about: [label],
        observed: `${label} in ${entity} is not worked out the same way everywhere: ${n} of ${q.m[3]} rows do it differently from the others.`,
        ask: `How should ${label} be filled in for a new record?`,
        matters: "The application uses one rule for every record, and the spreadsheet does not show which one is meant.",
        choices: [...(q.options![0] === typed ? [enter, always] : [always, enter]), { id: "hold", label: "Not sure yet", consequence: HOLD_TEXT, effect: "holds", answers: each([q], (u) => ({ choice: u.holds![0] })) }],
      };
    },
  },
  {
    kind: "merged-rows", match: /^On (.+?), .+ is merged over [A-Z]+\d+:[A-Z]+\d+.*\. Does it apply to every row/s,
    key: (u) => u.id,
    write: ([q], x) => {
      const { entity } = x.field(`${q.affects.slice("merged:".length)}.`);
      return {
        level: "blocks", about: [entity],
        observed: `In ${entity}, some values sit in one tall cell beside several rows. The spreadsheet itself stores such a value for the first of those rows only.`,
        ask: "Does such a value belong to every row it sits beside?",
        matters: "Each row becomes a record of its own. Without the value, those records would be incomplete.",
        choices: [
          { id: "every", label: "Yes, to every row", consequence: "Each of those rows is brought over with the value filled in.", effect: "changes", answers: each([q], (u) => ({ choice: u.options![0] })) },
          { id: "first", label: "Only to the first row", consequence: "The first row keeps the value. The others are brought over without it.", effect: "changes", answers: each([q], (u) => ({ choice: u.options![1] })) },
          { id: "hold", label: "Not sure yet", consequence: HOLD_TEXT, effect: "holds", answers: each([q], (u) => ({ choice: u.holds![0] })) },
        ],
      };
    },
  },
  {
    // However many tables have a totals row, whether totals are records is one question about how SI read this workbook.
    kind: "not-records", match: /^(.+?) rows ([\d–, ]+) look like totals or repeated headings, /s,
    key: () => "workbook",
    write: (qs) => {
      const sheets = uniq(qs.map((q) => q.m[1]));
      return {
        level: "blocks", about: sheets.slice(0, 4),
        observed: `Some rows in ${list(sheets)} look like totals or repeated headings, but SI read them as records: ${list(qs.map((q) => `${/[–,]/.test(q.m[2]) ? "rows" : "row"} ${q.m[2]} of ${q.m[1]}`), 6)}.`,
        ask: "Are all of those rows really records of their own?",
        matters: "If they are totals, the application would count them again in every new total, and would not work them out.",
        choices: [
          { id: "records", label: "Yes, bring them over", consequence: "Every row is brought over as a record, including these.", effect: "changes", answers: each(qs, (u) => ({ choice: u.options![0] })) },
          { id: "hold", label: "No, they are totals or headings", consequence: `SI cannot set them apart by itself yet. ${HOLD_TEXT}`, effect: "holds", answers: each(qs, (u) => ({ choice: u.holds![0] })) },
        ],
      };
    },
  },
  {
    kind: "unlinked", match: /^(.+) \(([A-Z]+\d+(?:, [A-Z]+\d+)*)\) is not a known (.+?)\. Is it a new/,
    key: (_u, m) => m[3],
    write: (qs, x) => {
      const values = uniq(qs.flatMap((q) => q.m[1].split(", "))), where = uniq(qs.map((q) => x.entity(q.affects.split(":")[1])));
      const target = /^Add .+ to (.+)$/.exec(qs[0].options?.[0] ?? "")?.[1] ?? qs[0].m[3], one = values.length === 1;
      const rows = qs.reduce((n, q) => n + q.m[2].split(", ").length, 0);
      return {
        level: "confirm", about: [target, ...values.slice(0, 3)],
        observed: `${list(where)} ${where.length === 1 ? "mentions" : "mention"} ${list(values)}, which ${one ? "is" : "are"} not in ${target}.`,
        ask: `${one ? `Is ${values[0]} missing from ${target}` : `Are ${list(values)} missing from ${target}`}, or typed by mistake?`,
        matters: `Until it is settled, ${rows === 1 ? "that record cannot" : "those records cannot"} be linked to anything in ${target}.`,
        choices: [
          { id: "as-is", label: "Bring it over as it is", consequence: "The records are brought over with what was typed, flagged as unlinked so you can fix them in the application.", effect: "default", answers: each(qs, (u) => ({ choice: u.options![1] })) },
          { id: "missing", label: `Missing from ${target}`, consequence: `SI records this, but does not add ${one ? "it" : "them"} to ${target} for you. The records come over flagged; add ${one ? values[0] : "the missing entries"} in the application.`, effect: "recorded", answers: each(qs, () => ({ text: `Missing from ${target}: to be added there in the application. Imported as is, flagged as unlinked.` })) },
          { id: "mistake", label: "A typing mistake", note: "What should it say?", consequence: "SI records the correction, but brings over what was typed, flagged. Correct it in the application, or in the spreadsheet and upload it again.", effect: "recorded", answers: noted(qs, "Typed by mistake; imported as is, flagged. Should be: ") },
        ],
      };
    },
  },
  {
    kind: "needs-value", match: /^(?:(.+?)![A-Z]+\d+ holds "(.+?)" as (.+?)\. What date was meant\?|((?:.+?![A-Z]+\d+(?:, )?)+) (?:has|have) no (.+?)\. What should it be\?)/,
    key: (u) => u.affects,
    write: (qs, x) => {
      const entity = x.entity(qs[0].affects.split(":")[1]);
      const bad = qs.filter((q) => q.m[2]), blank = qs.filter((q) => q.m[5]);
      const count = bad.length + blank.reduce((n, q) => n + q.m[4].split(", ").length, 0);
      const parts = [...bad.map((q) => `${q.m[3]} says "${q.m[2]}", which SI cannot read as a date`), ...blank.map((q) => `${q.m[5]} is empty on ${s(q.m[4].split(", ").length, "row")}`)];
      return {
        level: "confirm", about: [entity],
        observed: `In ${entity}, ${list(parts, 5)}.`,
        ask: `Can ${count === 1 ? "this entry" : "these entries"} in ${entity} be left blank for you to fill in later?`,
        matters: "SI does not guess missing information.",
        choices: [
          { id: "blank", label: "Yes, leave blank for now", consequence: `The ${count === 1 ? "record is" : "records are"} brought over without ${count === 1 ? "that value" : "those values"}. You can fill ${count === 1 ? "it" : "them"} in once the application is running.`, effect: "default", answers: each(qs, () => ({ text: "Migrated blank, to be filled in later." })) },
          { id: "tell", label: "I know what it should be", note: "What should it say?", consequence: "SI records what you write, but still brings the entry over blank. Enter it in the application, or correct the spreadsheet and upload it again.", effect: "recorded", answers: noted(qs, "Migrated blank. Should be: ") },
        ],
      };
    },
  },
  {
    kind: "read-as", match: /^(.+?)![A-Z]+\d+ stores (.+?) as text \("(.*?)"\)\. Migrate it as (?:the number )?(.+)\?$/s,
    key: () => "workbook",
    write: (qs) => ({
      level: "confirm", about: [],
      observed: `${s(qs.length, "entry looks", "entries look")} like a number or date but ${qs.length === 1 ? "is" : "are"} stored as plain text: ${list(qs.map((q) => `${q.m[2]} "${q.m[3]}" in ${q.m[1]}`))}.`,
      ask: `Should ${qs.length === 1 ? "it count as a real number or date" : "they count as real numbers and dates"}?`,
      matters: "Spreadsheets often leave text out of totals. In the application it will count.",
      choices: [
        { id: "yes", label: "Yes", consequence: `Read as ${list(qs.map((q) => q.m[4]))}. Anything the spreadsheet worked out from ${qs.length === 1 ? "it" : "them"} is listed for review.`, effect: "default", answers: asAssumed(qs) },
        { id: "no", label: "No, something is wrong", note: "What is wrong?", consequence: `SI records this, but still reads ${qs.length === 1 ? "it" : "them"} as above. Correct the spreadsheet and upload it again, or fix it in the application.`, effect: "recorded", answers: noted(qs, "Still converted at migration. Owner's note: ") },
      ],
    }),
  },
  {
    kind: "spelling", match: /^Are ("(?:.+)") in (.+) the same thing\?$/s,
    key: () => "workbook",
    write: (qs) => {
      const sets = qs.map((q) => `${uniq([...q.m[1].matchAll(/"(.*?)"/g)].map((m) => `"${m[1]}"`)).join(" / ")} in ${q.m[2]}`);
      return {
        level: "confirm", about: [],
        observed: `The same word seems to be written in different ways: ${list(sets)}.`,
        ask: `${qs.length === 1 ? "Is this" : "Is each of these"} one thing spelled differently?`,
        matters: "The application counts different spellings separately.",
        choices: [
          { id: "leave", label: "Leave them as typed", consequence: "Every entry is brought over exactly as typed.", effect: "default", answers: each(qs, () => ({ text: "Migrated as typed." })) },
          { id: "same", label: "Yes, the same", consequence: `SI records this, but does not merge the spellings. They come over as typed, for you to tidy in the application.${qs.length > 1 ? ` ${SEPARATE}` : ""}`, effect: "recorded", answers: each(qs, () => ({ text: "The same thing, spelled differently. Migrated as typed." })) },
        ],
      };
    },
  },
  {
    kind: "live-dates", match: /^(.+?) depends on today's date \(=/s,
    key: () => "workbook",
    write: (qs, x) => ({
      level: "confirm", about: [],
      observed: `${list(qs.map((q) => `${q.m[1]} in ${x.field(q.affects).entity}`))} ${qs.length === 1 ? "changes" : "change"} with today's date.`,
      ask: `Should ${qs.length === 1 ? "it" : "they"} stay up to date every day?`,
      matters: "The spreadsheet's saved figures were only right on the day it was saved.",
      choices: [
        { id: "live", label: "Yes, keep up to date", consequence: "The application works them out from the current date, as the spreadsheet does.", effect: "default", answers: asAssumed(qs) },
        { id: "no", label: "No", note: "What should happen instead?", consequence: "SI records this, but the application still works them out from the current date.", effect: "recorded", answers: noted(qs, "Still computed live. Owner's note: ") },
      ],
    }),
  },
  {
    kind: "fixed-number", match: /^Why (\S+) in (.+?) \(=.+\)\? Is it a fixed business rule/s,
    key: () => "workbook",
    write: (qs, x) => {
      const by = new Map<string, string[]>();
      for (const q of qs) { const k = `${q.m[2]} in ${x.field(q.affects).entity}`; by.set(k, [...(by.get(k) ?? []), q.m[1]]); }
      return {
        level: "confirm", about: [],
        observed: `Some calculations have a number written into them: ${list([...by].map(([k, ns]) => `${list(ns)} in ${k.replace(" in ", " (")})`))}.`,
        ask: `Are ${qs.length === 1 ? "this number" : "these numbers"} fixed, with nobody needing to change ${qs.length === 1 ? "it" : "them"}?`.replace(/^Are this/, "Is this"),
        matters: "A number that changes, such as a rate or a limit, is easier to manage as a setting.",
        choices: [
          { id: "fixed", label: "Yes, fixed", consequence: "The calculations stay exactly as they are in the spreadsheet.", effect: "default", answers: asAssumed(qs) },
          { id: "setting", label: "No, some change", note: "Which ones, and what are they?", consequence: "SI records this, but keeps the numbers fixed in this version.", effect: "recorded", answers: noted(qs, "Kept fixed in this version. Owner's note: ") },
        ],
      };
    },
  },
  {
    kind: "no-identifier", match: /^What identifies a row of (.+?)\?/,
    key: () => "workbook",
    write: (qs) => ({
      level: "confirm", about: [],
      observed: `${list(qs.map((q) => q.m[1]))} ${qs.length === 1 ? "has" : "have"} no column that tells every row apart.`,
      ask: `Can the application number the rows ${qs.length === 1 ? "in it" : "in them"} itself?`,
      matters: "Every record needs something that identifies it.",
      choices: [
        { id: "generate", label: "Yes", consequence: "Each row gets its own number, and its row in the spreadsheet is remembered.", effect: "default", answers: asAssumed(qs) },
        { id: "no", label: "No, we use something", note: "What identifies a row?", consequence: "SI records this, but still numbers the rows itself in this version.", effect: "recorded", answers: noted(qs, "Rows still get a generated id. Owner's note: ") },
      ],
    }),
  },
  {
    kind: "form-name", match: /^How are (.+?)s told apart\? The form has no number;/,
    key: (u) => u.affects,
    write: (qs) => ({
      level: "confirm", about: [],
      observed: `The ${qs[0].m[1]} form has no number or name of its own.`,
      ask: `Can people name each new ${qs[0].m[1]} themselves?`,
      matters: "Each one needs a name so its lines stay with it.",
      choices: [
        { id: "name", label: "Yes", consequence: qs[0].assumption!, effect: "default", answers: asAssumed(qs) },
        { id: "no", label: "No, we number them", note: "How are they numbered?", consequence: "SI records this, but people still type the name in this version.", effect: "recorded", answers: noted(qs, "Still named by hand in this version. Owner's note: ") },
      ],
    }),
  },
  {
    kind: "across", match: /^(.+?) puts (.+) across the columns\. Keep one line per (.+?) with/s,
    key: (u) => u.affects,
    write: (qs) => ({
      level: "confirm", about: [qs[0].m[1]],
      observed: `${qs[0].m[1]} has a column for each of ${list(qs[0].m[2].split(", "), 7)}.`,
      ask: `Should people keep filling in ${qs[0].m[1]} as a grid?`,
      matters: "The alternative is one entry per period: better for reports by date, different to fill in.",
      choices: [
        { id: "grid", label: "Yes, keep the grid", consequence: `One line per ${qs[0].m[3]}, with a box for each column, as today.`, effect: "default", answers: each(qs, (u) => ({ choice: u.options![0] })) },
        { id: "periods", label: "One entry per period", consequence: "SI records this, but builds the grid in this version.", effect: "recorded", answers: each(qs, () => ({ text: "Prefers one record per period; this version keeps the grid." })) },
      ],
    }),
  },
  {
    kind: "list-or-settings", match: /^Is (.+?) a list of records people add to, or one set of settings/,
    key: (u) => u.affects,
    write: (qs) => ({
      level: "confirm", about: [qs[0].m[1]],
      observed: `${qs[0].m[1]} has two columns, a name and a value. It could be a list or a set of settings.`,
      ask: `Do people add new rows to ${qs[0].m[1]}?`,
      matters: "A list grows. Settings are single values someone changes.",
      choices: [
        { id: "list", label: "Yes, it is a list", consequence: "The application has a list people can add to.", effect: "default", answers: each(qs, (u) => ({ choice: u.options![0] })) },
        { id: "settings", label: "No, they are settings", consequence: "SI records this, but builds a list in this version.", effect: "recorded", answers: each(qs, () => ({ text: "One set of settings; this version keeps it as a list." })) },
      ],
    }),
  },
  {
    kind: "google-formula", match: /^(.+?)![A-Z]+\d+ uses the Google Sheets formula =(.+), which SI cannot compute\./s,
    key: () => "workbook",
    write: (qs) => {
      const sheets = uniq(qs.map((q) => q.m[1]));
      return {
        level: "decide", about: sheets,
        observed: `${list(sheets)} ${sheets.length === 1 ? "uses" : "use"} ${s(qs.length, "Google Sheets formula")} that SI cannot work out.`,
        ask: `Is it acceptable for the application to show the results as they were when you exported the sheet?`,
        matters: "They would not update when the entries behind them change, and SI cannot check them.",
        choices: [
          { id: "keep", label: "Yes, as they were", consequence: "The results are brought over as Google showed them, and are not recalculated.", effect: "default", answers: asAssumed(qs) },
          { id: "no", label: "No, they must update", note: "What do they show?", consequence: "SI records this, but does not build the calculation yet. Do not approve this version if that will not do.", effect: "recorded", answers: noted(qs, "Must be calculated; this version keeps the exported values. ") },
        ],
      };
    },
  },
  {
    kind: "unsupported", match: /^Formulas use (\S+), which this system cannot evaluate yet\./,
    key: () => "workbook",
    write: (qs, x) => {
      const sheets = uniq(qs.map((q) => x.rec.evidence.find((e) => e.id === q.evidence[0])?.sheet ?? "the workbook"));
      return {
        level: "decide", about: sheets,
        observed: `Some calculations on ${list(sheets)} use functions SI cannot work out: ${list(qs.map((q) => q.m[1]))}.`,
        ask: "What are those calculations for?",
        matters: "SI cannot check the application's answers against the spreadsheet for them.",
        choices: [{ id: "tell", label: "Explain them", note: "What do they work out?", consequence: "SI records your explanation with the specification. It does not build the calculation from it yet.", effect: "recorded", answers: noted(qs) }],
      };
    },
  },
  {
    kind: "roles", match: /^Who works with this workbook, and who may change what\?/,
    key: () => "workbook",
    write: (qs) => ({
      level: "confirm", about: [],
      observed: "A spreadsheet does not say who uses it or who may change what.",
      ask: "Do these roles suit your team: owners, editors and viewers?",
      matters: "The application gives each person only what their role allows.",
      choices: [
        { id: "three", label: "Yes", consequence: "Owners manage everything and the settings, editors add and update records, viewers read.", effect: "default", answers: asAssumed(qs) },
        { id: "other", label: "We work differently", note: "Who does what?", consequence: "SI records this, but builds this version with its standard roles. You choose each person's role when you invite them.", effect: "recorded", answers: noted(qs, "This version keeps the standard roles. Owner's note: ") },
      ],
    }),
  },
];

/** Which kind an SI question is; null when the engine asks something this module does not know (shown in SI's words). */
export function kindOf(u: Unknown): string | null { return KINDS.find((k) => k.match.test(u.question))?.kind ?? null; }

const RANK = ["insufficient", "not-records", "unread-table", "merged-rows", "mixed-rule", "left-behind", "left-rows", "missing-results", "hidden-results", "ordered", "macro-function", "macros", "not-calculated", "saved-differs", "google-formula", "unsupported", "duplicate-id", "typed-over", "unlinked", "needs-value", "repeated-row", "spelling", "read-as", "list-or-settings", "across", "fixed-number", "live-dates", "no-identifier", "form-name", "follows-filter", "hidden-unused", "hidden-rest", "loose-text", "roles"];
const LEVEL: Level[] = ["blocks", "decide", "confirm"];

/** SI's open questions as the owner's decisions, most consequential first. */
export function decisions(rec: Reconstruction): Decision[] {
  const entity = (name: string) => rec.model.entities.find((e) => e.name === name)?.label ?? name;
  const x: Ctx = {
    rec, entity,
    field: (affects) => { const [en, fn] = affects.split("."); return { entity: entity(en), field: rec.model.entities.find((e) => e.name === en)?.fields.find((f) => f.name === fn)?.label ?? fn ?? "" }; },
  };
  const groups = new Map<string, { k: Kind; qs: Q[] }>();
  const other: Unknown[] = [];
  // Rows already asked about because they share an identifier: their being identical is the same question.
  const sharing = new Set(rec.unknowns.flatMap((u) => { const m = /^\d+ rows share .+ \((.+?) rows ([\d, ]+)\)\./.exec(u.question); return m ? m[2].split(", ").map((r) => `${m[1]}!${r}`) : []; }));
  for (const u of rec.unknowns) {
    let k = KINDS.find((y) => y.match.test(u.question));
    if (!k) { other.push(u); continue; }
    const m = k.match.exec(u.question)!;
    if (k.kind === "repeated-row" && sharing.has(`${m[1]}!${m[2]}`) && sharing.has(`${m[1]}!${m[3]}`)) k = KINDS.find((y) => y.kind === "duplicate-id")!;
    const q = Object.assign({ ...u }, { m: k.match.exec(u.question) ?? ([] as unknown as RegExpExecArray) }) as Q;
    const id = `${k.kind}:${k.key(u, m)}`;
    (groups.get(id) ?? groups.set(id, { k, qs: [] }).get(id)!).qs.push(q);
  }
  const out: Decision[] = [...groups].map(([id, { k, qs }]) => {
    const d = k.write(qs, x);
    return { id, kind: k.kind, ...d, ifUnanswered: unanswered(d.level, d.choices), covers: qs.map((q) => q.id), evidence: uniq(qs.flatMap((q) => q.evidence)) };
  });
  for (const u of other) out.push(plain(u));
  return out.sort((a, b) => LEVEL.indexOf(a.level) - LEVEL.indexOf(b.level) || rank(a.kind) - rank(b.kind));
}
const rank = (k: string) => { const i = RANK.indexOf(k); return i < 0 ? RANK.length : i; };

/** A question SI added since: its own words and options, one decision each. What an option does is not known here. */
function plain(u: Unknown): Decision {
  const level: Level = u.impact === "critical" ? "blocks" : u.assumption && u.impact === "minor" ? "confirm" : "decide";
  const choices: Choice[] = (u.options ?? []).map((o, i) => ({ id: `option-${i + 1}`, label: o, consequence: u.holds?.includes(o) ? HOLD_TEXT : "Recorded as your answer in the specification you approve.", effect: u.holds?.includes(o) ? "holds" as const : u.impact === "critical" ? "changes" as const : "recorded" as const, answers: { [u.id]: { choice: o } } }));
  if (!choices.length && u.assumption) choices.push({ id: "default", label: "Go with SI's suggestion", consequence: u.assumption, effect: "default", answers: { [u.id]: { text: u.assumption } } });
  // A blocking question with options is settled by choosing one, never by a remark.
  if (!(u.impact === "critical" && u.options?.length)) choices.push({ id: "tell", label: "Something else", note: "Your answer", consequence: "Recorded as your answer in the specification you approve.", effect: u.impact === "critical" ? "changes" : "recorded", answers: { [u.id]: { text: NOTE } } });
  return { id: `question:${u.id}`, kind: "other", level, ask: u.question, observed: "", matters: u.why, choices, ifUnanswered: unanswered(level, choices), covers: [u.id], evidence: u.evidence, about: [] };
}

/** What happens without an answer: SI's state, never prose from anywhere else. */
function unanswered(level: Level, choices: Choice[]): string {
  if (level === "blocks") return "The application cannot be approved or built.";
  return choices.find((c) => c.effect === "default")?.consequence ?? "It stays open, and is listed as an exception when you approve.";
}

export type AnswerOf = (questionId: string) => { choice?: string; text?: string } | undefined;
/** Where a decision stands, read from the answers on the questions it covers. */
export function standing(d: Decision, answerOf: AnswerOf): { state: "open" | "decided" | "held" | "separate"; choice?: string } {
  const given = d.covers.map(answerOf);
  if (given.every((a) => !a)) return { state: "open" };
  const same = (want: { choice?: string; text?: string } | undefined, got: { choice?: string; text?: string } | undefined) => {
    if (!want || !got) return want === got;
    if ((want.choice ?? null) !== (got.choice ?? null)) return false;
    if (!want.text) return !got.text;
    return want.text.includes(NOTE) ? (got.text ?? "").startsWith(want.text.split(NOTE)[0]) : want.text === got.text;
  };
  const fits = d.choices.filter((c) => d.covers.every((id, i) => same(c.answers[id], given[i])));
  // A choice with fixed words is told apart from one that takes the owner's.
  const hit = fits.find((c) => !c.note) ?? fits[0];
  if (!hit) return { state: given.some((a) => !a) && d.level !== "confirm" ? "open" : "separate" };
  return { state: hit.effect === "holds" ? "held" : "decided", choice: hit.id };
}

/** The answers one choice gives, with the owner's words in place. */
export function answersFor(c: Choice, note?: string): Record<string, { choice?: string; text?: string }> {
  return Object.fromEntries(Object.entries(c.answers).map(([id, a]) => [id, { ...(a.choice ? { choice: a.choice } : {}), ...(a.text ? { text: a.text.replaceAll(NOTE, note?.trim() ?? "").slice(0, 2000) } : {}) }]));
}
