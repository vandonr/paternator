const fs = require("fs");
const vm = require("vm");
const assert = require("assert");

function loadApp(initialURL = "https://example.test/?date=2026-07-01") {
  const elements = {
    "#optimizer-form": {
      addEventListener(type, handler) {
        this.handler = handler;
      },
      dispatchEvent(event) {
        if (this.handler) {
          this.handler(event);
        }
      },
    },
    "#birth-date": {
      value: "",
      addEventListener(type, handler) {
        this.handler = handler;
      },
      dispatchEvent(event) {
        if (this.handler) {
          this.handler(event);
        }
      },
    },
    "#pentecost-off": { checked: true },
    "#results": { innerHTML: "" },
  };
  const window = {
    location: new URL(initialURL),
    history: {
      replaceState(state, title, url) {
        window.location = new URL(url, window.location.href);
      },
    },
  };
  const context = {
    console,
    document: {
      querySelector: (selector) => elements[selector],
      querySelectorAll: () => [],
    },
    Event: function Event() {
      return { preventDefault() {} };
    },
    Intl,
    Date,
    Math,
    String,
    Number,
    Set,
    URL,
    URLSearchParams,
    window,
  };

  vm.createContext(context);
  vm.runInContext(fs.readFileSync("app.js", "utf8"), context);
  context.elements = elements;
  return context;
}

function rowsFor(context, birthDate) {
  const plan = context.buildPlan(context.parseISODate(birthDate), {
    pentecostOff: true,
  });
  return plan.scenarios.filter((scenario) => !scenario.isReference).map((scenario) => ({
    scenario,
    rows: context.buildCalendarRows(scenario),
  }));
}

function planFor(context, birthDate) {
  return context.buildPlan(context.parseISODate(birthDate), {
    pentecostOff: true,
  });
}

function hasWorkedRange(context, scenarioRows, start, end) {
  return scenarioRows.some(({ rows }) => {
    for (
      let date = context.parseISODate(start);
      context.compareDates(date, context.parseISODate(end)) <= 0;
      date = context.addDays(date, 1)
    ) {
      const row = rows.find((candidate) => context.sameDay(candidate.date, date));
      if (row?.period?.type !== "work") {
        return false;
      }
    }
    return true;
  });
}

function hasAnyWorkedDate(context, scenarioRows, dates) {
  return scenarioRows.some(({ rows }) =>
    dates.some((date) => {
      const row = rows.find((candidate) =>
        context.sameDay(candidate.date, context.parseISODate(date)),
      );
      return row?.period?.type === "work";
    }),
  );
}

function hasBridge(context, scenarioRows, start, end, workDays) {
  return scenarioRows.some(({ scenario }) =>
    scenario.bridges.some(
      (bridge) =>
        context.toISODate(bridge.start) === start &&
        context.toISODate(bridge.end) === end &&
        bridge.workDays === workDays,
    ),
  );
}

const context = loadApp();

{
  const urlContext = loadApp("https://example.test/?date=2026-06-26");
  assert.strictEqual(urlContext.elements["#birth-date"].value, "2026-06-26");
  urlContext.elements["#birth-date"].value = "2026-07-01";
  urlContext.elements["#birth-date"].dispatchEvent(new urlContext.Event("change"));
  assert.strictEqual(urlContext.window.location.search, "?date=2026-07-01");
}

{
  const plan = planFor(context, "2026-06-26");
  assert(plan.scenarios.at(-1).isReference);
  assert.strictEqual(context.getScenarioDisplayTitle(plan.scenarios.at(-1)), "Aucune optimisation (référence)");
  assert.strictEqual(context.toISODate(plan.scenarios.at(-1).leavePeriods[0].start), "2026-07-05");
  assert.strictEqual(context.toISODate(plan.earliestOptionalStart), "2026-07-06");
  const scenarioRows = plan.scenarios.filter((scenario) => !scenario.isReference).map((scenario) => ({
    scenario,
    rows: context.buildCalendarRows(scenario),
  }));
  assert(hasWorkedRange(context, scenarioRows, "2026-07-13", "2026-07-13"));
  assert(!hasBridge(context, scenarioRows, "2026-07-11", "2026-07-15", 2));
  assert(hasWorkedRange(context, scenarioRows, "2026-07-15", "2026-07-17"));
  assertScenariosSortedByMetric(plan.scenarios.filter((scenario) => !scenario.isReference));
  for (let index = 1; index < plan.scenarios.length; index += 1) {
    if (plan.scenarios[index - 1].metric === plan.scenarios[index].metric) {
      assert(
        plan.scenarios[index - 1].bridgeWorkDays <= plan.scenarios[index].bridgeWorkDays,
        "Tie on metric should prefer fewer worked days",
      );
    }
  }
  assert(plan.scenarios.every((scenario) => Number.isInteger(scenario.equivalentLeaveDays)));
  assert(
    plan.scenarios.some(
      (scenario) =>
        context.compareDates(scenario.displayEnd, scenario.lastLeaveEnd) > 0 &&
        context.toISODate(scenario.displayEnd) === "2026-08-02",
    ),
    "Expected a June 26 scenario ending before a free weekend with last day off on Aug 2",
  );
  assert.strictEqual(plan.scenarios[0].equivalentLeaveDays, 23);
}

