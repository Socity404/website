import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";

const jalaliCode = fs.readFileSync(
  path.resolve(import.meta.dirname, "../assets/jalali.js"),
  "utf8"
);

const sandbox = { window: {}, Intl, Date, Number, String, Error };
sandbox.window = sandbox;
vm.runInNewContext(jalaliCode, sandbox);
const J = sandbox.JalaliUtils;

test("parses Shamsi dates with Persian/Arabic/ASCII digits and computes exact weekdays", () => {
  const p1 = J.parseJalaliDate("1405/09/23");
  assert.deepEqual(
    { normalized: p1.normalized, weekday: p1.weekday },
    { normalized: "1405/09/23", weekday: "دوشنبه" }
  );

  const p2 = J.parseJalaliDate("۱۴۰۵/۱/۱");
  assert.deepEqual(
    { normalized: p2.normalized, weekday: p2.weekday },
    { normalized: "1405/01/01", weekday: "شنبه" }
  );

  const p3 = J.parseJalaliDate("1403-12-30"); // 1403 is a leap year (30 Esfand)
  assert.equal(p3.normalized, "1403/12/30");
  assert.equal(p3.weekday, "پنجشنبه");

  assert.equal(J.parseJalaliDate("1404/12/30"), null); // 1404 is not a leap year
  assert.equal(J.parseJalaliDate("1405/13/01"), null);
  assert.equal(J.parseJalaliDate("invalid"), null);
});

test("sorts classes chronologically by Shamsi date and startTime", () => {
  const items = [
    { course: "B", date: "1405/09/25", startTime: "14:00" },
    { course: "A", date: "1405/09/23", startTime: "10:00" },
    { course: "C", date: "1405/09/25", startTime: "08:30" }
  ];

  const sorted = [...items].sort(J.compareItemsByDateAsc);
  assert.deepEqual(
    sorted.map((x) => `${x.date} ${x.startTime}`),
    ["1405/09/23 10:00", "1405/09/25 08:30", "1405/09/25 14:00"]
  );
});

test("sorts notes newest first", () => {
  const notes = [
    { title: "old", date: "1405/08/10", createdAt: "2026-11-01T10:00:00Z" },
    { title: "new", date: "1405/09/23", createdAt: "2026-12-14T10:00:00Z" },
    { title: "mid", date: "1405/09/20", createdAt: "2026-12-11T10:00:00Z" }
  ];

  const sorted = [...notes].sort(J.compareNotesByDateDesc);
  assert.deepEqual(
    sorted.map((n) => n.title),
    ["new", "mid", "old"]
  );
});
