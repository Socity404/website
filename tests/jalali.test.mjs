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

  const p3 = J.parseJalaliDate("1403-12-30");
  assert.equal(p3.normalized, "1403/12/30");
  assert.equal(p3.weekday, "پنجشنبه");

  assert.equal(J.parseJalaliDate("1404/12/30"), null);
  assert.equal(J.parseJalaliDate("1405/13/01"), null);
  assert.equal(J.parseJalaliDate("invalid"), null);
});

test("normalizes weekdays and sorts weekly repeating classes by Iranian week order and time", () => {
  assert.equal(J.normalizeWeekday("سه شنبه"), "سه‌شنبه");
  assert.equal(J.normalizeWeekday("چهارشنبه"), "چهارشنبه");

  const classes = [
    { course: "C", weekday: "دوشنبه", startTime: "08:00" },
    { course: "A", weekday: "شنبه", startTime: "14:00" },
    { course: "B", weekday: "شنبه", startTime: "10:00" },
    { course: "D", weekday: "سه شنبه", startTime: "09:00" }
  ];

  const sorted = [...classes].sort(J.compareWeeklyClasses);
  assert.deepEqual(
    sorted.map((x) => `${J.normalizeWeekday(x.weekday)} ${x.startTime}`),
    ["شنبه 10:00", "شنبه 14:00", "دوشنبه 08:00", "سه‌شنبه 09:00"]
  );
});

test("sorts makeup classes chronologically by Shamsi date and startTime", () => {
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

test("sorts dateless notes newest first by createdAt", () => {
  const notes = [
    { title: "old", createdAt: "2026-11-01T10:00:00Z" },
    { title: "new", createdAt: "2026-12-14T10:00:00Z" },
    { title: "mid", createdAt: "2026-12-11T10:00:00Z" }
  ];

  const sorted = [...notes].sort(J.compareNotesByDateDesc);
  assert.deepEqual(
    sorted.map((n) => n.title),
    ["new", "mid", "old"]
  );
});

test("moves passed makeup classes (date < today) to the end while keeping upcoming/today first", () => {
  const todayJdn = J.parseJalaliDate("1405/09/25").jdn;
  const items = [
    { course: "Old2", date: "1405/09/20", startTime: "10:00" },
    { course: "Future", date: "1405/09/28", startTime: "08:00" },
    { course: "Old1", date: "1405/09/15", startTime: "12:00" },
    { course: "Today", date: "1405/09/25", startTime: "14:00" }
  ];

  const sorted = [...items].sort((a, b) => J.compareMakeupsByStatusAsc(a, b, todayJdn));
  assert.deepEqual(
    sorted.map((x) => `${x.course}:${x.date}`),
    [
      "Today:1405/09/25",
      "Future:1405/09/28",
      "Old1:1405/09/15",
      "Old2:1405/09/20"
    ]
  );
});

test("sorts announcements with pinned items first and newest createdAt first", () => {
  const announcements = [
    { id: "1", text: "normal new", pinned: false, createdAt: "2026-12-16T10:00:00Z" },
    { id: "2", text: "pinned old", pinned: true, createdAt: "2026-12-10T10:00:00Z" },
    { id: "3", text: "normal old", pinned: false, createdAt: "2026-12-01T10:00:00Z" },
    { id: "4", text: "pinned new", pinned: true, createdAt: "2026-12-15T10:00:00Z" }
  ];

  const sorted = [...announcements].sort(J.compareAnnouncements);
  assert.deepEqual(
    sorted.map((a) => a.id),
    ["4", "2", "1", "3"]
  );
});