{
  const plan = planFor(context, "2026-07-01");
  assert(plan.scenarios.at(-1).isReference);
  const scenarioRows = plan.scenarios.filter((scenario) => !scenario.isReference).map((scenario) => ({
    scenario,
    rows: context.buildCalendarRows(scenario),
  }));
  assert(hasWorkedRange(context, scenarioRows, "2026-07-08", "2026-07-10"));
  assert(hasWorkedRange(context, scenarioRows, "2026-07-15", "2026-07-17"));
  assert(!hasWorkedRange(context, scenarioRows, "2026-07-24", "2026-07-24"));
  assert(
    scenarioRows.some(({ scenario }) =>
      scenario.bridges.some((bridge) => bridge.workDays === 0 && bridge.freeDays >= 2),
    ),
  );
  assertScenariosSortedByMetric(plan.scenarios.filter((scenario) => !scenario.isReference));
  assert(plan.scenarios.every((scenario) => scenario.metric === scenario.calendarSpan - scenario.bridgeWorkDays));
}

{
  const plan = planFor(context, "2026-06-24");
  const nonReferenceScenarios = plan.scenarios.filter((item) => !item.isReference);
  for (const scenario of plan.scenarios.filter((item) => !item.isReference)) {
    assert.notStrictEqual(
      scenario.leavePeriods[0].end.getDay(),
      6,
      "Bloc 1 should not end on a Saturday",
    );
    assert.notStrictEqual(
      scenario.leavePeriods[1].start.getDay(),
      0,
      "Bloc 2 should not start on a Sunday",
    );
  }
  const scenarioRows = nonReferenceScenarios.map((scenario) => ({
    scenario,
    rows: context.buildCalendarRows(scenario),
  }));
  assert(!hasBridge(context, scenarioRows, "2026-07-10", "2026-07-14", 2));
  assert(!hasBridge(context, scenarioRows, "2026-07-11", "2026-07-15", 2));
  for (const scenario of nonReferenceScenarios) {
    assert(
      !nonReferenceScenarios.some(
        (other) =>
          other !== scenario &&
          context.sameDay(other.displayEnd, scenario.displayEnd) &&
          other.metric >= scenario.metric &&
          other.bridgeWorkDays < scenario.bridgeWorkDays,
      ),
      "No scenario should keep extra worked days for the same end date",
    );
  }
  assert(
    !plan.scenarios.some(
      (scenario) =>
        !scenario.isReference &&
        context.toISODate(scenario.leavePeriods[1].start) === "2026-07-19",
    ),
    "June 24 duplicate with Bloc 2 starting on Sunday should be removed",
  );
}

{
  const plan = planFor(context, "2026-05-01");
  const nonReferenceScenarios = plan.scenarios.filter((scenario) => !scenario.isReference);
  assert.strictEqual(nonReferenceScenarios.filter((scenario) => scenario.bridgeWorkDays === 0).length, 1);
  assert.strictEqual(context.getScenarioDisplayTitle(nonReferenceScenarios[0]), "Fractionnement sur week-end prolongé / férié");
}

{
  const jan31 = context.makeSupplementalBirthLeavePeriod(context.parseISODate("2026-01-31"));
  assert.strictEqual(context.toISODate(jan31.end), "2026-02-28");
  const jul10 = context.makeSupplementalBirthLeavePeriod(context.parseISODate("2026-07-10"));
  assert.strictEqual(context.toISODate(jul10.end), "2026-08-09");
  const html = context.renderSupplementalCalendarPanel(
    planFor(context, "2026-06-24").scenarios[0],
    { pentecostOff: true },
    context.parseISODate("2026-07-01"),
    0,
  );
  assert(html.includes("supplemental-day heat-"));
  assert(html.includes("supplemental-day unavailable"));
  assert.strictEqual(context.getHeatLevel(30, 20, 30), 0);
  assert.strictEqual(context.getHeatLevel(20, 20, 30), 2);
}

