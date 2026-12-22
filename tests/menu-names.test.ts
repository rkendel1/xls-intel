/** Every entry of the application's menu has a name of its own. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { understand } from "../engine/macro-evidence.ts";
import { buildSpec } from "../engine/spec.ts";
import { book, type Cell } from "./book.ts";

/** What the menu lists: the tables, the report or reports, and the application's own pages. */
function menu(bytes: Uint8Array) {
  const { spec } = buildSpec(understand(bytes, "book.xlsx").rec);
  const reports = spec.reports.length > 1 ? ["Reports"] : spec.reports.map((r) => r.label);
  return { tables: spec.entities.map((e) => e.label), names: spec.entities.map((e) => e.name), all: ["Home", ...spec.entities.filter((e) => !e.hidden).map((e) => e.label), ...reports, "Settings"] };
}
const distinct = (all: string[]) => assert.equal(new Set(all.map((x) => x.toLowerCase())).size, all.length, all.join(" | "));
const list = (head: string[], rows: Cell[][]): Cell[][] => [head, ...rows];
const people = list(["Person", "Town", "Phone"], [["Ann", "Leeds", "a1"], ["Bob", "York", "b2"], ["Cat", "Hull", "c3"], ["Dan", "Bath", "d4"]]);
const jobs = list(["Job", "Crew", "Van"], [["Roof", "North", "v1"], ["Gate", "South", "v2"], ["Wall", "East", "v3"], ["Path", "West", "v4"]]);

test("two tables on one sheet called Settings each say what they list, and neither is taken for the Settings page", () => {
  const m = menu(new Uint8Array(readFileSync(new URL("../corpus/ar-payments.xlsx", import.meta.url))));
  assert.deepEqual(m.tables.filter((l) => /setting/i.test(l)), ["Settings: Terms", "Settings: Days Overdue From"]);
  assert.ok(m.names.includes("settingsTerm"), "the names the data is kept under are as before");
  distinct(m.all);
});

test("one table called after a page of the application is told apart from it", () => {
  for (const page of ["Settings", "Home", "Reports"]) {
    const m = menu(book({ [page]: people }));
    assert.deepEqual(m.tables, [`${page}: Person`]);
    distinct(m.all);
  }
});

test("tables with the same first heading are numbered", () => {
  const m = menu(book({ Teams: [...people, [], [], ...people] }));
  assert.deepEqual(m.tables, ["Teams: Person", "Teams: Person 2"]);
  distinct(m.all);
});

test("a name nothing else has stays as the workbook gives it", () => {
  assert.deepEqual(menu(book({ People: people, Jobs: jobs })).tables, ["People", "Jobs"]);
});