{
  const plan = planFor(context, "2026-07-01");
  const scenario = plan.scenarios[0];
  const earliestSupplementalStart = context.addDays(scenario.lastLeaveEnd, 1);
  assert.strictEqual(context.formatMonthName(earliestSupplementalStart), "août");
  const html = context.renderSupplementalCalendarPanel(
    scenario,
    { pentecostOff: true },
    new Date(
      earliestSupplementalStart.getFullYear(),
      earliestSupplementalStart.getMonth(),
      1,
    ),
    0,
  );
  assert(html.includes("août 2026"));
  assert(html.includes("septembre 2026"));
  assert(!html.includes("juillet 2026"));
  const summary = context.renderSupplementalSelectionSummary({
    scenarioIndex: 0,
    slot: 0,
    start: context.parseISODate("2026-08-05"),
    end: context.parseISODate("2026-09-04"),
    equivalentLeaveDays: 22,
    heatLevel: 0,
  });
  assert(summary.includes("Congé supplémentaire 1"));
  assert(summary.includes('data-slot="0"'));
  assert(summary.includes("5 août - 4 sept."));
  assert(summary.includes('title="22 jours équivalent congé"'));
  context.currentPlan = plan;
  context.currentOptions = { pentecostOff: true };
  const sectionBefore = context.renderSupplementalSection(0);
  assert.strictEqual((sectionBefore.match(/supplemental-button/g) || []).length, 1);
  assert(!sectionBefore.includes("Total équivalent congés"));
  context.selectSupplementalDay(0, 0, "2026-08-05", 0);
  context.selectSupplementalDay(0, 1, "2026-09-05", 1);
  assert(context.renderSupplementalSection(0).includes("Congé supplémentaire 2"));
  context.reopenSupplementalCalendar(0, 0);
  const reopenedFirstSection = context.renderSupplementalSection(0);
  assert(
    reopenedFirstSection.indexOf("supplemental-panel") <
      reopenedFirstSection.indexOf("Congé supplémentaire 2"),
    "Editing supplemental leave 1 should show the calendar before supplemental leave 2",
  );
  context.selectSupplementalDay(0, 0, "2026-09-01", 0);
  assert(!context.renderSupplementalSection(0).includes("Congé supplémentaire 2"));
  const sectionWithSelection = context.renderSupplementalSection(0);
  const selectedPeriod = context.makeSupplementalBirthLeavePeriod(context.parseISODate("2026-09-01"));
  const selectedEquivalentDays = context.countBusinessDaysInSpan(
    selectedPeriod.start,
    selectedPeriod.end,
    { pentecostOff: true },
  );
  assert(sectionWithSelection.includes("Total équivalent congés"));
  assert(sectionWithSelection.includes(`${scenario.equivalentLeaveDays + selectedEquivalentDays} jours`));
  const secondEarliestStart = context.getEarliestSupplementalStartForSlot(0, scenario, 1);
  assert.strictEqual(context.toISODate(secondEarliestStart), "2026-10-01");
  const secondHtml = context.renderSupplementalCalendarPanel(
    scenario,
    { pentecostOff: true },
    new Date(
      secondEarliestStart.getFullYear(),
      secondEarliestStart.getMonth(),
      1,
    ),
    1,
    secondEarliestStart,
  );
  assert(secondHtml.includes("octobre 2026"));
  assert(secondHtml.includes("novembre 2026"));
  assert(!secondHtml.includes("septembre 2026"));
  assert.strictEqual(
    context.toISODate(context.getSupplementalLegalLimit(context.parseISODate("2026-07-01"))),
    "2027-04-01",
  );
  const limitedDays = context.getSupplementalMonthDays(
    context.parseISODate("2027-04-01"),
    { pentecostOff: true },
    context.parseISODate("2026-09-05"),
    context.parseISODate("2027-04-01"),
  );
  assert(limitedDays.find((day) => context.toISODate(day.date) === "2027-04-01").isAvailable);
  assert(!limitedDays.find((day) => context.toISODate(day.date) === "2027-04-02").isAvailable);
  context.resetSupplementalState();
  assert(!context.renderSupplementalSection(0).includes("Congé supplémentaire 1"));
}

function assertScenariosSortedByMetric(scenarios) {
  for (let index = 1; index < scenarios.length; index += 1) {
    assert(
      scenarios[index - 1].metric >= scenarios[index].metric,
      `Scenario ${index} is not sorted by metric`,
    );
  }
}

console.log("All PTO optimizer tests passed");
